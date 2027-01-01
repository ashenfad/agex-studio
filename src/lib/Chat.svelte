<script>
    /**
     * The chat: the session's stored runs, the turn running now, the
     * messages queued for it, and the composer. A message sent while a
     * turn runs is queued as a note, delivered with the turn's next tool
     * result, and can be taken back until then. Files dropped on the chat
     * attach to the next message. With no model chosen (a published
     * session opened by a visitor, say), the conversation reads and the
     * composer waits for one.
     *
     * The session may be a connected Hub's, read from its copy here. It
     * brings its own view of the turn, and `asks`, its agent's questions.
     */
    import { flushSync, tick, untrack } from 'svelte'
    import { Spoke } from './hub/spoke.svelte.js'
    import { errorText, linkedParts } from './errors.js'
    import Composer from './Composer.svelte'
    import BackgroundCalls from './BackgroundCalls.svelte'
    import DelegateStrip from './DelegateStrip.svelte'
    import EmptyState from './EmptyState.svelte'
    import { Nearby, provideNearby } from './lazy.js'
    import { attachmentsOf, sharesOf } from './notes.js'
    import { keepReading, readingAt } from './reading.js'
    import SitesRequest from './SitesRequest.svelte'
    import ConfirmRequest from './ConfirmRequest.svelte'
    import HandoffRequest from './HandoffRequest.svelte'
    import GoOnRequest from './GoOnRequest.svelte'
    import SharedTabCard from './SharedTabCard.svelte'
    import ToEnd from './ToEnd.svelte'
    import { liveItems } from './turn-items.js'
    import { browserAsks } from './browser-asks.svelte.js'
    import { siteRequests } from './site-requests.svelte.js'
    import LiveTurn from './LiveTurn.svelte'
    import PeerNote from './PeerNote.svelte'
    import RunView from './RunView.svelte'
    import { endOf, furthest, newSince, readSeen, writeSeen } from './seen.js'
    import { isConfigured, settingsStore, sessionSettings } from './settings.js'
    import { ChatSession } from './session.svelte.js'
    import { studio } from './studio.svelte.js'
    import UserBubble from './UserBubble.svelte'

    /** @type {{ session: import('./session-view.js').SessionView, onSettings?: () => void, asks?: import('svelte').Snippet, extras?: import('svelte').Snippet }} */
    let { session, onSettings = () => {}, asks, extras } = $props()

    /** The session when this page runs it, for what only that has. */
    const local = $derived(session instanceof ChatSession ? session : null)
    const configured = $derived(session.configured ?? isConfigured(sessionSettings(session.name, $settingsStore)))

    // The keyed chat owns only its subscription. A delegate still gets its
    // transcript and live events from the runner that opened it.
    /** @type {import('./session-view.js').ChatView | null} */
    const spoke = $derived(session.view?.() ?? (session.readonly ? null : new Spoke(studio.hub, session.name)))
    const turn = $derived(spoke ?? /** @type {ChatSession} */ (local))
    $effect(() => {
        const view = spoke
        if (view) return untrack(() => view.watch())
    })
    $effect(() => {
        // Undo, redo and another tab's sync can also move the branch.
        void session.historyStamp
        void spoke?.refresh()
    })
    /** The running turn's items, while it's drawn: once its run is read
     *  back that is, in its place. */
    const live = $derived(turn.busy && (spoke !== null || !local?.settling) ? liveItems(turn.live) : null)

    /** Undo a turn and put what the person wrote back in the message
     *  box, files attached again, to change and send anew.
     *  @param {import('agex-ts').Run} run */
    async function edit(run) {
        const first = run.messages[0]
        const text = first?.role === 'user' ? first.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('') : ''
        await act(async () => {
            await session.undo(run.runId)
            const { paths, text: rest } = attachmentsOf(text)
            const { shares, text: words } = sharesOf(rest)
            session.draft = words
            session.attached = paths
            session.sharedTabs = shares
            // as they stand now: one ended or changed since isn't named as it was
            if (local) await studio.shares.remind(local)
        })
    }

    /** A queued message taken back before the agent read it: the tabs it
     *  named wait in the composer again, as they stand now.
     *  @param {{ id: string, text: string }} q */
    async function withdraw(q) {
        if (!(await session.withdraw(q.id))) return
        if (!local) return session.unsend(q.text)
        studio.shares.untell(session.name, sharesOf(attachmentsOf(q.text).text).shares)
        void studio.shares.remind(session)
    }

    /** What a message just sent waits for, by what holds the session.
     *  @param {import('./gate.js').Holder | null} holder */
    function waitingFor(holder) {
        if (holder === 'sync') return 'Waiting for the session to catch up…'
        if (holder === 'fold') return 'Waiting for the conversation to fold…'
        if (holder === 'edit') return 'Waiting for a change to the session to finish…'
        return 'Sending…'
    }

    /** @type {HTMLElement | undefined} */
    let list = $state()
    /** @type {Composer | undefined} */
    let composer = $state()
    /** Files dragged over the chat, to be dropped. */
    let dragging = $state(false)

    /** Whether a drop can attach here: files, a writable session, no turn running.
     *  @param {DragEvent} e */
    const droppable = (e) => session.can.attach && !session.readonly && !turn.busy && configured && (e.dataTransfer?.types.includes('Files') ?? false)

    /** @param {DragEvent} e */
    function onDragOver(e) {
        if (!droppable(e)) return
        e.preventDefault()
        dragging = true
    }

    /** @param {DragEvent} e */
    function onDrop(e) {
        if (!dragging) return
        e.preventDefault()
        dragging = false
        void composer?.attach(e.dataTransfer?.files ?? [])
    }

    /** @param {() => Promise<unknown>} fn */
    async function act(fn) {
        try {
            await fn()
        } catch (e) {
            session.error = errorText(e)
        }
    }


    /** Whether the view follows the newest content: while the person
     *  is at the bottom, and not once they scroll up to read. */
    let following = $state.raw(true)

    function onScroll() {
        // out of sight it has no size, and keeps what it had
        if (list == null || list.clientHeight === 0) return
        following = list.scrollHeight - list.scrollTop - list.clientHeight < 80
        if (!placing) scrolledAt = performance.now()
        placing = false
        // an older turn is about to be needed
        if (from > 0 && list.scrollTop < 1500) drawOlder()
        noteReading()
    }

    /** Back to the end, to follow it. */
    function toEnd() {
        following = true
        if (list != null) list.scrollTop = list.scrollHeight
    }

    // Where the person left the chat, and what came since (`seen.js`).
    const seenKey = untrack(() => (session.replica ? 'hub/' : '') + session.name)
    let seen = readSeen(seenKey)
    /** Where the line before what's new is, from when it's shown until
     *  they send a message. @type {import('./seen.js').Seen | null} */
    let line = $state.raw(null)
    /** How many turns a chat opens with, the newest, and how many older
     *  ones are drawn at a time after. */
    const NEWEST = 30
    const OLDER = 10
    /** Which turn the drawn ones start at, once the chat is open. @type {number | null} */
    let start = $state.raw(null)
    const from = $derived(Math.max(0, Math.min(start ?? firstFor(newSince(seen, turn.runs, live)), turn.runs.length - 1)))
    /** When the person last scrolled, and whether the next scroll is the chat's own. */
    let scrolledAt = -Infinity
    let placing = false

    /** The first turn to draw to show the newest, and what comes before `place`.
     *  @param {import('./seen.js').Seen | null} place */
    function firstFor(place) {
        const newest = turn.runs.length - NEWEST
        return place === null ? newest : Math.min(newest, turn.runs.findIndex((run) => run.runId === place.after))
    }

    /** Draw some more turns over the ones there, which stay where they are. */
    function drawOlder() {
        const el = list
        if (el == null) return
        const { scrollHeight, scrollTop } = el
        start = Math.max(0, from - OLDER)
        flushSync()
        el.scrollTop = following ? el.scrollHeight : scrollTop + el.scrollHeight - scrollHeight
        placing = el.scrollTop !== scrollTop
    }

    // the rest are drawn while nothing else goes on, so they're there to
    // scroll to and to find
    $effect(() => {
        if (start === null || from === 0) return
        /** @type {number} */
        let id
        const idle = typeof requestIdleCallback === 'function'
        const wait = () => (id = idle ? requestIdleCallback(draw) : window.setTimeout(draw, 60))
        const draw = () => (performance.now() - scrolledAt < 200 ? wait() : drawOlder())
        wait()
        return () => (idle ? cancelIdleCallback(id) : clearTimeout(id))
    })

    /** Whether the chat has been shown yet, and the turns that were in it. */
    let opened = false
    const met = new Set()
    /** Whether a turn was running when last looked at, and whether what
     *  comes next is the answer to a message just sent. */
    let ran = false
    let sent = false

    /** The chat's end when it was last in sight. */
    let shown = ''

    const inView = () => !document.hidden && list != null && list.clientHeight > 0

    /** The last turn shown to its end, while they read above the chat's.
     *  @param {HTMLElement} el */
    function lastShown(el) {
        const bottom = el.getBoundingClientRect().bottom
        for (const node of [.../** @type {NodeListOf<HTMLElement>} */ (el.querySelectorAll('[data-run]'))].reverse()) {
            if (node.getBoundingClientRect().bottom <= bottom) return node.dataset.run
        }
    }

    /** Keep how far they've seen, if it's further than before. */
    function noteSeen() {
        if (!opened || list == null || !inView()) return
        let now = endOf(turn.runs, live)
        shown = JSON.stringify(now)
        if (!following) {
            const place = (/** @type {string | undefined} */ id) => turn.runs.findIndex((run) => run.runId === id)
            if (seen === null || seen.after === turn.runs.at(-1)?.runId) return
            const after = lastShown(list)
            if (after === undefined || place(after) <= place(seen.after)) return
            now = { after, part: null }
        }
        const next = furthest(seen, now)
        if (next.after === seen?.after && next.part === seen.part) return
        seen = next
        writeSeen(seenKey, next)
    }

    /** Draw the line before what came since they last looked, and start
     *  there when it's more than fits, unless they were reading further up. */
    async function showNew() {
        const next = newSince(seen, turn.runs, live)
        if (next === null) return noteSeen()
        line = next
        start = Math.min(from, Math.max(0, firstFor(next)))
        await tick()
        const el = list
        const top = el?.querySelector('[data-new]')?.getBoundingClientRect().top
        if (el != null && top !== undefined && following) {
            const above = top - el.getBoundingClientRect().top
            if (el.scrollHeight - el.scrollTop - above > el.clientHeight) {
                following = false
                // a little of what they had read, to go on from
                el.scrollTop += above - Math.min(72, el.clientHeight / 6)
            }
        }
        noteSeen()
    }

    /** They sent a message: what's above it is read. */
    function onSent() {
        sent = true
        line = null
        toEnd()
        noteSeen()
    }

    // What's new is what was there on opening, and what comes later all at
    // once, from elsewhere: turns read from a Hub or a sync, or one found
    // half done. A turn followed from its start is seen as it goes.
    $effect(() => {
        if (list == null || (spoke !== null && !spoke.ready)) return
        const { runs, busy } = turn
        const came = runs.some((run) => !met.has(run.runId)) && !busy
        const midway = busy && (live?.length ?? 0) > 0
        for (const run of runs) met.add(run.runId)
        untrack(() => {
            const arrived = !opened || (!ran && !sent && (came || midway))
            if (ran && !busy) sent = false
            opened = true
            start ??= from
            ran = busy
            if (arrived) void showNew()
            else noteSeen()
        })
    })

    /** The page or the chat is in sight again. */
    function onReturn() {
        if (opened && inView() && shown !== JSON.stringify(endOf(turn.runs, live))) void showNew()
    }

    /** What's at the top of the view, noted as the person scrolls and
     *  as its rows change size, and brought back there when the list
     *  changes width (the divider moved, the window resized) and its
     *  text rewraps.
     *  @type {import('./reading.js').Reading | null} */
    let reading = null
    /** The list's width, and when it last changed: the scrolls that
     *  follow a change are mostly the list keeping the place, so what's
     *  noted waits until it settles, then is looked at again (the reader
     *  may have scrolled meanwhile). */
    let width = 0
    let reflowedAt = -Infinity
    const reflowing = () => list != null && (list.clientWidth !== width || performance.now() - reflowedAt < 250)
    let noting = 0
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let settled

    function noteReading() {
        if (noting !== 0) return
        noting = requestAnimationFrame(() => {
            noting = 0
            if (list == null) return
            noteSeen()
            if (!reflowing()) {
                reading = readingAt(list)
                return
            }
            clearTimeout(settled)
            settled = setTimeout(noteReading, Math.max(0, 250 - (performance.now() - reflowedAt)) + 20)
        })
    }

    /** Set while a click opens or closes something in the transcript:
     *  what it reveals grows the list, which isn't new content to follow. */
    let revealing = false

    /** @param {MouseEvent} e */
    function onClick(e) {
        if (!(e.target instanceof Element) || e.target.closest('button, summary') === null) return
        revealing = true
        requestAnimationFrame(() => {
            revealing = false
            // whether the reader is still at the bottom, now it has grown
            onScroll()
        })
    }

    /** What's drawn as it comes near the view, and resized after. */
    /** @type {Nearby | null} */
    let nearby = $state(null)
    provideNearby(() => nearby)

    // The list keeps its own place (the browser's anchoring is off, see
    // below): an embed drawn late grows, so while the reader follows the
    // end it's followed, and when it was wholly above what they're
    // reading what they're reading is kept still. One they're partway
    // into keeps its top, as the browser's anchoring would.
    $effect(() => {
        const el = list
        if (el == null) return
        const n = new Nearby(el, (node, delta) => {
            if (following && !revealing) {
                el.scrollTop = el.scrollHeight
                return
            }
            // a change of the list's width moves every row; the place is kept below
            if (reflowing()) return
            const box = node.getBoundingClientRect()
            // its bottom before it changed
            if (box.top + box.height - delta <= el.getBoundingClientRect().top) el.scrollTop += delta
        })
        nearby = n
        return () => {
            n.disconnect()
            nearby = null
        }
    })

    // what's at the top can move without a scroll: a row above drawn
    // late, a reply streaming, a font arriving and rewrapping
    $effect(() => {
        const el = list
        if (el == null) return
        const rows = new ResizeObserver(() => noteReading())
        const watch = () => {
            for (const row of el.children) rows.observe(row)
        }
        watch()
        const added = new MutationObserver(watch)
        added.observe(el, { childList: true })
        return () => {
            rows.disconnect()
            added.disconnect()
        }
    })

    // the list resized: at the bottom it stays there; partway up, what was
    // at the top of the view is brought back as its text rewraps
    $effect(() => {
        const el = list
        if (el == null) return
        width = el.clientWidth
        const observer = new ResizeObserver(() => {
            const rewrapped = el.clientWidth !== width
            const back = width === 0
            width = el.clientWidth
            if (rewrapped) reflowedAt = performance.now()
            if (following) el.scrollTop = el.scrollHeight
            else if (rewrapped && reading !== null) keepReading(el, reading)
            if (back) onReturn()
        })
        observer.observe(el)
        return () => {
            observer.disconnect()
            cancelAnimationFrame(noting)
            noting = 0
            clearTimeout(settled)
        }
    })

    // follow the content as it grows, a streamed reply's deltas included
    $effect(() => {
        const el = list
        if (el == null) return
        const observer = new MutationObserver(() => {
            if (following && !revealing) el.scrollTop = el.scrollHeight
        })
        observer.observe(el, { childList: true, subtree: true, characterData: true })
        el.scrollTop = el.scrollHeight
        return () => observer.disconnect()
    })
