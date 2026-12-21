<script>
    import { RemoteHub } from "../../src/lib/hub/remote.js";
    import { Spoke } from "../../src/lib/hub/spoke.svelte.js";
    import HubSchedules from "../../src/lib/hub/HubSchedules.svelte";
    import SiteApproval from "../../src/lib/hub/SiteApproval.svelte";
    import { connectHub } from "../transport/client.js";

    let url = $state("");
    let hub = $state.raw(null);
    let sessions = $state.raw([]);
    let selected = $state("");
    let view = $state.raw(null);
    let pending = $state("");
    let problem = $state("");
    let draft = $state("");
    let last = $derived(view?.runs.at(-1));
    let interrupted = $derived(!view?.busy && last?.status === "interrupted");
    let unwatch;

    function disconnect(reason = "") {
        // Disposing a view never stops the Hub's turn.
        unwatch?.();
        unwatch = null;
        hub?.disconnect();
        hub = view = null;
        selected = pending = draft = "";
        sessions = [];
        problem = reason;
    }

    async function connect(event) {
        event.preventDefault();
        const field = event.currentTarget.elements.namedItem("token");
        const token = field.value;
        field.value = "";
        if (pending) return;
        pending = "Connecting";
        problem = "";
        const next = new RemoteHub();
        try {
            const port = await connectHub({ url, token });
            const lost = () => {
                if (next === hub) disconnect("Connection lost. Inspect the Hub's history before repeating any action.");
            };
            port.addEventListener("close", lost, { once: true });
            port.addEventListener("messageerror", lost, { once: true });
            port.addEventListener("message", ({ data }) => {
                if (data?.type === "disconnect") lost();
            });
            await next.connect(port);
            const rows = await next.listSessions();
            sessions = rows;
            hub = next;
            pending = "";
            if (rows.length) await open(rows[0].name);
        } catch (error) {
            next.disconnect();
            disconnect(error.message);
        }
    }

    function choose(event) {
        // Keep the visible target in step with the open view even if
        // another client removed the selected session from the Hub.
        const select = event.currentTarget;
        const name = select.value;
        select.value = selected;
        void open(name);
    }

    async function open(name) {
        if (pending) return;
        pending = "Opening";
        problem = "";
        const current = hub;
        try {
            await current.openSession(name);
            if (hub !== current) return;
            unwatch?.();
            selected = name;
            draft = "";
            view = new Spoke(current, name);
            unwatch = view.watch();
            await view.refresh();
        } catch (error) {
            if (hub === current) problem = error.message;
        } finally {
            if (hub === current) pending = "";
        }
    }

    async function command(action) {
        if (pending || !view?.ready) return;
        const current = view;
        pending = action;
        problem = "";
        try {
            if (action === "Stop") return await current.stop();
            if (action === "Abandon") {
                await hub.abandon(selected, last.runId);
                return await current.refresh();
            }
            const message = draft.trim();
            const receipt = action === "Resume"
                ? await hub.resume(selected, last.runId)
                : await current.send(message);
            if (view !== current) return;
            if (action === "Send" && receipt.type !== "not-sent") draft = "";
            if (receipt.type === "not-sent") problem = receipt.message;
            if (receipt.type === "error") problem = receipt.message + " Check the run history before repeating this request.";
        } catch (error) {
            if (view === current) problem = error.message;
        } finally {
            if (view === current) pending = "";
        }
    }
</script>

<svelte:window onpagehide={() => disconnect()} />

