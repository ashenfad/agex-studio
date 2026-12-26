<script>
    /**
     * What sits beside the chat: the app the session builds, its
     * files and its schedules, and a Hub's own browser. The bar carries what the tab
     * shown can do: rebuilding the app, its agent meter, full screen; or
     * adding files. The app stays loaded while the files are shown. A
     * compact call leads the bar's actions when the app pane is on its
     * own. On
     * a narrow screen, where the studio's header steps aside for it, the
     * bar starts with the way back to the chat; on a phone, adding files
     * is two icons.
     */
    import { untrack } from 'svelte'
    import AgentMeter from './AgentMeter.svelte'
    import AppPreview from './AppPreview.svelte'
    import { appAgent } from './app-tasks.svelte.js'
    import { isDriveImportAvailable } from './drive-import.js'
    import FilesPanel from './FilesPanel.svelte'
    import { layout } from './layout.svelte.js'
    import SchedulesPanel from './SchedulesPanel.svelte'
    import { ChatSession } from './session.svelte.js'

    /** @type {{ session: import('./session-view.js').SessionView, fullscreen?: boolean, onFullscreen?: (on: boolean) => void, onChat?: () => void, call?: import('svelte').Snippet, browser?: import('./session-view.js').BrowserPane }} */
    let { session, fullscreen = false, onFullscreen, onChat, call, browser } = $props()

    /** @type {'app' | 'files' | 'schedules' | 'browser'} */
    let chosen = $state('app')
    /** Full screen is for what draws: the app, or the browser. */
    const tab = $derived(shownOf(chosen))
    /** @param {typeof chosen} want @returns {typeof chosen} */
    function shownOf(want) {
        if (want === 'browser') return browser ? want : 'app'
        return fullscreen ? 'app' : want
    }
    /** The session when this page runs it: only then are its app's calls metered here. */
    const local = $derived(session instanceof ChatSession ? session : null)
    let loading = $state(false)
    let empty = $state(false)
    /** Whether the app's preview has a question waiting on the person. */
    let asking = $state(false)
    /** @type {AppPreview | undefined} */
    let preview = $state()
    /** @type {FilesPanel | undefined} */
    let files = $state()
    const drive = isDriveImportAvailable()

    // an app asking to use the model, or the agent asking to restore
    // the app's data, waits on the person, and the question shows with
    // the app: its tab comes forward
    $effect(() => {
        if (asking) chosen = 'app'
    })
    // so does the browser's, when it's asked for
    let asked = untrack(() => browser?.asked ?? 0)
    $effect(() => {
        if (browser && browser.asked !== asked) {
            asked = browser.asked
            chosen = 'browser'
        }
    })

    /** The files listed, folders aside. */
    const fileCount = $derived(session.files.filter((f) => !session.files.some((o) => o.startsWith(`${f}/`))).length)

    /** The app's agent meter, once its app has called its agent. */
    const meter = $derived(local && appAgent.meterOf(local.name))
    /** Whether the limiter holds the app's calls: paused, or stopped. */
    const held = $derived(local !== null && (appAgent.paused[local.name] !== undefined || appAgent.stopped[local.name] === true))
    let meterOpen = $state(false)
</script>

