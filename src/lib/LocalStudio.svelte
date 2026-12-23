<script>
    /**
     * This browser's own sessions, in the shell a Hub's share, with what
     * only runs here: publishing, GitHub sync and calls on this browser's
     * keys. It starts the clocks and the sync, and keeps them and its turns
     * going while the Hub's sessions are the ones `shown`.
     */
    import { onMount, untrack } from 'svelte'
    import { errorText } from './errors.js'
    import { layout } from './layout.svelte.js'
    import { loadModels } from './openrouter-models.js'
    import { loadPlanModels } from './chatgpt-plan.js'
    import { getSettings } from './settings.js'
    import { appDbs } from './app-db-clients.js'
    import AppPreview from './AppPreview.svelte'
    import { installDevHook } from './dev-hook.js'
    import SessionList from './SessionList.svelte'
    import { needsAsk } from './app-needs-ask.svelte.js'
    import { onNotificationClick } from './notify.js'
    import SessionPane from './SessionPane.svelte'
    import Shell from './Shell.svelte'
    import { overall } from './status.js'
    import { distribution } from './distribution.svelte.js'
    import { studio } from './studio.svelte.js'
    import { sync } from './sync.svelte.js'
    import CallButton from './CallButton.svelte'
    import CallChip from './CallChip.svelte'
    import ModelButton from './ModelButton.svelte'
    import { CallView } from './call-view.svelte.js'
    import { LocalCalls } from './local-calls.svelte.js'
    import { LocalModel } from './local-model.svelte.js'
    import PersonaPane from './PersonaPane.svelte'
    import { places } from './places.svelte.js'

    /** @type {{ shown: boolean }} */
    let { shown } = $props()
    // before anything below reads it
    $effect.pre(() => { studio.away = !shown })

    /** @type {string | null} */
    let failed = $state(null)
    /** The session list over the chat, on a narrow screen. */
    let drawerOpen = $state(false)

    function openSettings() {
        drawerOpen = false
        places.settings = 'model'
    }

    // an app asking for what it needs waits on the person: on a narrow
    // screen, its pane comes forward so the question can be seen
    $effect(() => {
        const name = studio.current?.name
        if (shown && name !== undefined && needsAsk.asking[name] !== undefined) layout.mobileView = 'app'
    })

    $effect(() => { places.status.local = overall(studio.openSessions()) })
    // what ended in its session while the Hub's showed is seen now
    $effect(() => { if (shown) untrack(() => studio.backOnScreen()) })

    // a notification clicked opens the session it came from: a turn's in
    // the chat, whatever the view; an app's at its app, left as it is
    // when that's the session shown (the person may be watching the app)
    onNotificationClick((name, kind) => {
        if (!shown) places.show('local')
        const here = studio.current?.name === name
        drawerOpen = false
        if (kind === 'turn') {
            playing = false
            layout.fullscreen = false
            layout.mobileView = 'chat'
        } else if (!here) {
            layout.mobileView = 'app'
        }
        if (here) return
        void studio.switchTo(name).catch((e) => console.error("couldn't open the notification's session:", e))
    })

    if (import.meta.env.DEV) installDevHook(studio, sync)

    /** A published session's link (`/run/?gist=…`), and `&play=1`
     *  for its app alone. */
    const params = new URLSearchParams(location.search)
    const gistParam = params.get('gist')
    /** The app alone, as a published link's `play=1` asks. */
    let playing = $state(params.get('play') === '1')
    /** While a published link's session is being fetched: until then the
     *  app alone shows nothing, not the session last looked at. */
    let fetchingGist = $state(gistParam !== null)
    /** What went wrong opening a published link. @type {string | null} */
    let opening = $state(null)

    onMount(() => {
        // what the studio reads off the OpenRouter model (whether it takes
        // images, its window) is at hand before a turn needs it; on
        // another service nothing is asked of OpenRouter
        if (getSettings().accessMode === 'openrouter') loadModels().catch(() => {})
        // and the ChatGPT plan's model list, from the local helper
        if (getSettings().accessMode === 'chatgpt') loadPlanModels(getSettings().helperUrl).catch(() => {})
        void (async () => {
            try {
                // with a published link, no blank session first: it is the first
                await studio.init({ empty: gistParam !== null })
            } catch (e) {
                failed = errorText(e)
                return
            }
            if (gistParam !== null) {
                try {
                    await distribution.openGist(gistParam)
                } catch (e) {
                    opening = errorText(e)
                    playing = false
                    if (studio.current === null) await studio.create()
                }
                fetchingGist = false
                // the session is here now: the plain address from here on
                history.replaceState({}, '', '/')
            }
            // every session against the repo, on arrival and on coming back
            void sync.sweep({ force: true })
            void distribution.checkUpdates()
            // the databases no session names any more (the sync sweeps
            // those that synced)
            void appDbs.sweepUnnamed().catch((e) => console.warn('sweeping databases no session names failed:', e))
        })()
        const back = () => {
            if (document.visibilityState === 'visible') void sync.sweep()
        }
        window.addEventListener('focus', back)
        document.addEventListener('visibilitychange', back)
        // what ended in the session shown while the page was away is seen now
        const looking = () => studio.backOnScreen()
        window.addEventListener('focus', looking)
        document.addEventListener('visibilitychange', looking)
        // a turn or a delegate runs in this page: leaving stops it
        /** @param {BeforeUnloadEvent} e */
        const leaving = (e) => {
            if (!studio.working()) return
            e.preventDefault()
            e.returnValue = ''
        }
        window.addEventListener('beforeunload', leaving)
        return () => {
            window.removeEventListener('focus', back)
            document.removeEventListener('visibilitychange', back)
            window.removeEventListener('focus', looking)
            document.removeEventListener('visibilitychange', looking)
            window.removeEventListener('beforeunload', leaving)
        }
    })

    /** Sync's state for the header: busy, needing the person, or quiet. */
    const syncMark = $derived.by(() => {
        if (!sync.connected) return null
        const states = Object.values(sync.status).map((s) => s.state)
        if (sync.problem !== null || states.some((s) => s === 'diverged' || s === 'remote-gone' || s === 'error')) {
            return { glyph: '⚠', title: sync.problem ?? 'A session needs attention: see the session list' }
        }
        if (states.some((s) => s === 'syncing')) return { glyph: '↻', title: 'Syncing' }
        return null
    })

    const call = new CallView({
        shown: () => (studio.away ? null : studio.current?.name ?? null),
        titleOf: (name) => studio.sessions.find((s) => s.name === name)?.title || 'New session',
        has: (name) => studio.opened(name) !== undefined,
        leaving: (name) => studio.beingDeleted(name),
        open: (name) => {
            places.show('local')
            void studio.switchTo(name).catch((e) => console.warn("couldn't go back to the call's session:", e))
        },
    }, () => ({ open: () => calls.open() }))
    call.follow()
    const calls = new LocalCalls()
    calls.follow()
    // Settings may have paired the helper that has their keys
    let wasOpen = false
    $effect(() => {
        const open = places.settings !== null
        if (wasOpen && !open) untrack(() => void calls.look())
        wasOpen = open
    })
    const model = new LocalModel()
    model.follow()
