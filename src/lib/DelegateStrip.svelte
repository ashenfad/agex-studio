<script>
    /**
     * The delegates a session is waiting on, above its composer: those
     * running, and those whose answers it hasn't read yet. Each shows
     * what it is doing, and opens its transcript, unless the retention
     * sweep deleted it.
     */
    import { doing } from './delegation.svelte.js'
    import { studio } from './studio.svelte.js'

    /** @type {{ session: import('./session-view.js').SessionView }} */
    let { session } = $props()

    const shown = $derived(session.jobs.filter((j) => j.status === 'running' || session.unread.includes(j.name)))

    let now = $state(Date.now())
    // on whether any runs, not on the jobs: they're copied afresh every second,
    // which would restart the tick before it ever fired
    const running = $derived(shown.some((j) => j.status === 'running'))
    $effect(() => {
        if (!running) return
        now = Date.now()
        const tick = setInterval(() => (now = Date.now()), 1000)
        return () => clearInterval(tick)
    })

    /** @param {number} ms */
    function elapsed(ms) {
        const s = Math.max(0, Math.round(ms / 1000))
        return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
    }

    const LABEL = $derived(/** @type {Record<string, string>} */ ({
        answered: 'answered',
        nothing: 'nothing to report',
        declined: 'declined',
        capped: 'ran out of turns',
        failed: 'failed',
        killed: 'stopped',
        lost: session.openDelegate ? 'lost: the Hub restarted' : 'lost: its page closed',
        expired: 'deleted after sitting idle',
    }))

    const summary = $derived.by(() => {
        const running = shown.filter((j) => j.status === 'running').length
        const done = shown.length - running
        return [running && `${running} working`, done && `${done} done`].filter(Boolean).join(' · ')
    })
</script>

{#if shown.length > 0}
    <div class="strip">
        <div class="head">⑂ delegates: {summary}</div>
        <div class="cards">
            {#each shown as job (job.name)}
                {@const swept = job.status === 'expired'}
                <button class="card" disabled={swept} title={swept ? `${job.name} was deleted after sitting idle, so there's nothing to open: ${job.task}` : `${job.name}: ${job.task}`} onclick={() => (session.openDelegate ? session.openDelegate(job.name) : studio.switchTo(job.name))}>
                    <span class="dot {job.status}"></span>
                    <span class="name">{job.name.split('.').at(-1)}</span>
                    {#if job.status === 'running'}<span class="time">{elapsed(now - job.started)}</span>{/if}
                    <span class="doing">{job.status === 'running' ? ((session.doing ?? doing)[job.name] ?? 'working') : (LABEL[job.status] ?? job.status)}</span>
                </button>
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
        grid-template-columns: auto 1fr auto;
        align-items: center;
        gap: 0.2rem 0.45rem;
        text-align: left;
        background: var(--surface);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: var(--round-sm);
        padding: 0.35rem 0.5rem;
        cursor: pointer;
        font-size: var(--size-sm);
    }
    .card:disabled {
        cursor: default;
        opacity: 0.7;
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
    .doing {
        grid-column: 2 / 4;
        color: var(--text-muted);
        font-size: var(--size-xs);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .dot {
        width: 0.5rem;
        height: 0.5rem;
        border-radius: 50%;
        background: var(--text-muted);
    }
    .dot.running {
        background: var(--accent);
        animation: pulse 1.2s ease-in-out infinite;
    }
    .dot.answered {
        background: var(--success);
    }
    .dot.failed,
    .dot.killed {
        background: var(--error);
    }
    .dot.lost,
    .dot.expired {
        background: var(--text-muted);
        opacity: 0.6;
    }
    .dot.capped,
    .dot.declined {
        background: var(--caution);
    }
    @keyframes pulse {
        50% {
            opacity: 0.35;
        }
    }
</style>
