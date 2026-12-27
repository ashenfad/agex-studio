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
     * `home`: no session is open, so on a narrow screen the list is all
     * there is.
     *
     * @type {{
     *   title: string,
     *   mark?: { glyph: string, title: string, act?: () => void } | null,
     *   onSettings: () => void,
     *   settingsTitle: string,
     *   drawer?: boolean,
     *   home?: boolean,
     *   list: import('svelte').Snippet<[onPicked: () => void]>,
     *   actions?: import('svelte').Snippet,
     *   children: import('svelte').Snippet,
     * }} */
    let { title, mark = null, onSettings, settingsTitle, drawer = $bindable(false), home = false, list, actions, children } = $props()

    /** A narrow screen: the session list a drawer, one pane at a time. */
    const narrowQuery = matchMedia('(max-width: 768px)')
    layout.narrow = narrowQuery.matches
    const narrow = $derived(layout.narrow)
    const showApp = $derived(layout.showApp)
    const fullscreen = $derived(layout.fullscreen)
    /** The session list beside the chat, on a wide screen (kept). */
    let railOpen = $state(readLocal('agex-rail') !== '0')
    const listOpen = $derived(narrow ? drawer : railOpen)
    const listAlone = $derived(narrow && home)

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
        } else if (e.key === 'Escape' && fullscreen && !e.defaultPrevented && document.querySelector('dialog[open]') === null) {
            layout.escape()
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

<div class="shell" class:fullscreen class:app-alone={layout.appAlone} class:list-alone={listAlone}>
    <header>
        <button
            class="icon sessions"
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
        <a class="icon help" href="/docs/" target="_blank" rel="noreferrer" aria-label="Help: the docs" title="Help: how the studio works (opens the docs)">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"></path><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
        </a>
        {@render actions?.()}
        <button class="icon" onclick={onSettings} aria-label="Settings" title={settingsTitle}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
        </button>
        <!-- at the edge its pane opens from, as the sessions' is at theirs -->
        <button
            class="icon app"
            class:on={!narrow && showApp}
            disabled={layout.panes === 0}
            onclick={toggleApp}
            aria-label={!narrow && showApp ? 'Hide the app, files and schedules' : 'Show the app, files and schedules'}
            title={!narrow && showApp ? 'Hide the app, files and schedules' : 'Show the app, files and schedules'}
        >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"></rect><line x1="14" y1="4" x2="14" y2="20"></line></svg>
        </button>
    </header>
    <div class="body">
        {#if narrow && drawer && !listAlone}
            <button class="scrim" onclick={() => (drawer = false)} aria-label="Close the sessions"></button>
        {/if}
        <aside class:rail={!narrow && railOpen} class:drawer={narrow && drawer && !listAlone}>
            {@render list(() => (drawer = false))}
        </aside>
        <main>
            {@render children()}
        </main>
    </div>
</div>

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
        padding: 0.4rem 0.75rem;
        border-bottom: 1px solid var(--border);
        background: var(--surface);
    }
    .brand {
        color: var(--text-muted);
        font-family: var(--font-display);
        font-size: var(--size-lg);
        white-space: nowrap;
    }
    /* a phone's header has the session's name in place of the studio's,
       and Settings have the help */
    @media (max-width: 768px) {
        .shell:not(.list-alone) .brand,
        .icon.help {
            display: none;
        }
    }
    .title {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: var(--size-md);
        font-weight: 550;
    }
    /* the session is in the studio; a phone's header has no studio */
    @media (min-width: 769px) {
        .title:not(:empty)::before {
            content: '/';
            margin-right: 0.6rem;
            font-weight: 400;
            color: var(--text-muted);
            opacity: 0.6;
        }
    }
    .icon {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 2rem;
        height: 2rem;
        background: none;
        border: none;
        border-radius: var(--round-sm);
        color: var(--text-muted);
        font-size: var(--size-base);
        cursor: pointer;
    }
    .icon:disabled {
        opacity: 0.4;
        cursor: default;
    }
    .icon:hover:not(:disabled) {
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
    /* a phone with no session open: the list is the page */
    .shell.list-alone aside {
        display: block;
        width: 100%;
        border-right: none;
        background: none;
    }
    .shell.list-alone main,
    .shell.list-alone .title,
    .shell.list-alone .icon.sessions,
    .shell.list-alone .icon.app {
        display: none;
    }
    .shell.list-alone .brand {
        flex: 1;
    }
    aside.drawer {
        display: block;
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        z-index: 25;
        width: min(18rem, 85vw);
        box-shadow: var(--lift-high);
    }
    .scrim {
        position: absolute;
        inset: 0;
        z-index: 24;
        border: none;
        padding: 0;
        background: var(--scrim);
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
        font-size: var(--size-md);
    }
</style>
