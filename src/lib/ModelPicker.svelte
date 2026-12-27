<script>
    /**
     * A service's model, picked from its own list or typed: a text field
     * whose list, as you type, shows the models that match and what the
     * service says of them. Models that can't call tools (an agent's way
     * of working) are left out unless asked for. Any id typed stands,
     * listed or not.
     */
    import { errorText } from './errors.js'
    import ModelOption from './ModelOption.svelte'
    import { searchModels } from './openrouter-models.js'

    /** `load`: the list, asked for when it first opens.
     *  @type {{ value: string, service: string, load: () => Promise<import('./model-catalog.js').CatalogModel[]>, placeholder?: string }} */
    let { value = $bindable(), service, load, placeholder } = $props()

    /** @type {import('./model-catalog.js').CatalogModel[]} */
    let models = $state([])
    /** @type {string | null} */
    let failed = $state(null)
    let loaded = $state(false)
    let asked = false
    let open = $state(false)
    let all = $state(false)
    /** What's typed since the list opened: the list matches it, not the
     *  value it opened on. */
    let query = $state('')
    let active = $state(0)
    /** @type {HTMLInputElement | undefined} */
    let input = $state()

    const shown = $derived(searchModels(models, query, { all }))

    $effect(() => {
        void shown
        active = 0
    })

    function show() {
        query = ''
        open = true
        if (asked) return
        asked = true
        load()
            .then((m) => (models = m))
            .catch((e) => (failed = errorText(e)))
            .finally(() => (loaded = true))
    }

    /** @param {import('./model-catalog.js').CatalogModel} m */
    function pick(m) {
        value = m.id
        open = false
        input?.focus()
    }

    /** @param {KeyboardEvent} e */
    function onkeydown(e) {
        if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            show()
            e.preventDefault()
            return
        }
        if (!open) return
        if (e.key === 'ArrowDown') active = Math.min(active + 1, shown.length - 1)
        else if (e.key === 'ArrowUp') active = Math.max(active - 1, 0)
        else if (e.key === 'Enter' && shown[active]) pick(shown[active])
        else if (e.key === 'Escape') open = false
        else return
        e.preventDefault()
        e.stopPropagation()
    }

    /** @param {Event} e */
    function oninput(e) {
        query = /** @type {HTMLInputElement} */ (e.target).value
        open = true
    }

    /** Closes when the focus leaves the picker, not when it moves into
     *  its list. @param {FocusEvent} e */
    function onfocusout(e) {
        const to = /** @type {Node | null} */ (e.relatedTarget)
        if (to === null || !(/** @type {HTMLElement} */ (e.currentTarget)).contains(to)) open = false
    }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="picker" {onfocusout}>
    <input
        class="input"
        bind:this={input}
        bind:value
        {oninput}
        {onkeydown}
        onfocus={show}
        onclick={show}
        {placeholder}
        aria-label="Model"
        role="combobox"
        aria-expanded={open}
        aria-controls="model-list"
        aria-autocomplete="list"
        autocomplete="off"
        spellcheck="false"
    />
    {#if open}
        <div class="list" id="model-list" role="listbox" tabindex="-1">
            {#if !loaded}
                <p class="note">Loading {service}'s models…</p>
            {:else if failed !== null && models.length === 0}
                <p class="note">Couldn't load {service}'s list ({failed}). Type a model's id.</p>
            {:else if shown.length === 0}
                <p class="note">No model matches. Any id you type is used as it is.</p>
            {:else}
                {#each shown as m, i (m.id)}
                    <ModelOption model={m} active={i === active} selected={m.id === value} onActive={() => (active = i)} onPick={() => pick(m)} />
                {/each}
            {/if}
            {#if models.some((m) => m.tools === false)}
                <label class="all">
                    <input type="checkbox" bind:checked={all} onmousedown={(e) => e.stopPropagation()} />
                    Show models that can't call tools too
                </label>
            {/if}
        </div>
    {/if}
</div>

<style>
    .picker {
        position: relative;
    }
    .all input {
        accent-color: var(--accent);
    }
    .list {
        position: absolute;
        left: 0;
        right: 0;
        top: calc(100% + 0.25rem);
        z-index: 30;
        max-height: 18rem;
        overflow-y: auto;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: var(--round-md);
        box-shadow: var(--lift);
        padding: 0.25rem;
    }
    .note {
        font-size: var(--size-sm);
        color: var(--text-muted);
        margin: 0.4rem 0.5rem;
    }
    .all {
        display: flex;
        align-items: center;
        gap: 0.4rem;
        font-size: var(--size-xs);
        color: var(--text-muted);
        padding: 0.35rem 0.5rem 0.2rem;
        border-top: 1px solid var(--border);
        margin-top: 0.25rem;
    }
</style>
