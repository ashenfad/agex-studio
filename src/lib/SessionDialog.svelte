<script>
    /** The session overview and the options and confirmation for each action. */
    import { onMount, tick, untrack } from 'svelte'
    import { appDbs } from './app-db-clients.js'
    import { formatBytes } from './bytes.js'
    import { formatDate } from './format-time.js'
    import { errorText } from './errors.js'
    import { runUrl } from './gist.js'
    import { askPersist, isPersisted } from './persist.js'
    import Dialog from './Dialog.svelte'
    import { distribution } from './distribution.svelte.js'
    import { PLANE } from './store.js'
    import { studio } from './studio.svelte.js'
    import { sync } from './sync.svelte.js'
    import { VARIABLES_KEY, variablesOf } from './variables.js'
    import { vault } from './vault.svelte.js'

    /** @type {{ name: string, onClose: () => void, onPicked?: () => void }} */
    let { name, onClose, onPicked = () => {} } = $props()

    const entry = $derived(studio.sessions.find((s) => s.name === name))
    /** The name as it was when the dialog opened; the person edits from there. */
    let title = $state(untrack(() => entry?.title ?? ''))

    const headings = {
        overview: 'Session details',
        fork: 'Fork session',
        export: 'Export session',
        publish: 'Publish session',
        delete: 'Delete session',
        restore: 'Restore app data',
    }
    /** @typedef {keyof typeof headings} View */
    /** @type {View} */
    let view = $state('overview')
    /** @type {HTMLHeadingElement | undefined} */
    let viewHeading = $state()
    /** @type {HTMLDivElement | undefined} */
    let panel = $state()
    let variablesOpen = $state(false)
    let databaseOpen = $state(false)

    /** @type {{ value: 'history' | 'current' | 'files', label: string, detail: string }[]} */
    const contents = [
        { value: 'history', label: 'With history', detail: 'Includes files, conversation, and the history needed to undo earlier turns.' },
        { value: 'current', label: 'Current state', detail: 'Keeps the files and conversation in a smaller copy. Earlier turns can no longer be undone.' },
        { value: 'files', label: 'Files only', detail: 'Start a fresh conversation with the same files.' },
    ]
    let included = $state(/** @type {(typeof contents)[number]['value']} */ ('current'))
    const bundleShape = $derived(included === 'history' ? 'everything' : 'current')
    /** @type {'device' | 'all' | null} */
    let deleteScope = $state(null)
    const synced = $derived(sync.synced(name))
    const sessionTitle = $derived(entry?.title || 'New session')

    /** @type {import('./gist.js').GistRef | null | undefined} */
    let prior = $state(undefined)
    /** @type {Awaited<ReturnType<typeof distribution.publish>> | null} */
    let published = $state(null)
    let publishDestination = $state('existing')
    const updatingLink = $derived(prior != null && publishDestination === 'existing')
    let understood = $state(false)
    /** @type {string | null} */
    let copied = $state(null)

    let working = $state(false)
    /** What is under way, while it is, for the person to see. */
    let doing = $state('')
    /** @type {string | null} */
    let failed = $state(null)

    /** @param {Exclude<View, 'overview'>} next */
    async function openAction(next) {
        failed = null
        included = next === 'fork' ? 'history' : 'current'
        deleteScope = null
        checkpoint = null
        restored = null
        prior = undefined
        published = null
        publishDestination = 'existing'
        understood = false
        copied = null
        view = next
        await tick()
        panel?.scrollIntoView({ block: 'start' })
        viewHeading?.focus({ preventScroll: true })
    }

    async function back() {
        const previous = view
        failed = null
        view = 'overview'
        await tick()
        const opener = /** @type {HTMLButtonElement | null | undefined} */ (panel?.querySelector(`[data-view="${previous}"]`))
        if (opener) opener.focus()
        else viewHeading?.focus()
    }

    $effect(() => {
        if (view !== 'publish') return
        let active = true
        distribution.published(name).then(
            (record) => { if (active) prior = record },
            (e) => { if (active) failed = errorText(e) },
        )
        return () => { active = false }
    })

    /** @param {() => Promise<unknown>} fn @param {{ close?: boolean, picked?: boolean, doing?: string }} [after] */
    async function act(fn, after = {}) {
        failed = null
        working = true
        doing = after.doing ?? ''
        try {
            await fn()
            if (after.close) onClose()
            if (after.picked) onPicked()
        } catch (e) {
            failed = errorText(e)
        } finally {
            working = false
            doing = ''
        }
    }

    async function rename() {
        const next = title.trim()
        if (next === '' || next === entry?.title) return
        await act(async () => {
            await studio.switchTo(name)
            await studio.current?.rename(next)
        })
    }

    /** The session, if this page has it open: its variables are live there. */
    const openSession = $derived(studio.current?.name === name ? studio.current : (studio.opened(name) ?? null))
    /** Its variables as read from its plane, when it isn't open here. @type {Record<string, string>} */
    let readVariables = $state({})
    const variables = $derived(openSession?.variables ?? readVariables)
    /** The names its agent has as keys: a variable under one is left out of the agent's world. */
    const keyNames = $derived(new Set(Object.keys(vault.agentSecrets(name))))
    /** Values being edited, by name. @type {Record<string, string>} */
    let edits = $state({})
    let newName = $state('')
    let newValue = $state('')
    /** What the last change was refused for, a line each. @type {string[]} */
    let variableErrors = $state([])

    /** The variable changes in flight, one after another. @type {Promise<unknown>} */
    let changing = Promise.resolve()

    /** Set or remove variables (null removes), as the session's own
     *  method checks them, after any change already in flight: an edit
     *  saved as its field loses focus, then the click that took the
     *  focus. Their buttons stay enabled meanwhile, so that click lands.
     *  @param {Record<string, string | null>} changes */
    function setVariables(changes) {
        const next = changing.then(() => changeVariables(changes))
        changing = next.catch(() => {})
        return next
    }

    /** @param {Record<string, string | null>} changes */
    async function changeVariables(changes) {
        let done = false
        await act(async () => {
            let session = studio.opened(name)
            if (session === undefined) {
                await studio.switchTo(name)
                session = studio.opened(name)
            }
            variableErrors = (await session?.setVariables(changes)) ?? ['the session isn\'t open']
            done = variableErrors.length === 0
        })
        return done
    }

    /** Keep an edited value, if it changed. @param {string} n */
    async function saveEdit(n) {
        const value = edits[n]
        if (value === undefined || value === variables[n]) return
        if (await setVariables({ [n]: value })) delete edits[n]
    }

    async function addVariable() {
        const n = newName.trim()
        if (n === '') return
        if (await setVariables({ [n]: newValue })) {
            newName = ''
            newValue = ''
        }
    }

    function fork() {
        const modes = /** @type {const} */ ({ history: 'full', current: 'compact', files: 'fresh' })
        const inherit = modes[included]
        return act(
            async () => {
                await studio.switchTo(name)
                await studio.fork(inherit, { ownDb: true })
            },
            { close: true, picked: true, doing: 'Creating fork…' },
        )
    }

    /** @param {Uint8Array} bytes @param {string} fileName */
    function download(bytes, fileName) {
        const a = document.createElement('a')
        a.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' }))
        a.download = fileName
        a.click()
        URL.revokeObjectURL(a.href)
    }

    function exportBundle() {
        return act(async () => {
            const { bytes, fileName } = await distribution.exportBundle(name, bundleShape)
            download(bytes, fileName)
        }, { doing: 'Preparing download…' })
    }

    async function publish() {
        await act(async () => {
            published = await distribution.publish(name, { shape: bundleShape, fresh: publishDestination === 'new' })
        }, { doing: 'Publishing…' })
        if (published) {
            await tick()
            viewHeading?.focus()
        }
    }

    /** @param {string} url */
    async function copyLink(url) {
        failed = null
        try {
            await navigator.clipboard.writeText(url)
            copied = url
        } catch (e) {
            failed = errorText(e)
        }
    }

    /** Start the delete and close: it goes on in the background, the
     *  list showing it on the session's row, and any failure there. */
    function removeSession() {
        if (openSession?.busy || openSession?.folding) {
            failed = 'A turn is running in this session. Stop it before deleting the session.'
            return
        }
        if (synced && deleteScope === null) return
        failed = null
        // read now: the dialog, and its props with it, is gone before the delete runs
        const target = name
        const keepDb = synced
        try {
            if (keepDb && deleteScope === 'all') void studio.deleteInBackground(target, () => sync.deleteEverywhere(target), 'Moving to trash…')
            else void studio.deleteInBackground(target, () => studio.remove(target, { keepDb }), keepDb ? 'Removing…' : 'Deleting…')
        } catch (e) {
            failed = errorText(e)
            return
        }
        onClose()
    }

    /** The app's database: undefined while it's looked up, null if the
     *  app has kept none. @type {import('./app-db-clients.js').DbSummary | null | undefined} */
    let db = $state(undefined)
    /** Whether the browser keeps the studio's storage; null if it can't say. */
    /** @type {boolean | null} */
    let persisted = $state(null)
    /** The other sessions sharing the database, by title. */
    const sharing = $derived(
        (db?.sessions ?? []).filter((n) => n !== name).map((n) => studio.sessions.find((s) => s.name === n)?.title || 'Untitled'),
    )

    /** The database's checkpoints, newest first.
     *  @type {import('./app-db-clients.js').Checkpoint[]} */
    let checkpoints = $state([])
    /** @type {string | null} */
    let checkpoint = $state(null)
    /** What the last restore did. @type {string | null} */
    let restored = $state(null)

    /** Read the database and its checkpoints again. */
    async function readDb() {
        const found = await appDbs.describe(name)
        db = found
        checkpoints = found === null ? [] : (await appDbs.checkpoints(name)).reverse()
    }

    onMount(() => {
        // a session not open here: its variables as its plane has them
        if (studio.opened(name) === undefined) {
            studio
                .withWorkspace(name, async (ws) => variablesOf(await ws.plane(PLANE).get(VARIABLES_KEY)))
                .then((v) => (readVariables = v))
                .catch(() => {})
        }
        // a delegate's app uses its lead's database, shown there
        if (name.includes('.')) {
            db = null
            return
        }
        readDb().catch((e) => {
            db = null
            failed = `The app's database couldn't be read: ${errorText(e)}`
        })
        isPersisted().then((p) => (persisted = p))
    })

    function restore() {
        const id = checkpoint
        if (id === null) return
        return act(async () => {
            const result = await appDbs.restore(name, id)
            // a restore is a change here: synced like any
            if (result.how !== 'none') sync.dbChanged(name)
            restored =
                result.how === 'none'
                    ? 'It was at that checkpoint already.'
                    : `Restored: ${result.undone === 1 ? '1 change' : `${result.undone} changes`} undone. The app reloads.`
            checkpoint = null
            await readDb()
        }, { doing: 'Restoring app data…' })
    }

    function exportDb() {
        return act(async () => {
            const base = (entry?.title || 'app').replace(/[^\p{L}\p{N} _-]+/gu, '').trim() || 'app'
            download(await appDbs.exportFile(name), `${base}.sqlite`)
        })
    }

    /** Where the database's sync stands. */
    const dbSync = $derived(db ? sync.dbState(name) : undefined)

    /** Settle the database's conflict on `side`. @param {'mine' | 'theirs'} side */
    function settleDb(side) {
        return act(async () => {
            await sync.resolveDb(name, side)
            await readDb()
        })
    }

    function keep() {
        return act(async () => {
            persisted = await askPersist()
            if (!persisted) throw new Error("The browser didn't agree to keep it: it decides by how the site is used (in Safari, add the studio to the home screen)")
        })
    }
