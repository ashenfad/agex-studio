<script>
    /**
     * The composer's model button: the model in use, and over it a search
     * of every provider's models. Any id can be typed within a source.
     */
    import { untrack, tick } from 'svelte'
    import { MediaQuery } from 'svelte/reactivity'
    import { errorText } from './errors.js'
    import AutoFold from './AutoFold.svelte'
    import ContextMeter from './ContextMeter.svelte'
    import { foldLabel } from './folding.js'
    import Flyout from './Flyout.svelte'
    import { isModelSpec } from './hub/protocol.js'
    import { matching } from './model-catalog.js'
    import ModelOption from './ModelOption.svelte'

    /** @type {{ session: import('./session-view.js').SessionView, source: import('./model-catalog.js').ModelSource, open?: boolean }} */
    let { session, source, open = $bindable(false) } = $props()
    const uid = $props.id()

    const phone = new MediaQuery('(max-width: 600px)')
    let editing = $state(false)
    const canEdit = $derived(!!source.folding && !source.why && !!(source.current || source.providers.length))
    function edit() {
        open = true
        editing = true
    }
    async function back() {
        editing = false
        await tick()
        const button = panel?.querySelector('.threshold')
        if (button instanceof HTMLElement) button.focus({ preventScroll: true })
    }
    let scope = $state('')
    const providers = $derived(source.providers.map(p => ({
        ...p, label: p.id === 'chatgpt' ? 'ChatGPT plan' : p.id === 'openai' ? 'OpenAI API' : p.label,
    })))
    const scoped = $derived(providers.find(p => p.id === scope))
    const visible = $derived(scoped ? [scoped] : providers)
    /** @param {string} spec */
    function describe(spec) {
        if (!spec) return 'Not configured'
        const [id, ...parts] = spec.split(':')
        return (providers.find(p => p.id === id)?.label ?? id) + ' · ' + parts.join(':')
    }

    let query = $state('')
    // Keep the keyboard target tied to its source as other catalogs arrive.
    let highlighted = $state('')
    let pageSize = $state(60)
    let choosing = $state(false)
    let problem = $state('')
    /** What each provider lists, or why it couldn't. Missing while asked.
     *  @type {Record<string, { models: import('./model-catalog.js').CatalogModel[], problem: string }>} */
    let lists = $state.raw({})
    /** @type {HTMLElement | undefined} */
    let panel = $state()
    /** @type {HTMLButtonElement | undefined} */
    let trigger = $state()

    const at = $derived(source.current.indexOf(':'))
    const using = $derived({ provider: source.current.slice(0, at), id: source.current.slice(at + 1) })
    const name = $derived(using.id.split('/').at(-1))
    const typed = $derived(query.trim())
    const label = $derived(providers.find(p => p.id === using.provider)?.label ?? using.provider)
    const compact = $derived(!typed && !scoped && providers.length > 1)
    const limit = $derived(compact ? 2 : pageSize)

    const groups = $derived(visible.map((provider) => {
        const list = lists[provider.id]
        // Keep explicit Hub suggestions even if the account list is down.
        // A stale selection stays visible without becoming a suggestion.
        const live = provider.id === 'chatgpt' && source.planSource
        const found = matching(provider, list?.models ?? [], typed, !live && provider.id === using.provider ? using.id : '')
        return { provider, problem: list?.problem ?? '', loading: !list, shown: found.slice(0, limit), more: Math.max(0, found.length - limit) }
    }))
    /** An id that isn't listed, on each provider it could be. */
    const asTyped = $derived.by(() => {
        const named = visible.find(({ id }) => typed.startsWith(id + ':'))
        const id = named ? typed.slice(named.id.length + 1) : typed
        if (id === '' || (!named && providers.some(p => typed.startsWith(p.id + ':'))) || groups.some(({ shown }) => shown.some((model) => model.id === id))) return []
        return (named ? [named] : visible).map((provider) => ({ provider, id })).filter(({ provider, id }) => isModelSpec(provider.id + ':' + id))
    })
    const unlisted = $derived(source.planSource && using.provider === 'chatgpt' && lists.chatgpt &&
        !lists.chatgpt.problem && !lists.chatgpt.models.some(m => m.id === using.id))
    const rows = $derived([
        ...groups.flatMap(({ provider, shown }) => shown.map(({ id }) => provider.id + ':' + id)),
        ...asTyped.map(({ provider, id }) => provider.id + ':' + id),
    ])

    const active = $derived(highlighted ? rows.indexOf(highlighted) : typed ? 0 : rows.indexOf(source.current))

    function resetView() {
        highlighted = ''
        pageSize = 60
        const list = panel?.querySelector('.list')
        if (list) list.scrollTop = 0
    }

    $effect(() => {
        if (!open) { editing = false; return }
        untrack(() => {
            scope = ''
            query = ''
            resetView()
            problem = ''
            if (!editing && !phone.current) panel?.querySelector('input')?.focus()
            source.refresh().catch((e) => (problem = `Couldn’t check the model. ${errorText(e)}`))
        })
    })
    const offersPlan = $derived(source.providers.some(p => p.id === 'chatgpt'))
    $effect(() => {
        if (!open || !source.planSource || !offersPlan) return
        let active = true
        const { chatgpt, ...others } = untrack(() => lists)
        lists = others
        source.list('chatgpt').then(
            (models) => { if (active) lists = { ...lists, chatgpt: { models, problem: '' } } },
            () => { if (active) lists = { ...lists, chatgpt: { models: [], problem: 'Check ChatGPT access in Hub Settings.' } } },
        )
        return () => { active = false }
    })
    $effect(() => {
        if (!open) return
        for (const { id, label } of source.providers) {
            if (id === 'chatgpt' && source.planSource) continue
            if (untrack(() => lists[id] && !lists[id].problem)) continue
            source.list(id).then(
                (models) => (lists = { ...lists, [id]: { models, problem: '' } }),
                (e) => (lists = { ...lists, [id]: { models: [], problem: `${label}’s list couldn’t be loaded (${errorText(e)}).` } }),
            )
        }
    })

    /** @param {string} id */
    async function show(id) {
        scope = id
        resetView()
        await tick()
        panel?.querySelector('select')?.focus({ preventScroll: true })
    }

    /** @param {string | null} spec */
    async function pick(spec) {
        if (choosing) return
        problem = ''
        if (spec !== source.current || source.inherited) {
            choosing = true
            try {
                await source.choose(spec)
            } catch (e) {
                problem = errorText(e)
                return
            } finally {
                choosing = false
            }
        }
        open = false
        await tick()
        trigger?.focus({ preventScroll: true })
    }

    /** @param {number} to */
    function move(to) {
        highlighted = rows[Math.max(0, Math.min(to, rows.length - 1))] ?? ''
        document.getElementById(`${uid}-${active}`)?.scrollIntoView({ block: 'nearest' })
    }

    /** @param {KeyboardEvent} e */
    function onkeydown(e) {
        if (e.key === 'ArrowDown') move(active + 1)
        else if (e.key === 'ArrowUp') move(active - 1)
        else if (e.key === 'Enter' && !e.isComposing) { if (rows[active]) void pick(rows[active]) }
        else return
        e.preventDefault()
    }
