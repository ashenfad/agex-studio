<script>
    /** In the session list, the call's session: live, or on hold. */
    import { personaCall } from './persona-call.svelte.js'
    import PhoneIcon from './PhoneIcon.svelte'

    /** @type {{ name: string, view: import('./call-view.svelte.js').CallView }} */
    let { name, view } = $props()
    const on = $derived(`On a call with ${personaCall.name}`)
</script>

{#if view.ours && personaCall.active && personaCall.session === name}
    <span
        class:held={personaCall.held}
        role="img"
        aria-label={personaCall.held ? 'Call on hold' : on}
        title={personaCall.held ? 'Call on hold: open the session to go on' : on}
    ><PhoneIcon size={12} /></span>
{/if}

<style>
    span {
        display: inline-flex;
        align-items: center;
        color: var(--accent);
        padding: 0 0.2rem;
    }
    .held {
        color: var(--text-muted);
    }
</style>
