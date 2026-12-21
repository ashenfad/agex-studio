<script>
    /**
     * The sessions: newest first, the one looked at marked, each with a
     * dot for its status (working; ended while the person was away,
     * gone wrong or not: see status.js), and a phone on the one a call
     * with the live persona is in (muted while it holds). A name is
     * renamed by a double-click; a row's tray, on hover, forks it (⑂,
     * with its conversation) or opens its dialog (⋯: its name, the
     * other forks, export, publish, delete). A bundle (.agex) opens as a
     * new session. With sync on, each shows its sync (a glyph, and the
     * choices when it needs the person), and below them the repo's other
     * sessions to download and its trash. A session being deleted shows
     * what is under way on its row, which can't be opened meanwhile, and
     * a delete that failed says so above the list until dismissed.
     */
    import { errorText } from './errors.js'
    import { formatDate } from './format-time.js'
    import { personaCall } from './persona-call.svelte.js'
    import HostPicker from './hub/HostPicker.svelte'
    import PhoneIcon from './PhoneIcon.svelte'
    import { STATUS_TITLES, statusOf } from './status.js'
    import SessionDialog from './SessionDialog.svelte'
    import { distribution } from './distribution.svelte.js'
    import { studio } from './studio.svelte.js'
    import { sync } from './sync.svelte.js'

    /** A row's sync glyph and what it says, or null when quiet.
     *  @param {string} name */
    function mark(name) {
        const st = sync.connected ? sync.status[name] : undefined
        if (st === undefined || st.state === 'synced') return null
        if (st.state === 'syncing') return { glyph: '↻', title: 'Syncing…' }
        if (st.state === 'pending') return { glyph: '↑', title: `Sync queued${st.detail ? ` (${st.detail})` : ''}` }
        return { glyph: '⚠', title: st.detail }
    }

    let emptying = $state(false)
    /** What is under way in the sync rows, by session name (or `trash`), for the person to see.
     *  @type {Record<string, string>} */
    let busy = $state({})

    /** @type {HTMLInputElement | undefined} */
    let picker = $state()
    /** @type {string | null} */
    let importError = $state(null)

    async function importPicked() {
        const file = picker?.files?.[0]
        if (picker) picker.value = ''
        if (file === undefined) return
        importError = null
        try {
            await distribution.importBundle(new Uint8Array(await file.arrayBuffer()))
            onPicked()
        } catch (e) {
            importError = errorText(e)
        }
    }

    /** @type {{ onPicked?: () => void }} */
    let { onPicked = () => {} } = $props()

    /** The session whose dialog is open. @type {string | null} */
    let dialogFor = $state(null)
    /** @type {string | null} */
    let renaming = $state(null)
    let draft = $state('')
    /** @type {string | null} */
    let failed = $state(null)

    /** @param {() => Promise<unknown>} fn */
    async function act(fn) {
        failed = null
        try {
            await fn()
        } catch (e) {
            failed = errorText(e)
        }
    }

    /**
     * Runs `fn` as `act` does, showing `doing` on `key`'s row meanwhile.
     *
     * @param {string} key  a session's name, or `trash`
     * @param {string} doing
     * @param {() => Promise<unknown>} fn
     */
    async function busyWith(key, doing, fn) {
        busy[key] = doing
        try {
            await act(fn)
        } finally {
            delete busy[key]
        }
    }

    /** Delete session `name` from this device alone, in the background:
     *  the sync repo no longer has it. @param {string} name */
    function deleteHere(name) {
        return act(async () => void studio.deleteInBackground(name, () => studio.remove(name, { keepDb: true }), 'Removing…'))
    }

    /** @param {string} name */
    async function pick(name) {
        await act(() => studio.switchTo(name))
        onPicked()
    }

    /** @param {string} name @param {string} title */
    function startRename(name, title) {
        renaming = name
        draft = title
    }

    async function finishRename() {
        const name = renaming
        renaming = null
        if (name === null || draft.trim() === '') return
        await act(async () => {
            await studio.switchTo(name)
            await studio.current?.rename(draft.trim())
        })
    }
</script>

