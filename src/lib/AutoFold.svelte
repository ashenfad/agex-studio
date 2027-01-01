<script>
    import { onMount, untrack } from 'svelte'
    import { FOLD_PRESETS, MIN_FOLD_BUDGET, WINDOW_SHARE, foldLabel, folding, isFoldBudget } from './folding.js'
    import { errorText } from './errors.js'

    /** @type {{ source: import('./model-catalog.js').ModelSource,
     *  policy: ReturnType<typeof folding>, back: () => void }} */
    let { source, policy, back } = $props()
    const uid = $props.id()
    const initial = untrack(() => policy.override)
    const preset = initial === null || initial === 0 || FOLD_PRESETS.includes(initial)
    /** @type {number | null | 'custom'} */
    let choice = $state(preset ? initial : 'custom')
    let custom = $state(preset ? '' : String(initial))
    let saving = $state(false)
    let error = $state('')
    /** @type {HTMLButtonElement} */
    let previous = $state()
    onMount(() => previous.focus({ preventScroll: true }))

    const value = $derived(choice === 'custom' ? Number(custom) : choice)
    const valid = $derived(choice !== 'custom' || (/^\d+$/.test(custom) && isFoldBudget(value) && value !== 0))
    const effective = $derived(folding(policy.defaultBudget, value, policy.window).effective)
    const capped = $derived(effective < (value ?? policy.defaultBudget))
    const changed = $derived(initial !== policy.override)
    const disabled = $derived(!valid || saving || changed || value === initial || !!source.why)

    /** @param {SubmitEvent} event */
    async function save(event) {
        event.preventDefault()
        if (disabled) return
        saving = true
        error = ''
        try {
            await source.chooseFold(value)
            back()
        } catch (e) {
            error = errorText(e)
        } finally {
            saving = false
        }
    }
</script>

<form onsubmit={save}>
    <header>
        <button class="back" type="button" bind:this={previous} disabled={saving} onclick={back} aria-label="Back to models">‹ Models</button>
        <strong>Auto-fold</strong>
    </header>
    <p>Choose when to summarize earlier turns for the model. The full chat stays visible.</p>
    <fieldset disabled={saving} aria-label="Auto-fold threshold">
        <label class="follow">
            <input type="radio" name={uid} bind:group={choice} value={null} />
            Follow {source.defaultLabel}
            <span>{foldLabel(policy.defaultBudget)}</span>
        </label>
        {#each [...FOLD_PRESETS, 0] as n}
            <label><input type="radio" name={uid} bind:group={choice} value={n} />{foldLabel(n)}</label>
        {/each}
        <label class:wide={choice !== 'custom'}><input type="radio" name={uid} bind:group={choice} value="custom" />Custom</label>
        {#if choice === 'custom'}
            <input class="input" aria-label="Custom threshold in tokens" inputmode="numeric" bind:value={custom} placeholder="Tokens" aria-invalid={!valid} />
        {/if}
    </fieldset>
    <div class="preview" aria-live="polite">
        {#if !valid}
            <p>Enter a whole number of at least {MIN_FOLD_BUDGET.toLocaleString()} tokens.</p>
        {:else if effective === 0}
            <strong>Automatic folding is off</strong>
        {:else}
            <strong>Folds at {foldLabel(effective)} tokens</strong>
            {#if capped && policy.window !== null}
                <p>Limited to {WINDOW_SHARE * 100}% of this model’s {foldLabel(policy.window)} token window.</p>
            {:else}
                <p>{policy.window === null ? 'Model context window unknown' : foldLabel(policy.window) + ' token context window'}</p>
            {/if}
        {/if}
    </div>
    {#if changed && !saving}
        <p role="alert">The threshold changed elsewhere. Go back and reopen Auto-fold.</p>
    {:else if error || source.why}
        <p role="alert">{error || source.why}</p>
    {/if}
    <button type="submit" class="btn" {disabled}>{saving ? 'Saving…' : 'Save for this session'}</button>
</form>

<style>
    form { display: flex; flex-direction: column; gap: .75rem; padding: .25rem; overflow-y: auto; }
    header { display: grid; grid-template-columns: 1fr auto 1fr; align-items: center; }
    .back { justify-self: start; color: var(--accent); font: inherit; cursor: pointer; padding: .4rem 0; border: none; background: none; }
    p { margin: 0; font-size: var(--size-sm); color: var(--text-muted); }
    [role=alert] { color: var(--caution); }
    fieldset { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); min-width: 0; border: 0; margin: 0; padding: 0; gap: .4rem; }
    label { display: flex; gap: .5rem; padding: .5rem; border: 1px solid var(--border); border-radius: var(--round-sm); align-items: center; cursor: pointer; }
    label:hover { background: var(--surface-hover); }
    label:has(:checked) { border-color: var(--accent); }
    input { accent-color: var(--accent); min-width: 0; }
    .follow, .wide { grid-column: span 2; }
    .follow span { margin-left: auto; color: var(--text-muted); overflow-wrap: anywhere; }
    .preview { padding: .7rem 0 0; border-top: 1px solid var(--border); font-size: var(--size-sm); }
    @media (max-width: 600px) {
        header strong { display: none; }
        label, button, input.input { min-height: 44px; }
        input.input { font-size: 1rem; }
    }
</style>
