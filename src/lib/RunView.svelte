<script>
    /**
     * One stored run, as the chat shows it: the person's message, then
     * the agent's reply in the order it came (thinking, text, and each
     * tool call with its result), read from agex-ts's record. The `ui`
     * artifacts its code wrote are shown where the reply embeds them,
     * and the rest after it.
     */
    import { CLOSING_NOTE } from 'agex-ts'
    import { notesIn, notesOf, turnOpening } from './notes.js'
    import AgentItems from './AgentItems.svelte'
    import Artifact from './Artifact.svelte'
    import { artifactsOf, unembedded } from './artifacts.js'
    import TurnOpening from './TurnOpening.svelte'

    // A Hub replica has no local ChatSession. Render only what the record
    // and its own copy contain, never resolve a matching filename or media
    // ID locally. `view` is the session shown, wherever it runs.
    /** @type {{ session: import('./session.svelte.js').ChatSession | null, view: import('./session-view.js').SessionView, run: import('agex-ts').Run, folds?: readonly import('@agex-ts/world').Fold[], onUndo?: () => void, onEdit?: () => void, at?: string | null }} */
    let { session, view, run, folds = [], onUndo, onEdit, at = null } = $props()

    /** The folds whose last message is this one: the band goes after it. */
    /** @param {string} id */
    const foldsAfter = (id) => folds.filter((f) => f.through === id)

    /** Each call's result, by call id: they come in the tool message
     *  after the reply that made the call. */
    const results = $derived.by(() => {
        /** @type {Map<string, import('agex-ts').ToolResult>} */
        const out = new Map()
        for (const message of run.messages) {
            for (const part of message.parts) {
                if (part.kind === 'tool_result') out.set(part.callId, part)
            }
        }
        return out
    })

    /** @param {import('agex-ts').Message} message */
    const textOf = (message) =>
        message.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('')

    const opening = $derived(turnOpening(run.messages))
    const rest = $derived(run.messages.slice(opening.count))

    /** The reply, as the transcript lays it out: each call with its
     *  result, and a fold's band after the message it ends at. */
    const items = $derived.by(() => {
        /** @type {import('./activity.js').Item[]} */
        const out = []
        for (const message of rest) {
            if (message.role === 'assistant') {
                for (const part of message.parts) {
                    if (part.kind === 'thinking') out.push({ kind: 'thinking', text: part.text })
                    else if (part.kind === 'text' && part.text.startsWith(CLOSING_NOTE)) out.push({ kind: 'closing', text: part.text })
                    else if (part.kind === 'text') out.push({ kind: 'text', text: part.text })
                    else if (part.kind === 'tool_call') {
                        const result = results.get(part.callId)
                        // what the person (or the mechanism) sent mid-turn rode this result
                        const { bare, notes } = result === undefined ? { bare: null, notes: [] } : notesIn(result.content)
                        out.push({
                            kind: 'tool',
                            name: part.name,
                            args: { ...part.args },
                            // a call the run ended before answering has no result
                            result: bare,
                            isError: result?.isError ?? false,
                            images: session ? result?.images ?? [] : (result?.images ?? []).map(({ mediaType, data }) => ({ mediaType, data })),
                        })
                        for (const n of notes) out.push({ kind: 'note', from: n.kind, label: n.label, text: n.text })
                    }
                }
            } else if (message.role === 'user') {
                // what reached the agent mid-turn, in a message of its own after a round's results
                const notes = notesOf(textOf(message))
                if (notes === null) out.push({ kind: 'note', from: 'mechanism', label: '', text: textOf(message) })
                else for (const n of notes) out.push({ kind: 'note', from: n.kind, label: n.label, text: n.text })
            }
            for (const fold of foldsAfter(message.id)) out.push({ kind: 'folded', summary: fold.summary })
        }
        return out
    })

    /** The artifacts the reply doesn't embed, shown after it. */
    const trailing = $derived(
        unembedded(
            artifactsOf(results.values()),
            rest.filter((m) => m.role === 'assistant').map(textOf),
        ),
    )
</script>

{#if opening.text !== null}
    <TurnOpening {session} {view} text={opening.text} {onUndo} {onEdit} />
{/if}
<div class="agent">
    <AgentItems {session} {view} {at} {items} />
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
