<script>
    /**
     * The chat and the workbench side by side, split where the person
     * drags the divider (kept between visits). Dragging it past the left
     * edge folds the chat away, the app taking the width; a strip on the
     * left edge brings it back. `appOnly` shows the workbench alone (full
     * screen), the chat over it while `over`, under a bar with `head`; and
     * `single` the chat alone (the workbench hidden).
     *
     * On a narrow screen one pane shows at a time, `mobileView`'s: the
     * chat's header and the app's bar each have the way to the other.
     * `laidOut` gives the workbench its size there too, still out of sight.
     */
    import { onMount } from 'svelte'
    import { readLocal, writeLocal } from './local.js'

    /** @type {{
     *   single?: boolean,
     *   appOnly?: boolean,
     *   over?: boolean,
     *   edge?: 'left' | 'right',
     *   head?: import('svelte').Snippet,
     *   mobileView?: 'chat' | 'app',
     *   laidOut?: boolean,
     *   children: import('svelte').Snippet,
     *   side: import('svelte').Snippet,
     * }} */
    let { single = false, appOnly = false, over = false, edge = 'right', head, mobileView = 'chat', laidOut = false, children, side } = $props()

    const RATIO_KEY = 'agex-split'
    const FOLDED_KEY = 'agex-chat-folded'
    /** The chat's share of the width at first. */
    const DEFAULT_RATIO = 0.42
    /** Where the strip brings a folded chat back to: a fold was for more
     *  app, so a modest share, not the sliver it was dragged down to. */
    const RESTORE_RATIO = 0.35
    /** The chat's narrowest: past this the divider can't be grabbed (its
     *  right half lies over the iframe, which takes the pointer). */
    const MIN_CHAT_PX = 30
    /** The workbench's narrowest. */
    const MIN_SIDE_PX = 120

    let ratio = $state(Number(readLocal(RATIO_KEY)) || DEFAULT_RATIO)
    let folded = $state(readLocal(FOLDED_KEY) === '1')
    let dragging = $state(false)
    /** @type {HTMLElement | undefined} */
    let container = $state()

    /** @param {number} candidate @param {number} width */
    function clamp(candidate, width) {
        if (width <= 0) return candidate
        return Math.max(MIN_CHAT_PX / width, Math.min(1 - MIN_SIDE_PX / width, candidate))
    }

    /** @param {boolean} next */
    function setFolded(next) {
        folded = next
        writeLocal(FOLDED_KEY, next ? '1' : '0')
    }

    /** Charts in the chat lay themselves out again at its new width,
     *  once it has it. */
    function relayout() {
        requestAnimationFrame(() => window.dispatchEvent(new Event('resize')))
    }

    function unfold() {
        ratio = RESTORE_RATIO
        writeLocal(RATIO_KEY, String(ratio))
        setFolded(false)
        relayout()
    }

    onMount(() => {
        // a ratio kept from a wider window, brought back within reach
        if (container) ratio = clamp(ratio, container.getBoundingClientRect().width)
    })

    /** @param {PointerEvent} e */
    function onPointerDown(e) {
        if (container === undefined) return
        e.preventDefault()
        dragging = true
        const rect = container.getBoundingClientRect()
        /** @param {PointerEvent} m */
        const onMove = (m) => {
            const x = m.clientX - rect.left
            // past the left edge folds the chat; back past its floor
            // unfolds it (apart, so one drag doesn't flicker between them)
            if (x <= 0) {
                if (!folded) setFolded(true)
                return
            }
            if (x > MIN_CHAT_PX && folded) setFolded(false)
            ratio = clamp(x / rect.width, rect.width)
        }
        const onUp = () => {
            dragging = false
            window.removeEventListener('pointermove', onMove)
            window.removeEventListener('pointerup', onUp)
            writeLocal(RATIO_KEY, String(ratio))
            relayout()
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
    }

    /** @param {KeyboardEvent} e */
    function onKey(e) {
        const step = e.shiftKey ? 0.1 : 0.03
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        const width = container?.getBoundingClientRect().width ?? 0
        ratio = clamp(ratio + (e.key === 'ArrowLeft' ? -step : step), width)
        writeLocal(RATIO_KEY, String(ratio))
        relayout()
    }

    const chatHidden = $derived(!single && (appOnly ? !over : folded))

    // ready to write in, but where that would bring up a phone's keyboard
    $effect(() => {
        if (!appOnly || !over) return
        relayout()
        if (matchMedia('(pointer: fine)').matches) /** @type {HTMLElement | null | undefined} */ (container?.querySelector('.chat textarea'))?.focus()
    })
</script>

<div
    class="split"
    class:dragging
    class:single
    class:over={appOnly && over}
    class:left={edge === 'left'}
    class:chat-hidden={chatHidden}
    class:mobile-app={!single && mobileView === 'app'}
    class:laid-out={laidOut}
    bind:this={container}
>
    {#if dragging}
        <!-- over the iframe while dragging, so it doesn't take the pointer -->
        <div class="drag-cover"></div>
    {/if}
    <div class="pane chat" style:flex-basis={single ? '100%' : `${ratio * 100}%`}>
        {#if appOnly && head}<div class="head">{@render head()}</div>{/if}
        {@render children()}
    </div>
    {#if !single}
        {#if !chatHidden && !appOnly}
            <!-- a focusable separator is ARIA's window splitter: the arrow keys move it -->
            <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
            <div
                class="divider"
                onpointerdown={onPointerDown}
                onkeydown={onKey}
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the chat and the app"
                aria-valuenow={Math.round(ratio * 100)}
                aria-valuemin={0}
                aria-valuemax={100}
                tabindex="0"
                title="Drag to resize; drag past the edge to hide the chat"
            >
                <span class="grip" aria-hidden="true"></span>
            </div>
        {/if}
        <div class="pane side">
            {@render side()}
        </div>
        {#if folded && !appOnly}
            <button class="unfold" onclick={unfold} title="Show the chat" aria-label="Show the chat"></button>
        {/if}
    {/if}
</div>

<style>
    .split {
        display: flex;
        height: 100%;
        min-height: 0;
        overflow: hidden;
        position: relative;
    }
    .split.dragging {
        cursor: col-resize;
        user-select: none;
    }
    .drag-cover {
        position: absolute;
        inset: 0;
        z-index: 10;
        cursor: col-resize;
    }
    .pane {
        min-width: 0;
        min-height: 0;
        overflow: hidden;
    }
    .chat {
        flex-shrink: 0;
    }
    .side {
        flex: 1;
        display: flex;
        flex-direction: column;
    }
    .chat-hidden .chat {
        display: none;
    }
    /* the chat over the full-screen app: beside its middle, or from the
       bottom on a phone, where the app shows above it */
    .split.over .chat {
        position: absolute;
        z-index: 20;
        inset: 0.75rem 0.75rem 0.75rem auto;
        width: min(26rem, calc(100% - 1.5rem));
        display: flex;
        flex-direction: column;
        background: var(--bg);
        border: 1px solid var(--border);
        border-radius: var(--round-lg);
        box-shadow: var(--lift-high);
    }
    .split.over.left .chat {
        inset: 0.75rem auto 0.75rem 0.75rem;
    }
    .head {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        flex-shrink: 0;
        padding: 0.35rem 0.6rem;
        border-bottom: 1px solid var(--border);
        background: var(--surface);
        font-size: var(--size-md);
    }
    .divider {
        width: 1px;
        flex-shrink: 0;
        background: var(--border);
        cursor: col-resize;
        position: relative;
        touch-action: none;
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 2;
    }
    /* a wide hit area, for a finger as much as a pointer */
    .divider::before {
        content: '';
        position: absolute;
        inset: 0 -8px;
    }
    .divider:hover,
    .divider:focus-visible,
    .dragging .divider {
        background: var(--accent);
        outline: none;
    }
    .grip {
        position: absolute;
        width: 8px;
        height: 40px;
        border-radius: var(--round-sm);
        background: var(--surface);
        border: 1px solid var(--border);
        pointer-events: none;
    }
    .grip::after {
        content: '';
        position: absolute;
        inset: 9px 2px;
        background-image: radial-gradient(circle, var(--text-muted) 1px, transparent 1.3px);
        background-size: 3px 7px;
        background-repeat: repeat-y;
        background-position: center;
    }
    .divider:hover .grip,
    .dragging .grip {
        border-color: var(--accent);
    }
    .unfold {
        position: absolute;
        top: 0;
        bottom: 0;
        left: 0;
        width: 6px;
        padding: 0;
        border: none;
        background: transparent;
        cursor: pointer;
        z-index: 10;
    }
    .unfold:hover,
    .unfold:focus-visible {
        background: color-mix(in srgb, var(--accent) 40%, transparent);
        outline: none;
    }
    @media (max-width: 768px) {
        .divider,
        .unfold {
            display: none;
        }
        .split:not(.single) .chat {
            flex-basis: 100% !important;
            display: block;
        }
        .split:not(.single) .side {
            display: none;
        }
        .split.laid-out:not(.mobile-app) .side {
            display: flex;
            position: absolute;
            inset: 0;
            visibility: hidden;
        }
        .split.mobile-app .chat {
            display: none;
        }
        .split.mobile-app .side {
            display: flex;
        }
        .split.over .chat,
        .split.over.left .chat {
            display: flex;
            inset: auto 0 0;
            width: auto;
            height: 65%;
            border-width: 1px 0 0;
            border-radius: var(--round-lg) var(--round-lg) 0 0;
        }
    }
</style>
