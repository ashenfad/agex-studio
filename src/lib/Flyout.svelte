<script>
    import Dialog from './Dialog.svelte'

    /**
     * A button and the panel it opens: over it, in the composer's row, or
     * `below` it, as wide as it is. Escape, a click elsewhere, or the focus leaving closes it.
     *
     * @type {{
     *   label: string,
     *   wide?: boolean,
     *   sheet?: boolean,
     *   below?: boolean,
     *   open?: boolean,
     *   button: import('svelte').Snippet<[{ 'aria-haspopup': 'dialog', 'aria-expanded': boolean, onclick: () => void }]>,
     *   children: import('svelte').Snippet,
     * }} */
    let { label, wide = false, sheet = false, below = false, open = $bindable(false), button, children } = $props()
    /** @type {HTMLElement | undefined} */
    let root = $state()

    /** @param {KeyboardEvent} e */
    function onKey(e) {
        if (!open || sheet || e.key !== 'Escape') return
        e.stopPropagation()
        open = false
        root?.querySelector('button')?.focus()
    }

    /** @param {Event} e */
    function elsewhere(e) {
        if (open && !sheet && e.target instanceof Node && !root?.contains(e.target)) open = false
    }
</script>

<svelte:window onpointerdown={elsewhere} onfocusin={elsewhere} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="flyout" class:under={below} bind:this={root} onkeydown={onKey}>
    {@render button({ 'aria-haspopup': 'dialog', 'aria-expanded': open, onclick: () => (open = !open) })}
    {#if open && sheet}
        <Dialog {label} sheet onClose={() => (open = false)}>{@render children()}</Dialog>
    {:else if open}
        <div class="panel" class:wide class:below role="dialog" aria-label={label}>{@render children()}</div>
    {/if}
</div>

<style>
    .flyout {
        display: flex;
        min-width: 0;
    }
    /* placed by the composer's row, so it keeps within a narrow chat */
    .panel {
        position: absolute;
        right: 0;
        bottom: calc(100% + 0.4rem);
        z-index: 15;
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        width: 17rem;
        max-width: 100%;
        max-height: min(26rem, 60vh);
        overflow-y: auto;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: var(--round-md);
        padding: 0.6rem;
        box-shadow: var(--lift);
        font-size: var(--size-md);
    }
    .panel.wide {
        width: 28rem;
        max-height: min(34rem, 72dvh);
    }
    .under {
        position: relative;
        flex-direction: column;
    }
    .panel.below {
        top: calc(100% + 0.3rem);
        bottom: auto;
        left: 0;
        width: auto;
    }
</style>
