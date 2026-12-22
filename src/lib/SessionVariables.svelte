<script>
    /**
     * A session's variables (`variables.js`) in its dialog, to read and
     * change, on this device or a Hub.
     */

    /** @type {{
     *   variables: Record<string, string>,
     *   hidden: Set<string>,
     *   open?: boolean,
     *   keysAt?: string,
     *   disabled?: boolean,
     *   onChange: (changes: Record<string, string | null>) => Promise<string[] | null>,
     * }} `hidden`: the names its agent has as keys, left out of its world.
     *    `onChange` gives what's wrong with a change, a line each, or null
     *    when it couldn't be tried. */
    let { variables, hidden, open = $bindable(false), keysAt = 'in Settings, under Keys', disabled = false, onChange } = $props()

    /** Values being edited, by name. @type {Record<string, string>} */
    let edits = $state({})
    let newName = $state('')
    let newValue = $state('')
    /** What the last change was refused for, a line each. @type {string[]} */
    let errors = $state([])
    /** The changes in flight, one after another. @type {Promise<unknown>} */
    let changing = Promise.resolve()

    /** Set or remove variables (null removes), after any change already in
     *  flight: an edit saved as its field loses focus, then the click that
     *  took the focus. Their buttons stay enabled meanwhile, so that click
     *  lands. @param {Record<string, string | null>} changes */
    function change(changes) {
        const next = changing.then(async () => {
            const wrong = await onChange(changes)
            errors = wrong ?? []
            return wrong?.length === 0
        })
        changing = next.catch(() => {})
        return next
    }

    /** Keep an edited value, if it changed. @param {string} n */
    async function saveEdit(n) {
        const value = edits[n]
        if (value === undefined || value === variables[n]) return
        if (await change({ [n]: value })) delete edits[n]
    }

    async function add() {
        const n = newName.trim()
        if (n === '') return
        if (await change({ [n]: newValue })) {
            newName = ''
            newValue = ''
        }
    }
</script>

<details bind:open>
    <summary>Variables</summary>
    <div class="body">
        <p class="hint">
            Configuration anyone may read, like a service's URL: the app has them as <code>window.env</code>, the agent as <code>env</code>. They go with the session when
            it's shared or published, so a secret never goes here: an API token or password belongs {keysAt}. A key made to be public (an anon key) is fine.
        </p>
        {#if Object.keys(variables).length > 0}
            <ul class="variables">
                {#each Object.entries(variables) as [n, value] (n)}
                    <li>
                        <code class="name">{n}</code>
                        <input
                            class="input small"
                            aria-label="Value of {n}"
                            value={edits[n] ?? value}
                            {disabled}
                            oninput={(e) => (edits[n] = e.currentTarget.value)}
                            onkeydown={(e) => e.key === 'Enter' && saveEdit(n)}
                            onblur={() => saveEdit(n)}
                        />
                        <button {disabled} onclick={() => change({ [n]: null })} aria-label="Remove {n}">Remove</button>
                        {#if hidden.has(n)}<small>Hidden from the agent: one of its keys has this name.</small>{/if}
                    </li>
                {/each}
            </ul>
        {/if}
        <div class="row">
            <input class="input small name" {disabled} bind:value={newName} placeholder="NAME" aria-label="New variable's name" />
            <input class="input small" {disabled} bind:value={newValue} placeholder="Value" aria-label="New variable's value" onkeydown={(e) => e.key === 'Enter' && add()} />
            <button disabled={disabled || newName.trim() === ''} onclick={add}>Add</button>
        </div>
        {#if errors.length > 0}
            <ul class="failed" role="alert">
                {#each errors as e, i (i)}<li>{e}</li>{/each}
            </ul>
        {/if}
    </div>
</details>

<style>
    details {
        border-top: 1px solid var(--border);
        font-size: 0.85rem;
    }
    summary {
        padding: 0.55rem 0.25rem 0;
        cursor: pointer;
    }
    .body {
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
        padding-top: 0.55rem;
    }
    .hint code {
        font-family: var(--font-mono);
        font-size: 0.78rem;
    }
    .variables {
        list-style: none;
        margin: 0 0 0.5rem;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
    }
    .variables li {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.4rem;
    }
    .variables .name {
        font-family: var(--font-mono);
        font-size: 0.8rem;
        min-width: 7rem;
        overflow-wrap: anywhere;
    }
    .variables small {
        flex-basis: 100%;
        font-size: 0.72rem;
        color: var(--text-muted);
    }
    .row {
        display: flex;
        flex-wrap: wrap;
        gap: 0.4rem;
    }
    .input.small {
        flex: 1;
        min-width: 10rem;
        padding: 0.3rem 0.55rem;
        font-size: 0.85rem;
    }
    .input.small.name {
        flex: 0 1 9rem;
        min-width: 6rem;
        font-family: var(--font-mono);
    }
    button {
        background: var(--bg);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: 6px;
        padding: 0.3rem 0.7rem;
        font: inherit;
        font-size: 0.85rem;
        cursor: pointer;
    }
    button:hover:not(:disabled) {
        border-color: var(--text-muted);
    }
    button:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .failed {
        color: var(--error);
        font-size: 0.8rem;
        margin: 0.4rem 0 0;
        padding-left: 1rem;
    }
</style>
