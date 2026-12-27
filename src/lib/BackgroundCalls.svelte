<script>
    /**
     * The session's calls running on in the background, above its
     * composer: a test the person spoke over, say, which the agent hears
     * the end of in a note. Each shows what it runs and for how long,
     * with a button that stops it.
     */

    /** @type {{ session: import('./session-view.js').SessionView }} */
    let { session } = $props()

    let now = $state(Date.now())
    // on whether any runs, not on the rows: they're copied afresh every second,
    // which would restart the tick before it ever fired
    const running = $derived(session.background.length > 0)
    $effect(() => {
        if (!running) return
        now = Date.now()
        const tick = setInterval(() => (now = Date.now()), 1000)
        return () => clearInterval(tick)
    })

    /** Calls a stop was asked for, until their rows go. @type {Set<string>} */
    let stopping = $state(new Set())

    /** @param {number} ms */
    function elapsed(ms) {
        const s = Math.max(0, Math.round(ms / 1000))
        return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
    }

    /** @param {string} id */
    function stop(id) {
        stopping = new Set([...stopping, id])
        session.stopCall(id).catch((e) => {
            console.warn(`${session.name}: stopping call ${id} failed:`, e)
            stopping = new Set([...stopping].filter((x) => x !== id))
        })
    }
</script>

{#if session.background.length > 0}
    <div class="strip">
        <div class="head">⧗ in the background: {session.background.length} running · the agent hears how each ends</div>
        <div class="cards">
            {#each session.background as call (call.id)}
                <div class="card" title={`${call.tool}: ${call.summary}`}>
                    <span class="dot"></span>
                    <span class="name">{call.tool}</span>
                    <span class="time">{elapsed(now - call.started)}</span>
                    <button
                        class="stop"
                        disabled={stopping.has(call.id)}
                        onclick={() => stop(call.id)}
                        title="Stop it: the agent hears that it was stopped"
                        aria-label="Stop {call.tool}">{stopping.has(call.id) ? 'stopping…' : 'stop'}</button
                    >
                    <span class="doing">{call.summary}</span>
                </div>
            {/each}
        </div>
    </div>
{/if}

<style>
    .strip {
        border-top: 1px solid var(--border);
        padding: 0.4rem var(--gutter, 0.8rem);
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
    }
    .head {
        font-size: var(--size-xs);
        color: var(--text-muted);
    }
    .cards {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(min(13rem, 100%), 1fr));
        gap: 0.35rem;
    }
    .card {
        display: grid;
        grid-template-columns: auto 1fr auto auto;
        align-items: center;
        gap: 0.2rem 0.45rem;
        background: var(--surface);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: var(--round-sm);
        padding: 0.35rem 0.5rem;
        font-size: var(--size-sm);
    }
    .name {
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .time {
        color: var(--text-muted);
        font-size: var(--size-xs);
    }
    .stop {
        background: none;
        border: 1px solid var(--border);
        border-radius: var(--round-sm);
        color: var(--text-muted);
        font-size: var(--size-xs);
        padding: 0.05rem 0.35rem;
        cursor: pointer;
    }
    .stop:hover:not(:disabled) {
        color: var(--error);
        border-color: var(--error);
    }
    .stop:disabled {
        cursor: default;
        opacity: 0.7;
    }
    .doing {
        grid-column: 2 / 5;
        color: var(--text-muted);
        font-family: var(--font-mono);
        font-size: var(--size-xs);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .dot {
        width: 0.5rem;
        height: 0.5rem;
        border-radius: 50%;
        background: var(--accent);
        animation: pulse 1.2s ease-in-out infinite;
    }
    @keyframes pulse {
        50% {
            opacity: 0.35;
        }
    }
</style>
