<script>
    /**
     * A call that ran on in the background, ended: how and after how
     * long, on one line that opens to what it returned. A call whose
     * change no longer applied to the session says it is held, and its
     * result says where.
     */
    /** @type {{ end: import('./notes.js').CallEnd }} */
    let { end } = $props()

    const HOW = { finished: 'finished', error: 'ended with an error', stopped: 'was stopped', failed: 'failed' }
</script>

<details class="end {end.how}" class:held={end.held !== null}>
    <summary>
        <span class="tool">{end.tool}</span>
        <span class="command">{end.command}</span>
        {#if end.held !== null}
            <span class="how kept" title={`Its change wasn't applied to the session: it is held on session ${end.held}. Open the call to see why.`}>held after {end.took}</span>
        {:else}
            <span class="how">{HOW[end.how]} after {end.took}</span>
        {/if}
    </summary>
    {#if end.body.trim() !== ''}
        <pre>{end.body}</pre>
    {/if}
</details>

<style>
    .end {
        background: var(--surface);
        border: 1px solid var(--border);
        border-left: 3px solid var(--success);
        border-radius: var(--round-sm);
        margin: 0.3rem 0;
        font-size: var(--size-md);
    }
    .end.error,
    .end.failed {
        border-left-color: var(--error);
    }
    .end.stopped {
        border-left-color: var(--text-muted);
    }
    .end.held {
        border-left-color: var(--caution);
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
    .tool {
        font-weight: 600;
    }
    .command {
        color: var(--text-muted);
        font-family: var(--font-mono);
        font-size: var(--size-sm);
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 0;
    }
    .how {
        margin-left: auto;
        color: var(--text-muted);
        font-size: var(--size-sm);
        flex-shrink: 0;
    }
    .kept {
        color: var(--caution);
    }
    pre {
        margin: 0;
        padding: 0.4rem 0.6rem 0.5rem;
        border-top: 1px solid var(--border);
        font-size: var(--size-xs);
        white-space: pre-wrap;
        word-break: break-word;
        max-height: 20rem;
        overflow: auto;
    }
</style>