</script>

<svelte:document onvisibilitychange={onReturn} />

<!-- svelte-ignore a11y_no_static_element_interactions (a drop target; the composer's + does the same) -->
<div
    class="chat"
    ondragover={onDragOver}
    ondragleave={(e) => {
        if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) dragging = false
    }}
    ondrop={onDrop}
>
    {#if dragging}<div class="drop">Drop files to attach</div>{/if}
    <div class="messages" bind:this={list} onscroll={onScroll} onclickcapture={onClick}>
        {#each turn.runs.slice(from) as run, nth (run.runId)}
            {@const i = from + nth}
            {@const editable = session.can.undo && !turn.busy && !session.readonly}
            <RunView
                session={local}
                view={session}
                {run}
                at={local ? local.endOf(i) : run.runId}
                folds={session.folds}
                onUndo={editable ? () => act(() => session.undo(run.runId)) : undefined}
                onEdit={editable ? () => edit(run) : undefined}
                fresh={line !== null && line.after === (turn.runs[i - 1]?.runId ?? '') ? line.part : undefined}
            />
        {/each}
        {#if spoke?.ready && turn.runs.length === 0 && !turn.busy && !session.queued.length && !local?.pending.length && !session.readonly}
            <EmptyState {session} {onSettings} />
        {/if}
        {#if turn.runs.at(-1)?.status === 'interrupted' && !turn.busy && !session.back}
            <div class="pill attention">
                {session.interruption ?? "The model's provider cut the last turn short."}
                <button disabled={!!session.offline} onclick={() => act(() => session.resume())}>Resume it</button>
                <button class="quiet" disabled={!!session.offline} onclick={() => act(() => session.abandon())}>Set it aside</button>
            </div>
        {/if}
        {#if turn.busy}
            {#if live !== null}<LiveTurn session={local} view={session} prompt={turn.prompt} items={live} fresh={line !== null && line.after === (turn.runs.at(-1)?.runId ?? '') ? line.part : undefined} />{/if}
            {#if local !== null}
            <!-- the one card the session's agent asks with now, by its kind -->
            {@const askedSites = siteRequests.open(session.name)}
            {@const askedConfirm = browserAsks.openConfirm(session.name)}
            {@const askedHandoff = browserAsks.openHandoff(session.name)}
            {@const askedGoOn = browserAsks.openGoOn(session.name)}
            {#if askedSites !== undefined}
                {#key askedSites}<SitesRequest session={session.name} question={askedSites} />{/key}
            {:else if askedConfirm !== undefined}
                {#key askedConfirm}<ConfirmRequest question={askedConfirm} onanswer={(yes) => browserAsks.answer(session.name, yes)} />{/key}
            {:else if askedHandoff !== undefined}
                {#key askedHandoff}<HandoffRequest session={session.name} question={askedHandoff} />{/key}
            {:else if askedGoOn !== undefined}
                {#key askedGoOn}<GoOnRequest session={session.name} />{/key}
            {/if}
            {/if}
        {/if}
        <!-- a Hub's too, and sites one of its turns went on without -->
        {#if local === null && !session.readonly}{#key spoke}{@render asks?.()}{/key}{/if}
        <!-- a tab the person shared from the extension's toolbar, waiting for a session -->
        {#if local !== null && studio.shares.waiting.length > 0 && !session.readonly}
            {@const share = studio.shares.waiting[0]}
            {#key share.tab}<SharedTabCard {share} current={session.name} />{/key}
        {/if}
        {#each session.notes as note (note.id)}
            <PeerNote from={session.titleOf?.(note.from) ?? note.from} text={note.text} waiting={turn.busy ? 'Reaches the agent with its next step' : 'Goes with the next turn'} />
        {/each}
        {#each session.queued as q (q.id)}
            <div class="mine">
                <UserBubble {session} text={q.text} label={turn.busy ? 'Queued · reaches the agent with its next step' : 'Waiting · goes with your next message'} faded onWithdraw={session.offline ? undefined : () => void act(() => withdraw(q))} />
            </div>
        {/each}
        {#each local?.pending ?? [] as p (p.id)}
            <div class="mine">
                <UserBubble {session} text={p.text} label={waitingFor(local?.holding ?? null)} faded />
            </div>
        {/each}
        {#if spoke?.problem}
            <div class="error">{spoke.problem} <button onclick={() => spoke?.refresh()}>Retry</button></div>
        {/if}
        {#if session.error}
            <div class="error">{#each linkedParts(session.error) as part, i (i)}{#if part.url}<a href={part.url} target="_blank" rel="noreferrer">{part.text}</a>{:else}{part.text}{/if}{/each}</div>
        {/if}
    </div>
    <div class="over">{#if !following}<ToEnd working={turn.busy} onclick={toEnd} />{/if}</div>
    {#if session.redoHead !== null || session.notice || (!configured && turn.runs.length > 0)}
        <div class="pills">
            {#if !configured && turn.runs.length > 0}
                <div class="pill">To carry on the conversation, choose a model. <button onclick={onSettings}>Choose</button></div>
            {/if}
            {#if session.redoHead !== null}
                <div class="pill">Undone: back where that turn began. <button onclick={() => act(() => session.redo())}>Redo</button></div>
            {/if}
            {#if session.notice}
                <div class="pill">{session.notice} <button class="quiet" onclick={() => (session.notice = null)} aria-label="Dismiss">✕</button></div>
            {/if}
        </div>
    {/if}
    <BackgroundCalls {session} />
    <DelegateStrip {session} />
    {#if session.readonly}
    <div class="delegate-bar">
        {#if session.back}
            <button onclick={() => session.back?.open()}>← back to {session.back.title}</button>
        {:else}
            <button onclick={() => studio.switchTo(/** @type {string} */ (local?.parent))}>← back to {studio.sessions.find((s) => s.name === local?.parent)?.title || local?.parent}</button>
        {/if}
        <span>A delegate: {turn.busy ? 'working' : 'its transcript'}, read-only</span>
    </div>
    {:else if spoke}
    <div class="composer"><Composer bind:this={composer} {session} {spoke} {extras} {onSent} /></div>
    {/if}
</div>

<style>
    .delegate-bar {
        display: flex;
        align-items: center;
        gap: 0.8rem;
        padding: 0.6rem var(--gutter);
        border-top: 1px solid var(--border);
        font-size: var(--size-sm);
        color: var(--text-muted);
    }
    .delegate-bar button {
        background: var(--surface);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: var(--round-sm);
        padding: 0.3rem 0.7rem;
        cursor: pointer;
    }
    .chat {
        /* the conversation reads in a column of at most 900px, centered;
           each row pads its sides to it, so it scrolls at the edge */
        --gutter: max(1rem, calc((100% - 900px) / 2));
        position: relative;
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
    }
    .messages {
        /* the browser's scroll anchoring holds the list's end in place
           as it grows, scrolling a line just opened away; following the
           newest content is done above */
        overflow-anchor: none;
        flex: 1;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 0.85rem;
        padding: 1.4rem var(--gutter) 1rem;
    }
    /* no height of its own: what's in it lies over the messages' end */
    .over {
        position: relative;
    }
    .error {
        color: var(--error);
        font-size: var(--size-md);
    }
    /* notices: quiet pills over the message box, or in the transcript
       where they belong to it */
    .pills {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 0.35rem;
        padding: 0.4rem var(--gutter) 0;
    }
    .pill {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: center;
        gap: 0.5rem;
        align-self: center;
        max-width: 100%;
        background: var(--surface);
        border: 1px solid var(--border);
        /* round ends on one line, and clear of the text on more */
        border-radius: var(--round-lg);
        padding: 0.3rem 0.45rem 0.3rem 0.9rem;
        font-size: var(--size-sm);
        color: var(--text-muted);
    }
    .pill.attention {
        border-color: var(--warning);
    }
    .pill button {
        background: var(--text);
        color: var(--bg);
        border: none;
        border-radius: 999px;
        padding: 0.18rem 0.7rem;
        font: inherit;
        cursor: pointer;
    }
    .pill .quiet {
        background: transparent;
        color: var(--text-muted);
        border: 1px solid var(--border);
    }
    .composer {
        padding: 0.5rem var(--gutter) 0.8rem;
    }
    .mine {
        display: flex;
        justify-content: flex-end;
    }
    .drop {
        position: absolute;
        inset: 0.5rem;
        z-index: 12;
        display: flex;
        align-items: center;
        justify-content: center;
        border: 2px dashed var(--accent);
        border-radius: var(--round-md);
        background: color-mix(in srgb, var(--bg) 85%, transparent);
        color: var(--text);
        font-size: var(--size-base);
        pointer-events: none;
    }
</style>
