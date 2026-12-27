<script>
    /** The way back to the end of a chat scrolled up from it, over the
     *  message box: ringed, and the ring turning, while a turn adds to it. */

    /** @type {{ working: boolean, onclick: () => void }} */
    let { working, onclick } = $props()
</script>

<button class:working {onclick} title="Go to the end" aria-label={working ? 'Working. Go to the end' : 'Go to the end'}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"></path></svg>
</button>

<style>
    button {
        position: absolute;
        bottom: 0.6rem;
        left: 50%;
        z-index: 5;
        display: grid;
        place-items: center;
        width: 2.1rem;
        height: 2.1rem;
        margin-left: -1.05rem;
        padding: 0;
        border: 1px solid var(--border);
        border-radius: 50%;
        background: var(--raised);
        color: var(--text);
        box-shadow: var(--lift);
        cursor: pointer;
    }
    button:hover {
        background: var(--selected);
    }
    .working::after {
        content: '';
        position: absolute;
        inset: -1px;
        border: 2px solid transparent;
        border-top-color: var(--accent);
        border-right-color: var(--accent);
        border-radius: 50%;
        animation: spin 1.2s linear infinite;
    }
    @media (pointer: coarse) {
        button {
            width: 2.6rem;
            height: 2.6rem;
            margin-left: -1.3rem;
        }
    }
    /* still, and all the way round */
    @media (prefers-reduced-motion: reduce) {
        .working::after {
            border-color: var(--accent);
            animation: none;
        }
    }
</style>