</script>

<Dialog label={published ? 'Session published' : headings[view]} onClose={() => { if (!doing) onClose() }} width="30rem">
    {#snippet heading()}
        <h2 bind:this={viewHeading} tabindex="-1">{published ? 'Session published' : headings[view]}</h2>
    {/snippet}

    <div class="view" bind:this={panel}>
        {#if view === 'overview'}
            {@render overview()}
        {:else if view === 'fork'}
            <p class="hint">Create a new session from “{sessionTitle}”.{#if db} Its app gets a separate copy of the database.{/if}</p>
            {@render contentChoices(true)}
        {:else if view === 'export'}
            <p class="hint">Download “{sessionTitle}” as an importable .agex file.{#if db} You can download the SQLite database separately under App database.{/if}</p>
            {@render contentChoices(false)}
        {:else if view === 'publish'}
            {#if published}
                <p class="hint">{published.replaced ? 'The previous gist was gone, so this publication has new links.' : 'Anyone with a link can open this session.'} ({formatBytes(published.size)})</p>
                {#each [{ label: 'The app alone', url: runUrl(location.origin, published, { play: true }) }, { label: 'The app and how it was made', url: runUrl(location.origin, published) }] as link (link.url)}
                    <div class="link">
                        <span>{link.label}</span>
                        <code>{link.url}</code>
                        <button onclick={() => copyLink(link.url)} aria-label={`${copied === link.url ? 'Copied' : 'Copy link for'} ${link.label.toLowerCase()}`}>{copied === link.url ? 'Copied' : 'Copy'}</button>
                    </div>
                {/each}
                <p class="hint"><a href={published.url} target="_blank" rel="noreferrer">View gist on GitHub</a></p>
            {:else}
                <p class="hint">Share “{sessionTitle}” through a GitHub gist.</p>
                {@render contentChoices(false)}
                {#if prior === undefined && !failed}
                    <p class="hint" role="status">Checking for an existing link…</p>
                {:else if prior}
                    <fieldset class="choices" disabled={working}>
                        <legend>Publish to</legend>
                        <label class="choice">
                            <input type="radio" bind:group={publishDestination} value="existing" />
                            {@render choiceText('Update existing link', 'People can keep using the link they already have.')}
                        </label>
                        <label class="choice">
                            <input type="radio" bind:group={publishDestination} value="new" />
                            {@render choiceText('Create new link', 'Publish a separate copy with its own link.')}
                        </label>
                    </fieldset>
                {/if}
                <label class="acknowledgment">
                    <input type="checkbox" bind:checked={understood} disabled={working} />
                    <span>I understand that anyone with the link can see the files, conversation, session variables, and app.</span>
                </label>
            {/if}
        {:else if view === 'delete'}
            {#if synced}
                <fieldset class="choices" disabled={working}>
                    <legend>Remove “{sessionTitle}” from</legend>
                    <label class="choice">
                        <input type="radio" bind:group={deleteScope} value="device" />
                        {@render choiceText('This device only', 'Download it again from Cloud. Local changes that have yet to sync will be lost.')}
                    </label>
                    <label class="choice">
                        <input type="radio" bind:group={deleteScope} value="all" />
                        {@render choiceText('All devices', 'Move it to the sync repo’s trash. You can restore it until the trash is emptied.')}
                    </label>
                </fieldset>
            {:else}
                <p class="hint">Permanently delete “{sessionTitle}” from this browser?</p>
            {/if}
        {:else}
            <p class="hint">Restoring discards changes to the app’s saved data made after the selected point.{#if sharing.length > 0} This database is shared with {sharing.join(', ')}.{/if}</p>
            {#if restored}<p class="hint" role="status">{restored}</p>{/if}
            <fieldset class="choices" disabled={working}>
                <legend>Restore point</legend>
                {#each checkpoints as cp (cp.id)}
                    <label class="choice">
                        <input type="radio" bind:group={checkpoint} value={cp.id} />
                        {@render choiceText(cp.label || 'Checkpoint', `${cp.auto ? 'Automatic' : 'Saved'} · ${formatDate(new Date(cp.time).toISOString())}`)}
                    </label>
                {/each}
            </fieldset>
        {/if}

        {#if doing}<p class="hint under-way" role="status">{doing}</p>{/if}
        {#if failed}<p class="failed" role="alert">{failed}</p>{/if}
    </div>

    {#snippet actions()}
        {#if view === 'overview' || (view === 'publish' && published)}
            <button onclick={onClose}>Done</button>
        {:else}
            <button disabled={working} onclick={back}>Back</button>
            {#if view === 'fork'}
                <button class="primary" disabled={working} onclick={fork}>Create fork</button>
            {:else if view === 'export'}
                <button class="primary" disabled={working} onclick={exportBundle}>Download .agex</button>
            {:else if view === 'publish'}
                <button class="primary" disabled={working || !understood || prior === undefined} onclick={publish}>{updatingLink ? 'Update link' : 'Publish'}</button>
            {:else if view === 'delete'}
                <button class="primary" disabled={working || (synced && deleteScope === null)} onclick={removeSession}>
                    {synced ? (deleteScope === 'all' ? 'Move to trash' : deleteScope === 'device' ? 'Remove from this device' : 'Delete session') : 'Delete permanently'}
                </button>
            {:else}
                <button class="primary" disabled={working || checkpoint === null} onclick={restore}>Restore app data</button>
            {/if}
        {/if}
    {/snippet}
</Dialog>

{#snippet overview()}
    <label class="field">
        <span>Name</span>
        <input
            class="input"
            bind:value={title}
            placeholder="New session"
            onkeydown={(e) => e.key === 'Enter' && rename()}
            onblur={rename}
        />
    </label>

    <div class="action-list">
        <button data-view="fork" onclick={() => openAction('fork')}>Fork…</button>
        <button data-view="export" onclick={() => openAction('export')}>Export…</button>
        <button data-view="publish" onclick={() => openAction('publish')}>Publish…</button>
        <button class="delete-action" data-view="delete" onclick={() => openAction('delete')}>Delete…</button>
    </div>

    <details bind:open={variablesOpen}>
        <summary>Variables</summary>
        <div class="details-body">
            <p class="hint">
                Configuration anyone may read, like a service's URL: the app has them as <code>window.env</code>, the agent as <code>env</code>. They go with the session when
                it's shared or published, so a secret never goes here: an API token or password belongs in Settings, under Keys. A key made to be public (an anon key) is fine.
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
                                oninput={(e) => (edits[n] = e.currentTarget.value)}
                                onkeydown={(e) => e.key === 'Enter' && saveEdit(n)}
                                onblur={() => saveEdit(n)}
                            />
                            <button onclick={() => setVariables({ [n]: null })} aria-label="Remove {n}">Remove</button>
                            {#if keyNames.has(n)}<small>Hidden from the agent: one of its keys has this name.</small>{/if}
                        </li>
                    {/each}
                </ul>
            {/if}
            <div class="row">
                <input class="input small name" bind:value={newName} placeholder="NAME" aria-label="New variable's name" />
                <input class="input small" bind:value={newValue} placeholder="Value" aria-label="New variable's value" onkeydown={(e) => e.key === 'Enter' && addVariable()} />
                <button disabled={newName.trim() === ''} onclick={addVariable}>Add</button>
            </div>
            {#if variableErrors.length > 0}
                <ul class="failed" role="alert">
                    {#each variableErrors as e, i (i)}<li>{e}</li>{/each}
                </ul>
            {/if}
        </div>
    </details>

    {#if db}
        <details bind:open={databaseOpen}>
            <summary>App database{#if dbSync?.state === 'conflict'} <span class="sync-warning">Sync conflict</span>{/if}</summary>
            <div class="details-body">
                <p class="hint">
                    {formatBytes(db.bytes)}, {db.tables.length === 1 ? '1 table' : `${db.tables.length} tables`}{#if db.tables.length > 0}: {db.tables.join(', ')}{/if}.
                    {#if sharing.length > 0}Shared with {sharing.join(', ')}.{/if}
                </p>
                {#if dbSync?.state === 'conflict'}
                    <div class="attention">
                        <p>{dbSync.detail} The other version is saved under Restore app data after you choose.</p>
                        <div class="row">
                            <button disabled={working} onclick={() => settleDb('mine')} title="This device's data stands; the synced changes are kept as a checkpoint">Keep this device's</button>
                            {#if dbSync.conflict?.step !== 'adopt'}
                                <button disabled={working} onclick={() => settleDb('theirs')} title="The synced data stands; this device's changes are kept as a checkpoint">Use the synced</button>
                            {/if}
                        </div>
                    </div>
                {:else if dbSync?.state === 'too-large'}
                    <p class="hint">{dbSync.detail} Syncing it uploads a copy of it whole now and then.</p>
                {:else if dbSync?.state === 'error'}
                    <p class="hint">Its sync failed: {dbSync.detail}</p>
                {:else if dbSync?.state === 'waiting'}
                    <p class="hint">{dbSync.detail} It syncs again shortly.</p>
                {:else if dbSync?.state === 'pending'}
                    <p class="hint">{dbSync.detail}</p>
                {:else if sync.syncs(name)}
                    <p class="hint">{dbSync?.state === 'synced' ? 'Synced with the session.' : 'It syncs with the session.'}</p>
                {:else}
                    <p class="hint">
                        On this device only{sync.connected ? ' until the session syncs (once it has a name)' : ': sync is off'}, so export it to keep a copy.
                        {#if persisted === false}The browser may also clear it when space runs low.{/if}
                    </p>
                {/if}
                <div class="row">
                    {#if dbSync?.state === 'too-large'}
                        <button disabled={working} onclick={() => act(() => sync.allowLarge(db?.id ?? '', name))}>Sync it anyway</button>
                    {:else if dbSync?.state === 'error' || dbSync?.state === 'waiting'}
                        <button disabled={working} onclick={() => act(() => sync.syncDbNow(name))}>Retry</button>
                    {/if}
                    <button disabled={working} onclick={exportDb} title="A SQLite file (.sqlite) any SQLite tool opens">Export as .sqlite</button>
                    {#if persisted === false}
                        <button disabled={working} onclick={keep} title="Ask the browser not to clear the studio's data when space runs low">Keep it on this device</button>
                    {/if}
                    {#if checkpoints.length > 0}
                        <button data-view="restore" onclick={() => openAction('restore')}>Restore app data…</button>
                    {/if}
                </div>
            </div>
        </details>
    {/if}
{/snippet}

{#snippet choiceText(label, description)}
    <span>
        <strong>{label}</strong>
        <small>{description}</small>
    </span>
{/snippet}

{#snippet contentChoices(includeFiles)}
    <fieldset class="choices" disabled={working}>
        <legend>Include</legend>
        {#each contents as option (option.value)}
            {#if includeFiles || option.value !== 'files'}
                <label class="choice">
                    <input type="radio" bind:group={included} value={option.value} />
                    {@render choiceText(option.label, option.detail)}
                </label>
            {/if}
        {/each}
    </fieldset>
{/snippet}

<style>
    h2 {
        flex: 1;
        min-width: 0;
        font-size: 1.2rem;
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
        font-size: 0.75rem;
        color: var(--text-muted);
    }
    .field .input {
        padding: 0.45rem 0.6rem;
        font-size: 0.95rem;
    }
    .hint {
        font-size: 0.8rem;
        color: var(--text-muted);
        margin: 0;
    }
    .action-list,
    .details-body {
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
    details {
        border-top: 1px solid var(--border);
        font-size: 0.85rem;
    }
    summary {
        padding: 0.55rem 0.25rem 0;
        cursor: pointer;
    }
    .details-body {
        padding-top: 0.55rem;
    }
    .sync-warning {
        color: var(--caution);
        font-size: 0.75rem;
        margin-left: 0.35rem;
    }
    .choices {
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
        border: 0;
        min-width: 0;
        padding: 0;
    }
    .choices legend {
        font-size: 0.8rem;
        color: var(--text-muted);
        padding: 0 0 0.35rem;
    }
    .choice,
    .acknowledgment {
        display: flex;
        align-items: flex-start;
        gap: 0.5rem;
        font-size: 0.85rem;
        cursor: pointer;
    }
    .choice {
        padding: 0.5rem 0.65rem;
        border: 1px solid var(--border);
        border-radius: 6px;
    }
    .choice:has(input:checked) {
        border-color: var(--accent);
        background: var(--surface-hover);
    }
    .choice input,
    .acknowledgment input {
        margin-top: 0.15rem;
        accent-color: var(--accent);
    }
    .choice small {
        display: block;
        font-size: 0.75rem;
        color: var(--text-muted);
        overflow-wrap: anywhere;
    }
    .input.small {
        flex: 1;
        min-width: 10rem;
        padding: 0.3rem 0.55rem;
        font-size: 0.85rem;
    }
    .row {
        display: flex;
        flex-wrap: wrap;
        gap: 0.4rem;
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
    .attention {
        border: 1px solid var(--caution);
        border-radius: 6px;
        padding: 0.5rem 0.75rem;
        margin-block: 0.5rem;
    }
    .attention p {
        margin: 0 0 0.5rem;
        font-size: 0.8rem;
    }
    .primary {
        background: var(--accent);
        border-color: var(--accent);
        color: white;
        padding: 0.4rem 0.75rem;
    }
    .primary:hover:not(:disabled) {
        background: var(--accent-hover);
        border-color: var(--accent-hover);
    }
    .failed {
        color: var(--error);
        font-size: 0.8rem;
    }
    ul.failed {
        margin: 0.4rem 0 0;
        padding-left: 1rem;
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
    .input.small.name {
        flex: 0 1 9rem;
        min-width: 6rem;
        font-family: var(--font-mono);
    }
    .hint code {
        font-family: var(--font-mono);
        font-size: 0.78rem;
    }
    .hint a {
        color: var(--accent);
    }
    .link {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.4rem;
        font-size: 0.8rem;
    }
    .link span {
        width: 100%;
        color: var(--text-muted);
    }
    .link code {
        flex: 1;
        min-width: 0;
        overflow-x: auto;
        white-space: nowrap;
        background: var(--input-bg);
        padding: 0.3rem 0.4rem;
        border-radius: 4px;
    }
</style>
