<script>
    /**
     * One session: its chat, and the workbench beside it, split where the
     * person drags it, as the page's layout has them. Full screen is the
     * app's alone, with a button that opens the chat over it.
     */
    import { onMount, untrack } from 'svelte'
    import Chat from './Chat.svelte'
    import ChatButton from './ChatButton.svelte'
    import { layout } from './layout.svelte.js'
    import SplitPane from './SplitPane.svelte'
    import Workbench from './Workbench.svelte'

    /** @type {{ session: import('./session-view.js').SessionView, onSettings: () => void, asks?: import('svelte').Snippet, call?: import('svelte').Snippet, extras?: import('svelte').Snippet, browser?: import('./session-view.js').BrowserPane }} */
    let { session, onSettings, asks, call, extras, browser } = $props()

    const narrow = $derived(layout.narrow)
    const fullscreen = $derived(layout.fullscreen)
    /** Which side the button is on, and the chat opens at. @type {'left' | 'right'} */
    let edge = $state('right')
    /** What the workbench's bar would have. @type {import('svelte').Snippet | undefined} */
    let tools = $state.raw()
    // The way out is on its chat, so full screen ends when it goes, as when
    // the session is deleted from another device.
    onMount(() => {
        layout.panes += 1
        return () => {
            layout.panes -= 1
            layout.fullscreen = false
            layout.part()
        }
    })
    // a new session is its chat alone, until there's an app to show
    $effect.pre(() => {
        if (session.loaded === false) return
        const { name, files } = session
        const hasApp = files.includes('app/index.html') || files.includes('app/main.js')
        // a Hub's agent may be halfway through writing it
        const settled = !(session.replica && session.busy)
        untrack(() => layout.meet(name, hasApp, settled))
    })
</script>

{#snippet head()}
    <button class="act" onclick={() => (layout.fullscreen = false)} aria-label="Exit full screen" title="Exit full screen (Esc)">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"></path></svg>
        {#if !call}Exit full screen{/if}
    </button>
    <span class="gap"></span>
    {@render call?.()}
    {@render tools?.()}
    <button class="act" onclick={() => (layout.chatOver = false)} aria-label="Hide the chat" title="Hide the chat (Esc)">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"></path></svg>
    </button>
{/snippet}

{#key session.name}
    <SplitPane
        single={!narrow && !layout.showApp && !fullscreen}
        appOnly={fullscreen}
        over={layout.chatOver}
        {edge}
        {head}
        mobileView={fullscreen ? 'app' : layout.mobileView}
        laidOut={layout.previewUses > 0}
    >
        <Chat {session} {onSettings} {asks} {extras} />
        {#snippet side()}
            <Workbench
                {session}
                {fullscreen}
                onFullscreen={() => (layout.fullscreen = true)}
                onChat={narrow ? () => layout.show('chat') : undefined}
                {call}
                {browser}
                bind:tools
            />
        {/snippet}
    </SplitPane>
    {#if fullscreen}<ChatButton {session} bind:edge call={layout.chatOver ? undefined : call} />{/if}
{/key}

<style>
    .gap {
        flex: 1;
    }
    .act {
        display: flex;
        align-items: center;
        gap: 0.4rem;
        flex-shrink: 0;
        min-height: 1.8rem;
        background: none;
        border: none;
        color: var(--text-muted);
        cursor: pointer;
        font: inherit;
        padding: 0.2rem;
    }
    .act:hover {
        color: var(--text);
    }
</style>
