<script>
    /**
     * "This app needs…": what an app asks of the person viewing it, its
     * model and a key for each service it declares, answered once.
     *
     * The model is met (✓) for the person's own app or one allowed before;
     * otherwise allowing it lets the app's calls run on their model and
     * key, from then on. A key is typed here and lasts as long as the page;
     * left blank, the app's calls needing it are refused. Don't allow
     * refuses the calls waiting.
     */

    /** @type {{ question: import('./app-host.js').NeedsQuestion }} */
    let { question } = $props()

    const uid = $props.id()
    /** The keys typed, by the app's name for each. @type {Record<string, string>} */
    let keys = $state({})

    /** The hosts of a need's origins, for its title.
     *  @param {import('./app-needs.js').SecretNeed} need */
    const hostsOf = (need) => need.origins.map((o) => new URL(o).host).join(', ')
</script>

<form class="panel" aria-labelledby="{uid}-title" onsubmit={(e) => { e.preventDefault(); question.answer($state.snapshot(keys)) }}>
    <h2 id="{uid}-title">This app needs…</h2>
    <ul class="needs">
        {#if question.model}
            <li>
                {#if question.model === 'met'}
                    <p><span class="met" aria-hidden="true">✓</span> Your model</p>
                {:else}
                    <p><strong>Your model.</strong> Its calls run on your model and key, and show on the agent meter above the app.</p>
                {/if}
            </li>
        {/if}
        {#each question.secrets as need (need.name)}
            <li>
                <p><strong>A key for {hostsOf(need)}</strong> <code>{need.name}</code></p>
                <p class="why">{need.why}</p>
                {#if question.held.includes(need.name)}
                    <p><span class="met" aria-hidden="true">✓</span> Using the key you typed</p>
                {:else}
                    <input class="input" type="password" bind:value={keys[need.name]} placeholder="Leave blank to go without" aria-label="Key for {hostsOf(need)}" autocomplete="off" spellcheck="false" />
                {/if}
                <p class="warn">
                    This app can use the key with {#each need.origins as origin, i (origin)}{i > 0 ? ', ' : ''}<code>{origin}</code>{/each} only, in its
                    <code>{need.header}</code> header. A service there that echoes keys back could expose it. Studio forgets it when this page closes.
                </p>
            </li>
        {/each}
    </ul>
    <div class="foot">
        <button>Allow</button>
        <button type="button" class="secondary" onclick={() => question.answer(null)}>Don't allow</button>
    </div>
</form>

<style>
    .panel {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
    }
    h2 {
        margin: 0;
        font-size: var(--size-md);
        font-weight: 600;
    }
    .needs {
        list-style: none;
        margin: 0;
        padding: 0;
    }
    .needs {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
    }
    .needs > li {
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
        border: 1px solid var(--border);
        border-radius: var(--round-sm);
        padding: 0.45rem 0.6rem;
    }
    p {
        margin: 0;
    }
    .met {
        color: var(--success);
    }
    .why {
        color: var(--text-muted);
    }
    .warn {
        color: var(--caution);
        font-size: var(--size-sm);
    }
    code {
        font-family: var(--font-mono);
        font-size: var(--size-sm);
        overflow-wrap: anywhere;
    }
    /* the buttons stay in view while the needs above them scroll */
    .foot {
        position: sticky;
        bottom: 0;
        display: flex;
        gap: 0.5rem;
        padding: 0.4rem 0 0.6rem;
        background: var(--surface);
    }
</style>
