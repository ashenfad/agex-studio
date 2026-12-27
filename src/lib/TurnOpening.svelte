<script>
    /**
     * How a turn opened, as the chat shows it, stored or live alike: the
     * task a delegate was given ("Task from lead: …"), the delegates'
     * answers that woke the session (a card each, opening the delegate
     * unless the retention sweep deleted it)
     * and the ends of calls that ran on in the background (a card each,
     * opening to the result), or the person's message. Only what the person said offers undo
     * (and, for an ordinary message, edit): a turn the answers started
     * goes when the turn before it is undone.
     */
    import { CALLS_LABEL } from '@agex-ts/world'
    import CallEndCard from './CallEndCard.svelte'
    import { delegateTask, deliveredAnswers } from './delegates.js'
    import { callEnd, openingNotes } from './notes.js'
    import PeerNote from './PeerNote.svelte'
    import { senderOf } from './peers.js'
    import { studio } from './studio.svelte.js'
    import UserBubble from './UserBubble.svelte'

    /** @type {{ session: import('./session.svelte.js').ChatSession | null, view: import('./session-view.js').SessionView, text: string, onUndo?: () => void, onEdit?: () => void }} */
    let { session, view, text, onUndo, onEdit } = $props()

    /** Delegates' answers the opening delivered: shown as cards. */
    const delivered = $derived(deliveredAnswers(text))
    /** What the opening delivered from the inbox, and the person's words beside it. */
    const opened = $derived(openingNotes(text))
    /** Calls that ran on in the background, ended: shown as cards. */
    const ends = $derived(
        (opened?.notes ?? [])
            .filter((n) => n.label === CALLS_LABEL)
            .map((n) => callEnd(n.text))
            .filter((end) => end !== null),
    )
    /** The rest of what it delivered: a card for another session's note, a quiet line for any other. */
    const others = $derived(
        (opened?.notes ?? []).filter((n) => !(n.label === CALLS_LABEL && callEnd(n.text) !== null) && !(delivered !== null && n.label.startsWith('delegate '))),
    )
    /** A delegate's first turn: the task it was given, not its brief. */
    const asked = $derived(delegateTask(text))
    /** Whether the person spoke here: a message, or words beside what woke the session. */
    const spoke = $derived(asked === null && (opened === null || opened.said !== ''))
    /** Who gave a delegate its task: the session's name in the list,
     *  else its own last part. */
    const from = $derived.by(() => {
        if (asked === null) return ''
        if (view.back) return view.back.title
        if (!session) return asked.parent
        return studio.sessions.find((s) => s.name === asked.parent)?.title || asked.parent.split('.').at(-1)
    })
</script>

{#if spoke || asked !== null}
<div class="user-row">
    <span class="tools">
        {#if onEdit && asked === null && opened === null}
            <button class="tool" title="Edit: undo this turn and everything after it, and put the message back to change and send again" aria-label="Edit this message" onclick={onEdit}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>
            </button>
        {/if}
        {#if onUndo && spoke}
            <button class="tool" title="Undo this turn and everything after it (Redo brings it back)" aria-label="Undo this turn" onclick={onUndo}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7v6h6"></path><path d="M21 17a9 9 0 0 0-15-6.7L3 13"></path></svg>
            </button>
        {/if}
    </span>
    {#if asked !== null}
        <div class="user"><span class="from">Task from {from}:</span> {asked.task}</div>
    {:else if opened === null}
        <UserBubble session={view} {text} />
    {:else if opened.said !== ''}
        <UserBubble session={view} text={opened.said} />
    {/if}
</div>
{/if}
{#if delivered !== null}
    {#each delivered.answers as answer (answer.name)}
        {#if session || view.openDelegate}
            {@const swept = view.jobs.some((j) => j.name === answer.name && j.status === 'expired')}
            <button class="answer" disabled={swept} title={swept ? `${answer.name} was deleted after sitting idle, so there's nothing to open` : `Open ${answer.name}`} onclick={() => (view.openDelegate ? view.openDelegate(answer.name) : studio.switchTo(answer.name))}>
                ⑂ <b>{answer.name.split('.').at(-1)}</b> answered{answer.preview ? `: ${answer.preview}` : ''} <span class="open">{swept ? 'deleted' : 'open →'}</span>
            </button>
        {:else}
            <div class="note">{answer.name} answered{answer.preview ? `: ${answer.preview}` : ''}</div>
        {/if}
    {/each}
{/if}
{#each ends as end (end.id)}
    <CallEndCard {end} />
{/each}
{#each others as note, i (i)}
    {@const sender = senderOf(note.label)}
    {#if sender !== null}
        <PeerNote from={view.titleOf?.(sender) ?? sender} text={note.text} />
    {:else}
        <div class="note">{note.label ? `${note.label}: ` : ''}{note.text.split('\n')[0]}</div>
    {/if}
{/each}

<style>
    .note {
        color: var(--text-muted);
        font-size: var(--size-md);
        font-style: italic;
        margin: 0.3rem 0;
    }
    .answer {
        display: block;
        flex-shrink: 0;
        width: 100%;
        text-align: left;
        background: var(--surface);
        border: 1px solid var(--border);
        border-left: 3px solid var(--accent);
        color: var(--text);
        border-radius: var(--round-sm);
        padding: 0.4rem 0.6rem;
        margin: 0.3rem 0;
        font-size: var(--size-md);
        cursor: pointer;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .from {
        opacity: 0.7;
        font-size: 0.85em;
    }
    .answer:disabled {
        cursor: default;
        opacity: 0.7;
    }
    .answer .open {
        color: var(--text-muted);
        font-size: var(--size-xs);
    }
    .user-row {
        display: flex;
        justify-content: flex-end;
        align-items: center;
        gap: 0.4rem;
    }
    /* a message's tools, beside it on hover or when the keyboard is on
       one; always where there's no hovering (a touch screen). Faded
       out, not hidden, so Tab still reaches them. Not on :focus-within,
       which would keep them after a click. */
    .tools {
        display: flex;
        gap: 0.1rem;
        opacity: 0;
        transition: opacity 0.15s;
    }
    .user-row:hover .tools,
    .tools:has(:focus-visible) {
        opacity: 1;
    }
    @media (hover: none) {
        .tools {
            opacity: 1;
        }
    }
    .tool {
        display: flex;
        align-items: center;
        background: none;
        border: none;
        border-radius: var(--round-sm);
        color: var(--text-muted);
        cursor: pointer;
        padding: 0.3rem;
    }
    .tool:hover {
        color: var(--text);
        background: var(--surface-hover);
    }
    .user {
        max-width: 80%;
        background: var(--user-bubble);
        padding: 0.6rem 0.95rem;
        border-radius: var(--round-lg) var(--round-lg) var(--round-sm);
        line-height: 1.5;
        white-space: pre-wrap;
    }
</style>
