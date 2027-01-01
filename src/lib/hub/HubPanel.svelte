<script>
    /** This browser's connection to its Hub, and what applies to all of
     *  the Hub's sessions. */
    import { foldLabel } from '../folding.js'
    import { errorText } from '../errors.js'
    import { offline } from '../offline-shell.svelte.js'
    import { places } from '../places.svelte.js'
    import HubPlan from './HubPlan.svelte'
    import HubConnect from './HubConnect.svelte'

    /** @type {import('../places.svelte.js').Connection} */
    let { link, hub } = $props()

    const sync = $derived(hub.sync)
    const session = $derived(hub.current)
    const remote = $derived(session?.remote ?? null)
    /** Copies whose session the Hub no longer has. */
    const orphans = $derived(sync.copies.filter((c) => !sync.roster?.sessions.some((s) => s.name === c.name)).length)
    const synced = $derived(Math.max(0, ...sync.copies.map((c) => c.syncedAt)))

    /** @param {number} ms */
    const seconds = (ms) => (ms / 1000).toFixed(1)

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

    /** How long mail waits before it wakes a session, once known.
     *  @type {import('./mail.js').MailChoice | null} */
    let mail = $state(null)
    $effect(() => {
        const from = sync.remote
        mail = null
        if (!from?.capabilities.includes('mail')) return
        let active = true
        from.mail().then((choice) => { if (active) mail = choice }).catch(() => {})
        return () => { active = false }
    })

    /** Whose gists sessions are published to, and what's in the way.
     *  @type {{ account: string, problem: string } | null} */
    let publisher = $state.raw(null)
    $effect(() => {
        const from = hub.publishing
        publisher = null
        if (!from) return
        let active = true
        from.publisher().then((read) => { if (active) publisher = read }).catch(() => {})
        return () => { active = false }
    })

    /** @param {boolean} next */
    const setPaused = (next) => act(async () => {
        if (!remote || !session) return
        await remote.pauseBackground(session.name, next)
        paused = next
    })

    /** @param {import('./mail.js').MailChoice} next */
    const setMail = (next) => act(async () => {
        const before = mail
        mail = next
        try {
            await sync.remote?.setMail(next)
        } catch (error) {
            mail = before
            throw error
        }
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
        places.forgotten()
    })
</script>

<section>
    <h3>{hub.name}</h3>
    <p role="status">
        {#if link.online}Connected{:else if link.connecting}Connecting… {link.status}{:else}Offline. {link.status}{/if}
    </p>
    {#if link.profile}<p>This device is paired as {link.profile.name}, through {link.profile.repo}.</p>{/if}
    {#if link.took.length}
        <p>Connected in {seconds(link.took.reduce((sum, [, ms]) => sum + ms, 0))} s: {link.took.map(([name, ms]) => `${name} ${seconds(ms)}`).join(', ')}.</p>
    {/if}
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
    {:else if link.online}
        <div class="tools">
            <button class="btn secondary" onclick={() => link.stop()}>Disconnect</button>
        </div>
        <p>Disconnecting keeps this device’s copies. You’ll need the Hub’s URL and token to connect again.</p>
    {:else if !link.damaged}
        <HubConnect {link} />
    {/if}
</section>

{#if session?.model.folding}
    <section>
        <h3>Hub defaults</h3>
        <p>Model · {session.model.defaultModel}</p>
        <p>Auto-fold · {foldLabel(session.model.folding.defaultBudget)}</p>
        <p>Use the model picker to override either setting for this session. The owner can change <code>HUB_MODEL</code> and <code>HUB_FOLD_BUDGET</code> in the Hub’s <code>.env</code> and restart it.</p>
    </section>
{/if}

{#if sync.remote?.capabilities.includes('chatgpt')}
    <section>
        {#key sync.remote}
            <HubPlan remote={sync.remote} />
        {/key}
    </section>
{/if}

{#if paused !== null || mail !== null}
    <section>
        <h3>Background work</h3>
        {#if paused !== null}
            <p>{paused ? 'Schedules and other automatic turns are paused in every session on the Hub.' : 'Schedules and other automatic turns run on the Hub, in every session.'}</p>
            <button class="btn secondary" disabled={working} onclick={() => setPaused(!paused)}>{paused ? 'Resume all background work' : 'Pause all background work'}</button>
        {/if}
        {#if mail !== null}
            <label>
                Wake a session for notes that wait
                <select class="input" disabled={working} bind:value={() => mail, (next) => next && setMail(next)}>
                    <option value="off">Never</option>
                    <option value="hourly">After an hour</option>
                    <option value="daily">After a day</option>
                </select>
            </label>
        {/if}
    </section>
{/if}

{#if publisher}
    <section>
        <h3>Publishing</h3>
        {#if publisher.problem}<p role="alert">{publisher.problem}</p>
        {:else}<p>Sessions you publish become secret gists of {publisher.account} on GitHub.</p>{/if}
    </section>
{/if}

<section>
    <h3>This browser</h3>
    {#if offline.note}<p>{offline.note}</p>{/if}
    {#if forgetting}
        <p>
            Forget {hub.name} and the saved credentials?
            {#if sync.copies.length}This also removes {sync.copies.length === 1 ? 'the downloaded session' : `the ${sync.copies.length} downloaded sessions`} from this device.{/if}
            {#if link.profile}To stop the device from pairing again, revoke it in the Hub’s terminal.{/if}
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
    p, label { font-size: var(--size-md); line-height: 1.5; color: var(--text-muted); overflow-wrap: anywhere; }
    [role='alert'] { color: var(--caution); }
    form { display: flex; flex-direction: column; gap: 0.6rem; }
    .input { margin-top: 0.25rem; }
    .tools { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    section > .btn { align-self: flex-start; }
    select { display: block; }
</style>
