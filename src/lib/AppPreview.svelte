<script module>
    /** The apps host has no page that works offline, only its root one:
     *  found out by the first preview. */
    let onlyRoot = false
    /** How long after the frame loads its page may take to be heard. */
    const HEARD_MS = 1000
</script>

<script>
    /**
     * The live preview: the session's app, built from its files under
     * app/ and rendered in an iframe at the apps origin (a separate
     * origin, so the app can't reach the studio's storage or DOM). The
     * studio posts the built HTML to the origin's bootloader, and
     * answers the app's calls to it: `getCacheValue`, its storage,
     * `notify`, its agent tasks (`agex.task`, run on the viewer's model,
     * counted on its meter), its own agent's model calls (`agex.model`,
     * likewise), its requests that carry a secret (`agex.fetch`, filled
     * from the app's grants), its database (`agex.db`, the session's) and
     * the work it marks in flight (`agex.busy`). The preview rebuilds when the app's
     * files change, and reloads the app when its database changes under
     * it (a restore, or a sync, which only offers the reload while the
     * app is busy).
     *
     * It is the iframe `test_app` acts on with `live: true`. Its bar is
     * the workbench's: it says whether it is loading and whether there is
     * an app, and rebuilds when asked.
     *
     * What the app reaches is its host's to say (`app-host.js`): local
     * Studio's, or a Hub's, whose sessions' apps show from the copy on
     * this device.
     */
    import { onDestroy, tick, untrack } from 'svelte'
    import { errorText } from './errors.js'
    import { addPreview, callStarted, callsLost, cancelTasks, startTask } from './app-control.js'
    import { dbRestores } from './db-restore.svelte.js'
    import { afterDbChange, busyCount, setLiveBusy } from './app-busy.js'
    import { formatDate } from './format-time.js'
    import { appDigest, hasApp } from './app-files.js'
    import { buildAppPage, reseedAppPage } from './app-html.js'
    import { hostInit } from './app-assets.js'
    import { checkBag, read as readAppStorage, write as writeAppStorage } from './app-storage.js'
    import { pageGone, pageLoaded, pageUp } from './send-control.js'
    import { noNeeds } from './app-needs.js'
    import AppNeedsPanel from './AppNeedsPanel.svelte'
    import { cancelModel, cancelModels, relayModel } from './app-model.js'
    import { cancelFetch, cancelFetches, relayFetch } from './app-fetch.js'
    import { RATE } from './app-meter.js'
    import { APPS_ORIGIN, BOOT_PATH, isFromAppFrame, replyToApp } from './apps-origin.js'
    import { layout } from './layout.svelte.js'
    import { LocalApp } from './local-app.svelte.js'
    import { ChatSession } from './session.svelte.js'

    /** @type {{ session: import('./session-view.js').SessionView, loading?: boolean, empty?: boolean, asking?: boolean }} */
    let { session, loading = $bindable(false), empty = $bindable(false), asking = $bindable(false) } = $props()

    /** Whoever answers this session's app. @type {import('./app-host.js').AppHost} */
    const host = $derived(session instanceof ChatSession ? new LocalApp(session) : /** @type {NonNullable<typeof session.app>} */ (session.app)())
    $effect(() => {
        const shown = host
        return untrack(() => shown.open?.())
    })

    /** @type {HTMLIFrameElement | null} */
    let iframe = $state(null)
    /** The bootloader's URL, cache-busted per load so each load reloads it. */
    /** @type {string | null} */
    let appsUrl = $state(null)
    /** @type {string | null} */
    let failed = $state(null)
    /** @type {string[]} */
    let resourceErrors = $state([])
    /** The built page, and the session whose app it is: posted each time
     *  the bootloader says it's ready, which is again whenever the app
     *  reloads itself. */
    /** @type {{ page: import('./app-html.js').AppPage, name: string } | null} */
    let current = null
    /** The app's fingerprint when it was last built. */
    let builtDigest = ''
    /** Each load's number, in the order they started. */
    let loads = 0
    /** The load whose build is the one to show: an earlier one that
     *  finishes after it is dropped. */
    let latest = 0

    /** Loads in flight: reading the files, building, posting the page. */
    let building = 0
    /** Those waiting for the preview to settle (`whenSettled`). */
    /** @type {(() => void)[]} */
    let settling = []

    /** Tell those waiting once no rebuild is due or under way. */
    function settleCheck() {
        if (timer !== null || building > 0) return
        const waiting = settling
        settling = []
        for (const fn of waiting) fn()
    }

    /** Settles once the preview has gone on with the app's files as they
     *  are: no rebuild is due (a write's debounce) or under way. Its page
     *  may still be loading, which `test_app` waits for on its own. */
    function whenSettled() {
        return new Promise((resolve) => {
            // once the DOM shows what the load did (a first app's iframe)
            settling.push(() => void tick().then(() => resolve(undefined)))
            settleCheck()
        })
    }

    async function load(force = false) {
        building += 1
        try {
            await loadNow(force)
        } finally {
            building -= 1
            settleCheck()
        }
    }

    /** The preview shows a note in the page's place: the page goes, and
     *  its model calls, tasks and requests with it, which would answer no one. */
    function dropPage() {
        if (iframe === null) return
        pageGone(iframe, 'studio')
        cancelModels(iframe)
        cancelTasks(iframe)
        cancelFetches(iframe)
    }

    /** Whether the page in the frame has asked for the app. Until then
     *  it may be an error page, and stays out of sight. */
    let heard = $state(false)
    /** The apps host can't be reached, and its page isn't on this device. */
    let unreachable = $state(false)
    /** The host's page in the frame. */
    let hostPath = BOOT_PATH

    /** @param {string} path */
    function openHost(path) {
        heard = false
        unreachable = false
        hostPath = path
        appsUrl = `${APPS_ORIGIN}${path}?t=${Date.now()}`
    }

    /** A page that loads and says nothing isn't the host's: missing
     *  there, or the browser's own for no connection. */
    function frameLoaded() {
        const url = appsUrl
        setTimeout(() => {
            if (heard || appsUrl !== url || url === null) return
            if (hostPath !== '/') return openHost('/')
            dropPage()
            appsUrl = null
            unreachable = true
            loading = false
        }, HEARD_MS)
    }

    async function loadNow(force = false) {
        const ticket = ++loads
        const from = untrack(() => host)
        let read
        try {
            read = await from.read()
        } catch (e) {
            if (ticket < latest || host !== from) return
            dropPage()
            failed = errorText(e)
            return
        }
        if (read === null) return
        // the page has the variables as window.env: a change is a new page
        const { app, variables } = read
        // a later load already read the files and went on with them
        if (ticket < latest) return
        const digest = `${appDigest(app)}\n${JSON.stringify(variables)}`
        if (!force && digest === builtDigest && appsUrl !== null) return
        latest = ticket
        unreachable = false
        builtDigest = digest
        resourceErrors = []
        failed = null
        if (!hasApp(app)) {
            empty = true
            dropPage()
            appsUrl = null
            return
        }
        empty = false
        loading = true
        const { name } = from
        try {
            const page = await buildAppPage(app.files, {
                appBinaries: app.binaries,
                appStorage: { seed: readAppStorage(name), writeable: true },
                variables,
            })
            if (ticket !== latest) return
            current = { page, name }
            // the studio replaces the page: an action waiting on it fails
            // saying so, not as though the app had navigated
            if (iframe !== null) pageGone(iframe, 'studio')
            openHost(onlyRoot ? '/' : BOOT_PATH)
        } catch (e) {
            if (ticket !== latest) return
            // the preview shows the error in the page's place
            dropPage()
            failed = errorText(e)
            loading = false
        }
    }

    // Rebuild when the session's app may have changed (a tool call that
    // wrote, an undo), and only if its files actually did.
    /** Build the app again from its files. */
    export function rebuild() {
        void load(true)
    }

    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null
    $effect(() => {
        const wait = host.watch()
        if (timer !== null) clearTimeout(timer)
        timer = null
        if (wait) return settleCheck()
        timer = setTimeout(() => {
            timer = null
            void load()
        }, 300)
    })

    $effect(() => addPreview({ name: () => host.name, shown: () => current?.name ?? null, iframe: () => iframe, settled: whenSettled }))

    /** The app data stamp when the app was last built: past it, another
     *  device's data arrived, and the preview offers to reload. */
    let seenAppData = $state(untrack(() => host.dataStamp))

    /** The app's work in flight, as its page last said (`agex.busy`). */
    let busy = 0
    /** Whether a sync changed the app's database while it was busy, so
     *  the preview offers the reload it didn't do. */
    let dbOffered = $state(false)

    $effect(() => {
        setLiveBusy(() => ({ busy, offered: dbOffered }))
        return () => setLiveBusy(null)
    })

    function reloadWithData() {
        seenAppData = host.dataStamp
        dbOffered = false
        void load(true)
    }

    // A restore of the app's database (here, or in another tab), or a
    // sync that brought another device's changes to it, leaves the app
    // holding data from before: it reloads, unless a sync finds it busy,
    // which offers the reload instead.
    let seenRestores = untrack(() => host.changes.count)
    /** Offers decided whose database lookup hasn't come back yet, for
     *  the page they were decided on. */
    let offering = 0
    /** The pages the preview has given the app, counted: an offer
     *  decided on one is dropped once another took its place. */
    let pages = 0
    $effect(() => {
        const { count, id, cause } = host.changes
        if (count === seenRestores) return
        seenRestores = count
        const from = host
        // decided now, an offer still being looked up counting as made:
        // the work may settle, and another sync come, while it runs
        const after = afterDbChange(cause, busy, untrack(() => dbOffered) || offering > 0)
        if (after === 'offer') offering += 1
        const page = pages
        void from.databaseId().then((mine) => {
            const samePage = page === pages
            if (after === 'offer' && samePage) offering -= 1
            // a Hub's changes are always to its app's own
            if (mine !== id || (mine === null && from instanceof LocalApp) || host !== from) return
            if (after === 'reload') void load(true)
            // a page since holds the database as it is now
            else if (samePage) dbOffered = true
        })
    })

    /** The app's database's id, once it has one: looked up again when a
     *  question about some database comes (it may be named since). */
    let dbId = $state(/** @type {string | null} */ (null))
    $effect(() => {
        void Object.keys(dbRestores.asking).length
        const from = host
        void from.databaseId().then((id) => {
            if (host === from) dbId = id
        })
    })

    /** A restore of the app's database the agent asks about, waiting on the person. */
    const restoring = $derived(dbId === null ? null : (dbRestores.asking[dbId] ?? null))
    $effect(() => {
        asking = restoring !== null || host.needs !== null || host.asking
    })

    /** The app's storage, the last bag it posted, and its session's name. */
    /** @type {{ name: string, bag: Record<string, string> } | null} */
    let storageToWrite = null
    /** @type {ReturnType<typeof setTimeout> | null} */
    let storageTimer = null

    /** Write the app's storage now, if it posted any since the last write. */
    function flushStorage() {
        if (storageTimer !== null) clearTimeout(storageTimer)
        storageTimer = null
        if (storageToWrite === null) return
        const { name, bag } = storageToWrite
        storageToWrite = null
        try {
            writeAppStorage(name, bag)
            host.saved(bag)
        } catch (e) {
            // the studio's storage is full: the app's saved data stays as it was
            console.warn('[app] storage not saved:', e)
        }
    }

    /** What the app declares it needs, as its built page has it. */
    const needs = () => (current?.name === host.name ? current.page.needs : noNeeds())

    /** What the data's problem buttons last failed at. */
    let dataFailed = $state('')

    /** @param {() => Promise<void>} work */
    async function onProblem(work) {
        dataFailed = ''
        try {
            await work()
        } catch (e) {
            dataFailed = errorText(e)
        }
    }

    /** @param {import('./app-host.js').DataProblem} problem */
    async function saveData(problem) {
        const link = document.createElement('a')
        link.href = URL.createObjectURL(new Blob([new Uint8Array(await problem.save())], { type: 'application/vnd.sqlite3' }))
        link.download = `${session.title || 'app'}.sqlite`
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    }

    /** @param {MessageEvent} event */
    async function onMessage(event) {
        if (iframe === null || !isFromAppFrame(event, iframe)) return
        const data = event.data
        if (!data) return
        if (data.type === 'agex-host-ready') {
            heard = true
            onlyRoot = hostPath === '/'
            // the bootloader is back in the app's place: the app reloaded
            // itself, unless the studio's rebuild already said it replaced
            // the page; actions wait for the page's bridge
            pageGone(iframe, 'app')
            // the calls the page before it made would answer no one. Stopped
            // now, before the next page runs: an app's classic scripts run as
            // its document parses, so its first calls come before its bridge
            // says it is ready
            callsLost(iframe)
            cancelModels(iframe)
            cancelTasks(iframe)
            cancelFetches(iframe)
        }
        if (data.type === 'agex-host-ready' && current !== null) {
            // seeded with what the app saved so far: on its first load
            // that's what it was built with, after a reload of its own
            // it's what it saved before reloading
            flushStorage()
            // a fresh page: nothing in flight, and the database as it is now
            busy = 0
            dbOffered = false
            pages += 1
            offering = 0
            const page = reseedAppPage(current.page, { seed: readAppStorage(current.name), writeable: true })
            replyToApp(iframe, hostInit(page, data))
            loading = false
            return
        }
        if (data.type === 'agex-bridge-ready') {
            // the app's page is up, and test_app can act on it again
            pageUp(iframe)
            return
        }
        if (data.type === 'agex-page-loaded') {
            // its document loaded (its imports with it): live actions start
            pageLoaded(iframe)
            return
        }
        if (data.type === 'agex-cache-get') {
            const { id, key } = data
            const frame = iframe
            const done = callStarted(frame)
            try {
                const value = await host.cache(String(key))
                replyToApp(frame, { type: 'agex-cache-get-result', id, data: value ?? null, error: null })
            } catch (e) {
                replyToApp(frame, { type: 'agex-cache-get-result', id, data: null, error: errorText(e) })
            } finally {
                done()
            }
            return
        }
        if (data.type === 'agex-app-storage') {
            // the app's storage, written a moment after it settles; a
            // bag the shim wouldn't have kept (not all strings, or past
            // its quota) isn't written at all
            const bag = checkBag(data.data)
            if (bag === null) return
            storageToWrite = { name: host.name, bag }
            if (storageTimer === null) storageTimer = setTimeout(flushStorage, 300)
            return
        }
        if (data.type === 'agex-task') {
            const frame = iframe
            const done = callStarted(frame)
            // stopped with the page: a task left running would spend the viewer's model for no one
            const task = startTask(frame)
            try {
                const value = await host.task({ spec: data.spec, inputs: data.inputs }, needs(), task.signal)
                replyToApp(frame, { type: 'agex-task-result', id: data.id, value: value === undefined ? null : value, error: null })
            } catch (e) {
                replyToApp(frame, { type: 'agex-task-result', id: data.id, value: null, error: errorText(e) })
            } finally {
                task.done()
                done()
            }
            return
        }
        if (data.type === 'agex-model') {
            // one model call of the app's own agent, its events streamed back
            const frame = iframe
            const done = callStarted(frame)
            try {
                await relayModel(frame, data, host.model(needs()))
            } finally {
                done()
            }
            return
        }
        if (data.type === 'agex-model-cancel') {
            cancelModel(iframe, data.id)
            return
        }
        if (data.type === 'agex-fetch') {
            // a request with a secret, for one its built page declares
            const frame = iframe
            const done = callStarted(frame)
            try {
                await relayFetch(frame, data, host.fetch(current?.page.needs ?? null))
            } finally {
                done()
            }
            return
        }
        if (data.type === 'agex-fetch-cancel') {
            cancelFetch(iframe, data.id)
            return
        }
        if (data.type === 'agex-db') {
            // the database of the session this preview shows, never one
            // the message names
            const frame = iframe
            const done = callStarted(frame)
            try {
                replyToApp(frame, await host.db(data))
            } finally {
                done()
            }
            return
        }
        if (data.type === 'agex-notify') {
            const { shown, reason } = host.notify(data)
            replyToApp(iframe, { type: 'agex-notify-result', id: data.id, shown, error: reason })
            return
        }
        if (data.type === 'agex-escape') {
            layout.escape()
            return
        }
        if (data.type === 'agex-busy') {
            // the app's work in flight; it settling leaves an offer showing
            busy = busyCount(data.busy)
            return
        }
        if (data.type === 'agex-iframe-resource-error') {
            resourceErrors = [...resourceErrors, `<${data.tag} ${data.attr}="${data.url}">`].slice(-5)
        }
    }

    onDestroy(() => {
        if (timer !== null) clearTimeout(timer)
        timer = null
        building = 0
        settleCheck()
        flushStorage()
        if (iframe !== null) {
            cancelModels(iframe)
            cancelTasks(iframe)
            cancelFetches(iframe)
        }
    })
