<script>
    /**
     * The composer's model button: the model in use, and over it a search
     * of every provider's models. Any id can be typed. In a narrow
     * composer the model in use is an icon.
     */
    import { untrack } from 'svelte'
    import { errorText } from './errors.js'
    import Flyout from './Flyout.svelte'
    import { isModelSpec } from './hub/protocol.js'
    import { matching } from './model-catalog.js'
    import ModelOption from './ModelOption.svelte'

    /** @type {{ source: import('./model-catalog.js').ModelSource, open?: boolean }} */
    let { source, open = $bindable(false) } = $props()
    const uid = $props.id()

    let query = $state('')
    let active = $state(0)
    let choosing = $state(false)
    let problem = $state('')
    /** What each provider lists, or why it couldn't. Missing while asked.
     *  @type {Record<string, { models: import('./model-catalog.js').CatalogModel[], problem: string }>} */
    let lists = $state.raw({})
    /** @type {HTMLElement | undefined} */
    let panel = $state()

    const at = $derived(source.current.indexOf(':'))
    const using = $derived({ provider: source.current.slice(0, at), id: source.current.slice(at + 1) })
    const name = $derived(using.id.split('/').at(-1))
    const typed = $derived(query.trim())
    /** With nothing typed, a few of each provider's. */
    const limit = $derived(typed ? 40 : source.providers.length > 1 ? 6 : 40)

    const groups = $derived(source.providers.map((provider) => {
        const list = lists[provider.id]
        // Keep explicit Hub suggestions even if the account list is down.
        // A stale selection stays visible without becoming a suggestion.
        const live = provider.id === 'chatgpt' && source.planSource
        const found = matching(provider, list?.models ?? [], typed, !live && provider.id === using.provider ? using.id : '')
        return { provider, problem: list?.problem ?? '', loading: !list, shown: found.slice(0, limit), more: Math.max(0, found.length - limit) }
    }))
    /** An id that isn't listed, on each provider it could be. */
    const asTyped = $derived.by(() => {
        const named = source.providers.find(({ id }) => typed.startsWith(id + ':'))
        const id = named ? typed.slice(named.id.length + 1) : typed
        if (id === '' || groups.some(({ shown }) => shown.some((model) => model.id === id))) return []
        return (named ? [named] : source.providers).map((provider) => ({ provider, id })).filter(({ provider, id }) => isModelSpec(provider.id + ':' + id))
    })
    const unlisted = $derived(source.planSource && using.provider === 'chatgpt' && lists.chatgpt &&
        !lists.chatgpt.problem && !lists.chatgpt.models.some(m => m.id === using.id))
    const rows = $derived([
        ...groups.flatMap(({ provider, shown }) => shown.map(({ id }) => provider.id + ':' + id)),
        ...asTyped.map(({ provider, id }) => provider.id + ':' + id),
    ])

    $effect(() => {
        if (!open) return
        untrack(() => {
            query = ''
            active = 0
            problem = ''
            panel?.querySelector('input')?.focus()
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
    }

    /** @param {number} to */
    function move(to) {
        active = Math.max(0, Math.min(to, rows.length - 1))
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

{#if source.current || source.providers.length > 0}
    <Flyout label="Choose a model" wide bind:open>
        {#snippet button(props)}
            <button class="model" class:named={name} class:missing={!source.available} {...props} disabled={source.why !== ''} aria-label="Model: {name || 'none'}" title={source.why || (source.available ? `Model: ${source.current}` : 'This model is unavailable. Choose another.')}>
                <span>{name || 'Choose a model'}</span>
                <svg class="chip" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"></rect><rect x="9.5" y="9.5" width="5" height="5" rx="0.5"></rect><path d="M9 5V2M15 5V2M9 22v-3M15 22v-3M5 9H2M5 15H2M22 9h-3M22 15h-3"></path></svg>
                <svg class="arrow" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>
            </button>
        {/snippet}
        <div class="panel" bind:this={panel}>
            <input
                class="input"
                bind:value={query}
                oninput={() => (active = 0)}
                {onkeydown}
                placeholder="Search models or enter an ID"
                aria-label="Search models"
                role="combobox"
                aria-expanded="true"
                aria-controls="{uid}-list"
                aria-activedescendant="{uid}-{active}"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
            />
            {#if !source.available}<p class="warn" role="alert">{source.current} is unavailable on this Hub. Choose another to continue.</p>{/if}
            {#if unlisted && source.available}<p class="warn" role="status">{using.id} is no longer listed by ChatGPT. Your selection is unchanged.</p>{/if}
            {#if problem}<p class="warn" role="alert">{problem}</p>{/if}
            <div class="list" id="{uid}-list" role="listbox" tabindex="-1" aria-label="Models" aria-busy={choosing}>
                {#each groups as { provider, shown, more, loading, problem: missing }, g (provider.id)}
                    {@const before = groups.slice(0, g).reduce((n, group) => n + group.shown.length, 0)}
                    {#if shown.length > 0 || !typed}
                        <div role="group" aria-labelledby="{uid}-{provider.id}">
                            <h3 id="{uid}-{provider.id}">{provider.label}</h3>
                            {#each shown as model, i (model.id)}
                                {@const spec = provider.id + ':' + model.id}
                                <ModelOption {model} id="{uid}-{before + i}" active={active === before + i} selected={spec === source.current} onActive={() => (active = before + i)} onPick={() => void pick(spec)} />
                            {/each}
                            {#if missing}<p>{missing}</p>{:else if loading}<p>Loading its models…</p>{:else if more}<p>{more} more. Type to search.</p>{/if}
                        </div>
                    {/if}
                {/each}
                {#each asTyped as { provider, id }, i (provider.id)}
                    {@const row = rows.length - asTyped.length + i}
                    <button type="button" class="typed" class:active={active === row} id="{uid}-{row}" role="option" aria-selected="false" tabindex="-1"
                        onmousedown={(e) => e.preventDefault()} onmousemove={() => (active = row)} onclick={() => void pick(provider.id + ':' + id)}>
                        Use “{id}” on {provider.label}
                    </button>
                {/each}
                {#if typed && rows.length === 0}<p>No model matches.</p>{/if}
            </div>
            {#if source.inherited !== undefined}
                <div class="default">
                    <span>{source.inherited ? 'Following default' : 'Session override'}</span>
                    {#if !source.inherited}
                        <button type="button" class="btn secondary small" disabled={choosing} onclick={() => pick(null)}>Use default</button>
                    {/if}
                </div>
            {/if}
            <p>{source.note}</p>
        </div>
    </Flyout>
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
        max-width: 11rem;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .model svg {
        flex-shrink: 0;
    }
    .chip {
        display: none;
    }
    /* a phone's width, or a chat dragged as narrow. With no model chosen it keeps its words */
    @container composer (max-width: 24rem) {
        .model.named {
            flex-shrink: 0;
            justify-content: center;
            width: 1.9rem;
            height: 1.9rem;
            padding: 0;
        }
        .named span,
        .named .arrow {
            display: none;
        }
        .named .chip {
            display: block;
        }
    }
    .model:hover:enabled {
        color: var(--text);
        background: var(--surface-hover);
    }
    .model:disabled {
        opacity: 0.6;
        cursor: default;
    }
    .model.missing {
        color: var(--caution);
    }
    .panel {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        min-height: 0;
    }
    .default {
        display: flex;
        justify-content: space-between;
        align-items: center;
        font-size: var(--size-sm);
        padding: 0 .5rem;
    }
    .list {
        overflow-y: auto;
        min-height: 0;
    }
    h3 {
        font: inherit;
        font-size: var(--size-xs);
        color: var(--text-muted);
        padding: 0.4rem 0.5rem 0.15rem;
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
