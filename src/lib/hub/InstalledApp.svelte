<script>
    import { onDestroy, onMount, tick } from 'svelte'
    import { errorText } from '../errors.js'

    /** @typedef {Awaited<ReturnType<typeof import('./installation.js').installation>>} Installation */
    /** @typedef {import('../app-catalog.js').AppPackage & { schemaVersion: number }} Offer */
    /** @type {{ app: Installation, offer?: Offer, connected: boolean, callsPort?: () => MessagePort | undefined }} */
    let { app, offer, connected, callsPort } = $props()

    /** @type {Awaited<ReturnType<Installation['status']>> | undefined} */
    let status = $state.raw()
    const installed = $derived(status?.installed)
    let busy = $state(false)
    let error = $state('')
    let launch = $state(0)
    /** @type {HTMLIFrameElement | undefined} */
    let frame = $state()
    /** @type {Awaited<ReturnType<Installation['play']>> | undefined} */
    let dispose = $state.raw()
    let closed = false

    /** Read this device only. The shell owns connections and reconnect sync. */
    export async function refresh() {
        error = ''
        await readStatus()
    }

    async function readStatus() {
        try {
            status = await app.status()
        } catch (e) {
            error = errorText(e)
        }
    }

    onMount(() => { void refresh() })
    onDestroy(() => {
        closed = true
        dispose?.()
    })

    /** @param {() => Promise<void>} action */
    async function run(action) {
        if (busy) return
        busy = true
        error = ''
        try {
            await action()
        } catch (e) {
            error = errorText(e)
        } finally {
            await readStatus()
            busy = false
        }
    }

    async function install() {
        if (!offer) return
        await app.install(offer, { expectedRevision: installed?.revision })
        dispose?.()
        dispose = undefined
        launch = 0
    }

    $effect(() => {
        const player = dispose
        if (!player || !connected || !callsPort) return
        let port
        try {
            port = callsPort()
            if (port) player.connect(port)
        } catch (e) {
            port?.close()
            error = errorText(e)
        }
        return () => player.disconnect()
    })

    async function open() {
        dispose?.()
        dispose = undefined
        launch++
        await tick()
        if (closed || !frame) return
        try {
            const stop = await app.play(frame, {
                // onWrite runs inside the database lock. Don't wait for
                // status, which takes that same lock.
                onWrite: () => { void readStatus() },
                onError: (e) => { error = errorText(e) },
            })
            if (closed) stop()
            else dispose = stop
        } catch (e) {
            launch = 0
            throw e
        }
    }

    async function sync() {
        const result = await app.sync()
        if (result.state !== 'synced') throw new Error(result.detail)
    }

    /** @param {string} [checkpoint] */
    async function download(checkpoint) {
        const bytes = await app.exportDatabase(checkpoint)
        const link = document.createElement('a')
        link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/vnd.sqlite3' }))
        link.download = `${installed?.title || 'App'}${checkpoint ? '-' + checkpoint : ''}.sqlite`
        link.click()
        setTimeout(() => URL.revokeObjectURL(link.href), 1000)
    }
</script>

<section aria-label="Installed app">
    <header>
        <h1>{installed?.title || offer?.title || 'App'}</h1>
        <span>{connected ? 'Connected' : 'Offline'}</span>
    </header>
    {#if status}
        <div class="details" role="status">
            <span id="status">{!installed ? 'Not installed' : status.confirmed ? 'Synced' : 'Saved on this device'}</span>
            {#if installed}
                <span id="last-sync">Last sync: {status.lastSync ? new Date(status.lastSync).toLocaleString() : 'Never'}</span>
                <span>Revision {installed.revision}</span>
            {/if}
        </div>
        {#if installed?.liveDependencies.length}
            <p>Needs a connection for {installed.liveDependencies.join(', ')}.</p>
        {/if}
        {#if offer && offer.revision !== installed?.revision}
            <p>Available revision {offer.revision}{offer.liveDependencies.length ? ' · ' + offer.liveDependencies.join(', ') : ''}</p>
        {/if}
        <div class="controls">
            {#if offer && offer.revision !== installed?.revision}
                <button id="install" disabled={busy || !connected} onclick={() => run(install)}>{installed ? 'Update' : 'Install'}</button>
            {/if}
            {#if installed}
                <button id="launch" disabled={busy || status.upgradeRequired} onclick={() => run(open)}>{launch ? 'Reopen' : 'Open'}</button>
                <button id="sync" disabled={busy || !connected} onclick={() => run(sync)}>Sync now</button>
                <button id="export" disabled={busy} onclick={() => run(() => download())}>Export database</button>
            {/if}
        </div>
        {#if status.upgradeRequired}<p role="alert">Update required to use this database.</p>{/if}
        {#if status.warning && status.warning !== error}<p role="alert">{status.warning}</p>{/if}
        {#each status.recoveries as point (point.id)}
            <button disabled={busy} onclick={() => run(() => download(point.id))}>
                Download checkpoint {point.id} · {new Date(point.time).toLocaleString()}
            </button>
        {/each}
    {:else if error}
        <button onclick={refresh}>Retry</button>
    {:else}
        <p role="status">Checking this device…</p>
    {/if}
    {#if error}<p id="error" role="alert">{error}</p>{/if}
    {#if launch}
        {#key launch}
            <iframe id="app" bind:this={frame} title={installed?.title || 'Installed app'} sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"></iframe>
        {/key}
    {/if}
</section>

<style>
    section {
        display: grid;
        gap: 0.8rem;
        max-width: 58rem;
        margin: auto;
        padding: clamp(0.75rem, 3vw, 2rem);
        font: 0.95rem/1.45 system-ui, sans-serif;
        overflow-wrap: anywhere;
    }
    header, .controls, .details { display: flex; align-items: center; flex-wrap: wrap; gap: 0.5rem 1rem; }
    header { justify-content: space-between; }
    h1, p { margin: 0; }
    h1 { font-size: 1.45rem; }
    .details, header span { font-size: 0.86rem; }
    #status { font-weight: 600; }
    [role="alert"] { border-left: 3px solid #d68825; padding-left: 0.65rem; }
    button {
        padding: 0.5rem 0.9rem;
        border: 1px solid #858b9877;
        border-radius: 0.5rem;
        font: inherit;
        color: inherit;
        background: transparent;
        cursor: pointer;
    }
    #install, #launch { background: #215850; color: white; }
    button:disabled { opacity: 0.5; cursor: default; }
    iframe { border: 1px solid #858b9877; border-radius: 0.6rem; box-sizing: border-box; width: 100%; height: 65vh; }
</style>
