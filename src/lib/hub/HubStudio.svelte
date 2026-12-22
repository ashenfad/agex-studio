<script>
    /**
     * Studio at /hub/: the same frame, chat and workbench as on this
     * device, over the sessions a Hub runs. It never starts what local
     * Studio does (its writers, clocks and GitHub sync).
     */
    import { onMount, untrack } from 'svelte'
    import { errorText } from '../errors.js'
    import { setFaviconStatus } from '../favicon.js'
    import { layout } from '../layout.svelte.js'
    import { onNotificationClick } from '../notify.js'
    import { getSettings } from '../settings.js'
    import { overall } from '../status.js'
    import { CallView } from '../call-view.svelte.js'
    import CallAudio from '../CallAudio.svelte'
    import CallButton from '../CallButton.svelte'
    import CallChip from '../CallChip.svelte'
    import ModelButton from '../ModelButton.svelte'
    import Chat from '../Chat.svelte'
    import { personaCall } from '../persona-call.svelte.js'
    import PersonaPane from '../PersonaPane.svelte'
    import SessionPane from '../SessionPane.svelte'
    import Shell from '../Shell.svelte'
    import { HubCalls } from './hub-calls.svelte.js'
    import { HubSessions } from './hub-sessions.svelte.js'
    import HubConnect from './HubConnect.svelte'
    import HubSessionList from './HubSessionList.svelte'
    import HubSettings from './HubSettings.svelte'
    import { HubLink } from './link.svelte.js'
    import { rememberedHub } from './replica-sync.svelte.js'
    import SiteApproval from './SiteApproval.svelte'

    const hub = new HubSessions()
    const { sync } = hub
    const link = new HubLink(sync, () => hub.restore())
    let ready = $state(false)
    let problem = $state('')
    let drawer = $state(false)
    /** The settings tab open, if any. @type {import('./HubSettings.svelte').HubTab | null} */
    let settings = $state(null)
    /** The session's model is being chosen. */
    let choosing = $state(false)
    /** What offline use waits for, or empty once it works. */
    let install = $state('Preparing offline access…')

    const session = $derived(hub.current)
    /** One of its delegates, looked at in its place. */
    const delegate = $derived(session?.delegate ?? null)
    $effect(() => session?.follow())
    hub.followEndings()
    const calls = new HubCalls(hub)
    personaCall.use(calls.deps)
    calls.follow()
    const call = new CallView({
        shown: () => hub.current?.name ?? null,
        titleOf: (name) => hub.sessions.find((s) => s.name === name)?.title ?? 'New session',
        has: (name) => hub.sessions.some((s) => s.name === name),
        leaving: (name) => hub.leaving(name),
        open: (name) => hub.switchTo(name),
    })
    call.follow()
    // the tab's icon carries the sessions' status, for a person in another tab
    $effect(() => { void setFaviconStatus(overall(hub.states)) })
    // as in local Studio: a turn's opens its chat, an app's its app
    onNotificationClick((name, kind) => {
        const shown = hub.current?.name === name
        drawer = false
        if (kind === 'turn') {
            layout.fullscreen = false
            layout.mobileView = 'chat'
        } else if (!shown) layout.mobileView = 'app'
        // even when shown: a delegate's chat may be open in it
        hub.switchTo(name)
    })
    $effect(() => {
        const { remote } = sync
        if (remote) untrack(() => void hub.sendUnsent(remote))
    })

    const mark = $derived.by(() => {
        const act = () => { settings = 'hub' }
        if (link.problem) return { glyph: '⚠', title: link.problem, act }
        if (sync.problem) return { glyph: '⚠', title: sync.problem }
        if (!link.ready || link.online) return null
        return { glyph: '⊘', title: link.connecting ? 'Connecting to the Hub…' : 'Offline: showing the copies on this device', act }
    })

    // a phone with no session open has only the list to show
    $effect(() => {
        if (ready && layout.narrow && sync.roster && !session) drawer = true
    })

    onMount(() => {
        const unavailable = 'Opening Studio offline isn’t available in this browser.'
        if (!import.meta.env.PROD) install = 'Opening Studio offline needs a production build.'
        else if (!('serviceWorker' in navigator)) install = unavailable
        else {
            void navigator.serviceWorker.ready.then(() => { install = '' })
            void navigator.serviceWorker.getRegistration().catch(() => { install = unavailable })
        }
        let stop = () => {}
        let closed = false
        void (async () => {
            try {
                await sync.restore()
                hub.restore()
            } catch (error) {
                problem = errorText(error)
            }
            ready = true
            if (!closed) stop = link.start()
        })()
        // Observe committed changes even for a different session or a
        // silent schedule. Live events request a refresh immediately.
        const poll = () => {
            hub.seen()
            // out of sight, only to say when a turn ends
            if ((!document.hidden || getSettings().notifyOnFinish) && !sync.syncing) void sync.refresh()
        }
        const timer = setInterval(poll, 10000)
        const changed = () => {
            if (sync.roster && rememberedHub() !== sync.roster.id) location.reload()
        }
        window.addEventListener('storage', changed)
        window.addEventListener('focus', poll)
        document.addEventListener('visibilitychange', poll)
        return () => {
            closed = true
            clearInterval(timer)
            window.removeEventListener('storage', changed)
            window.removeEventListener('focus', poll)
            document.removeEventListener('visibilitychange', poll)
            stop()
            void sync.close()
        }
    })
