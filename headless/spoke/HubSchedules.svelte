<script>
    import { onMount } from "svelte";
    import { errorText } from "../../src/lib/errors.js";
    import { SvelteSet } from "svelte/reactivity";

    /** @type {{ hub: import("../../src/lib/hub/remote.js").RemoteHub, name: string }} */
    let { hub, name } = $props();
    /** @typedef {Awaited<ReturnType<import("../../src/lib/hub/remote.js").RemoteHub["schedules"]>>} Report */
    /** @type {Report | null} */
    let snapshot = $state.raw(null);
    let budget = $derived(snapshot?.budget);
    let changing = $state(false);
    const running = new SvelteSet();
    let problem = $state("");
    let readError = $state("");
    let stopped = false;
    let reading = false;
    let read = 0;

    // The Spoke only observes. A control reply needs a new snapshot,
    // even if an earlier poll is still on the wire.
    async function refresh() {
        if (stopped) return;
        const version = ++read;
        reading = true;
        try {
            const status = await hub.schedules(name);
            if (version !== read) return;
            snapshot = status;
            readError = "";
        } catch (error) {
            if (version !== read) return;
            snapshot = null;
            readError = errorText(error);
        } finally {
            if (version === read) reading = false;
        }
    }

    onMount(() => {
        void refresh();
        const timer = setInterval(() => { if (!reading) void refresh(); }, 3000);
        return () => {
            stopped = true;
            read++;
            clearInterval(timer);
        };
    });

    // Keep Pause available during a manual run. Never resend a mutation
    // on a lost reply. The Hub validates the revision we actually showed.
    /** @param {"run" | "resume" | "pause"} action @param {Report["schedules"][number]} [row] */
    async function control(action, row) {
        if (action === "run" && !row) return;
        const manual = action === "run";
        if (stopped || changing || (manual && running.has(row.name))) return;
        if (manual) running.add(row.name);
        else changing = true;
        problem = "";
        try {
            if (row) {
                const result = await hub.controlSchedule(name, row.name, row.revision, action);
                if (result && result.state !== "ok" && !stopped) problem = `${row.name} · Manual run ${result.state}`;
            } else await hub.pauseBackground(name, action === "pause");
        } catch (error) {
            if (!stopped) problem = (row ? row.name : "Hub") + " · " + errorText(error);
        } finally {
            await refresh();
            if (manual) running.delete(row.name);
            else changing = false;
        }
    }

    /** @param {number} ms @param {string} [timeZone] */
    function time(ms, timeZone) {
        const date = new Date(ms);
        try {
            return date.toLocaleString(undefined, {
                month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
                timeZoneName: "short", timeZone,
            });
        } catch {
            // The Hub may know a newer time zone than this device.
            return date.toUTCString();
        }
    }
</script>

<details>
    <summary>
        <strong>Schedules</strong>
        {#if snapshot}
            <span class="count">{snapshot.schedules.length + snapshot.errors.length}</span>
            {#if snapshot.globalPaused}<span class="warning">Hub paused</span>{/if}
            {#if snapshot.errors.length}<span class="warning">{snapshot.errors.length} invalid</span>{/if}
            {#if budget}<span class:warning={budget.left === 0}>{budget.left}/{budget.capacity} starts left</span>{/if}
        {:else}
            <span>{readError ? "Status unavailable" : "Checking…"}</span>
        {/if}
    </summary>

    <div class="row">
        <div class="info">
            {#if budget}
                <p>Automatic turns and scheduled delegates share this session’s allowance.</p>
                {#if budget.nextAt != null}<p>One start returns {time(budget.nextAt)}</p>{/if}
            {/if}
            {#if snapshot?.globalPaused}<p class="warning">Background work is paused across all sessions.</p>{/if}
        </div>
        {#if hub.capabilities.includes("background")}
            {#if snapshot?.globalPaused}
                <button disabled={changing} onclick={() => control("resume")}>Resume all background work</button>
            {:else}
                <button disabled={changing} onclick={() => control("pause")}>Pause all background work</button>
            {/if}
        {/if}
    </div>

    {#if readError}<p role="alert">Couldn’t read schedules · {readError}</p>{/if}
    {#if problem}<p role="alert">{problem}</p>{/if}
    {#if snapshot}
        {#if snapshot.issue}<p role="alert">{snapshot.issue}</p>{/if}
        {#each snapshot.errors as invalid}
            <p class="warning">Invalid schedule · <code>{invalid.path}</code></p>
        {/each}
        {#each snapshot.schedules as row (row.name)}
            {@const held = row.held ?? !!row.hold}
            {@const busy = running.has(row.name) || !!row.running}
            <div class="row" role="group" aria-label={row.name}>
                <div class="info">
                    <strong>{row.name}</strong> · {row.state}
                    <p><code>{row.when}</code> · {row.tz}</p>
                    {#if row.nextDue != null}<p>Next {time(row.nextDue * 1000, row.tz)}</p>{/if}
                    {#if row.until != null}<p>Until {time(row.until * 1000, row.tz)}</p>{/if}
                    {#if row.last}
                        <p class:warning={row.last.state !== "ok"}>Last run · {row.last.state} · {time(row.last.due * 1000, row.tz)}</p>
                    {/if}
                    {#if row.paused}<p class="warning">Paused in the schedule file</p>{/if}
                    {#if held}<p class="warning">Paused by the owner</p>{/if}
                </div>
                {#if row.home === name && row.state !== "not enabled here" && !snapshot.issue}
                    {#key row.revision}
                        <div class="actions">
                            {#if held}
                                <button disabled={changing} onclick={() => control("resume", row)}>Resume on Hub</button>
                            {:else}
                                <button disabled={changing} onclick={() => control("pause", row)}>Pause on Hub</button>
                            {/if}
                            <button disabled={changing || held || !!row.hold || snapshot.globalPaused || busy}
                                onclick={() => control("run", row)}>{busy ? "Running…" : "Run now"}</button>
                        </div>
                    {/key}
                {/if}
            </div>
        {:else}
            {#if !snapshot.errors.length}<p>No schedules in this session.</p>{/if}
        {/each}
    {/if}
</details>

<style>
    details { color: #c6cde1; background: #1e2a45; border: 1px solid #384465; border-radius: .9rem; font-size: .88rem; padding: 0 1rem; }
    summary { cursor: pointer; padding: .8rem 0; }
    summary span { display: inline-block; margin-left: .6rem; }
    .count { margin-left: .25rem; padding-inline: .45rem; border-radius: 1rem; background: #34456d; }
    strong { color: #eeeef5; }
    .row, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; }
    .row { padding: .8rem 0; border-top: 1px solid #384465; }
    .info { flex: 1 1 15rem; min-width: 0; }
    p { margin: .2rem 0; }
    details > p { margin-bottom: .8rem; }
    button { background: #34456d; color: #eeeef5; font: inherit; border: 1px solid #656e92; border-radius: .45rem; padding: .55rem .75rem; cursor: pointer; }
    button:hover:enabled { background: #445b90; }
    button:disabled { opacity: .55; cursor: default; }
    .warning, [role="alert"] { color: #ffdfad; }
</style>
