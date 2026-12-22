<script>
    import { onMount } from 'svelte'
    import Dialog from '../Dialog.svelte'
    import { SessionModel } from './session-model.svelte.js'

    /** @type {{ hub: import('./remote.js').RemoteHub, name: string }} */
    let { hub, name } = $props()
    const view = $derived(new SessionModel(hub, name))
    const options = $derived(view.options)
    const label = $derived(view.saving ? 'Saving…' : view.readError ? 'Retry model check' : options?.current || 'Loading…')
    const unavailable = $derived(options && !options.available)

    function refresh() {
        if (!document.hidden) void view.refresh()
    }
    onMount(() => {
        const current = view
        refresh()
        const timer = setInterval(refresh, 5000)
        return () => {
            clearInterval(timer)
            current.close()
        }
    })
</script>

<svelte:window onfocus={refresh} />
<svelte:document onvisibilitychange={refresh} />

<button class="trigger" class:warning={unavailable || view.readError}
    aria-label={'Session model · ' + (unavailable ? 'Unavailable · ' : '') + label}
    title={view.readError || label} aria-haspopup="dialog"
    disabled={view.saving || (!options && !view.readError)}
    onclick={() => { view.edit(); refresh() }}>
    {#if unavailable}Unavailable · {/if}<span>{label}</span> ▾
</button>

{#if !view.draft && (view.problem || view.readError)}
    <p role="alert">{view.problem || view.readError}</p>
{/if}
{#if view.draft && options}
    <Dialog label="Session model" onClose={() => { view.draft = null }}>
        <p>Current · <strong>{options.current}</strong></p>
        {#if unavailable}
            <p role="alert">This model is unavailable. Choose a replacement to continue.</p>
        {/if}
        <p>Changes apply to future turns and scheduled work in this session. Your chat history stays here.</p>

        <label>Provider
            <select class="input" disabled={view.saving} value={view.draft.provider}
                onchange={event => {
                    if (!view.draft) return
                    view.draft.provider = event.currentTarget.value
                    view.draft.model = view.provider?.models[0] ?? ''
                }}>
                {#if !view.provider}<option value="" disabled>Choose a provider</option>{/if}
                {#each options.providers as row}
                    <option value={row.id}>{row.label}</option>
                {/each}
            </select>
        </label>
        <label>Model ID
            <input class="input" disabled={!view.provider || view.saving} bind:value={view.draft.model}
                aria-invalid={view.invalid} autocomplete="off" spellcheck="false" autocapitalize="off"
                placeholder="Enter a model ID" />
        </label>
        {#if view.invalid}
            <p role="alert">Enter a valid model ID without a URL or spaces.</p>
        {/if}
        {#if view.provider?.models.length}
            <div class="suggestions" role="group" aria-label="Suggested models">
                {#each view.provider.models as model}
                    <button class="btn secondary" disabled={view.saving}
                        aria-pressed={view.draft.model === model}
                        onclick={() => { if (view.draft) view.draft.model = model }}>
                        {model}{view.provider.id + ':' + model === options.defaultModel ? ' · Hub default' : ''}
                    </button>
                {/each}
            </div>
        {/if}

        {#if view.problem}<p role="alert">{view.problem}</p>{/if}
        {#if view.readError}
            <p role="alert">Couldn’t check the model · {view.readError}</p>
        {:else if view.stale}
            <p role="alert">The Hub selection changed. Review the current model before saving.</p>
        {/if}
        {#snippet actions()}
            <button class="btn secondary" onclick={() => { view.draft = null }}>
                {view.saving ? 'Close' : 'Cancel'}
            </button>
            {#if view.stale && !view.readError}
                <button class="btn" onclick={() => {
                    if (view.draft && options) view.draft.revision = options.revision
                    view.problem = ''
                }}>Keep my draft</button>
            {:else}
                <button class="btn" disabled={!view.canSave} onclick={() => view.save()}>
                    {view.saving ? 'Saving…' : 'Save model'}
                </button>
            {/if}
        {/snippet}
    </Dialog>
{/if}

<style>
    .trigger {
        display: flex;
        gap: .35rem;
        align-items: center;
        min-width: 0;
        max-width: 45%;
        background: transparent;
        border: 1px solid var(--border);
        border-radius: 6px;
        color: #b6d8ff;
        padding: .4rem .6rem;
        font: inherit;
        font-size: .82rem;
        cursor: pointer;
    }
    .trigger:hover, .suggestions button[aria-pressed=true] { background: var(--input-bg); }
    .trigger span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
    p { color: #b7bfd5; font-size: .9rem; line-height: 1.45; overflow-wrap: anywhere; }
    strong, label { color: var(--text); }
    .warning, [role=alert] { color: #ffcd8a; }
    label { display: grid; gap: .35rem; }
    .suggestions { display: flex; flex-wrap: wrap; gap: .35rem; max-height: 8rem; overflow-y: auto; flex-shrink: 0; }
    .suggestions button { overflow-wrap: anywhere; padding: .35rem .55rem; }
    @media (max-width: 540px) {
        .trigger { max-width: calc(100% - 9rem); }
    }
</style>