<nav class="sessions">
    <HostPicker />
    <button class="new" onclick={() => act(() => studio.create()).then(onPicked)}>+ New session</button>
    {#if failed}<p class="failed">{failed}</p>{/if}
    {#each studio.deleteFailures as f (f.id)}
        <p class="failed" role="alert">
            Couldn’t delete “{f.title}”: {f.error}
            <button class="small" onclick={() => studio.dismissDeleteFailure(f.id)}>Dismiss</button>
        </p>
    {/each}
    <ul>
        {#each studio.sessions as s (s.name)}
            {@const deleting = studio.deleting.get(s.name)}
            <li class:current={studio.current?.name === s.name} class:deleting={deleting !== undefined}>
                {#if renaming === s.name}
                    <!-- svelte-ignore a11y_autofocus -->
                    <input
                        bind:value={draft}
                        aria-label="Session name"
                        autofocus
                        onkeydown={(e) => {
                            if (e.key === 'Enter') finishRename()
                            if (e.key === 'Escape') renaming = null
                        }}
                        onblur={finishRename}
                    />
                {:else}
                    {@const shown = studio.opened(s.name)}
                    {@const status = shown ? statusOf(shown) : null}
                    <div class="line">
                        <button class="row" disabled={deleting !== undefined} onclick={() => pick(s.name)} ondblclick={() => startRename(s.name, s.title)} title={deleting ?? 'Open it; double-click to rename'}>
                            <span class="title">
                                {#if status}<span class="dot {status}" role="img" aria-label={STATUS_TITLES[status]} title={STATUS_TITLES[status]}></span>{/if}{s.title || 'New session'}
                            </span>
                            <span class="when">{formatDate(new Date(s.updatedAt).toISOString())}</span>
                        </button>
                        {#if studio.opened(s.name)?.jobs.length}
                            {@const open = /** @type {import('./session.svelte.js').ChatSession} */ (studio.opened(s.name))}
                            {@const working = open.jobs.filter((j) => j.status === 'running').length}
                            {@const waiting = open.unread.length - working}
                            {#if working || waiting}
                                <span class="delegates" title={`${working} delegate(s) working, ${waiting} answer(s) unread`}>⑂{working || waiting}</span>
                            {/if}
                        {/if}
                        {#if personaCall.active && personaCall.session === s.name}
                            <span
                                class="call"
                                class:held={personaCall.held}
                                role="img"
                                aria-label={personaCall.held ? 'Call on hold' : `On a call with ${personaCall.name}`}
                                title={personaCall.held ? 'Call on hold: open the session to go on' : `On a call with ${personaCall.name}`}
                            ><PhoneIcon size={12} /></span>
                        {/if}
                        {#if mark(s.name)}
                            {@const m = mark(s.name)}
                            <span class="sync" title={m?.title}>{m?.glyph}</span>
                        {/if}
                        {#if deleting !== undefined}
                            <span class="small under-way" role="status">{deleting}</span>
                        {:else}
                            <span class="tray">
                                <button
                                    class="tool"
                                    aria-label="Fork it"
                                    title="Create a fork with history"
                                    onclick={() => act(async () => { await studio.switchTo(s.name); await studio.fork('full', { ownDb: true }) }).then(onPicked)}
                                >⑂</button>
                                <button class="tool" aria-label="More for this session" title="Rename, fork, export, publish, delete" onclick={() => (dialogFor = s.name)}>⋯</button>
                            </span>
                        {/if}
                    </div>
                {/if}
                <!-- a session going has nothing more to offer -->
                {#if deleting === undefined}
                    {#if distribution.updates[s.name]}
                        <div class="menu">
                            <span>A newer version was published.</span>
                            <button onclick={() => act(() => distribution.update(s.name)).then(onPicked)}>Open it</button>
                            <button onclick={() => distribution.dismissUpdate(s.name)}>Not now</button>
                        </div>
                    {/if}
                    {#if sync.connected && sync.status[s.name]?.state === 'diverged'}
                        <div class="menu attention">
                            <span>Changed on another device too.</span>
                            <button onclick={() => act(() => sync.useSynced(s.name))} title="This device's version is kept as a session of its own">Use the synced version</button>
                            <button onclick={() => act(() => sync.keepMine(s.name))} title="Written on top of the synced version, which stays in the history">Keep this device's</button>
                        </div>
                    {:else if sync.connected && sync.status[s.name]?.state === 'remote-gone'}
                        <div class="menu attention">
                            <span>{sync.status[s.name]?.detail}</span>
                            <button onclick={() => act(() => sync.syncAgain(s.name))}>Sync it again</button>
                            <button class="danger" onclick={() => deleteHere(s.name)}>Delete here too</button>
                        </div>
                    {:else if sync.connected && sync.status[s.name]?.state === 'error'}
                        <div class="menu attention">
                            <span>Sync failed: {sync.status[s.name]?.detail}</span>
                            <button onclick={() => act(() => sync.syncNow(s.name))}>Retry</button>
                        </div>
                    {/if}
                    {#if sync.connected && sync.dbState(s.name)?.state === 'conflict'}
                        {@const dbSync = sync.dbState(s.name)}
                        <div class="menu attention">
                            <span title={dbSync?.detail}>Its app's data changed on another device too.</span>
                            <button onclick={() => act(() => sync.resolveDb(s.name, 'mine'))} title="This device's data stands; the synced changes are kept as a checkpoint">Keep this device's</button>
                            {#if dbSync?.conflict?.step !== 'adopt'}
                                <button onclick={() => act(() => sync.resolveDb(s.name, 'theirs'))} title="The synced data stands; this device's changes are kept as a checkpoint">Use the synced</button>
                            {/if}
                        </div>
                    {/if}
                {/if}
            </li>
        {/each}
    </ul>
    {#if sync.connected}
        {#if sync.problem}<p class="failed">Sync: {sync.problem}</p>{/if}
        {#if sync.cloud.length > 0}
            <details class="sync-section">
                <summary>Cloud ({sync.cloud.length})</summary>
                <ul>
                    {#each sync.cloud as c (c.name)}
                        <li>
                            <div class="line">
                                <span class="row static">
                                    <span class="title">{c.title || 'Untitled'}</span>
                                    {#if c.updatedAt}<span class="when">{formatDate(new Date(c.updatedAt).toISOString())}</span>{/if}
                                </span>
                                {#if busy[c.name]}
                                    <span class="small under-way" role="status">{busy[c.name]}</span>
                                {:else}
                                    <span class="tray">
                                        <button class="tool download" onclick={() => busyWith(c.name, 'Downloading…', () => sync.download(c.name))}>Download</button>
                                    </span>
                                {/if}
                            </div>
                        </li>
                    {/each}
                </ul>
            </details>
        {/if}
        {#if sync.trash.length > 0}
            <details class="sync-section">
                <summary>Trash ({sync.trash.length})</summary>
                <ul>
                    {#each sync.trash as t (t.name)}
                        <li>
                            <div class="line">
                                <span class="row static"><span class="title">{t.title || 'Untitled'}</span></span>
                                {#if busy[t.name]}
                                    <span class="small under-way" role="status">{busy[t.name]}</span>
                                {:else}
                                    <button class="small" disabled={busy.trash !== undefined} onclick={() => busyWith(t.name, 'Restoring…', () => sync.restore(t.name))}>Restore</button>
                                {/if}
                            </div>
                        </li>
                    {/each}
                </ul>
                <div class="menu">
                    {#if busy.trash}
                        <span class="under-way" role="status">{busy.trash}</span>
                    {:else if emptying}
                        <span>Delete these for good, on every device?</span>
                        <button class="danger" onclick={() => busyWith('trash', 'Emptying the trash…', () => sync.emptyTrash()).then(() => (emptying = false))}>Empty the trash</button>
                        <button onclick={() => (emptying = false)}>Keep</button>
                    {:else}
                        <button onclick={() => (emptying = true)}>Empty the trash…</button>
                    {/if}
                </div>
            </details>
        {/if}
    {/if}
    <div class="footer">
        <button class="import" onclick={() => picker?.click()} title="Open a session bundle (.agex)">Import session…</button>
        <input bind:this={picker} type="file" accept=".agex" hidden onchange={importPicked} />
        {#if importError}<p class="failed" role="alert">{importError}</p>{/if}
    </div>
</nav>

{#if dialogFor}
    <SessionDialog name={dialogFor} onClose={() => (dialogFor = null)} {onPicked} />
{/if}

<style>
    .sessions {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        padding: 0.6rem;
        height: 100%;
        overflow-y: auto;
    }
    .new {
        background: var(--accent);
        color: white;
        border: none;
        border-radius: 6px;
        padding: 0.45rem;
        cursor: pointer;
    }
    .footer {
        margin-top: auto;
    }
    .import {
        background: none;
        border: none;
        border-radius: 4px;
        color: var(--text-muted);
        padding: 0.45rem 0.5rem;
        font-size: 0.8rem;
        cursor: pointer;
    }
    .import:hover,
    .import:focus-visible {
        color: var(--text);
        text-decoration: underline;
    }
    .footer .failed {
        padding: 0 0.5rem;
    }
    ul {
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
    }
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
    .line:has(:focus-visible) .tray {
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
    .tool {
        background: none;
        border: none;
        border-radius: 4px;
        color: var(--text-muted);
        cursor: pointer;
        padding: 0.15rem 0.35rem;
        font-size: 0.9rem;
    }
    .tool:hover {
        color: var(--text);
        background: var(--surface);
    }
    .tool.download {
        font-size: 0.75rem;
    }
    .menu {
        width: 100%;
        display: flex;
        flex-wrap: wrap;
        gap: 0.3rem;
        padding: 0.3rem 0.5rem 0.5rem;
        font-size: 0.8rem;
    }
    .menu button {
        background: var(--surface);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: 4px;
        padding: 0.2rem 0.5rem;
        cursor: pointer;
    }
    .menu .danger {
        border-color: var(--error);
        color: var(--error);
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
    .failed {
        color: var(--error);
        font-size: 0.8rem;
    }
    .failed .small {
        margin: 0 0 0 0.4rem;
    }
    .delegates {
        color: var(--accent);
        font-size: 0.75rem;
        padding: 0 0.2rem;
    }
    .call {
        display: inline-flex;
        align-items: center;
        color: var(--accent);
        padding: 0 0.2rem;
    }
    .call.held {
        color: var(--text-muted);
    }
    .sync {
        color: var(--text-muted);
        font-size: 0.85rem;
        padding: 0 0.2rem;
    }
    .attention span {
        color: var(--error);
        width: 100%;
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
    .sync-section {
        font-size: 0.85rem;
        color: var(--text-muted);
    }
    .sync-section:first-of-type {
        margin-top: 0.6rem;
    }
    .sync-section summary {
        cursor: pointer;
        padding: 0.25rem 0.5rem;
    }
</style>
