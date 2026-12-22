<script>
    /**
     * Sessions kept elsewhere and not on this device yet, folded away: in
     * the GitHub repo this device syncs with, or on a Hub. Each downloads
     * on its own.
     */
    import SessionRow from './SessionRow.svelte'

    /**
     * `doing`: what's under way on a session, if anything, and `done` how
     * far along it is, from 0 to 1 (null while that isn't known).
     *
     * @type {{
     *   label: string,
     *   sessions: readonly { name: string, title?: string, updatedAt?: number }[],
     *   open?: boolean,
     *   disabled?: boolean,
     *   doing: (name: string) => string | undefined,
     *   done?: (name: string) => number | null | undefined,
     *   onDownload: (name: string) => unknown,
     *   children?: import('svelte').Snippet,
     * }} */
    let { label, sessions, open = $bindable(false), disabled = false, doing, done, onDownload, children } = $props()
</script>

<details class="sync-section" bind:open>
    <summary>{label} ({sessions.length})</summary>
    <ul>
        {#each sessions as s (s.name)}
            {@const title = s.title || 'Untitled'}
            <SessionRow {title} updatedAt={s.updatedAt} doing={doing(s.name)} done={done?.(s.name)}>
                {#snippet tools()}
                    <button class="tool download" {disabled} aria-label="Download {title}" title="Download to this device" onclick={() => onDownload(s.name)}>Download</button>
                {/snippet}
            </SessionRow>
        {/each}
    </ul>
    {@render children?.()}
</details>

<style>
    ul {
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
    }
    .sync-section {
        font-size: 0.85rem;
        color: var(--text-muted);
    }
    .sync-section:first-of-type {
        margin-top: 0.6rem;
    }
    .sync-section summary {
        cursor: pointer;
        padding: 0.25rem 0.5rem;
    }
</style>
