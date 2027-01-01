<script>
    /** A model in a picker's list: its name, id and what its provider says
     *  of it. @type {{ model: import('./model-catalog.js').CatalogModel, id?: string, active: boolean, selected: boolean, onActive: () => void, onPick: () => void }} */
    let { model: m, id, active, selected, onActive, onPick } = $props()
    import { contextLabel, priceLabel } from './openrouter-models.js'
</script>

<button
    type="button"
    class="option"
    class:active
    class:named={m.name !== m.id}
    {id}
    role="option"
    aria-selected={selected}
    tabindex="-1"
    onmousedown={(e) => e.preventDefault()}
    onmousemove={onActive}
    onclick={onPick}
>
    <span class="name">{m.name}</span>
    {#if m.name !== m.id}<span class="id">{m.id}</span>{/if}
    <span class="facts">
        {#if m.context !== null}<span title="Context window">{contextLabel(m.context)}</span>{/if}
        {#if m.input !== null}<span title="Per million tokens, in / out">{priceLabel(m.input)} / {priceLabel(m.output)}</span>{/if}
        {#if m.images}<span class="tag" title="Takes images">images</span>{/if}
        {#if m.tools === false}<span class="tag warn" title="Can't call tools: the agent can't work with it">no tools</span>{/if}
        {#if selected}<span class="check" title="In use" aria-hidden="true">✓</span>{/if}
    </span>
</button>

<style>
    .option {
        display: grid;
        grid-template-columns: 1fr auto;
        gap: 0.1rem 0.6rem;
        width: 100%;
        text-align: left;
        background: none;
        border: none;
        border-radius: var(--round-sm);
        color: var(--text);
        font: inherit;
        padding: 0.35rem 0.5rem;
        cursor: pointer;
    }
    .option[aria-selected="true"] {
        color: var(--accent);
        background: color-mix(in srgb, var(--accent) 10%, transparent);
    }
    .check { color: var(--accent); font-weight: 700; }
    @media (max-width: 600px) {
        .option { min-height: 44px; align-content: center; }
    }
    .option.active:not([aria-selected="true"]) {
        background: var(--surface-hover);
    }
    .name {
        font-size: var(--size-md);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .named .name {
        grid-column: 1 / -1;
    }
    .facts {
        display: flex;
        gap: 0.45rem;
        font-size: var(--size-xs);
        color: var(--text-muted);
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
    }
    .id {
        font-size: var(--size-xs);
        color: var(--text-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .tag {
        border: 1px solid var(--border);
        border-radius: var(--round-sm);
        padding: 0 0.3rem;
    }
    .tag.warn {
        color: var(--caution);
    }
</style>