</script>

<ContextMeter {session} configure={canEdit ? edit : undefined} />
{#if source.current || source.providers.length > 0}
    <Flyout label={editing && source.folding ? 'Auto-fold' : 'Choose a model'} wide sheet={phone.current} bind:open>
        {#snippet button(props)}
            <button bind:this={trigger} class="model" class:named={!!name} class:missing={!source.available} {...props} disabled={source.why !== ''}
                aria-label={name ? `Model: ${name} via ${label}` : 'Choose a model'}
                title={source.why || (source.available ? describe(source.current) : 'This model is unavailable. Choose another.')}>
                {#if label}<span class="provider">{label}</span>{/if}
                <span class="name">{name || 'Choose a model'}</span>
                <svg class="chip" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <rect x="5" y="5" width="14" height="14" rx="2"></rect>
                    <rect x="9.5" y="9.5" width="5" height="5" rx="0.5"></rect>
                    <path d="M9 5V2M15 5V2M9 22v-3M15 22v-3M5 9H2M5 15H2M22 9h-3M22 15h-3"></path>
                </svg>
                <svg class="arrow" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>
            </button>
        {/snippet}
        {#if editing && source.folding}
            <AutoFold {source} policy={source.folding} {back} />
        {:else}
            {@render models()}
        {/if}
    </Flyout>

    {#snippet models()}
        <div class="panel" bind:this={panel}>
            <input
                class="input"
                bind:value={query}
                oninput={resetView}
                {onkeydown}
                placeholder={scoped ? `Search ${scoped.label} or enter an ID` : 'Search models or enter an ID'}
                aria-label="Search models"
                role="combobox"
                aria-expanded="true"
                aria-controls="{uid}-list"
                aria-activedescendant={rows[active] ? `${uid}-${active}` : undefined}
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
            />
            {#if providers.length > 1}
                <select class="input" aria-label="Filter by provider" value={scoped?.id ?? ''}
                    onchange={e => show(e.currentTarget.value)}>
                    <option value="">All providers</option>
                    {#each providers as provider (provider.id)}
                        <option value={provider.id}>{provider.label}</option>
                    {/each}
                </select>
            {/if}
            {#if !source.available && source.current}<p class="warn" role="alert">{source.current} is unavailable. Choose another to continue.</p>{/if}
            {#if unlisted && source.available}<p class="warn" role="status">{using.id} is no longer listed by ChatGPT. Your selection is unchanged.</p>{/if}
            {#if problem}<p class="warn" role="alert">{problem}</p>{/if}
            <div class="results">
                <div class="list" id="{uid}-list" role="listbox" tabindex="-1" aria-label="Models" aria-busy={choosing}>
                    {#each groups as { provider, shown, more, loading, problem: missing }, g (provider.id)}
                        {@const before = groups.slice(0, g).reduce((n, group) => n + group.shown.length, 0)}
                        {#if shown.length > 0 || !typed}
                            <div role="group" aria-label={provider.label}>
                                {#if !scoped}
                                    <h3>
                                        {provider.label}
                                        {#if compact && more}
                                            <button type="button" aria-label="All models from {provider.label}" onclick={() => show(provider.id)}>All {more + shown.length} ›</button>
                                        {/if}
                                    </h3>
                                {/if}
                                {#each shown as model, i (model.id)}
                                    {@const spec = provider.id + ':' + model.id}
                                    <ModelOption {model} id="{uid}-{before + i}" active={active === before + i} selected={spec === source.current} onActive={() => (highlighted = spec)} onPick={() => void pick(spec)} />
                                {/each}
                                {#if missing}<p>{missing}</p>{:else if loading}<p>Loading its models…</p>{:else if !shown.length}<p>No models listed. Enter a model ID.</p>{/if}
                            </div>
                        {/if}
                    {/each}
                    {#each asTyped as { provider, id }, i (provider.id)}
                        {@const row = rows.length - asTyped.length + i}
                        <button type="button" class="typed" class:active={active === row} id="{uid}-{row}" role="option" aria-selected="false" tabindex="-1"
                            onmousedown={(e) => e.preventDefault()} onmousemove={() => (highlighted = rows[row])} onclick={() => void pick(provider.id + ':' + id)}>
                            Use “{id}” on {provider.label}
                        </button>
                    {/each}
                    {#if typed && rows.length === 0}<p>No model matches.</p>{/if}
                </div>
                {#if !compact && groups.some(group => group.more)}
                    <button class="reset" type="button" onclick={() => (pageSize += 60)}>Show more models</button>
                {/if}
            </div>
            {#if source.inherited !== undefined}
                <div class="default">
                    <div>
                        <strong>{source.inherited ? 'Following default' : 'Default'}</strong>
                        <span title={source.defaultModel}>{describe(source.defaultModel)}</span>
                    </div>
                    {#if !source.inherited}
                        <button type="button" class="reset" disabled={choosing} onclick={() => pick(null)}>Use default</button>
                    {/if}
                </div>
            {/if}
            {#if source.folding}
                <button type="button" class="threshold" disabled={!canEdit || choosing} onclick={edit}>
                    <strong>Auto-fold</strong>
                    <span>{source.folding.override === null ? 'Default · ' : ''}{foldLabel(source.folding.effective)}</span>
                    <span aria-hidden="true">›</span>
                </button>
            {/if}
            <p>{source.note}</p>
        </div>
    {/snippet}
{/if}

<style>
    .model {
        display: flex;
        align-items: center;
        gap: 0.3rem;
        min-width: 0;
        height: 2rem;
        padding: 0 0.5rem;
        background: none;
        border: none;
        border-radius: var(--round-lg);
        color: var(--text-muted);
        font: inherit;
        font-size: var(--size-sm);
        cursor: pointer;
    }
    .model span {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        max-width: 11rem;
    }
    .model .provider {
        color: var(--text);
        font-weight: 550;
        flex-shrink: 0;
        max-width: min(9rem, 75%);
    }
    .model svg { flex-shrink: 0; }
    .chip { display: none; }
    /* A split desktop pane can be as narrow as a phone. Keep the initial
       "Choose a model" prompt visible until a model has been chosen. */
    @container composer (width > 34rem) {
        .model .provider + .name::before { content: '· '; }
    }
    @container composer (max-width: 34rem) {
        .model .provider { display: none; }
    }
    @container composer (max-width: 24rem) {
        .model.named {
            flex-shrink: 0;
            justify-content: center;
            width: 2.3rem;
            height: 2.3rem;
            padding: 0;
        }
        .named .name, .named .arrow { display: none; }
        .named .chip { display: block; }
    }
    .model:hover:enabled {
        color: var(--text);
        background: var(--surface-hover);
    }
    .model:disabled {
        opacity: 0.6;
        cursor: default;
    }
    .model.missing, .model.missing .provider {
        color: var(--caution);
    }
    .panel {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        min-height: 0;
    }
    h3, .default {
        display: flex;
        align-items: center;
        font-size: var(--size-sm);
    }
    select.input {
        width: 100%;
        min-width: 0;
        cursor: pointer;
    }
    .reset, h3 button {
        border: none;
        background: none;
        padding: .4rem .55rem;
        color: var(--accent);
        font: inherit;
        font-weight: 550;
        white-space: nowrap;
        cursor: pointer;
        outline-offset: -2px;
    }
    .reset:hover, h3 button:hover { background: var(--surface-hover); }
    .default {
        padding: .55rem .5rem 0;
        justify-content: space-between;
        gap: .5rem;
        border-top: 1px solid var(--border);
    }
    .threshold {
        display: flex;
        align-items: center;
        gap: .6rem;
        padding: .48rem .5rem;
        background: none;
        border: 0;
        border-top: 1px solid var(--border);
        color: var(--text);
        font: inherit;
        font-size: var(--size-sm);
        cursor: pointer;
    }
    .threshold:hover { background: var(--surface-hover); }
    .threshold span { color: var(--text-muted); }
    .threshold strong { margin-right: auto; }
    .threshold span:last-child { color: var(--accent); font-size: 1.25rem; line-height: 1; }
    .default div { min-width: 0; }
    .default span {
        display: block;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        color: var(--text-muted);
    }
    .results {
        display: flex;
        flex-direction: column;
        min-height: 0;
    }
    .list {
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        scroll-padding-top: 2.5rem;
    }
    .list > div + div {
        border-top: 1px solid var(--border);
        margin-top: .35rem;
    }
    h3 {
        position: sticky;
        top: 0;
        background: var(--surface);
        justify-content: space-between;
        padding: 0 .5rem;
        min-height: 2rem;
        font-family: inherit;
        font-weight: 650;
    }
    @media (max-width: 600px) {
        .panel, .results, .list { flex: 1; }
        .input { font-size: 1rem; flex-shrink: 0; min-height: 44px; }
        .threshold, .reset, h3 button, .panel .typed { min-height: 44px; }
    }
    p {
        color: var(--text-muted);
        font-size: var(--size-xs);
        padding: 0 0.5rem;
        overflow-wrap: anywhere;
    }
    .warn {
        color: var(--caution);
        font-size: var(--size-sm);
    }
    .typed {
        display: block;
        width: 100%;
        background: none;
        border: none;
        border-radius: var(--round-sm);
        color: var(--text);
        font: inherit;
        text-align: left;
        overflow-wrap: anywhere;
        padding: 0.4rem 0.5rem;
        cursor: pointer;
    }
    .typed.active {
        background: var(--surface-hover);
    }
</style>
