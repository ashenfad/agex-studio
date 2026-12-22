<script>
    /**
     * A session in the list: its status, title and when it was last used,
     * its tools over the end of the row on hover, and what's under way on
     * it in their place. One with `onOpen` opens on a click, and with
     * `onRename` is renamed by a double-click. One that isn't on this
     * device has only its tools.
     */
    import { STATUS_TITLES } from './status.js'
    import { formatDate } from './format-time.js'

    /** @type {{
     *   title: string,
     *   updatedAt?: number,
     *   current?: boolean,
     *   status?: import('./status.js').Status | null,
     *   doing?: string,
     *   done?: number | null,
     *   deleting?: boolean,
     *   onOpen?: () => void,
     *   onRename?: (title: string) => void,
     *   badges?: import('svelte').Snippet,
     *   tools?: import('svelte').Snippet,
     *   children?: import('svelte').Snippet,
     * }} */
    let { title, updatedAt, current = false, status = null, doing, done, deleting = false, onOpen, onRename, badges, tools, children } = $props()

    let renaming = $state(false)
    let draft = $state('')

    function startRename() {
        if (!onRename) return
        draft = title === 'New session' ? '' : title
        renaming = true
    }

    function finishRename() {
        if (!renaming) return
        renaming = false
        if (draft.trim() !== '') onRename?.(draft.trim())
    }
</script>

{#snippet name()}
    <span class="title">
        {#if status}<span class="dot {status}" role="img" aria-label={STATUS_TITLES[status]} title={STATUS_TITLES[status]}></span>{/if}{title}
    </span>
    {#if updatedAt}<span class="when">{formatDate(new Date(updatedAt).toISOString())}</span>{/if}
{/snippet}

<li class:current class:deleting>
    {#if renaming}
        <!-- svelte-ignore a11y_autofocus -->
        <input
            bind:value={draft}
            aria-label="Session name"
            autofocus
            onkeydown={(e) => {
                if (e.key === 'Enter') finishRename()
                if (e.key === 'Escape') renaming = false
            }}
            onblur={finishRename}
        />
    {:else}
        <div class="line">
            {#if onOpen}
                <button class="row" disabled={deleting} onclick={onOpen} ondblclick={startRename} title={deleting ? doing : onRename ? 'Open it; double-click to rename' : 'Open it'}>{@render name()}</button>
            {:else}
                <span class="row static">{@render name()}</span>
            {/if}
            {@render badges?.()}
            {#if doing}
                {#if done === undefined}
                    <span class="small under-way" role="status">{doing}</span>
                {:else}
                    <span class="small under-way" role="progressbar" aria-label="Downloading {title}" aria-valuenow={done === null ? undefined : Math.floor(done * 100)}>{doing}</span>
                {/if}
            {:else if tools}
                <span class="tray">{@render tools()}</span>
            {/if}
        </div>
    {/if}
    {@render children?.()}
</li>

<style>
    li {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        border-radius: 6px;
    }
    li.current {
        background: var(--surface-hover);
    }
    /* A row: its title, its badges, and its tools over the end of it. */
    .line {
        /* what the tools fade into: the row's own background */
        --row-bg: var(--surface);
        position: relative;
        /* the whole width: a menu under it (a sync choice) wraps below */
        flex: 1 1 100%;
        min-width: 0;
        display: flex;
        align-items: center;
        border-radius: 6px;
    }
    li.current .line {
        --row-bg: var(--surface-hover);
    }
    .line:hover {
        --row-bg: var(--surface-hover);
        background: var(--row-bg);
    }
    .row {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        background: none;
        border: none;
        color: var(--text);
        text-align: left;
        padding: 0.4rem 0.5rem;
        cursor: pointer;
    }
    /* a session being deleted: muted, and not to be opened */
    li.deleting .row {
        color: var(--text-muted);
        cursor: default;
    }
    .title {
        width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    /* a session's status, before its title: the accent pulsing while it
       works, amber when a turn went wrong while the person was away,
       green when one finished then */
    .dot {
        display: inline-block;
        width: 7px;
        height: 7px;
        border-radius: 50%;
        margin-right: 0.4rem;
        vertical-align: 0.1em;
    }
    .dot.working {
        background: var(--accent);
        animation: pulse 1.2s ease-in-out infinite;
    }
    .dot.attention {
        background: var(--caution);
    }
    .dot.unseen {
        background: var(--success);
    }
    @media (prefers-reduced-motion: reduce) {
        .dot.working {
            animation: none;
        }
    }
    .when {
        font-size: 0.75rem;
        color: var(--text-muted);
    }
    /* A row's tools sit over the end of its title, not beside it:
       hidden and click-through at rest, so the title has the row's
       whole width and a click anywhere on it opens the session; shown
       on hover, and on keyboard focus within the row. Keyboard focus,
       not any focus: a click leaves the row's button focused, and
       :focus-within would keep the tools over the title of the session
       just opened. */
    .tray {
        position: absolute;
        top: 0;
        right: 0;
        bottom: 0;
        display: flex;
        align-items: center;
        padding: 0 0.2rem 0 1.4rem;
        border-radius: 0 6px 6px 0;
        background: linear-gradient(to right, transparent, var(--row-bg) 1.1rem);
        opacity: 0;
        pointer-events: none;
        transition: opacity 0.15s;
    }
    .line:hover .tray,
    .line:has(:global(:focus-visible)) .tray {
        opacity: 1;
        pointer-events: auto;
    }
    /* where there's no hovering (a touch screen), the tools stay, beside
       the title */
    @media (hover: none) {
        .tray {
            position: static;
            padding-left: 0;
            background: none;
            opacity: 1;
            pointer-events: auto;
        }
    }
    .tray :global(.tool) {
        background: none;
        border: none;
        border-radius: 4px;
        color: var(--text-muted);
        cursor: pointer;
        padding: 0.15rem 0.35rem;
        font-size: 0.9rem;
    }
    .tray :global(.tool):hover {
        color: var(--text);
        background: var(--surface);
    }
    .tray :global(.tool.download) {
        font-size: 0.75rem;
    }
    input {
        width: 100%;
        background: var(--input-bg);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 4px;
        padding: 0.35rem;
        font: inherit;
    }
    .static {
        cursor: default;
    }
    .small {
        background: var(--surface);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: 4px;
        padding: 0.15rem 0.5rem;
        font-size: 0.75rem;
        cursor: pointer;
        margin-right: 0.4rem;
    }
</style>
