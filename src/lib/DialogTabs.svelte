<script>
    /** A dialog's tabs, which the arrow keys, Home and End move between.
     *  `id` names the panel they control: `<id>-panel`. */

    /** @type {{ label: string, id: string, tabs: readonly (readonly [id: string, label: string])[], tab: string, onTab: (tab: any) => void }} */
    let { label, id: dialog, tabs, tab, onTab } = $props()

    /** @param {KeyboardEvent & { currentTarget: HTMLButtonElement }} event @param {number} index */
    function tabKey(event, index) {
        const count = tabs.length
        const next = {
            ArrowLeft: (index + count - 1) % count,
            ArrowRight: (index + 1) % count,
            Home: 0,
            End: count - 1,
        }[event.key]
        if (next === undefined) return
        event.preventDefault()
        onTab(tabs[next][0])
        event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
    }
</script>

<div class="tabs" role="tablist" aria-label={label}>
    {#each tabs as [id, name], index (id)}
        <button
            type="button"
            role="tab"
            class="tab"
            class:on={tab === id}
            id={dialog + '-' + id}
            aria-controls={dialog + '-panel'}
            aria-selected={tab === id}
            tabindex={tab === id ? 0 : -1}
            onclick={() => onTab(id)}
            onkeydown={(e) => tabKey(e, index)}
        >{name}</button>
    {/each}
</div>

<style>
    .tabs {
        display: flex;
        flex-wrap: wrap;
        gap: 0 0.85rem;
    }
    .tab {
        background: none;
        border: none;
        border-bottom: 2px solid transparent;
        border-radius: 0;
        color: var(--text-muted);
        padding: 0.2rem 0 0.45rem;
        font: inherit;
        font-size: var(--size-md);
        cursor: pointer;
    }
    .tab.on {
        color: var(--text);
        border-bottom-color: var(--text);
        font-weight: 550;
    }
    @media (max-width: 30rem) {
        .tabs {
            column-gap: 0.6rem;
        }
        .tab {
            font-size: var(--size-sm);
        }
    }
</style>
