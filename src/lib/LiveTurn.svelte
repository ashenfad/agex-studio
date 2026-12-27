<script>
    /** The turn running now, as its events stream in, opening as the
     *  stored turn will (the person's message, a delegate's task, or the
     *  answers that woke it). The artifacts a reply embeds show as it
     *  does; the rest once the turn ends. `fresh` is as `RunView`'s. */
    import AgentItems from './AgentItems.svelte'
    import NewLine from './NewLine.svelte'
    import TurnOpening from './TurnOpening.svelte'

    /** @type {{ session: import('./session.svelte.js').ChatSession | null, view: import('./session-view.js').SessionView, prompt: string, items: import('./activity.js').Item[], fresh?: number | null }} */
    let { session, view, prompt, items, fresh } = $props()
</script>

<!-- a woken turn's opening comes as it starts: until then, nothing -->
{#if fresh === null}<NewLine />{/if}
{#if prompt !== ''}<TurnOpening {session} {view} text={prompt} />{/if}
<div class="agent">
    <AgentItems {session} {view} {items} {fresh} streaming />
</div>

