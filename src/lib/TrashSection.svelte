<script>
    /** Sessions in the trash, folded away: each restorable until the
     *  trash is emptied, which asks first. */
    import SessionRow from './SessionRow.svelte'

    /** @type {{
     *   sessions: readonly { name: string, title?: string }[],
     *   doing: (name: string) => string | undefined,
     *   emptying?: string,
     *   disabled?: boolean,
     *   onRestore: (name: string) => unknown,
     *   onEmpty: () => Promise<unknown>,
     * }}
     *   `emptying`: what's under way while it's being emptied */
    let { sessions, doing, emptying, disabled = false, onRestore, onEmpty } = $props()

    let asking = $state(false)
</script>

<details class="sync-section">
    <summary>Trash ({sessions.length})</summary>
    <ul>
        {#each sessions as t (t.name)}
            <SessionRow title={t.title || 'Untitled'} doing={doing(t.name)}>
                {#snippet badges()}
                    {#if !doing(t.name)}
                        <button class="small" disabled={disabled || emptying !== undefined} onclick={() => onRestore(t.name)}>Restore</button>
                    {/if}
                {/snippet}
            </SessionRow>
        {/each}
    </ul>
    <div class="menu">
        {#if emptying}
            <span class="under-way" role="status">{emptying}</span>
        {:else if asking}
            <span>Delete these for good, on every device?</span>
            <button class="danger" {disabled} onclick={() => onEmpty().then(() => (asking = false))}>Empty the trash</button>
            <button onclick={() => (asking = false)}>Keep</button>
        {:else}
            <button {disabled} onclick={() => (asking = true)}>Empty the trash…</button>
        {/if}
    </div>
</details>

<style>
    .sync-section {
        font-size: var(--size-md);
        color: var(--text-muted);
    }
    .sync-section:first-of-type {
        margin-top: 0.6rem;
    }
    .sync-section summary {
        cursor: pointer;
        padding: 0.25rem 0.5rem;
    }
    ul {
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
    }
    .menu {
        width: 100%;
        display: flex;
        flex-wrap: wrap;
        gap: 0.3rem;
        padding: 0.3rem 0.5rem 0.5rem;
        font-size: var(--size-sm);
    }
    .menu button {
        background: var(--surface);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: var(--round-sm);
        padding: 0.2rem 0.5rem;
        cursor: pointer;
    }
    .menu .danger {
        border-color: var(--error);
        color: var(--error);
    }
    .small {
        background: var(--surface);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: var(--round-sm);
        padding: 0.15rem 0.5rem;
        font-size: var(--size-xs);
        cursor: pointer;
        margin-right: 0.4rem;
    }
</style>
