<script>
    /**
     * An agent's turn, stored or streaming, as the transcript lays it
     * out: prose as markdown, with the artifacts it embeds in place;
     * each run of work as one line that opens to its steps; and the
     * mechanism's own notes, quietly, but for the end of a call that ran
     * on in the background or what another session left, a card each;
     * what the person sent mid-turn as
     * their own bubble, where it reached the agent.
     */
    import { CALLS_LABEL } from '@agex-ts/world'
    import { groupWork } from './activity.js'
    import CallEndCard from './CallEndCard.svelte'
    import { callEnd } from './notes.js'
    import { renderMarkdown } from './markdown.js'
    import NewLine from './NewLine.svelte'
    import PeerNote from './PeerNote.svelte'
    import { senderOf } from './peers.js'
    import ReplyText from './ReplyText.svelte'
    import { splitAt } from './seen.js'
    import ThinkingBlock from './ThinkingBlock.svelte'
    import ToolGroup from './ToolGroup.svelte'
    import UserBubble from './UserBubble.svelte'

    /** `view`: the session shown, wherever it runs. `session`: it, when
     *  this page runs it. `fresh`: how many steps come before what's new.
     *  @type {{ session: import('./session.svelte.js').ChatSession | null, view: import('./session-view.js').SessionView, items: import('./activity.js').Item[], streaming?: boolean, at?: string | null, fresh?: number | null }} */
    let { session, view, items, streaming = false, at = null, fresh = null } = $props()

    /** What comes before the line, and after it: work on both sides of it is two groups. */
    const split = $derived(fresh === null ? 0 : splitAt(items, fresh))
    const before = $derived(groupWork(items.slice(0, split)))
    const groups = $derived([...before, ...groupWork(items.slice(split), { streaming })])
    /** Whether the newest item already shows the turn is under way. */
    const tailLive = $derived.by(() => {
        const last = items.at(-1)
        return last?.kind === 'thinking' || last?.kind === 'text' || (last?.kind === 'tool' && last.result === null)
    })
</script>

{#each groups as g, i (i)}
    {#if fresh !== null && i === before.length}<NewLine />{/if}
    {#if g.kind === 'work'}
        <ToolGroup replica={!session} entries={g.entries} live={streaming} />
    {:else if g.kind === 'thinking'}
        {#if g.text.trim() !== ''}
            <ThinkingBlock replica={!session} text={g.text} live={streaming && i === groups.length - 1} />
        {/if}
    {:else if g.kind === 'text'}
        <ReplyText session={view} {at} text={g.text} live={streaming && i === groups.length - 1} />
    {:else if g.kind === 'note' && g.from === 'principal'}
        <div class="mine"><UserBubble session={view} text={g.text} label="Sent mid-turn" /></div>
    {:else if g.kind === 'note' && g.label === CALLS_LABEL && callEnd(g.text) !== null}
        <CallEndCard end={/** @type {import('./notes.js').CallEnd} */ (callEnd(g.text))} />
    {:else if g.kind === 'note' && senderOf(g.label) !== null}
        {@const sender = /** @type {string} */ (senderOf(g.label))}
        <PeerNote from={view.titleOf?.(sender) ?? sender} text={g.text} />
    {:else if g.kind === 'note'}
        <div class="note">{g.label ? `${g.label}: ` : ''}{g.text.split('\n')[0]}</div>
    {:else if g.kind === 'closing'}
        <div class="note">{g.text}</div>
    {:else if g.kind === 'folded'}
        <details class="folded">
            <summary>The conversation up to here is folded into a summary for the model</summary>
            <div class="markdown">{@html renderMarkdown(g.summary, { replica: !session })}</div>
        </details>
    {/if}
{/each}
{#if streaming && !tailLive}
    <div class="act-line act-live"><span class="act-verb">Working</span><span class="act-rest">…</span></div>
{/if}

<style>
    .mine {
        display: flex;
        justify-content: flex-end;
        margin: 0.4rem 0;
    }
    .note {
        color: var(--text-muted);
        font-size: var(--size-md);
        font-style: italic;
        margin: 0.3rem 0;
    }
    .folded {
        border-top: 1px dashed var(--border);
        border-bottom: 1px dashed var(--border);
        color: var(--text-muted);
        font-size: var(--size-sm);
        margin: 0.6rem 0;
        padding: 0.3rem 0;
    }
    .folded summary {
        cursor: pointer;
    }
</style>
