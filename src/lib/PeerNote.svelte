<script>
    /**
     * A note another session's agent left for this one: who from and its
     * first line, opening to the whole. One the agent hasn't read says so,
     * in `waiting`.
     */
    /** @type {{ from: string, text: string, waiting?: string }} */
    let { from, text, waiting = '' } = $props()
</script>

<details class="peer" class:waiting={!!waiting}>
    <summary>
        <span class="from">✉ {from}</span>
        <span class="first">{text.trim().split('\n')[0]}</span>
        {#if waiting}<span class="when">{waiting}</span>{/if}
    </summary>
    <div class="text">{text}</div>
</details>

<style>
    .peer {
        flex-shrink: 0;
        background: var(--surface);
        border: 1px solid var(--border);
        border-left: 3px solid var(--accent);
        border-radius: var(--round-sm);
        margin: 0.3rem 0;
        font-size: var(--size-md);
    }
    .waiting {
        border-style: dashed;
        border-left-style: solid;
    }
    summary {
        display: flex;
        gap: 0.45rem;
        align-items: baseline;
        padding: 0.4rem 0.6rem;
        cursor: pointer;
        overflow: hidden;
        white-space: nowrap;
    }
    .from {
        font-weight: 600;
        max-width: 40%;
        flex-shrink: 0;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .first {
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 0;
    }
    .when {
        margin-left: auto;
        color: var(--text-muted);
        font-size: var(--size-sm);
        flex-shrink: 0;
    }
    .text {
        padding: 0.4rem 0.6rem 0.5rem;
        border-top: 1px solid var(--border);
        white-space: pre-wrap;
        word-break: break-word;
        max-height: 20rem;
        overflow: auto;
    }
</style>
