<script>
    /**
     * The dialog behind a session's ⋯, whether this device or a Hub runs
     * it: its name, then what can be done with it. Each action has a page
     * of its own, to choose how and confirm.
     */
    import { tick, untrack } from 'svelte'
    import Dialog from './Dialog.svelte'

    /** @type {{
     *   label: string,
     *   title: string,
     *   view: string,
     *   menu: readonly { view: string, label: string, danger?: boolean }[],
     *   submit?: { label: string, disabled?: boolean, run: () => unknown } | null,
     *   settled?: boolean,
     *   working?: boolean,
     *   doing?: string,
     *   failed?: string | null,
     *   onRename?: (title: string) => unknown,
     *   onAction?: (view: string) => void,
     *   onBack?: () => void,
     *   onClose: () => void,
     *   page: import('svelte').Snippet,
     *   more?: import('svelte').Snippet,
     * }}
     *   `submit` is the page's own button, and `settled` that its action
     *   is through, leaving only Done. `more` goes below the actions. */
    let {
        label, title, view = $bindable(), menu, submit = null, settled = false, working = false, doing = '', failed = null,
        onRename, onAction, onBack, onClose, page, more,
    } = $props()

    /** The name as it was when the dialog opened; the person edits from there. */
    let draft = $state(untrack(() => title))
    /** @type {HTMLHeadingElement | undefined} */
    let viewHeading = $state()
    /** @type {HTMLDivElement | undefined} */
    let panel = $state()

    export function focusHeading() {
        viewHeading?.focus()
    }

    /** Go to an action's page. @param {string} next */
    export async function open(next) {
        onAction?.(next)
        view = next
        await tick()
        panel?.scrollIntoView({ block: 'start' })
        viewHeading?.focus({ preventScroll: true })
    }

    async function back() {
        const previous = view
        onBack?.()
        view = 'overview'
        await tick()
        const opener = /** @type {HTMLButtonElement | null | undefined} */ (panel?.querySelector(`[data-view="${previous}"]`))
        if (opener) opener.focus()
        else viewHeading?.focus()
    }

    function rename() {
        const next = draft.trim()
        if (next !== '' && next !== title) onRename?.(next)
    }
</script>

<Dialog {label} onClose={() => { if (!doing) onClose() }} width="30rem">
    {#snippet heading()}
        <h2 bind:this={viewHeading} tabindex="-1">{label}</h2>
    {/snippet}

    <div class="view" bind:this={panel}>
        {#if view === 'overview'}
            {#if onRename}
                <label class="field">
                    <span>Name</span>
                    <input
                        class="input"
                        bind:value={draft}
                        placeholder="New session"
                        onkeydown={(e) => e.key === 'Enter' && rename()}
                        onblur={rename}
                    />
                </label>
            {/if}

            <div class="action-list">
                {#each menu as action (action.view)}
                    <button class:delete-action={action.danger} data-view={action.view} onclick={() => open(action.view)}>{action.label}</button>
                {/each}
            </div>
            {@render more?.()}
        {:else}
            {@render page()}
        {/if}

        {#if doing}<p class="hint under-way" role="status">{doing}</p>{/if}
        {#if failed}<p class="failed" role="alert">{failed}</p>{/if}
    </div>

    {#snippet actions()}
        {#if view === 'overview' || settled}
            <button onclick={onClose}>Done</button>
        {:else}
            <button disabled={working} onclick={back}>Back</button>
            {#if submit}
                <button class="primary" disabled={working || submit.disabled} onclick={submit.run}>{submit.label}</button>
            {/if}
        {/if}
    {/snippet}
</Dialog>

<style>
    h2 {
        flex: 1;
        min-width: 0;
        font-size: var(--size-lg);
        overflow-wrap: anywhere;
    }
    h2:focus {
        outline: none;
    }
    .view {
        display: flex;
        flex-direction: column;
        gap: 0.8rem;
    }
    .field {
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
        font-size: var(--size-xs);
        color: var(--text-muted);
    }
    .field .input {
        padding: 0.45rem 0.6rem;
        font-size: var(--size-base);
    }
    .view :global(.hint) {
        font-size: var(--size-sm);
        color: var(--text-muted);
        margin: 0;
    }
    .action-list {
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
    }
    .action-list button {
        display: flex;
        align-items: center;
        justify-content: space-between;
        text-align: left;
        padding: 0.55rem 0.7rem;
    }
    .action-list button::after {
        content: '';
        width: 0.4rem;
        height: 0.4rem;
        border-right: 1px solid currentColor;
        border-top: 1px solid currentColor;
        transform: rotate(45deg);
        margin-right: 0.25rem;
    }
    .action-list .delete-action {
        color: var(--error);
    }
    button {
        background: var(--bg);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: var(--round-sm);
        padding: 0.3rem 0.7rem;
        font: inherit;
        font-size: var(--size-md);
        cursor: pointer;
    }
    button:hover:not(:disabled) {
        border-color: var(--text-muted);
    }
    button:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .primary {
        background: var(--text);
        border-color: var(--text);
        color: var(--bg);
        padding: 0.4rem 0.75rem;
    }
    .primary:hover:not(:disabled) {
        background: var(--ink-hover);
        border-color: var(--ink-hover);
    }
    .failed {
        color: var(--error);
        font-size: var(--size-sm);
    }
</style>
