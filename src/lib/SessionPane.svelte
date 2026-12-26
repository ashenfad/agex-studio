<script>
    /**
     * One session: its chat, and the workbench beside it, split where the
     * person drags it, as the page's layout has them.
     */
    import { onDestroy } from 'svelte'
    import Chat from './Chat.svelte'
    import { layout } from './layout.svelte.js'
    import SplitPane from './SplitPane.svelte'
    import Workbench from './Workbench.svelte'

    /** @type {{ session: import('./session-view.js').SessionView, onSettings: () => void, asks?: import('svelte').Snippet, call?: import('svelte').Snippet, extras?: import('svelte').Snippet, browser?: import('./session-view.js').BrowserPane }} */
    let { session, onSettings, asks, call, extras, browser } = $props()

    const narrow = $derived(layout.narrow)
    const fullscreen = $derived(layout.fullscreen)
    // The way out is on its bar, so full screen ends when it goes, as when
    // the session is deleted from another device.
    onDestroy(() => (layout.fullscreen = false))
</script>

{#key session.name}
    <SplitPane
        single={!narrow && !layout.showApp && !fullscreen}
        appOnly={fullscreen}
        mobileView={fullscreen ? 'app' : layout.mobileView}
        laidOut={layout.previewUses > 0}
    >
        <Chat {session} {onSettings} {asks} {extras} />
        {#snippet side()}
            <Workbench
                {session}
                {fullscreen}
                onFullscreen={(on) => (layout.fullscreen = on)}
                onChat={narrow ? () => layout.show('chat') : undefined}
                {call}
                {browser}
            />
        {/snippet}
    </SplitPane>
{/key}
