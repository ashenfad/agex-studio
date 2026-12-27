<script>
    /**
     * All the studio shows over a full-screen app: a button at its edge
     * that opens the chat over it, and says how the agent's turn goes. It
     * dims when left alone, and drags to either side, where it's kept. A
     * call's controls (`call`) sit beside it.
     */
    import { layout } from './layout.svelte.js'
    import { readLocal, writeLocal } from './local.js'
    import StatusDot from './StatusDot.svelte'

    /** @type {{ session: import('./session-view.js').SessionView, edge?: 'left' | 'right', call?: import('svelte').Snippet }} */
    let { session, edge = $bindable('right'), call } = $props()

    const KEY = 'agex-chat-button'
    /** A press that moves less is a click. */
    const SLOP = 6
    /** Clear of the corners, where apps keep buttons of their own. */
    const TOP = 0.08
    const BOTTOM = 0.92
    const kept = /^(left|right) (0\.\d+)$/.exec(readLocal(KEY) ?? '')
    if (kept) edge = /** @type {'left' | 'right'} */ (kept[1])
    /** How far down it is, as a share of the height. */
    let down = $state(kept ? Number(kept[2]) : 0.7)
    /** Where it's dragged to, while it is. @type {{ x: number, y: number } | null} */
    let at = $state(null)
    /** While it's pressed, a cover keeps the app's frame from the pointer. */
    let pressed = $state(false)
    /** Whether the press ending now was a drag, whose click isn't one. */
    let dragged = false
    /** @type {HTMLButtonElement | undefined} */
    let button = $state()

    const working = $derived(session.working === true)
    /** Whether a turn has ended since the chat was last looked at. */
    let ended = $state(false)
    let worked = false
    $effect(() => {
        if (working) ended = false
        else if (worked) ended = true
        worked = working
    })
    const wrong = $derived(['failed', 'interrupted'].includes(session.runs?.at(-1)?.status ?? ''))
    const status = $derived(layout.asks > 0 ? 'attention' : working ? 'working' : !ended ? null : wrong ? 'attention' : 'unseen')
    const says = $derived(layout.asks > 0 ? ': something waits for you' : working ? ': the agent is working' : !ended ? '' : wrong ? ': the turn went wrong' : ': the agent has finished')

    let wasOver = false
    $effect(() => {
        const { chatOver } = layout
        if (chatOver) ended = false
        else if (wasOver) button?.focus({ preventScroll: true })
        wasOver = chatOver
    })

    /** @param {PointerEvent} e */
    function press(e) {
        if (e.button !== 0) return
        const from = { x: e.clientX, y: e.clientY }
        pressed = true
        const stop = new AbortController()
        const { signal } = stop
        window.addEventListener('pointermove', (m) => {
            if (at || Math.hypot(m.clientX - from.x, m.clientY - from.y) >= SLOP) at = { x: m.clientX, y: m.clientY }
        }, { signal })
        window.addEventListener('pointercancel', () => {
            stop.abort()
            pressed = false
            at = null
        }, { signal })
        window.addEventListener('pointerup', () => {
            stop.abort()
            pressed = false
            if (!at) return
            edge = at.x < innerWidth / 2 ? 'left' : 'right'
            down = Math.min(BOTTOM, Math.max(TOP, at.y / innerHeight))
            at = null
            writeLocal(KEY, `${edge} ${down.toFixed(3)}`)
            dragged = true
            setTimeout(() => (dragged = false))
        }, { signal })
    }
</script>

{#if pressed}<div class="cover"></div>{/if}
<div
    class="dock {edge}"
    class:dragging={at !== null}
    class:awake={call !== undefined || status === 'attention' || status === 'unseen'}
    hidden={layout.chatOver}
    style:top={at ? `${at.y}px` : `${down * 100}%`}
    style:left={at ? `${at.x}px` : undefined}
>
    <button bind:this={button} onpointerdown={press} onclick={() => { if (!dragged) layout.chatOver = true }} aria-label="Show the chat{says}" title="Show the chat{says}">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
        <span class="status" aria-hidden="true"><StatusDot {status} /></span>
    </button>
    {#if call && !at}{@render call()}{/if}
</div>

<style>
    .cover {
        position: fixed;
        inset: 0;
        z-index: 19;
    }
    .dock {
        position: fixed;
        z-index: 20;
        display: flex;
        align-items: center;
        gap: 0.4rem;
        max-width: calc(100vw - 1.2rem);
        transform: translateY(-50%);
        animation: dim 0.5s 3s forwards;
    }
    .dock[hidden] {
        display: none;
    }
    .right {
        right: calc(0.6rem + env(safe-area-inset-right));
        flex-direction: row-reverse;
    }
    .left {
        left: calc(0.6rem + env(safe-area-inset-left));
    }
    .dragging {
        right: auto;
        transform: translate(-50%, -50%);
    }
    .awake,
    .dragging,
    .dock:hover,
    .dock:focus-within:has(:focus-visible) {
        animation: none;
    }
    @keyframes dim {
        to {
            opacity: 0.4;
        }
    }
    button {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        width: 2.75rem;
        height: 2.75rem;
        flex-shrink: 0;
        padding: 0;
        background: var(--surface);
        border: 1px solid rgb(255 255 255 / 18%);
        border-radius: 50%;
        box-shadow: 0 3px 14px rgb(0 0 0 / 45%);
        color: var(--text);
        cursor: pointer;
        touch-action: none;
        user-select: none;
    }
    .dragging button {
        cursor: grabbing;
    }
    .status {
        position: absolute;
        top: -0.1rem;
        right: -0.1rem;
        line-height: 0;
    }
    .status :global(.dot) {
        width: 11px;
        height: 11px;
        margin: 0;
        box-shadow: 0 0 0 2px var(--surface);
    }
</style>
