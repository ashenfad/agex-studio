<script>
    /**
     * The studio's frame, whichever sessions it shows: the header, the
     * session list (folded away with ☰ or ⌘B; a drawer on a narrow
     * screen), and the session beside it. The app's pane on its own (full
     * screen, or a phone's app pane) steps the header aside.
     */
    import { onMount } from 'svelte'
    import { layout } from './layout.svelte.js'
    import { readLocal, writeLocal } from './local.js'

    /**
     * `mark` shows only when something needs the person: a click runs its
     * `act`, or shows the sessions. `actions` go before the settings.
     *
     * @type {{
     *   title: string,
     *   mark?: { glyph: string, title: string, act?: () => void } | null,
     *   calling?: boolean,
     *   onSettings: () => void,
     *   settingsTitle: string,
     *   drawer?: boolean,
     *   list: import('svelte').Snippet<[onPicked: () => void]>,
     *   actions?: import('svelte').Snippet,
     *   children: import('svelte').Snippet,
     * }} */
    let { title, mark = null, calling = false, onSettings, settingsTitle, drawer = $bindable(false), list, actions, children } = $props()

    /** A narrow screen: the session list a drawer, one pane at a time. */
    const narrowQuery = matchMedia('(max-width: 768px)')
    layout.narrow = narrowQuery.matches
    const narrow = $derived(layout.narrow)
    const showApp = $derived(layout.showApp)
    const fullscreen = $derived(layout.fullscreen)
    /** The session list beside the chat, on a wide screen (kept). */
    let railOpen = $state(readLocal('agex-rail') !== '0')
    const listOpen = $derived(narrow ? drawer : railOpen)

    /** @param {boolean} open */
    function showSessions(open) {
        if (narrow) drawer = open
        else {
            railOpen = open
            writeLocal('agex-rail', open ? '1' : '0')
        }
    }

    /** Beside the chat on a wide screen; on a narrow one, whose header
     *  shows only with the chat, the app's pane in its place. */
    function toggleApp() {
        if (narrow) layout.show('split')
        else layout.setShowApp(!layout.showApp)
    }

    /** @param {KeyboardEvent} e */
    function onKey(e) {
        if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
            e.preventDefault()
            showSessions(!listOpen)
        } else if (e.key === 'Escape' && fullscreen) {
            layout.fullscreen = false
        }
    }

    onMount(() => {
        /** @param {MediaQueryListEvent} e */
        const resized = (e) => {
            layout.narrow = e.matches
            drawer = false
        }
        narrowQuery.addEventListener('change', resized)
        return () => narrowQuery.removeEventListener('change', resized)
    })
</script>

<div class="shell" class:fullscreen class:app-alone={layout.appAlone}>
    <header class:calling>
        <button
            class="icon"
            class:on={listOpen}
            onclick={() => showSessions(!listOpen)}
            aria-label={listOpen ? 'Hide the sessions' : 'Show the sessions'}
            title="{listOpen ? 'Hide' : 'Show'} the sessions (⌘B)"
        >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="9" y1="4" x2="9" y2="20"></line></svg>
        </button>
        <span class="brand">agex studio</span>
        <span class="title">{title}</span>
        {#if mark}
            <button class="icon sync-mark" title={mark.title} aria-label={mark.title} onclick={() => (mark.act ? mark.act() : showSessions(true))}>{mark.glyph}</button>
        {/if}
        <button
            class="icon"
            class:on={!narrow && showApp}
            onclick={toggleApp}
            aria-label={!narrow && showApp ? 'Hide the app, files and schedules' : 'Show the app, files and schedules'}
            title={!narrow && showApp ? 'Hide the app, files and schedules' : 'Show the app, files and schedules'}
        >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="14" y1="4" x2="14" y2="20"></line></svg>
        </button>
        <a class="icon" href="/docs/" target="_blank" rel="noreferrer" aria-label="Help: the docs" title="Help: how the studio works (opens the docs)">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"></path><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
        </a>
        {@render actions?.()}
        <button class="icon" onclick={onSettings} aria-label="Settings" title={settingsTitle}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
        </button>
    </header>
    <div class="body">
        {#if narrow && drawer}
            <button class="scrim" onclick={() => (drawer = false)} aria-label="Close the sessions"></button>
        {/if}
        <aside class:rail={!narrow && railOpen} class:drawer={narrow && drawer}>
            {@render list(() => (drawer = false))}
        </aside>
        <main>
            {@render children()}
        </main>
    </div>
</div>

{#if fullscreen && !narrow}
    <!-- a narrow screen's app bar has the way back to the chat -->
    <button class="pill" onclick={() => (layout.fullscreen = false)} title="Back to the chat (Esc)">agex studio · back to the chat</button>
{/if}

<svelte:window onkeydown={onKey} />

<style>
    .shell {
        display: flex;
        flex-direction: column;
        height: 100%;
    }
    header {
        display: flex;
        align-items: center;
        gap: 0.6rem;
        padding: 0.5rem 1rem;
        border-bottom: 1px solid var(--border);
    }
    .brand {
        font-family: var(--font-display);
        font-size: 1.2rem;
        white-space: nowrap;
    }
    /* a phone's header with the call's chip has no room for the studio's
       name too: the session's title keeps what's left */
    @media (max-width: 700px) {
        header.calling .brand {
            display: none;
        }
    }
    .title {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--text-muted);
    }
    .icon {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 2rem;
        height: 2rem;
        background: none;
        border: none;
        border-radius: 6px;
        color: var(--text-muted);
        font-size: 1.05rem;
        cursor: pointer;
    }
    .icon:hover {
        color: var(--text);
        background: var(--surface-hover);
    }
    .icon.on {
        color: var(--text);
    }
    .sync-mark {
        color: var(--warning);
    }
    .body {
        flex: 1;
        min-height: 0;
        display: flex;
        position: relative;
    }
    aside {
        display: none;
        width: 16rem;
        flex-shrink: 0;
        border-right: 1px solid var(--border);
        background: var(--surface);
        min-height: 0;
    }
    aside.rail {
        display: block;
    }
    aside.drawer {
        display: block;
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        z-index: 25;
        width: min(18rem, 85vw);
        box-shadow: 4px 0 20px rgb(0 0 0 / 40%);
    }
    .scrim {
        position: absolute;
        inset: 0;
        z-index: 24;
        border: none;
        padding: 0;
        background: rgb(0 0 0 / 45%);
        cursor: pointer;
    }
    main {
        flex: 1;
        min-width: 0;
        min-height: 0;
        display: flex;
        flex-direction: column;
    }
    main > :global(.split) {
        flex: 1;
    }
    /* the app's pane on its own: the studio's chrome steps aside */
    .shell.app-alone header,
    .shell.fullscreen aside,
    .shell.fullscreen main > :global(.note) {
        display: none;
    }
    main > :global(.note) {
        padding: 0.4rem 1rem;
        border-bottom: 1px solid var(--border);
        font-size: 0.85rem;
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
