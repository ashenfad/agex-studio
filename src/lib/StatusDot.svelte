<script>
    import { STATUS_TITLES } from './status.js'

    /** @type {{ status: import('./status.js').Status | null, of?: string }} */
    let { status, of = '' } = $props()
    const says = $derived(status && (of ? of + ': ' : '') + STATUS_TITLES[status])
</script>

{#if status}<span class="dot {status}" role="img" aria-label={says} title={says}></span>{/if}

<style>
    /* a session's status, before its title: the accent pulsing while it
       works, amber when a turn went wrong while the person was away,
       green when one finished then */
    .dot {
        display: inline-block;
        width: 7px;
        height: 7px;
        border-radius: 50%;
        margin-right: 0.4rem;
        vertical-align: 0.1em;
    }
    .dot.working {
        background: var(--accent);
        animation: pulse 1.2s ease-in-out infinite;
    }
    .dot.attention {
        background: var(--caution);
    }
    .dot.unseen {
        background: var(--success);
    }
    @media (prefers-reduced-motion: reduce) {
        .dot.working {
            animation: none;
        }
    }
</style>
