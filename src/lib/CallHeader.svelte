<script>
    /** The call's place in the header: its chip while one runs elsewhere
     *  or minimized, or the button that starts one. */
    import CallChip from './CallChip.svelte'
    import { personaCall } from './persona-call.svelte.js'
    import PhoneIcon from './PhoneIcon.svelte'
    import { settingsStore } from './settings.js'

    /** `why`: what keeps a call from starting, if anything.
     *  @type {{ view: import('./call-view.svelte.js').CallView, why?: string }} */
    let { view, why = '' } = $props()
    const shown = $derived(view.page.shown())
</script>

{#if view.inHeader}
    <CallChip {view} />
{:else if !personaCall.active && $settingsStore.personaCalls}
    <button
        onclick={() => view.start(shown)}
        disabled={shown === null || why !== ''}
        aria-label="Start a call about this session"
        title={why || 'Talk instead of typing: a call with a live persona about this session'}
    >
        <PhoneIcon />
    </button>
{/if}

<style>
    button {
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
    button:hover:enabled {
        color: var(--text);
        background: var(--surface-hover);
    }
    button:disabled {
        opacity: 0.5;
        cursor: default;
    }
</style>
