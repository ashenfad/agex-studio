<script>
    /**
     * The sessions a Hub runs, in the same frame, chat and workbench as
     * this browser's own. It keeps its connection and what it knows of
     * them while those are the ones `shown`, and starts nothing of theirs
     * (their writers and clocks).
     */
    import { onMount, untrack } from 'svelte'
    import { errorText } from '../errors.js'
    import { layout } from '../layout.svelte.js'
    import { onNotificationClick } from '../notify.js'
    import { getSettings } from '../settings.js'
    import { overall } from '../status.js'
    import { CallView } from '../call-view.svelte.js'
    import UpdateProgress from './UpdateProgress.svelte'
    import CallButton from '../CallButton.svelte'
    import CallChip from '../CallChip.svelte'
    import ModelButton from '../ModelButton.svelte'
    import Chat from '../Chat.svelte'
    import PersonaPane from '../PersonaPane.svelte'
    import { places } from '../places.svelte.js'
    import SessionPane from '../SessionPane.svelte'
    import Shell from '../Shell.svelte'
    import HubBrowser from './HubBrowser.svelte'
    import { HubBrowser as BrowserView } from './hub-browser.svelte.js'
    import { HubCalls } from './hub-calls.svelte.js'
    import { HubSessions } from './hub-sessions.svelte.js'
    import HubConnect from './HubConnect.svelte'
    import HubSessionList from './HubSessionList.svelte'
    import { HubLink } from './link.svelte.js'
    import { rememberedHub } from './replica-sync.svelte.js'
    import SiteApproval from './SiteApproval.svelte'

    /** @type {{ shown: boolean }} */
    let { shown } = $props()

    const hub = new HubSessions()
    $effect.pre(() => { hub.away = !shown })
    const { sync } = hub
    const link = new HubLink(sync, () => hub.restore(), () => places.restart())
    places.hub = { hub, link }
    let ready = $state(false)
    let problem = $state('')
    let drawer = $state(false)
    /** The session's model is being chosen. */
    let choosing = $state(false)

    const session = $derived(hub.current)
    /** One of its delegates, looked at in its place. */
    const delegate = $derived(session?.delegate ?? null)
    $effect(() => (shown ? session?.follow() : undefined))
    hub.followEndings()
    hub.followBusy()
    const browser = new BrowserView(hub)
    // It comes forward beside the chat, or in its place on a phone.
    let asked = 0
    $effect(() => {
        if (browser.asked === asked) return
        asked = browser.asked
        untrack(() => { if (layout.view === 'chat') layout.show('split') })
    })
    const calls = new HubCalls(hub)
    const call = new CallView({
        shown: () => (hub.away ? null : hub.current?.name ?? null),
        titleOf: (name) => hub.sessions.find((s) => s.name === name)?.title ?? 'New session',
        has: (name) => hub.sessions.some((s) => s.name === name),
        leaving: (name) => hub.leaving(name),
        open: (name) => {
            places.show('hub')
            hub.switchTo(name)
        },
    }, () => calls.deps)
    call.follow()
    calls.follow(() => call.ours)
    $effect(() => { places.status.hub = overall(hub.states) })
    // as for this browser's: a turn's opens its chat, an app's its app
    onNotificationClick((name, kind) => {
        if (!shown) places.show('hub')
        const here = hub.current?.name === name
        drawer = false
        if (kind === 'turn') {
            layout.fullscreen = false
            layout.mobileView = 'chat'
        } else if (!here) layout.mobileView = 'app'
        // even when it's here: a delegate's chat may be open in it
        hub.switchTo(name)
    }, 'hub')
    $effect(() => {
        const { remote } = sync
        if (remote) untrack(() => void hub.sendUnsent(remote))
    })

    const mark = $derived.by(() => {
        const act = () => { places.settings = 'hub' }
        if (link.problem) return { glyph: '⚠', title: link.problem, act }
        if (sync.problem) return { glyph: '⚠', title: sync.problem }
        if (!link.ready || link.online) return null
        return { glyph: '⊘', title: link.connecting ? 'Connecting to the Hub…' : 'Offline: showing the copies on this device', act }
    })

    async function forget() {
        try {
            await hub.forget(link)
        } catch (error) {
            problem = errorText(error)
            return
        }
        places.restart()
    }

    onMount(() => {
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
        // out of sight, only to say when a turn ends
        const watching = () => !document.hidden || getSettings().notifyOnFinish
        sync.onNews = () => { if (watching()) void sync.refresh() }
        // Observe committed changes even for a different session or a
        // silent schedule. Live events request a refresh immediately.
        const poll = () => {
            hub.seen()
            if (watching() && !sync.syncing) void sync.refresh()
        }
        // One that says so itself is asked less, in case a word was missed.
        let quiet = 0
        const timer = setInterval(() => {
            quiet = sync.told ? (quiet + 1) % 6 : 0
            if (quiet) hub.seen()
            else poll()
        }, 10000)
        const changed = () => {
            if (sync.roster && rememberedHub() !== sync.roster.id) places.restart()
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
            if (places.hub?.hub === hub) places.hub = null
            places.status.hub = null
            void sync.close()
        }
    })
