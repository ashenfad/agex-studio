<script>
    /**
     * The Hub's own browser, seen and used from a session: its tabs, the
     * person's own and its agents', and the one looked at. The other
     * sessions' are in a menu. While the
     * person uses a tab it has this view's size. An agent's is theirs only
     * once they take it over. What they type goes straight to the page.
     */
    import { onMount, tick, untrack } from "svelte";
    import Flyout from "../Flyout.svelte";
    import { PADDING, addressOf, keyOf, modifiersOf, turnOf, typed } from "./page-input.js";

    /** @type {{ view: import("./hub-browser.svelte.js").HubBrowser, session: import("./hub-session.svelte.js").HubSession, onShared: () => void }} */
    let { view, session, onShared } = $props();

    const touch = matchMedia("(pointer: coarse)").matches;
    const mac = /mac|iphone|ipad/i.test(navigator.platform);
    const REAL = "Only sign in to what you want to share with your agents.";
    /** How far a finger may stray and still tap, and how long it may rest. */
    const TAP_PX = 10;
    const TAP_MS = 350;

    /** @type {HTMLElement | undefined} */
    let root = $state();
    /** @type {HTMLElement | undefined} */
    let stage = $state();
    /** @type {HTMLCanvasElement | undefined} */
    let canvas = $state();
    /** @type {HTMLInputElement | undefined} */
    let field = $state();
    /** @type {HTMLInputElement | undefined} */
    let bar = $state();
    let room = $state({ width: 0, height: 0 });
    /** The size of the page in the picture, in its own pixels. */
    let page = $state({ width: 1, height: 1 });
    let address = $state("");
    let editing = $state(false);
    let sharing = $state(false);
    let warned = $state(false);
    let others = $state(false);
    let reply = $state("");
    /** A touch keyboard is up, as far as can be told. */
    let keyboard = $state(false);
    /** How tall this may be with it up. */
    let above = $state(0);

    const { tab, usable } = $derived({ tab: view.tab, usable: view.usable });
    const agents = $derived(tab !== null && tab.session !== undefined && tab.shared === undefined);
    /** Whether the tab looked at is another session's. */
    const far = $derived(tab?.session !== undefined && tab.session !== session.name && !tab.session.startsWith(session.name + "."));
    const handoff = $derived(view.handoff?.tab === view.current ? view.handoff : null);
    const types = $derived(view.typing !== null && view.typing !== "select");
    const fit = $derived.by(() => {
        const by = Math.min(room.width / page.width, room.height / page.height, usable ? Infinity : 1);
        return { width: page.width * by, height: page.height * by };
    });

    $effect(() => {
        const { name } = session;
        untrack(() => view.enter(name));
    });
    $effect(() => {
        void view.remote;
        return untrack(() => view.connect());
    });
    $effect(() => { if (!editing) address = tab ? tab.url.replace(/^https:\/\//, "") : ""; });
    $effect(() => { if (view.dialog) reply = view.dialog.value; });

    /** @param {ImageBitmap | VideoFrame} picture @param {number} width @param {number} height */
    const draw = (picture, width, height) => {
        if (!canvas) return;
        const [wide, high] = "displayWidth" in picture ? [picture.displayWidth, picture.displayHeight] : [picture.width, picture.height];
        if (canvas.width !== wide) canvas.width = wide;
        if (canvas.height !== high) canvas.height = high;
        canvas.getContext("2d")?.drawImage(picture, 0, 0);
        if (page.width !== width || page.height !== height) page = { width, height };
    };

    onMount(() => {
        view.ondraw = draw;
        /** @type {ReturnType<typeof setTimeout> | undefined} */
        let timer;
        const measure = () => {
            clearTimeout(timer);
            const { width = 0, height = 0 } = stage?.getBoundingClientRect() ?? {};
            room = { width, height };
            const seen = !document.hidden && width >= 50 && height >= 50;
            // A pane being dragged goes through many.
            timer = setTimeout(() => view.resize(seen ? {
                width: Math.round(width), height: Math.round(height), scale: Math.min(2, Math.max(1, devicePixelRatio)), touch,
            } : null), seen ? 120 : 0);
        };
        const observer = new ResizeObserver(measure);
        if (stage) observer.observe(stage);
        document.addEventListener("visibilitychange", measure);
        const shown = globalThis.visualViewport;
        const covered = () => {
            if (!shown || !touch) return;
            keyboard = shown.height < innerHeight - 120;
            above = keyboard && root ? shown.offsetTop + shown.height - root.getBoundingClientRect().top : 0;
        };
        shown?.addEventListener("resize", covered);
        return () => {
            clearTimeout(timer);
            observer.disconnect();
            document.removeEventListener("visibilitychange", measure);
            shown?.removeEventListener("resize", covered);
            view.resize(null);
        };
    });

    /** @param {{ clientX: number, clientY: number }} e */
    function at(e) {
        const box = /** @type {HTMLCanvasElement} */ (canvas).getBoundingClientRect();
        const within = (/** @type {number} */ value, /** @type {number} */ most) => Math.min(most - 1, Math.max(0, value));
        return { x: within((e.clientX - box.left) * page.width / box.width, page.width), y: within((e.clientY - box.top) * page.height / box.height, page.height) };
    }

    // Moves and turns of the wheel go once a frame, as the latest.
    /** @type {Record<string, any> | null} */
    let due = null;
    /** @param {Record<string, any>} input */
    function soon(input) {
        if (due && (due.kind !== input.kind || due.type !== input.type)) flush();
        if (due && input.type === "wheel") input = { ...input, dx: due.dx + input.dx, dy: due.dy + input.dy };
        if (!due) requestAnimationFrame(flush);
        due = input;
    }
    function flush() {
        const input = due;
        due = null;
        if (input) view.send(input);
    }
    /** @param {object} input */
    function now(input) {
        flush();
        view.send(input);
    }

    let pressed = false;
    /** @param {MouseEvent} e @param {"down" | "move" | "up"} type */
    function mouse(e, type) {
        if (!usable || e.button > 0 || (type === "up" && !pressed)) return;
        const input = { kind: "mouse", type, ...at(e), buttons: type === "down" || (type === "move" && pressed) ? 1 : 0, clicks: type === "move" ? 0 : Math.min(3, Math.max(1, e.detail)), modifiers: modifiersOf(e) };
        if (type === "move") return soon(input);
        pressed = type === "down";
        if (pressed) {
            e.preventDefault();
            field?.focus({ preventScroll: true });
        }
        now(input);
    }

    /** One finger down that may yet be a tap. @type {{ x: number, y: number, touches: { x: number, y: number, id: number }[], timer: ReturnType<typeof setTimeout> } | null} */
    let tapping = null;
    let touching = false;
    /** @param {TouchList} list */
    const points = (list) => [...list].slice(0, 5).map((each) => ({ ...at(each), id: Math.abs(each.identifier) % 100 }));
    function press() {
        if (!tapping) return;
        clearTimeout(tapping.timer);
        const { touches } = tapping;
        tapping = null;
        touching = true;
        now({ kind: "touch", type: "start", points: touches });
    }
    /** @param {TouchEvent} e */
    function finger(e) {
        if (!usable) return;
        e.preventDefault();
        const [first] = e.touches;
        if (e.type === "touchstart") {
            if (e.touches.length === 1 && !touching) {
                tapping = { x: first.clientX, y: first.clientY, touches: points(e.touches), timer: setTimeout(press, TAP_MS) };
                return;
            }
            press();
            touching = true;
            now({ kind: "touch", type: "start", points: points(e.touches) });
        } else if (e.type === "touchmove") {
            if (tapping) {
                if (Math.hypot(first.clientX - tapping.x, first.clientY - tapping.y) < TAP_PX) return;
                press();
            }
            if (touching) soon({ kind: "touch", type: "move", points: points(e.touches) });
        } else {
            if (tapping && e.type === "touchend") {
                clearTimeout(tapping.timer);
                const [{ x, y }] = tapping.touches;
                tapping = null;
                return now({ kind: "tap", x, y });
            }
            if (tapping) clearTimeout(tapping.timer);
            tapping = null;
            if (!touching) return;
            const left = points(e.touches);
            touching = left.length > 0;
            now({ kind: "touch", type: left.length ? "move" : e.type === "touchend" ? "end" : "cancel", points: left });
        }
    }
    /** @param {WheelEvent} e */
    function wheel(e) {
        if (!usable) return;
        e.preventDefault();
        soon({ kind: "mouse", type: "wheel", ...at(e), ...turnOf(e, page.height), modifiers: 0 });
    }
    // Svelte's own listeners for these can't stop this page from scrolling.
    $effect(() => {
        const on = canvas;
        if (!on) return;
        const fingers = ["touchstart", "touchmove", "touchend", "touchcancel"];
        for (const type of fingers) on.addEventListener(type, /** @type {EventListener} */ (finger), { passive: false });
        on.addEventListener("wheel", wheel, { passive: false });
        return () => {
            for (const type of fingers) on.removeEventListener(type, /** @type {EventListener} */ (finger));
            on.removeEventListener("wheel", wheel);
        };
    });

    let before = PADDING;
    function empty() {
        if (!field) return;
        field.value = before = PADDING;
        field.setSelectionRange(PADDING.length, PADDING.length);
    }
    /** @param {Event} e */
    function onInput(e) {
        if (!field) return;
        const { back, text } = typed(before, field.value);
        before = field.value;
        for (let i = 0; i < back; i++) for (const type of ["down", "up"]) now({ kind: "key", type, key: "Backspace", code: "Backspace", vk: 8, text: "", repeat: false, modifiers: 0 });
        if (text) now({ kind: "text", text });
        if (!(/** @type {InputEvent} */ (e).isComposing)) empty();
    }
    /** @param {KeyboardEvent} e */
    function onKey(e) {
        if (e.key === "Escape" && e.shiftKey) return field?.blur();
        const down = e.type === "keydown";
        const primary = mac ? e.metaKey : e.ctrlKey;
        if (down && primary && !e.altKey && ["c", "x"].includes(e.key.toLowerCase())) {
            const text = view.copy().then((words) => {
                if (!words) throw new Error("nothing selected");
                return new Blob([words], { type: "text/plain" });
            });
            text.catch(() => {});
            navigator.clipboard?.write([new ClipboardItem({ "text/plain": text })]).catch(() => {});
            e.preventDefault();
        }
        const input = keyOf(e, down ? "down" : "up", { mac, touch });
        if (!input) return;
        e.preventDefault();
        // Studio's own shortcuts are for when the page doesn't have the keys.
        e.stopPropagation();
        now(input);
    }
    /** @param {ClipboardEvent} e */
    function onPaste(e) {
        e.preventDefault();
        const text = e.clipboardData?.getData("text/plain");
        if (text) now({ kind: "text", text });
    }

    // A touch keyboard comes up for a field in the page, where the device lets it.
    $effect(() => {
        if (!touch || !field) return;
        void view.typing;
        if (types) void tick().then(() => { field?.focus({ preventScroll: true }); empty(); });
        else field.blur();
    });
    function raise() {
        field?.blur();
        field?.focus({ preventScroll: true });
        empty();
    }

    function newTab() {
        view.look(null);
        void tick().then(() => bar?.focus());
    }
    /** @param {SubmitEvent} e */
    function go(e) {
        e.preventDefault();
        const url = addressOf(address);
        if (!url) return;
        editing = false;
        bar?.blur();
        if (tab && usable) view.go(url);
        else view.open(url);
    }
    /** @param {boolean} acts */
    function share(acts) {
        const fresh = tab?.shared === undefined;
        view.share(session.name, acts);
        sharing = false;
        if (fresh) onShared();
    }
    /** @param {import("./hub-browser.svelte.js").ViewTab} each */
    const nameOf = (each) => each.title || each.url.replace(/^https:\/\/(www\.)?/, "") || "New tab";
</script>

<svelte:window onmousemove={(e) => pressed && mouse(e, "move")} onmouseup={(e) => mouse(e, "up")} />

<div class="browser" bind:this={root} style:max-height={above ? `${above}px` : null}>
    <div class="row">
    <div class="tabs">
        {#each view.here as each (each.id)}
            <div class="tab" class:on={each.id === view.current} class:asks={each.id === view.handoff?.tab}>
                <button class="name" onclick={() => view.look(each.id)} aria-current={each.id === view.current} title={each.title}>
                    {#if each.session !== undefined}<span class="whose" title={each.shared === undefined ? "An agent’s tab" : "Shared with a session"}>{each.shared === undefined ? "agent" : "shared"}</span>{/if}
                    <span class="words">{nameOf(each)}</span>
                </button>
                <button class="shut" onclick={() => view.close(each.id)} aria-label="Close {nameOf(each)}">×</button>
            </div>
        {/each}
        <button class="icon" onclick={newTab} disabled={view.status !== "ready"} title="New tab" aria-label="New tab">+</button>
    </div>
    {#if view.elsewhere.length}
        <Flyout label="Tabs of other sessions" bind:open={others}>
            {#snippet button(props)}<button class="share others" {...props} title="Tabs of your other sessions">{view.elsewhere.length} elsewhere</button>{/snippet}
            <p>Tabs of other sessions</p>
            <ul class="far">
                {#each view.elsewhere as each (each.id)}
                    <li>
                        <button class="name" onclick={() => { view.bring(each); others = false; }}>
                            <span class="words">{nameOf(each)}</span>
                            <span class="of">{view.ownerOf(each) || "Opened at the Hub"}{each.session === undefined ? "" : each.shared === undefined ? " · agent" : " · shared"}</span>
                        </button>
                        <button class="shut" onclick={() => view.close(each.id)} aria-label="Close {nameOf(each)}">×</button>
                    </li>
                {/each}
            </ul>
        </Flyout>
    {/if}
    </div>
    <div class="bar">
        <button class="icon" onclick={() => view.go("back")} disabled={!usable} title="Back" aria-label="Back">‹</button>
        <button class="icon" onclick={() => view.go("forward")} disabled={!usable} title="Forward" aria-label="Forward">›</button>
        <button class="icon" onclick={() => view.go("reload")} disabled={!usable} title="Load it again" aria-label="Load the page again">↻</button>
        <form onsubmit={go}>
            <input
                class="input" bind:this={bar} bind:value={address} aria-label="Address" placeholder="Search or type an address" disabled={view.status !== "ready"}
                inputmode="url" enterkeyhint="go" autocapitalize="off" autocomplete="off" spellcheck="false"
                onfocus={(e) => { editing = true; e.currentTarget.select(); }} onblur={() => (editing = false)}
            />
        </form>
        {#if tab && !agents}
            <Flyout label="Share this tab" wide={false} bind:open={sharing}>
                {#snippet button(props)}<button class="share" class:on={tab.shared !== undefined} {...props}>{tab.shared === undefined ? "Share" : "Shared"}</button>{/snippet}
                {#if tab.shared === undefined}
                    <p>Share this site with the session’s agent, to:</p>
                    <div class="choices">
                        <button class="btn" onclick={() => share(false)}>Read</button>
                        <button class="btn secondary" onclick={() => share(true)}>Read and act</button>
                    </div>
                {:else}
                    <p>{far ? `“${view.ownerOf(tab)}”` : "The agent"} can {tab.acts ? "read and act" : "read"} on {tab.shared}.</p>
                    <div class="choices">
                        {#if tab.session === session.name}<button class="btn secondary" onclick={() => share(!tab.acts)}>{tab.acts ? "Only read" : "Act too"}</button>{/if}
                        <button class="btn" onclick={() => { view.unshare(); sharing = false; }}>Stop sharing</button>
                    </div>
                {/if}
            </Flyout>
        {/if}
        <Flyout label="About sign-ins here" bind:open={warned}>
            {#snippet button(props)}<button class="icon warn" {...props} title={REAL} aria-label="Sign-ins here are real">⚠</button>{/snippet}
            <p>{REAL}</p>
        </Flyout>
    </div>
    {#if handoff}
        <div class="strip asks" role="status">
            <span>Your agent asks: {handoff.what}</span>
            {#if !usable}<button class="btn" onclick={() => view.take()}>Take over</button>{/if}
            <button class="btn" class:secondary={!usable} onclick={() => void handoff.answer(true)}>Done</button>
            <button class="btn secondary" onclick={() => void handoff.answer(false)}>Skip</button>
        </div>
    {:else if agents && tab?.mine}
        <div class="strip" role="status"><span>You have this tab. The agent is waiting.</span><button class="btn" onclick={() => view.give()}>Give it back</button></div>
    {:else if agents}
        <div class="strip" role="status">
            <span>{tab?.taken ? "In use on your other device." : far ? `Watching the agent in “${view.ownerOf(tab)}”.` : "Watching the agent."}</span>
            <button class="btn secondary" onclick={() => view.take()}>{tab?.taken ? "Use it here" : "Take over"}</button>
        </div>
    {/if}
    {#if view.problem}<div class="strip problem" role="alert"><span>{view.problem}</span><button class="icon" onclick={() => (view.problem = "")} aria-label="Dismiss">×</button></div>{/if}

    <div class="stage" class:busy={tab?.loading} bind:this={stage}>
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <canvas
            bind:this={canvas} hidden={view.current === null || !view.drawn} class:usable
            style:width="{fit.width}px" style:height="{fit.height}px" aria-label={tab ? `The page: ${nameOf(tab)}` : "No page"}
            onmousedown={(e) => mouse(e, "down")} onmousemove={(e) => !pressed && mouse(e, "move")} oncontextmenu={(e) => e.preventDefault()}
        ></canvas>
        <input
            class="keys" bind:this={field} type={view.typing === "password" ? "password" : "text"} disabled={!usable} tabindex={usable ? 0 : -1}
            inputmode={view.typing === "number" ? "decimal" : view.typing === "email" || view.typing === "tel" || view.typing === "url" || view.typing === "search" ? view.typing : "text"}
            aria-label="Type in the page (Shift+Escape leaves it)" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false" data-1p-ignore data-lpignore="true"
            onfocus={empty} oninput={onInput} oncompositionend={empty} onkeydown={onKey} onkeyup={onKey} onpaste={onPaste}
        />
        {#if view.status !== "ready"}
            <div class="empty">
                <p>{view.status === "starting" ? "Opening the Hub’s browser…" : view.available ? "Not connected." : "Reconnect to the Hub to browse."}</p>
                {#if view.status === "away" && view.available}<button class="btn" onclick={() => view.connect()}>Open it</button>{/if}
            </div>
        {:else if view.current === null}
            <div class="empty">
                <h2>The Hub’s browser</h2>
                <p>Open a page, then share it to ask about it.</p>
                <p class="real"><span aria-hidden="true">⚠</span> {REAL}</p>
            </div>
        {:else if !view.drawn}
            <div class="empty"><p>Loading…</p></div>
        {/if}
        {#if touch && usable && types && !keyboard}<button class="btn raise" onclick={raise}>Type here</button>{/if}
        {#if view.dialog && usable}
            {@const { type, message } = view.dialog}
            <div class="over">
                <form class="card" onsubmit={(e) => { e.preventDefault(); view.answer(true, type === "prompt" ? reply : undefined); }}>
                    <p>The page {type === "alert" ? "says" : "asks"}:</p>
                    <p class="message">{message}</p>
                    {#if type === "prompt"}<input class="input" bind:value={reply} aria-label="Your answer" />{/if}
                    <div class="choices">
                        <button class="btn" type="submit">OK</button>
                        {#if type !== "alert"}<button class="btn secondary" type="button" onclick={() => view.answer(false)}>Cancel</button>{/if}
                    </div>
                </form>
            </div>
        {:else if view.select && usable}
            <div class="over">
                <div class="card" role="dialog" aria-label={view.select.label || "Choose"}>
                    {#if view.select.label}<p>{view.select.label}</p>{/if}
                    <ul>
                        {#each view.select.options as option, i (i)}
                            {#if option.group && option.group !== view.select.options[i - 1]?.group}<li class="group">{option.group}</li>{/if}
                            <li><button disabled={option.disabled} class:on={option.chosen} aria-pressed={option.chosen} onclick={() => view.choose(i)}>{option.label || "\u00a0"}</button></li>
                        {/each}
                    </ul>
                    <button class="btn secondary" onclick={() => view.choose(null)}>Cancel</button>
                </div>
            </div>
        {/if}
    </div>
</div>

<style>
    .browser { flex: 1; min-height: 0; display: flex; flex-direction: column; font-size: var(--size-md); }
    p { margin: 0; line-height: 1.45; }
    .row { position: relative; display: flex; align-items: center; padding: 0.3rem 0.5rem 0; gap: 0.4rem; flex-shrink: 0; }
    .tabs { display: flex; flex: 1; min-width: 0; align-items: center; gap: 0.25rem; overflow-x: auto; scrollbar-width: none; }
    .others { white-space: nowrap; color: var(--text-muted); }
    .far { list-style: none; margin: 0; padding: 0; max-height: 18rem; overflow-y: auto; }
    .far li { display: flex; align-items: center; }
    .far .name { flex: 1; flex-direction: column; align-items: flex-start; gap: 0; text-align: left; padding-left: 0; color: var(--text); }
    .far .words { max-width: 100%; }
    .far .of { color: var(--text-muted); font-size: var(--size-xs); }
    .tab { display: flex; align-items: center; min-width: 0; max-width: 13rem; flex-shrink: 0; border: 1px solid var(--border); border-radius: var(--round-sm); color: var(--text-muted); }
    .tab.on { background: var(--surface); color: var(--text); }
    .tab.asks { border-color: var(--caution); }
    .name { display: flex; align-items: center; gap: 0.35rem; min-width: 0; background: none; border: none; color: inherit; font: inherit; padding: 0.3rem 0 0.3rem 0.5rem; cursor: pointer; }
    .words { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .whose { font-size: var(--size-xs); border-radius: 999px; padding: 0 0.35rem; background: var(--input-bg); color: var(--text); }
    .shut { background: none; border: none; color: inherit; cursor: pointer; padding: 0.3rem 0.5rem; font: inherit; }
    .shut:hover, .name:hover { color: var(--text); }
    .bar { position: relative; display: flex; align-items: center; gap: 0.2rem; padding: 0.35rem 0.5rem; border-bottom: 1px solid var(--border); flex-shrink: 0; }
    /* what its buttons open hangs under it, over the page */
    .row :global(.panel), .bar :global(.panel) { top: calc(100% + 0.3rem); bottom: auto; right: 0.5rem; max-width: calc(100% - 1rem); }
    .bar form { flex: 1; min-width: 0; margin: 0 0.2rem; }
    .bar .input { padding: 0.3rem 0.5rem; }
    .icon { display: flex; align-items: center; justify-content: center; width: 1.9rem; height: 1.9rem; flex-shrink: 0; background: none; border: none; border-radius: var(--round-sm); color: var(--text-muted); font-size: var(--size-lg); cursor: pointer; }
    .icon:hover:not(:disabled) { color: var(--text); background: var(--surface-hover); }
    .icon:disabled { opacity: 0.4; cursor: default; }
    .icon.warn { color: var(--caution); font-size: var(--size-base); }
    .share { background: var(--surface); border: 1px solid var(--border); border-radius: var(--round-sm); color: var(--text); font: inherit; font-size: var(--size-sm); padding: 0.2rem 0.6rem; cursor: pointer; }
    .share.on { border-color: var(--caution); }
    .choices { display: flex; flex-wrap: wrap; gap: 0.4rem; }
    .strip { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; padding: 0.35rem 0.6rem; border-bottom: 1px solid var(--border); background: var(--surface); flex-shrink: 0; }
    .strip span { flex: 1; min-width: 10rem; overflow-wrap: anywhere; }
    .strip .btn { padding: 0.25rem 0.7rem; font-size: var(--size-sm); }
    .strip.asks { border-left: 3px solid var(--caution); }
    .strip.problem { color: var(--caution); }
    .stage { position: relative; flex: 1; min-height: 0; overflow: hidden; display: flex; align-items: center; justify-content: center; }
    .stage.busy::before { content: ''; position: absolute; inset: 0 0 auto; height: 2px; background: var(--accent); z-index: 2; animation: busy 1.2s ease-in-out infinite alternate; }
    @keyframes busy { from { opacity: 0.25; } to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) { .stage.busy::before { animation: none; } }
    canvas { display: block; flex-shrink: 0; background: white; }
    canvas[hidden] { display: none; }
    canvas.usable { touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; }
    /* it takes the keys, and shows nothing of them. 16px keeps a phone from zooming in on it */
    .keys { position: absolute; top: 0; left: 0; width: 1px; height: 1px; padding: 0; border: none; opacity: 0; font-size: 16px; pointer-events: none; }
    @media (pointer: fine) { .stage:has(.keys:focus-visible) { outline: 1px solid var(--accent); outline-offset: -1px; } }
    .empty { position: absolute; margin: auto; width: min(26rem, 88%); text-align: center; display: flex; flex-direction: column; align-items: center; gap: 0.7rem; color: var(--text-muted); }
    .empty h2 { margin: 0; font-family: var(--font-display); font-size: var(--size-lg); font-weight: 400; color: var(--text); }
    .real { color: var(--caution); font-size: var(--size-sm); }
    .raise { position: absolute; bottom: 0.8rem; right: 0.8rem; box-shadow: var(--lift); }
    .over { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; background: rgb(0 0 0 / 45%); z-index: 3; }
    .card { display: flex; flex-direction: column; gap: 0.6rem; width: min(22rem, 90%); max-height: 90%; padding: 0.8rem; background: var(--surface); border: 1px solid var(--border); border-radius: var(--round-md); }
    .message { white-space: pre-wrap; overflow: auto; overflow-wrap: anywhere; }
    .card ul { list-style: none; margin: 0; padding: 0; overflow-y: auto; }
    .card li button { width: 100%; text-align: left; background: none; border: none; border-radius: var(--round-sm); color: var(--text); font: inherit; padding: 0.5rem; cursor: pointer; }
    .card li button:hover:not(:disabled), .card li button.on { background: var(--input-bg); }
    .card li button:disabled { opacity: 0.5; }
    .group { color: var(--text-muted); font-size: var(--size-sm); padding: 0.4rem 0.5rem 0; }
</style>