</script>

<!-- the roster is read before the copies: wait for both -->
{#if ready && sync.roster}
    <Shell title={session?.title ?? hub.name} {mark} calling={call.inHeader} onSettings={() => (settings = 'notify')} settingsTitle="Settings: notifications, keys and the Hub" bind:drawer>
        {#snippet list(onPicked)}<HubSessionList {hub} {onPicked} />{/snippet}
        {#snippet actions()}{#if call.inHeader}<CallChip view={call} />{/if}{/snippet}
        {#if call.expanded}<PersonaPane view={call} />{/if}
        {#if delegate}
            {#key delegate}<Chat session={delegate} />{/key}
        {:else if session}
            <SessionPane {session} onSettings={() => (choosing = true)} call={call.inBar ? callChip : undefined} {extras}>
                {#snippet asks()}
                    {#if session.remote?.capabilities.includes('approvals')}<SiteApproval hub={session.remote} name={session.name} />{/if}
                {/snippet}
            </SessionPane>
        {:else}
            <div class="welcome">
                <h1>{hub.name}</h1>
                <p>{problem || (hub.cloud.length ? 'Choose a session to download to this device, or start a new one.' : 'Start a new session to begin.')}</p>
            </div>
        {/if}
    </Shell>
    {#if settings}<HubSettings {link} {hub} {install} bind:tab={settings} onClose={() => (settings = null)} />{/if}
{:else if ready && link.ready && !sync.roster}
    <div class="landing">
        <main>
            <span class="brand">agex studio</span>
            <h1>Connect to a Studio Hub</h1>
            <p>A Hub is a computer of yours that runs the agent and its schedules. You choose which sessions to keep on this device.</p>
            {#if problem || link.problem}<p role="alert">{problem || link.problem}</p>{/if}
            {#if link.status}<p role="status">{link.status}</p>{/if}
            {#if link.damaged}
                <button class="btn" onclick={() => hub.forget(link).catch((error) => (problem = errorText(error)))}>Forget this pairing</button>
            {:else if link.profile}
                <button class="btn" disabled={link.connecting} onclick={() => link.reconnect()}>Reconnect</button>
                <button class="btn secondary" onclick={() => hub.forget(link).catch((error) => (problem = errorText(error)))}>Forget this pairing</button>
            {:else}
                <HubConnect {link} />
            {/if}
            <p><a href="/">Use this browser on its own</a></p>
        </main>
    </div>
{/if}

{#snippet callChip()}<CallChip bar view={call} />{/snippet}
{#snippet extras()}{#if session}<ModelButton source={session.model} bind:open={choosing} />{/if}<CallButton view={call} source={calls} />{/snippet}

<CallAudio />

<style>
    a { color: var(--accent); }
    .welcome { margin: auto; width: min(30rem, 85%); text-align: center; }
    .welcome h1 { font-family: var(--font-display); font-size: 1.6rem; font-weight: 400; }
    .welcome p { margin: 0.7rem auto; color: var(--text-muted); }
    .landing { height: 100%; overflow: auto; display: flex; }
    .landing main { margin: auto; width: min(26rem, 100%); padding: 1.5rem; display: flex; flex-direction: column; gap: 0.8rem; }
    .landing .brand { font-family: var(--font-display); font-size: 1.2rem; color: var(--text-muted); }
    .landing h1 { font-family: var(--font-display); font-size: 1.6rem; font-weight: 400; }
    .landing p { color: var(--text-muted); font-size: 0.92rem; line-height: 1.5; overflow-wrap: anywhere; }
    .landing [role='alert'] { color: var(--caution); }
</style>
