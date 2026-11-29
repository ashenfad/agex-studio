<script>
    /** Whether this browser is paired with the local helper, and pairing
     *  it: the helper prints a code in its terminal, the person types it
     *  here, and the page keeps the key it gets (`helper-client.js`).
     *  `paired` says where it stands for the host: null until checked or
     *  while the helper isn't answering. */
    import { errorText } from './errors.js'
    import { helperBase, helperPaired, pairHelper, unpairHelper } from './helper-client.js'

    /** @type {{ url: string, paired?: boolean | null }} */
    let { url, paired = $bindable(null) } = $props()

    /** where pairing stands: 'checking', 'unreachable', 'outdated', 'unpaired' or 'paired' */
    let stage = $state(/** @type {'checking' | 'unreachable' | 'outdated' | 'unpaired' | 'paired'} */ ('checking'))
    let code = $state('')
    let busy = $state(false)
    let error = $state('')

    /** Counts checks, so an answer about an earlier URL is dropped. */
    let checks = 0

    async function check() {
        const mine = ++checks
        const now = await helperPaired(url)
        if (mine !== checks) return
        stage = now === null ? 'unreachable' : now === 'outdated' ? 'outdated' : now ? 'paired' : 'unpaired'
        paired = now === true ? true : now === false ? false : null
    }

    // again whenever the URL changes
    $effect(() => {
        void url
        stage = 'checking'
        error = ''
        void check()
    })

    async function pair() {
        busy = true
        error = ''
        try {
            await pairHelper(url, code)
            code = ''
            await check()
        } catch (e) {
            error = errorText(e)
        } finally {
            busy = false
        }
    }

    async function unpair() {
        busy = true
        await unpairHelper(url)
        busy = false
        await check()
    }
</script>

{#if stage === 'unreachable'}
    <div class="under">
        <p class="hint warn-text">The local helper isn't answering at {helperBase(url)}. Start it in a studio checkout with <code>pnpm helper</code>, then <button class="link" onclick={check}>check again</button>.</p>
    </div>
{:else if stage === 'outdated'}
    <div class="under">
        <p class="hint warn-text">The helper at {helperBase(url)} is from an older studio, before pairing: update your studio checkout (<code>git pull</code>, <code>pnpm install</code>) and restart it with <code>pnpm helper</code>, then <button class="link" onclick={check}>check again</button>.</p>
    </div>
{:else if stage === 'unpaired'}
    <div class="row">
        <span class="name">Pair</span>
        <form
            class="pair"
            onsubmit={(e) => {
                e.preventDefault()
                void pair()
            }}
        >
            <input class="input" bind:value={code} placeholder="the code the helper printed" autocomplete="off" spellcheck="false" aria-label="Pairing code" />
            <button class="btn secondary" type="submit" disabled={busy || code.trim() === ''}>{busy ? 'Pairing…' : 'Pair'}</button>
        </form>
    </div>
    <div class="under">
        {#if error !== ''}<p class="hint warn-text">{error}</p>{/if}
        <p class="hint">The helper prints a pairing code in its terminal. Pairing lets this browser use it; code the agent runs can't.</p>
    </div>
{:else if stage === 'paired'}
    <div class="under">
        <p class="hint">Paired with the local helper at {helperBase(url)}. <button class="link" onclick={unpair} disabled={busy}>Unpair</button></p>
    </div>
{/if}

<style>
    .row {
        display: grid;
        grid-template-columns: 6.5rem 1fr;
        align-items: center;
        gap: 0.6rem;
        font-size: 0.85rem;
        color: var(--text-muted);
    }
    .row > :global(*:last-child) {
        min-width: 0;
    }
    .under {
        margin-left: 7.1rem;
        margin-top: -0.35rem;
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
    }
    @media (max-width: 30rem) {
        .row {
            grid-template-columns: 1fr;
            gap: 0.25rem;
        }
        .under {
            margin-left: 0;
        }
    }
    .hint {
        font-size: 0.8rem;
        color: var(--text-muted);
        margin: 0;
    }
    .warn-text {
        color: var(--caution, #d9a441);
    }
    .pair {
        display: flex;
        gap: 0.4rem;
    }
    .pair .input {
        flex: 1;
        min-width: 0;
    }
    .link {
        background: none;
        border: none;
        padding: 0;
        font: inherit;
        color: var(--accent, inherit);
        text-decoration: underline;
        cursor: pointer;
    }
</style>
