<script>
    /** @type {{ done: number | null | undefined, compact?: boolean, behind?: boolean }} */
    let { done, compact = false, behind = false } = $props()

    // The byte count is an estimate. Verification and publication come last.
    const percent = $derived(done != null && done < 1 ? Math.floor(done * 100) : undefined)
    const label = $derived(done === 1 ? 'Finishing…' : percent === undefined ? 'Updating session…' : `Updating session · ${percent}%`)
</script>

{#if done !== undefined}
    <span role="progressbar" aria-label={label} aria-valuenow={percent} title={label}>
        {compact ? (percent === undefined ? '…' : `${percent}%`) : label}
    </span>
{:else if behind}
    <span class="behind" role="status">Copy may be behind</span>
{/if}

<style>
    span {
        color: var(--accent);
        font-size: var(--size-xs);
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
    }
    .behind {
        color: var(--text-muted);
    }
</style>