<header>
    <h1>Studio <small>Development Spoke</small></h1>
    {#if hub}<button onclick={() => disconnect()}>Disconnect</button>{/if}
</header>

{#if !hub}
    <form onsubmit={connect} autocomplete="off">
        <h2>Connect to a local Hub</h2>
        <label>Hub URL
            <input type="url" bind:value={url} required placeholder="ws://127.0.0.1:…/hub" disabled={!!pending} />
        </label>
        <label>Token
            <input type="password" name="token" autocomplete="off" required disabled={!!pending} />
        </label>
        <button class="primary" disabled={!!pending}>{pending || "Connect"}</button>
    </form>
{:else}
    <p>Connected · {hub.hubId}</p>
    {#if sessions.length}
        <label>Session
            <select value={selected} onchange={choose} disabled={!!pending || !!draft}>
                {#each sessions as row}
                    <option value={row.name}>{row.title || row.name}</option>
                {/each}
            </select>
        </label>
    {:else}
        <p>This Hub has no sessions.</p>
    {/if}
{/if}

{#if view}
    {#if hub.capabilities.includes("schedules")}
        {#key view}<HubSchedules {hub} name={selected} />{/key}
    {/if}
    {#each view.runs as run (run.runId)}
        <article>
            <small>{run.status} · {run.runId}</small>
            {#each run.messages as message}
                <h3>{message.role}</h3>
                {#each message.parts as part}
                    {#if part.kind === "text"}
                        <p>{part.text}</p>
                    {:else if part.kind === "tool_call" || part.kind === "tool_result"}
                        <details><summary>{part.name} · {part.kind}</summary>
                            <pre>{part.kind === "tool_call" ? JSON.stringify(part.args, null, 2) : part.content}</pre>
                        </details>
                    {/if}
                {/each}
            {/each}
        </article>
    {:else}
        {#if !view.busy && view.ready}<p>No turns yet.</p>{/if}
    {/each}

    {#if view.busy}
        <article>
            <small>Running</small>
            <p>{view.prompt}</p>
            {#each view.live as part}
                {#if part.kind === "text"}<p>{part.text}</p>
                {:else if part.kind === "tool"}<p>{part.name} · {part.result ?? "Working…"}</p>{/if}
            {/each}
            {#if hub.capabilities.includes("approvals")}
                {#key view}<SiteApproval {hub} name={selected} />{/key}
            {/if}
            <button onclick={() => command("Stop")} disabled={!!pending}>Stop</button>
        </article>
    {:else if interrupted}
        <section class="warning">
            <h2>Interrupted turn</h2>
            <p>Changes may have been saved and external actions may have completed. Check the results before resuming. Abandoning keeps existing changes.</p>
            {#if hub.capabilities.includes("recovery")}
                <button onclick={() => command("Resume")} disabled={!!pending}>Resume</button>
                <button onclick={() => command("Abandon")} disabled={!!pending}>Abandon</button>
            {:else}
                <p>Recovery controls are unavailable on this Hub.</p>
            {/if}
        </section>
    {:else if view.ready && !view.problem}
        <form onsubmit={(e) => { e.preventDefault(); if (draft.trim()) command("Send"); }}>
            <label>Message
                <textarea bind:value={draft} rows="3" disabled={!!pending}></textarea>
            </label>
            <button class="primary" disabled={!!pending || !draft.trim()}>Send</button>
        </form>
    {/if}
{/if}

{#if problem || view?.problem}<p role="alert">{problem || view.problem}</p>{/if}

<style>
    :global(body) {
        color-scheme: dark;
        font: 1rem/1.5 system-ui, sans-serif;
        color: #eeeef5;
        background: #1a1a2e;
        margin: auto;
        max-width: 46rem;
        padding: 1.5rem;
        overflow-wrap: anywhere;
    }
    header { display: flex; align-items: center; justify-content: space-between; gap: 1rem; }
    header button { flex-shrink: 0; }
    @media (max-width: 32rem) { h1 small { display: block; } }
    h1, h2 { font-family: Georgia, serif; margin: 0; }
    h3 { margin: 1rem 0 0; font-size: .9rem; text-transform: capitalize; }
    small { font: .82rem system-ui; color: #bdbed1; }
    form, article, section { border: 1px solid #384465; background: #1e2a45; border-radius: .9rem; margin-top: 1rem; padding: 1.25rem; }
    label { display: grid; gap: .4rem; margin: 1rem 0; }
    button, input, select, textarea { font: inherit; padding: .65rem; border-radius: .45rem; border: 1px solid #656e92; min-width: 0; }
    input, select, textarea { background: #141930; width: 100%; box-sizing: border-box; }
    button { background: #34456d; cursor: pointer; }
    .primary { background: #bf3049; border-color: #ed516b; }
    button:disabled { opacity: .55; cursor: default; }
    p, pre { white-space: pre-wrap; margin: .5rem 0 1rem; }
    .warning, [role="alert"] { color: #ffdfad; }
</style>
