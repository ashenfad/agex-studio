<script>
    /**
     * One stored run, as the chat shows it: the person's message, then
     * the agent's reply in the order it came (thinking, text, and each
     * tool call with its result), read from agex-ts's record. The `ui`
     * artifacts its code wrote are shown where the reply embeds them,
     * and the rest after it.
     */
    import { turnOpening } from './notes.js'
    import AgentItems from './AgentItems.svelte'
    import Artifact from './Artifact.svelte'
    import { artifactsOf, unembedded } from './artifacts.js'
    import NewLine from './NewLine.svelte'
    import { resultsOf, storedItems, textOf } from './turn-items.js'
    import TurnOpening from './TurnOpening.svelte'

    // A Hub replica has no local ChatSession. Render only what the record
    // and its own copy contain, never resolve a matching filename or media
    // ID locally. `view` is the session shown, wherever it runs. `fresh` is
    // set where what's new starts in this turn: after that many steps, or
    // null before all of it.
    /** @type {{ session: import('./session.svelte.js').ChatSession | null, view: import('./session-view.js').SessionView, run: import('agex-ts').Run, folds?: readonly import('@agex-ts/world').Fold[], onUndo?: () => void, onEdit?: () => void, at?: string | null, fresh?: number | null }} */
    let { session, view, run, folds = [], onUndo, onEdit, at = null, fresh } = $props()

    const opening = $derived(turnOpening(run.messages))
    const items = $derived(storedItems(run, { folds, replica: session === null }))

    /** The artifacts the reply doesn't embed, shown after it. */
    const trailing = $derived(
        unembedded(
            artifactsOf(resultsOf(run).values()),
            run.messages.slice(opening.count).filter((m) => m.role === 'assistant').map(textOf),
        ),
    )
</script>

{#if fresh === null}<NewLine />{/if}
{#if opening.text !== null}
    <TurnOpening {session} {view} text={opening.text} {onUndo} {onEdit} />
{/if}
<div class="agent" data-run={run.runId}>
    <AgentItems {session} {view} {at} {items} {fresh} />
    {#each trailing as artifact (artifact.path)}
        <Artifact session={view} {at} path={artifact.path} name={artifact.name} />
    {/each}
    {#if run.status !== 'completed'}
        <div class="status">{run.status}</div>
    {/if}
</div>

<style>
    .agent {
        max-width: 100%;
    }
    .status {
        color: var(--text-muted);
        font-size: var(--size-md);
        font-style: italic;
        margin: 0.3rem 0;
    }
</style>
