<script>
    /** Dark, light, or as the device has it. Applies at once. */
    import { theme } from './theme.svelte.js'

    const choices = /** @type {const} */ ([['system', 'Auto'], ['light', 'Light'], ['dark', 'Dark']])
    const id = $props.id()
</script>

<div class="theme">
    <span id={id}>Theme</span>
    <div class="segments" role="radiogroup" aria-labelledby={id}>
        {#each choices as [choice, label] (choice)}
            <label><input type="radio" name={id} value={choice} checked={theme.choice === choice} onchange={() => (theme.choice = choice)} />{label}</label>
        {/each}
    </div>
</div>

<style>
    .theme {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.6rem;
        font-size: var(--size-md);
    }
    .segments {
        display: inline-flex;
        border: 1px solid var(--line);
        border-radius: var(--round-sm);
        overflow: hidden;
    }
    label {
        position: relative;
        padding: 0.3rem 0.75rem;
        color: var(--text-muted);
        cursor: pointer;
    }
    label + label {
        border-left: 1px solid var(--line);
    }
    label:has(:checked) {
        background: var(--selected);
        color: var(--text);
    }
    label:has(:focus-visible) {
        outline: 2px solid var(--accent);
        outline-offset: -2px;
    }
    input {
        position: absolute;
        opacity: 0;
        pointer-events: none;
    }
</style>