<div class="bench">
    <div class="bar" class:calling={call !== undefined} role="tablist">
        {#if onChat}
            <!-- first, where a phone's way back sits, so a full bar can't push it off -->
            <button class="act" onclick={onChat} title="Back to the chat" aria-label="Show the chat">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
            </button>
        {/if}
        {#if !fullscreen}
            <button role="tab" class="tab" class:on={tab === 'app'} aria-selected={tab === 'app'} onclick={() => (chosen = 'app')}>App</button>
            <button role="tab" class="tab" class:on={tab === 'files'} aria-selected={tab === 'files'} onclick={() => (chosen = 'files')}>
                Files{#if fileCount}<span class="count">{fileCount}</span>{/if}
            </button>
            <button role="tab" class="tab" class:on={tab === 'schedules'} aria-selected={tab === 'schedules'} onclick={() => (chosen = 'schedules')}>Schedules</button>
            {#if browser}<button role="tab" class="tab" class:on={tab === 'browser'} aria-selected={tab === 'browser'} onclick={() => (chosen = 'browser')} title="The Hub’s own browser">Browser</button>{/if}
        {/if}
        <span class="gap"></span>
        {#if call}{@render call()}{/if}
        {#if tab === 'app'}
            {#if loading}<span class="muted">loading…</span>{/if}
            {#if meter || held}
                <button
                    class="act meter"
                    class:held
                    onclick={() => (meterOpen = true)}
                    title={held ? "The app's agent calls are paused" : "The app's agent calls, on your model"}
                    aria-label="App agent meter: {meter?.calls ?? 0} calls{held ? ', paused' : ''}"
                >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="8" width="16" height="12" rx="2"></rect><path d="M12 8V4M9 13h.01M15 13h.01M9 17h6"></path></svg>
                    <span class="calls">{held ? 'paused' : (meter?.calls ?? 0)}</span>
                </button>
            {/if}
            <button class="act" onclick={() => preview?.rebuild()} disabled={empty} title="Rebuild the app from its files" aria-label="Rebuild the app">↻</button>
        {/if}
        {#if tab === 'app' || tab === 'browser'}
            <button
                class="act full"
                onclick={() => onFullscreen?.(!fullscreen)}
                title={fullscreen ? 'Back to the studio (Esc)' : tab === 'browser' ? 'The browser alone, full screen' : 'The app alone, full screen'}
                aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
            >
                {#if fullscreen}
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"></path></svg>
                {:else}
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"></path></svg>
                {/if}
            </button>
        {:else if tab === 'files' && session.can.attach}
            <button class="add" onclick={() => files?.upload()} disabled={session.busy} title={session.busy ? 'A turn is running' : 'Add files from this device to uploads/'} aria-label="Upload">
                <svg class="glyph" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
                <span class="word">Upload</span>
            </button>
            {#if drive}
                <button class="add" onclick={() => files?.fromDrive()} disabled={session.busy} title={session.busy ? 'A turn is running' : 'Add files from Google Drive to uploads/'} aria-label="From Drive">
                    <svg class="glyph" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"></path></svg>
                    <span class="word">From Drive</span>
                </button>
            {/if}
        {/if}
    </div>
    <div class="panel" class:laid-out={layout.previewUses > 0} hidden={tab !== 'app'}>
        <AppPreview bind:this={preview} bind:loading bind:empty bind:asking {session} />
    </div>
    {#if tab === 'files'}
        <FilesPanel bind:this={files} {session} />
    {:else if tab === 'schedules'}
        <SchedulesPanel {session} />
    {:else if tab === 'browser'}
        {@render browser?.view()}
    {/if}
</div>
{#if meterOpen}
    <AgentMeter name={session.name} onClose={() => (meterOpen = false)} />
{/if}

<style>
    .bench {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        background: var(--bg);
        position: relative;
    }
    .bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
        padding: 0 0.6rem;
        min-height: 2.4rem;
        border-bottom: 1px solid var(--border);
        font-size: 0.85rem;
    }
    .gap {
        flex: 1;
    }
    .tab {
        min-height: 2.3rem;
        align-self: stretch;
        display: flex;
        align-items: center;
        gap: 0.35rem;
        background: none;
        border: none;
        border-bottom: 2px solid transparent;
        color: var(--text-muted);
        cursor: pointer;
        font: inherit;
        padding: 0 0.4rem;
    }
    .tab:hover {
        color: var(--text);
    }
    .tab.on {
        color: var(--text);
        border-bottom-color: var(--accent);
    }
    .count {
        font-size: 0.7rem;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 0.4rem;
        color: var(--text-muted);
    }
    .muted {
        color: var(--text-muted);
        font-size: 0.78rem;
    }
    .act {
        display: flex;
        align-items: center;
        background: none;
        border: none;
        color: var(--text-muted);
        cursor: pointer;
        font-size: 1rem;
        padding: 0.2rem;
    }
    .act:hover:not(:disabled) {
        color: var(--text);
    }
    .act:disabled {
        opacity: 0.4;
        cursor: default;
    }
    .meter {
        gap: 0.25rem;
        font-size: 0.78rem;
    }
    .meter.held {
        color: var(--warning);
    }
    .calls {
        font-variant-numeric: tabular-nums;
    }
    .add {
        display: flex;
        align-items: center;
        background: var(--surface);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: 4px;
        padding: 0.15rem 0.6rem;
        font-size: 0.8rem;
        cursor: pointer;
    }
    .add:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .panel {
        flex: 1;
        min-height: 0;
    }
    /* out of sight behind another tab, at the size it would have */
    .panel.laid-out[hidden] {
        display: block;
        position: absolute;
        inset: 2.4rem 0 0;
        visibility: hidden;
    }
    .add .glyph {
        display: none;
    }
    @media (max-width: 768px) {
        .full {
            display: none;
        }
    }
    /* a phone: a call's chip, the agent meter and adding files all fit
       beside the tabs, the words giving way first */
    @media (max-width: 700px) {
        .bar {
            gap: 0.4rem;
            padding: 0 0.5rem;
        }
        .bar.calling {
            row-gap: 0.25rem;
            padding-block: 0.25rem;
        }
        .add {
            padding: 0.2rem 0.4rem;
        }
        .add .glyph {
            display: block;
        }
        .add .word {
            display: none;
        }
    }
</style>
