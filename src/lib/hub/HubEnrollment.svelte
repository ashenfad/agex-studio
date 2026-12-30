<script>
    /** Pairs this browser with a Hub, through a private GitHub repository. */
    import { onDestroy } from 'svelte'
    import { errorText } from '../errors.js'
    import { rememberedHub } from './replica-sync.svelte.js'
    import { githubMailbox } from './pairing/github.js'
    import { pairHub } from './pairing/connect.js'
    import { NEW_TOKEN_URL, pairingRepo } from './pairing/repo.js'
    import { showPaired } from './pairing/label.svelte.js'

    /** @typedef {Awaited<ReturnType<typeof pairHub>>} Connection */
    /** @type {{connected: (result: Connection, controller: AbortController) => void, cancel: () => void}} */
    let { connected, cancel } = $props()
    let token = $state('')
    let name = $state('')
    let repo = $state('')
    /** @type {import('./pairing/repo.js').RepoChoice[]} */
    let choices = $state.raw([])
    /** @type {AbortController | null} */
    let attempt = null
    let working = $state(false)
    /** @type {{name: string, code: string, until: number, resolve: (ok: boolean) => void} | null} */
    let comparison = $state.raw(null)
    /** The code stays up while the person finds the Hub's terminal.
     *  @type {{code: string, until: number} | null} */
    let approving = $state.raw(null)
    let now = $state(0)
    const left = $derived(approving ? Math.max(0, Math.ceil((approving.until - now) / 1000)) : 0)
    let status = $state('')
    let problem = $state('')

    function reset() {
        choices = []
        repo = problem = ''
    }
    function stop() {
        attempt?.abort()
        comparison?.resolve(false)
        attempt = comparison = approving = null
        working = false
        token = status = ''
    }
    onDestroy(stop)

    // The Hub drops a request two minutes after it shows the code.
    const APPROVAL_MS = 120_000
    $effect(() => {
        if (!approving) return
        const timer = setInterval(() => { now = Date.now() }, 1000)
        return () => clearInterval(timer)
    })

    async function enroll() {
        if (attempt) return
        const controller = new AbortController()
        attempt = controller
        working = true
        const { signal } = controller
        const access = token.trim()
        problem = ''
        try {
            status = 'Checking GitHub access…'
            const found = await pairingRepo(access, { repo })
            signal.throwIfAborted()
            if ('reason' in found) {
                if (found.reason !== 'choose') throw new Error(found.message)
                choices = found.choices.filter(choice => choice.private && choice.ready)
                if (!choices.length) throw new Error('Use a private repository with an initial commit.')
                repo = choices[0].repo
                status = 'Choose the private repository used by the Hub.'
                return
            }
            if (!found.private) throw new Error('Use a private repository for Hub pairing.')
            token = ''
            const device = { repo: found.repo, token: access, name: name.trim() }
            const result = await pairHub({
                device, signal, expected: rememberedHub(), mailbox: githubMailbox(device),
                status: text => { if (!signal.aborted) status = text },
                compare: (name, code) => new Promise(resolve => {
                    status = ''
                    comparison = { name, code, until: Date.now() + APPROVAL_MS, resolve }
                }),
            })
            showPaired(result.name)
            // Hand off ownership before the form unmounts. A Svelte
            // teardown can see the prior snapshot of reactive state.
            attempt = null
            if (!signal.aborted) connected(result, controller)
            else result.ports.close()
        } catch (error) {
            if (!signal.aborted) {
                problem = approving
                    ? 'The Hub didn’t approve this device, or the connection dropped. Request pairing again.'
                    : errorText(error)
            }
            controller.abort()
            status = ''
        } finally {
            if (attempt === controller) attempt = null
            working = false
            comparison = approving = null
        }
    }

    function codesMatch() {
        if (!comparison) return
        const { code, until, resolve } = comparison
        now = Date.now()
        approving = { code, until }
        comparison = null
        resolve(true)
    }
</script>

<svelte:window onpagehide={stop} />

<form autocomplete="off" onsubmit={event => { event.preventDefault(); void enroll() }}>
    {#if comparison}
        <p>Compare this code with the terminal on <bdi>{comparison.name}</bdi>. Approve there only if both codes match.</p>
        <output aria-label="Pairing code">{comparison.code}</output>
        <button type="button" class="btn" onclick={codesMatch}>Codes match</button>
    {:else if approving}
        <p role="status">Now approve this device in the Hub’s terminal. Type the <code>approve</code> command it shows next to this code.</p>
        <output aria-label="Pairing code">{approving.code}</output>
        <p>{left ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left to approve` : 'Finishing…'}</p>
    {:else if !working}
        <label>Device name<input class="input" placeholder="My phone" bind:value={name} required maxlength="64" /></label>
        <label>GitHub token<input class="input" type="password" placeholder="github_pat_…" bind:value={token} oninput={reset} required maxlength="1024" autocomplete="off" /></label>
        {#if choices.length}
            <label>Repository<select class="input" bind:value={repo}>
                {#each choices as choice (choice.repo)}<option value={choice.repo}>{choice.repo}</option>{/each}
            </select></label>
        {/if}
        <p><a href={NEW_TOKEN_URL} target="_blank" rel="noreferrer">Create a fine-grained token</a> with Contents read and write for the Hub’s private repository.</p>
        <p>Pairing saves the token on this device. Git history may retain IP addresses. Google STUN helps find a direct route.</p>
        <button class="btn" disabled={!name.trim() || !token.trim()}>Request pairing</button>
    {/if}
    {#if problem}<p role="alert">{problem}</p>{/if}
    {#if status}<p role="status">{status}</p>{/if}
    <button type="button" class="btn secondary" onclick={() => { stop(); cancel() }}>Cancel</button>
</form>

<style>
    form { display:flex; flex-direction:column; gap:.6rem; min-width:0; }
    .input { margin-top:.25rem; }
    p, label { font-size: var(--size-md); line-height:1.45; overflow-wrap:anywhere; }
    p { color:var(--text-muted); }
    p[role="alert"] { color:var(--caution); }
    output { text-align:center; font:600 1.5rem monospace; letter-spacing:.15em; }
</style>
