<script>
    /** The session overview and the options and confirmation for each action. */
    import { onMount, tick } from 'svelte'
    import { appDbs } from './app-db-clients.js'
    import { formatBytes } from './bytes.js'
    import { formatDate } from './format-time.js'
    import { errorText } from './errors.js'
    import { askPersist, isPersisted } from './persist.js'
    import Choices from './Choices.svelte'
    import { distribution } from './distribution.svelte.js'
    import { Publication } from './publication.svelte.js'
    import PublishPage from './PublishPage.svelte'
    import SessionSheet from './SessionSheet.svelte'
    import SessionVariables from './SessionVariables.svelte'
    import { PLANE } from './store.js'
    import { studio } from './studio.svelte.js'
    import { sync } from './sync.svelte.js'
    import { VARIABLES_KEY, variablesOf } from './variables.js'

    /** @type {{ name: string, onClose: () => void, onPicked?: () => void }} */
    let { name, onClose, onPicked = () => {} } = $props()

    const entry = $derived(studio.sessions.find((s) => s.name === name))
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
    /** @type {SessionSheet | undefined} */
    let sheet = $state()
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

    /** Files alone make a fork, not something to share. */
    const shareable = contents.filter((c) => c.value !== 'files')
    const scopes = [
        { value: 'device', label: 'This device only', detail: 'Download it again from Cloud. Local changes that have yet to sync will be lost.' },
        { value: 'all', label: 'All devices', detail: 'Move it to the sync repo’s trash. You can restore it until the trash is emptied.' },
    ]

    /** @type {Publication | null} */
    let publication = $state.raw(null)

    let working = $state(false)
    /** What is under way, while it is, for the person to see. */
    let doing = $state('')
    /** @type {string | null} */
    let failed = $state(null)

    /** A page starts afresh each time. @param {string} next */
    function reset(next) {
        failed = null
        included = next === 'fork' ? 'history' : 'current'
        deleteScope = null
        checkpoint = null
        restored = null
        publication = next === 'publish' ? new Publication((shape, fresh) => distribution.publish(name, { shape, fresh })) : null
    }

    $effect(() => {
        const page = publication
        if (!page) return
        let active = true
        Promise.all([distribution.published(name, 'current'), distribution.published(name, 'app')]).then(
            ([session, app]) => { if (active) page.priors = { session, app } },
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

    /** @param {string} next */
    async function rename(next) {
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
    /** What's wrong with `changes`, or null when they couldn't be tried.
     *  @param {Record<string, string | null>} changes */
    async function changeVariables(changes) {
        /** @type {string[] | null} */
        let errors = null
        await act(async () => {
            let session = studio.opened(name)
            if (session === undefined) {
                await studio.switchTo(name)
                session = studio.opened(name)
            }
            errors = (await session?.setVariables(changes)) ?? ['the session isn\'t open']
        })
        return errors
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
        const page = publication
        if (!page) return
        await act(() => page.publish(), { doing: 'Publishing…' })
        if (page.made) {
            await tick()
            sheet?.focusHeading()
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

    /** The page's own button. */
    const submit = $derived.by(() => {
        switch (view) {
            case 'fork': return { label: 'Create fork', run: fork }
            case 'export': return { label: 'Download .agex', run: exportBundle }
            case 'publish': return publication && { ...publication.submit, run: publish }
            case 'delete': return {
                label: !synced ? 'Delete permanently' : deleteScope === 'all' ? 'Move to trash' : deleteScope === 'device' ? 'Remove from this device' : 'Delete session',
                disabled: synced && deleteScope === null,
                run: removeSession,
            }
            case 'restore': return { label: 'Restore app data', disabled: checkpoint === null, run: restore }
            default: return null
        }
    })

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

<SessionSheet
    bind:this={sheet}
    label={publication?.made ? 'Session published' : headings[view]}
    title={entry?.title ?? ''}
    bind:view
    menu={[
        { view: 'fork', label: 'Fork…' },
        { view: 'export', label: 'Export…' },
        { view: 'publish', label: 'Publish…' },
        { view: 'delete', label: 'Delete…', danger: true },
    ]}
    {submit}
    settled={!!publication?.made}
    {working}
    {doing}
    {failed}
    onRename={rename}
    onAction={reset}
    onBack={() => (failed = null)}
    {onClose}
    more={details}
>
    {#snippet page()}
        {#if view === 'fork'}
            <p class="hint">Create a new session from “{sessionTitle}”.{#if db} Its app gets a separate copy of the database.{/if}</p>
            <Choices legend="Include" options={contents} bind:value={included} disabled={working} />
        {:else if view === 'export'}
            <p class="hint">Download “{sessionTitle}” as an importable .agex file.{#if db} You can download the SQLite database separately under App database.{/if}</p>
            <Choices legend="Include" options={shareable} bind:value={included} disabled={working} />
        {:else if view === 'publish'}
            {#if publication}<PublishPage {publication} title={sessionTitle} {working} bind:failed />{/if}
        {:else if view === 'delete'}
            {#if synced}
                <Choices legend={`Remove “${sessionTitle}” from`} options={scopes} bind:value={deleteScope} disabled={working} />
            {:else}
                <p class="hint">Permanently delete “{sessionTitle}” from this browser?</p>
            {/if}
        {:else}
            <p class="hint">Restoring discards changes to the app’s saved data made after the selected point.{#if sharing.length > 0} This database is shared with {sharing.join(', ')}.{/if}</p>
            {#if restored}<p class="hint" role="status">{restored}</p>{/if}
            <Choices
                legend="Restore point"
                options={checkpoints.map((cp) => ({
                    value: cp.id,
                    label: cp.label || 'Checkpoint',
                    detail: `${cp.auto ? 'Automatic' : 'Saved'} · ${formatDate(new Date(cp.time).toISOString())}`,
                }))}
                bind:value={checkpoint}
                disabled={working}
            />
        {/if}
    {/snippet}
</SessionSheet>

{#snippet details()}
    <SessionVariables {variables} bind:open={variablesOpen} onChange={changeVariables} />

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
                        <button data-view="restore" onclick={() => sheet?.open('restore')}>Restore app data…</button>
                    {/if}
                </div>
            </div>
        </details>
    {/if}
{/snippet}

<style>
    .details-body {
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
    }
    details {
        border-top: 1px solid var(--border);
        font-size: var(--size-md);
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
        font-size: var(--size-xs);
        margin-left: 0.35rem;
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
    .attention {
        border: 1px solid var(--caution);
        border-radius: var(--round-sm);
        padding: 0.5rem 0.75rem;
        margin-block: 0.5rem;
    }
    .attention p {
        margin: 0 0 0.5rem;
        font-size: var(--size-sm);
    }
</style>
