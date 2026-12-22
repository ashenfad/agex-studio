<script>
    /** Which of the Hub's models a session uses. */
    import { onMount } from 'svelte'
    import { SessionModel } from './session-model.svelte.js'

    /** @type {{ hub: import('./remote.js').RemoteHub, name: string, onSaved: () => void }} */
    let { hub, name, onSaved } = $props()
    // the parent keys this by connection and session
    // svelte-ignore state_referenced_locally
    const view = new SessionModel(hub, name)
    const options = $derived(view.options)

    async function refresh() {
        if (document.hidden) return
        await view.refresh()
        if (!view.draft && !view.saving) view.edit()
    }

    async function save() {
        await view.save()
        if (view.problem) return
        view.edit()
        onSaved()
    }

    onMount(() => {
        void refresh()
        const timer = setInterval(refresh, 5000)
        return () => {
            clearInterval(timer)
            view.close()
        }
    })
</script>

<svelte:window onfocus={refresh} />

{#if options && view.draft}
    <p>This session uses <strong>{options.current}</strong>.</p>
    {#if !options.available}<p role="alert">This model is unavailable. Choose a replacement to continue.</p>{/if}
    <label>Provider
        <select class="input" disabled={view.saving} value={view.draft.provider}
            onchange={(event) => {
                if (!view.draft) return
                view.draft.provider = event.currentTarget.value
                view.draft.model = view.provider?.models[0] ?? ''
            }}>
            {#if !view.provider}<option value="" disabled>Choose a provider</option>{/if}
            {#each options.providers as row (row.id)}<option value={row.id}>{row.label}</option>{/each}
        </select>
    </label>
    <label>Model ID
        <input class="input" disabled={!view.provider || view.saving} bind:value={view.draft.model}
            aria-invalid={view.invalid} autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="Enter a model ID" />
    </label>
    {#if view.invalid}<p role="alert">Enter a valid model ID without a URL or spaces.</p>{/if}
    {#if view.provider?.models.length}
        <div class="suggestions" role="group" aria-label="Suggested models">
            {#each view.provider.models as model (model)}
                <button class="btn secondary" disabled={view.saving} aria-pressed={view.draft.model === model}
                    onclick={() => { if (view.draft) view.draft.model = model }}>
                    {model}{view.provider.id + ':' + model === options.defaultModel ? ' · Hub default' : ''}
                </button>
            {/each}
        </div>
    {/if}
    <p>A change applies to this session’s next turns and its scheduled work.</p>
    {#if view.problem}<p role="alert">{view.problem}</p>{/if}
    {#if view.readError}
        <p role="alert">Couldn’t check the model. {view.readError}</p>
    {:else if view.stale}
        <p role="alert">The model was changed somewhere else. Check the current one before saving.</p>
    {/if}
    {#if view.stale && !view.readError}
        <button class="btn" onclick={() => {
            if (view.draft && options) view.draft.revision = options.revision
            view.problem = ''
        }}>Keep my choice</button>
    {:else}
        <button class="btn" disabled={!view.canSave} onclick={save}>{view.saving ? 'Saving…' : 'Save model'}</button>
    {/if}
{:else if view.readError}
    <p role="alert">Couldn’t check the model. {view.readError}</p>
{:else}
    <p role="status">Checking the model…</p>
{/if}

<style>
    p { color: var(--text-muted); font-size: 0.9rem; line-height: 1.45; overflow-wrap: anywhere; }
    strong { color: var(--text); }
    [role='alert'] { color: var(--caution); }
    label { display: grid; gap: 0.35rem; font-size: 0.9rem; }
    .suggestions { display: flex; flex-wrap: wrap; gap: 0.35rem; max-height: 8rem; overflow-y: auto; flex-shrink: 0; }
    .suggestions button { overflow-wrap: anywhere; padding: 0.35rem 0.55rem; font-size: 0.85rem; }
    .suggestions button[aria-pressed='true'] { background: var(--input-bg); }
    .btn:not(.secondary) { align-self: flex-start; }
</style>