</script>

<!-- the roster is read before the copies: wait for both -->
{#if !shown}
    <!-- this browser's sessions are -->
{:else if ready && sync.roster}
    <Shell title={session?.title ?? hub.name} {mark} onSettings={() => (places.settings = 'hub')} settingsTitle="Settings: the Hub, notifications and this browser" bind:drawer home={!session && !problem && !call.expanded}>
        {#snippet list(onPicked)}<HubSessionList {hub} {call} {onPicked} />{/snippet}
        {#snippet actions()}
            {#if session}
                <UpdateProgress
                    done={sync.updating.get(session.name)}
                    behind={sync.interrupted.has(session.name)}
                />
            {/if}
            {#if call.inHeader}<CallChip view={call.holder} />{/if}
        {/snippet}
        {#if call.expanded}<PersonaPane view={call} />{/if}
        {#if delegate}
            {#key delegate}<Chat session={delegate} />{/key}
        {:else if session}
            <SessionPane {session} onSettings={() => (choosing = true)} call={call.inBar ? callChip : undefined} {extras} browser={browser.available ? { get asked() { return browser.asked }, view: browserPane } : undefined}>
                {#snippet asks()}
                    {#if session.remote?.capabilities.includes('approvals')}<SiteApproval hub={session.remote} name={session.name} busy={session.busy} {browser} />{/if}
                {/snippet}
            </SessionPane>
        {:else}
            <div class="welcome">
                <h1>{hub.name}</h1>
                <p>{problem || (hub.cloud.length ? 'Choose a session to download to this device, or start a new one.' : 'Start a new session to begin.')}</p>
            </div>
        {/if}
    </Shell>
{:else if ready && link.ready && !sync.roster}
    <div class="landing">
        <main>
            <span class="brand">agex studio</span>
            <h1>Connect to a Studio Hub</h1>
            <p>A Hub is a computer of yours that runs the agent and its schedules. You choose which sessions to keep on this device.</p>
            {#if problem || link.problem}<p role="alert">{problem || link.problem}</p>{/if}
            {#if link.status}<p role="status">{link.status}</p>{/if}
            {#if link.damaged}
                <button class="btn" onclick={forget}>Forget this pairing</button>
            {:else if link.profile}
                <button class="btn" disabled={link.connecting} onclick={() => link.reconnect()}>Reconnect</button>
                <button class="btn secondary" onclick={forget}>Forget this pairing</button>
            {:else}
                <HubConnect {link} />
            {/if}
            <button class="btn secondary" onclick={() => places.show('local')}>Use this browser on its own</button>
        </main>
    </div>
{/if}

{#snippet browserPane()}{#if session}<HubBrowser view={browser} {session} onShared={() => { if (layout.fullscreen) layout.chatOver = true; else if (layout.narrow) layout.show('chat') }} />{/if}{/snippet}
{#snippet callChip()}<CallChip bar view={call.holder} />{/snippet}
{#snippet extras()}{#if session}{#key session}<ModelButton {session} source={session.model} bind:open={choosing} />{/key}{/if}<CallButton view={call} source={calls} />{/snippet}

<style>
    .welcome { margin: auto; width: min(30rem, 85%); text-align: center; }
    .welcome h1 { font-family: var(--font-display); font-size: var(--size-xl); font-weight: 400; }
    .welcome p { margin: 0.7rem auto; color: var(--text-muted); }
    .landing { height: 100%; overflow: auto; display: flex; }
    .landing main { margin: auto; width: min(26rem, 100%); padding: 1.5rem; display: flex; flex-direction: column; gap: 0.8rem; }
    .landing .brand { font-family: var(--font-display); font-size: var(--size-lg); color: var(--text-muted); }
    .landing h1 { font-family: var(--font-display); font-size: var(--size-xl); font-weight: 400; }
    .landing p { color: var(--text-muted); font-size: var(--size-md); line-height: 1.5; overflow-wrap: anywhere; }
    .landing [role='alert'] { color: var(--caution); }
</style>
