<script>
    /**
     * How full the session's context is, as a ring: the next request's
     * size against the size past which earlier turns fold into a summary.
     * It opens the numbers, and **Fold now**.
     *
     * A Hub's session folds at the Hub's size, not this browser's.
     */
    import { planCatalogStore } from './chatgpt-plan.js'
    import Flyout from './Flyout.svelte'
    import { contextOf, foldBudgetOf, endpointCatalog } from './model.js'
    import { catalogStore } from './openrouter-models.js'
    import { ChatSession } from './session.svelte.js'
    import { settingsStore, sessionSettings } from './settings.js'

    /** @type {{ session: import('./session-view.js').SessionView, configure?: () => void }} */
    let { session, configure } = $props()

    let open = $state(false)

    /** Whether this page runs the session. */
    const local = $derived(session instanceof ChatSession)
    // both read OpenRouter's catalog or the plan's model list: again when one arrives
    const budget = $derived((void $catalogStore, void $planCatalogStore, void $endpointCatalog, local ? foldBudgetOf(sessionSettings(session.name, $settingsStore)) : session.foldBudget ?? 0))
    /** What it fills: without folding, the model's window when its service's list says. */
    const limit = $derived(budget || ((void $catalogStore, void $planCatalogStore, void $endpointCatalog, local && contextOf(sessionSettings(session.name, $settingsStore))) || 0))
    const tokens = $derived(budget > 0 || session.can.fold ? session.context ?? null : null)
    const share = $derived(limit > 0 && tokens !== null ? Math.min(1, tokens / limit) : 0)
    const level = $derived(share >= 0.9 ? 'high' : share >= 0.6 ? 'mid' : 'low')

    /** @param {number} n */
    const k = (n) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`)
    const size = $derived(tokens === null ? '' : limit > 0 ? `${k(tokens)} of ${k(limit)} tokens` : `${k(tokens)} tokens`)

    function foldNow() {
        open = false
        void session.foldNow?.()
    }
</script>

{#snippet ring(/** @type {number} */ filled)}
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke-width="2.5" aria-hidden="true">
        <circle class="track" cx="9" cy="9" r="7" />
        <circle class="fill" cx="9" cy="9" r="7" pathLength="100" stroke-dasharray="{filled} 100" transform="rotate(-90 9 9)" />
    </svg>
{/snippet}

{#if session.folding}
    <span class="gauge folding" role="img" aria-label="Folding…" title="Folding…">{@render ring(25)}</span>
{:else if tokens !== null}
    <Flyout label="Context" bind:open>
        {#snippet button(props)}
            <button {...props} class="gauge {level}" aria-label="Context: {size}" title="Context: {size}">{@render ring(share * 100)}</button>
        {/snippet}
        <div class="about">
            <b>{size}</b>
            {#if session.can.fold}
                <button
                    class="fold"
                    onclick={foldNow}
                    disabled={session.busy || !session.foldable}
                    title={session.busy ? 'Once the turn ends' : session.foldable ? 'Summarize the conversation so far for the model' : 'Nothing new to fold'}
                >Fold now</button>
            {/if}
        </div>
        <p>
            {#if budget === 0}
                Automatic folding is off.
            {:else if tokens >= budget}
                Earlier turns fold into a summary next turn.
            {:else}
                When full, earlier turns fold into a summary.
            {/if}
        </p>
        {#if configure}
            <button class="configure" type="button" onclick={() => { open = false; configure?.() }}>Configure auto-fold</button>
        {/if}
    </Flyout>
{/if}

<style>
    .gauge {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 1.9rem;
        height: 1.9rem;
        flex-shrink: 0;
        padding: 0;
        background: none;
        border: none;
        border-radius: 50%;
        color: var(--text-muted);
        cursor: pointer;
    }
    .gauge:hover {
        background: var(--surface-hover);
    }
    .mid {
        color: var(--caution);
    }
    .high {
        color: var(--error);
    }
    /* reads as a gauge when nearly empty */
    .track {
        stroke: var(--line);
    }
    .fill {
        stroke: currentColor;
    }
    .folding {
        background: none;
        cursor: default;
    }
    .folding svg {
        animation: spin 1.2s linear infinite;
    }
    @media (prefers-reduced-motion: reduce) {
        .folding svg {
            animation: none;
        }
    }
    .about {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        font-variant-numeric: tabular-nums;
    }
    p {
        margin: 0;
        color: var(--text-muted);
        font-size: var(--size-sm);
    }
    .configure {
        border: none;
        background: none;
        text-align: left;
        color: var(--accent);
        cursor: pointer;
        font: inherit;
        padding: .35rem 0;
    }
    .fold {
        background: var(--text);
        color: var(--bg);
        border: none;
        border-radius: var(--round-sm);
        padding: 0.3rem 0.7rem;
        font: inherit;
        font-weight: 600;
        cursor: pointer;
    }
    .fold:disabled {
        opacity: 0.45;
        cursor: default;
    }
</style>