</script>

{#if !shown}
    <!-- the Hub's sessions are -->
{:else if playing && fetchingGist}
    <div class="play"><p class="note">Opening the published app…</p></div>
{:else if playing && studio.current}
    <div class="play">
        <div class="app-pane"><AppPreview session={studio.current} /></div>
        <button class="pill" onclick={() => (playing = false)} title={studio.current.runs.length ? 'The conversation and files behind this app' : 'Open this app in agex studio'}>agex studio{studio.current.runs.length ? ' · how it was made' : ''}</button>
    </div>
{:else}
<Shell title={studio.current?.title ?? ''} mark={syncMark} calling={call.inHeader} onSettings={openSettings} settingsTitle="Settings: the model, sync, publishing, calls and browser access" bind:drawer={drawerOpen}>
    {#snippet list(onPicked)}<SessionList {onPicked} {call} />{/snippet}
    {#snippet actions()}{#if call.inHeader}<CallChip view={call.holder} />{/if}{/snippet}
    {#if call.expanded}<PersonaPane view={call} />{/if}
    {#if failed}
        <p class="note">The store couldn't open: {failed}</p>
    {:else if studio.current === null}
        <p class="note">{gistParam ? 'Opening the published session…' : 'Opening…'}</p>
    {:else}
        {#if opening}
            <p class="note warn">The published session couldn't be opened: {opening}</p>
        {/if}
        <SessionPane session={studio.current} onSettings={openSettings} call={call.inBar ? callChip : undefined} {extras} />
    {/if}
</Shell>
{/if}

{#snippet callChip()}<CallChip bar view={call.holder} />{/snippet}
{#snippet extras()}<ModelButton source={model} /><CallButton view={call} source={calls} />{/snippet}

<style>
    .note {
        padding: 1rem;
        color: var(--text-muted);
    }
    .warn {
        color: var(--error);
    }
    .play {
        position: fixed;
        inset: 0;
        display: flex;
        flex-direction: column;
    }
    .app-pane {
        flex: 1;
        min-height: 0;
    }
    .pill {
        position: fixed;
        right: 0.8rem;
        bottom: 0.8rem;
        background: var(--surface);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0.3rem 0.8rem;
        font-size: 0.8rem;
        cursor: pointer;
        z-index: 40;
    }
</style>
