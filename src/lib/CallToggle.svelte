<script>
    /** Minimizes the call's band to its chip, or opens it again. */
    /** @type {{ view: import('./call-view.svelte.js').CallView }} */
    let { view } = $props()

    /** @type {HTMLButtonElement | undefined} */
    let button = $state()
    $effect(() => {
        if (!button || !view.refocus) return
        view.refocus = false
        button.focus({ preventScroll: true })
    })
    const label = $derived(view.expanded ? 'Minimize call' : 'Expand call')
</script>

<button
    type="button"
    class:compact={!view.expanded}
    bind:this={button}
    onclick={() => view.toggle(document.activeElement === button)}
    aria-label={label}
    aria-expanded={view.expanded}
    title={label}
>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d={view.expanded ? 'm6 9 6 6 6-6' : 'm6 15 6-6 6 6'} />
    </svg>
</button>

<style>
    button {
        display: inline-flex;
        flex: none;
        align-items: center;
        justify-content: center;
        width: 1.75rem;
        height: 1.75rem;
        border: 1px solid var(--border);
        border-radius: var(--round-sm);
        background: transparent;
        color: var(--text);
        cursor: pointer;
    }
    button.compact {
        width: 1.45rem;
        height: 1.45rem;
        border-radius: 999px;
    }
    button:hover {
        background: var(--surface-hover);
    }
</style>