</script>

<svelte:window onmessage={onMessage} ononline={() => { if (unreachable) rebuild() }} />

<div class="preview">
    {#if host.dataStamp > seenAppData && !empty}
        <div class="data-note">
            The app's data changed on another device.
            <button onclick={reloadWithData}>Reload the app</button>
        </div>
    {:else if dbOffered && !empty}
        <div class="data-note">
            The app's database changed on another device while the app was busy.
            <button onclick={reloadWithData}>Reload the app</button>
        </div>
    {/if}
    {#if restoring}
        <div class="consent">
            <p>
                The agent asks to restore the app's data to the checkpoint “{restoring.checkpoint.label || 'unnamed'}”, taken {formatDate(new Date(restoring.checkpoint.time).toISOString())}.
                Everything the app stored since then is lost.
            </p>
            <button onclick={() => restoring.answer(true)}>Restore</button>
            <button class="secondary" onclick={() => restoring.answer(false)}>Keep it as it is</button>
        </div>
    {/if}
    {#if host.needs}
        <div class="consent needs">
            <AppNeedsPanel question={host.needs} />
        </div>
    {/if}
    {#if host.problem}
        {@const { problem } = host}
        <div class="consent">
            <p>The app’s data stopped syncing with the Hub. {problem.detail}{#if dataFailed}<br />{dataFailed}{/if}</p>
            <button class="secondary" onclick={() => onProblem(() => saveData(problem))}>Download this device’s data</button>
            <button onclick={() => onProblem(problem.resume)}>Go on with the Hub’s copy</button>
        </div>
    {/if}
    {#if host.calls}
        {@const { calls } = host}
        <div class="consent">
            {#if calls.kind === 'allow'}
                <p>This app came from elsewhere, and asks to use the Hub’s model. Its calls are on your account. Let it?</p>
                <button onclick={calls.goOn}>Allow it</button>
                <button class="secondary" onclick={calls.stop}>Not now</button>
            {:else if calls.kind === 'stopped'}
                <p>This app’s model calls are stopped.</p>
                <button class="secondary" onclick={calls.goOn}>Let them go on</button>
            {:else}
                <p>This app made {calls.calls} {calls.model ? 'model' : 'agent'} calls in the last minute, on your key, so its calls are paused: more than {calls.model ? RATE.modelCalls : RATE.calls} a minute can be a loop. Let it go on?</p>
                <button onclick={calls.goOn}>Keep going</button>
                <button class="secondary" onclick={calls.stop}>Stop its calls</button>
            {/if}
        </div>
    {/if}
    {#if failed}
        <p class="note error">The app couldn't be built: {failed}</p>
    {:else if empty}
        <p class="note">No app yet. Ask for one: it lives under <code>app/</code>, starting from <code>app/index.html</code>.</p>
    {:else if unreachable}
        <p class="note">
            This app can’t open without a connection yet. Once an app has opened here online, they open offline too.
            <button class="retry" onclick={rebuild}>Try again</button>
        </p>
    {:else if appsUrl}
        <iframe
            bind:this={iframe}
            class:unheard={!heard}
            src={appsUrl}
            onload={frameLoaded}
            title="App preview"
            allow="autoplay; microphone; camera; geolocation; gyroscope; accelerometer; magnetometer; midi; fullscreen; screen-wake-lock; web-share; clipboard-write"
        ></iframe>
    {/if}
    {#if resourceErrors.length > 0}
        <div class="errors">
            {#each resourceErrors as e}<div>failed to load {e}</div>{/each}
        </div>
    {/if}
</div>

<style>
    .data-note {
        display: flex;
        align-items: center;
        gap: 0.6rem;
        padding: 0.4rem 0.8rem;
        border-bottom: 1px solid var(--border);
        background: var(--surface);
        font-size: var(--size-sm);
    }
    .data-note button,
    .retry {
        background: var(--text);
        color: var(--bg);
        border: none;
        border-radius: var(--round-sm);
        padding: 0.2rem 0.6rem;
        cursor: pointer;
    }
    .consent :global(button) {
        background: var(--text);
        color: var(--bg);
        border: none;
        border-radius: var(--round-sm);
        padding: 0.2rem 0.6rem;
        font-size: var(--size-xs);
        cursor: pointer;
    }
    .consent {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
        padding: 0.6rem 0.8rem;
        border-bottom: 1px solid var(--border);
        background: var(--surface);
        font-size: var(--size-md);
    }
    .consent p {
        width: 100%;
        margin: 0;
    }
    .consent.needs {
        display: block;
        max-height: 60%;
        overflow-y: auto;
        padding-bottom: 0;
    }
    .consent :global(.secondary) {
        background: transparent;
        border: 1px solid var(--border);
        color: var(--text);
    }
    .preview {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        background: var(--bg);
    }
    iframe {
        flex: 1;
        width: 100%;
        border: none;
        /* an app is its own page: the ground and the scheme it was made
           for, whichever theme is round it */
        background: #1a1a2e;
        color-scheme: normal;
    }
    iframe.unheard {
        visibility: hidden;
    }
    .note {
        padding: 1rem;
        color: var(--text-muted);
    }
    .error {
        color: var(--error);
        white-space: pre-line;
    }
    .errors {
        font-size: var(--size-xs);
        color: var(--warning);
        padding: 0.3rem 0.8rem;
        border-top: 1px solid var(--border);
    }
</style>
