<script>
    /** One of a few options, each with a line on what it means. */

    /** @type {{
     *   legend: string,
     *   options: readonly { value: any, label: string, detail: string }[],
     *   value: any,
     *   disabled?: boolean,
     * }} */
    let { legend, options, value = $bindable(), disabled = false } = $props()
</script>

<fieldset class="choices" {disabled}>
    <legend>{legend}</legend>
    {#each options as option (option.value)}
        <label class="choice">
            <input type="radio" bind:group={value} value={option.value} />
            <span>
                <strong>{option.label}</strong>
                <small>{option.detail}</small>
            </span>
        </label>
    {/each}
</fieldset>

<style>
    .choices {
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
        border: 0;
        min-width: 0;
        padding: 0;
    }
    legend {
        font-size: var(--size-sm);
        color: var(--text-muted);
        padding: 0 0 0.35rem;
    }
    .choice {
        display: flex;
        align-items: flex-start;
        gap: 0.5rem;
        font-size: var(--size-md);
        cursor: pointer;
        padding: 0.5rem 0.65rem;
        border: 1px solid var(--border);
        border-radius: var(--round-sm);
    }
    .choice:has(input:checked) {
        border-color: var(--accent);
        background: var(--surface-hover);
    }
    input {
        margin-top: 0.15rem;
        accent-color: var(--accent);
    }
    small {
        display: block;
        font-size: var(--size-xs);
        color: var(--text-muted);
        overflow-wrap: anywhere;
    }
</style>
