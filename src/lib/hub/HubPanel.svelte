<script>
    /** This browser's connection to its Hub, and what applies to all of
     *  the Hub's sessions. */
    import { errorText } from '../errors.js'
    import HubConnect from './HubConnect.svelte'

    /** @type {{
     *   link: import('./link.svelte.js').HubLink,
     *   hub: import('./hub-sessions.svelte.js').HubSessions,
     *   install: string,
     *   onForgotten: () => void,
     * }} */
    let { link, hub, install, onForgotten } = $props()

    const sync = $derived(hub.sync)
    const session = $derived(hub.current)
    const remote = $derived(session?.remote ?? null)
    /** Copies whose session the Hub no longer has. */
    const orphans = $derived(sync.copies.filter((c) => !sync.roster?.sessions.some((s) => s.name === c.name)).length)
    const synced = $derived(Math.max(0, ...sync.copies.map((c) => c.syncedAt)))

    let editing = $state(false)
    let forgetting = $state(false)
    let working = $state(false)
    let token = $state('')
    let failed = $state('')
    /** Whether the Hub's background work is paused, once known.
     *  @type {boolean | null} */
    let paused = $state(null)

    /** @param {() => Promise<unknown>} work */
    async function act(work) {
        if (working) return
        working = true
        failed = ''
        try {
            await work()
        } catch (error) {
            failed = errorText(error)
        } finally {
            working = false
        }
    }

    $effect(() => {
        const [from, name] = [remote, session?.name]
        paused = null
        if (!from?.capabilities.includes('background') || !name) return
        let active = true
        from.schedules(name).then((report) => { if (active) paused = report.globalPaused ?? false }).catch(() => {})
        return () => { active = false }
    })

    /** @param {boolean} next */
    const setPaused = (next) => act(async () => {
        if (!remote || !session) return
        await remote.pauseBackground(session.name, next)
        paused = next
    })

    /** @param {SubmitEvent} event */
    function saveToken(event) {
        event.preventDefault()
        const next = token.trim()
        token = ''
        void act(async () => {
            await link.changeToken(next)
            editing = false
        })
    }

    const forget = () => act(async () => {
        await hub.forget(link)
        onForgotten()
    })
</script>

<section>
    <h3>{hub.name}</h3>
    <p role="status">
        {#if link.online}Connected{:else if link.connecting}Connecting… {link.status}{:else}Offline. {link.status}{/if}
    </p>
    {#if link.profile}<p>This device is paired as {link.profile.name}, through {link.profile.repo}.</p>{/if}
    {#if synced}<p>Last synced {new Date(synced).toLocaleString()}.</p>{/if}
    {#if link.problem}<p role="alert">{link.problem}</p>{/if}
    {#if failed}<p role="alert">{failed}</p>{/if}
    {#if link.profile}
        {#if editing}
            <form autocomplete="off" onsubmit={saveToken}>
                <label>GitHub token<input class="input" type="password" bind:value={token} required maxlength="1024" autocomplete="off" /></label>
                <div class="tools">
                    <button class="btn" disabled={working}>Save and reconnect</button>
                    <button class="btn secondary" type="button" disabled={working} onclick={() => { editing = false; token = '' }}>Cancel</button>
                </div>
            </form>
        {:else}
            <div class="tools">
                {#if !link.online}<button class="btn" disabled={link.connecting} onclick={() => link.reconnect()}>Reconnect</button>{/if}
                <button class="btn secondary" onclick={() => (editing = true)}>Update token</button>
            </div>
        {/if}
    {:else if !link.online && !link.damaged}
        <HubConnect {link} />
    {/if}
</section>

{#if paused !== null}
    <section>
        <h3>Background work</h3>
        <p>{paused ? 'Schedules and other automatic turns are paused in every session on the Hub.' : 'Schedules and other automatic turns run on the Hub, in every session.'}</p>
        <button class="btn secondary" disabled={working} onclick={() => setPaused(!paused)}>{paused ? 'Resume all background work' : 'Pause all background work'}</button>
    </section>
{/if}

<section>
    <h3>This browser</h3>
    {#if install}<p>{install}</p>{/if}
    <p><a href="/">Use this browser on its own</a>, with its own sessions and model.</p>
    {#if forgetting}
        <p>
            Forget {hub.name} and the saved credentials?
            {#if sync.copies.length}This also removes {sync.copies.length === 1 ? 'the downloaded session' : `the ${sync.copies.length} downloaded sessions`} from this device.{/if}
            To stop the device from pairing again, revoke it in the Hub’s terminal.
        </p>
        {#if orphans}<p role="alert">{orphans === 1 ? 'One of them is' : `${orphans} of them are`} no longer on the Hub, and will be gone for good.</p>{/if}
        {#if hub.unsent()}<p role="alert">Apps here have changes the Hub doesn’t have yet. Those will be gone for good.</p>{/if}
        <div class="tools">
            <button class="btn" disabled={working} onclick={forget}>{working ? 'Forgetting…' : 'Forget Hub'}</button>
            <button class="btn secondary" disabled={working} onclick={() => (forgetting = false)}>Cancel</button>
        </div>
    {:else}
        <button class="btn secondary" onclick={() => (forgetting = true)}>Forget Hub…</button>
    {/if}
</section>

<style>
    section { display: flex; flex-direction: column; gap: 0.55rem; }
    section + section { border-top: 1px solid var(--border); padding-top: 0.9rem; }
    h3 { font: 600 0.95rem var(--font-body); }
    p, label { font-size: 0.88rem; line-height: 1.5; color: var(--text-muted); overflow-wrap: anywhere; }
    [role='alert'] { color: var(--caution); }
    a { color: var(--accent); }
    form { display: flex; flex-direction: column; gap: 0.6rem; }
    .input { margin-top: 0.25rem; }
    .tools { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    section > .btn { align-self: flex-start; }
</style>
