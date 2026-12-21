<script>
    import { onMount } from 'svelte'
    import { connectHub } from '../../../headless/transport/client.js'
    import { readLocal, writeLocal } from '../local.js'
    import { errorText } from '../errors.js'
    import { formatDate } from '../format-time.js'
    import { HubDrafts } from './drafts.svelte.js'
    import HostPicker from './HostPicker.svelte'
    import HubSession from './HubSession.svelte'
    import { ReplicaSync, rememberedHub } from './replica-sync.svelte.js'
    import { RemoteHub } from './remote.js'

    const sync = new ReplicaSync()
    const drafts = new HubDrafts()
    let ready = $state(false)
    let url = $state('')
    let token = $state('')
    let problem = $state('')
    let busy = $state('')
    let drawer = $state(false)
    let selected = $state('')
    let removing = $state('')
    let offline = $state('Preparing offline access…')
    let closed = false
    /** @type {RemoteHub | null} */
    let connection = null
    const sessions = $derived(sync.roster?.sessions ?? [])
    const current = $derived(sync.copies.find(c => c.name === selected))
    const info = $derived(sessions.find(s => s.name === selected))
    const cloud = $derived(sessions.filter(s => !sync.copies.some(c => c.name === s.name)))
    const lastKey = $derived('agex-hub-session:' + sync.roster?.id)

    /** @param {string} label @param {() => Promise<void>} work */
    async function act(label, work) {
        if (busy) return
        problem = ''
        busy = label
        try { await work() }
        catch (error) { problem = errorText(error) }
        finally { busy = '' }
    }

    /** @param {string} name */
    function select(name) {
        selected = name
        removing = ''
        drawer = false
        writeLocal(lastKey, name)
    }

    function restoreSelection() {
        const last = readLocal(lastKey)
        if (!current && sync.copies.length) select(sync.copies.find(c => c.name === last)?.name ?? sync.copies[0].name)
    }

    function disconnect() {
        const old = connection
        connection = null
        sync.disconnect()
        old?.disconnect()
        token = ''
    }

    async function connect() {
        const secret = token
        token = ''
        const remote = new RemoteHub()
        connection = remote
        try {
            const port = await connectHub({ url: url.trim(), token: secret.trim() })
            if (closed || connection !== remote) {
                port.close()
                return
            }
            const lost = () => {
                if (connection !== remote) return
                disconnect()
                problem = 'Connection lost. Check the saved conversation before repeating an action.'
            }
            port.addEventListener('close', lost, { once: true })
            port.addEventListener('message', ({ data }) => {
                if (data?.type === 'disconnect') lost()
            })
            await remote.connect(port, { requires: ['replicas', 'sessions', 'turns'] })
            if (connection !== remote) return
            await sync.attach(remote)
            restoreSelection()
        } catch (error) {
            if (connection === remote) disconnect()
            throw error
        }
    }

    /** @param {string} name */
    function download(name) {
        return act('Downloading', async () => {
            await sync.download(name)
            select(name)
        })
    }

    /** @param {string} name */
    function remove(name) {
        return act('Removing', async () => {
            await sync.remove(name)
            if (selected === name) select(sync.copies[0]?.name ?? '')
            removing = ''
        })
    }

    onMount(() => {
        if (!import.meta.env.PROD) offline = 'Cold offline launch requires a production build.'
        else if (!('serviceWorker' in navigator)) offline = 'Offline launch is unavailable in this browser.'
        else {
            void navigator.serviceWorker.ready.then(() => { offline = '' })
            void navigator.serviceWorker.getRegistration().then(reg => {
                if (!reg && offline) offline = 'Waiting for the offline page to install…'
            }).catch(() => { offline = 'Offline launch is unavailable in this browser.' })
        }
        void act('Opening', async () => {
            try {
                await sync.restore()
                restoreSelection()
            } finally { ready = true }
        })
        // Observe committed changes even for a different session or a
        // silent schedule. Live events request a refresh immediately.
        const poll = () => {
            if (!document.hidden && !sync.syncing) void sync.refresh()
        }
        const timer = setInterval(poll, 10000)
        const changed = () => {
            if (sync.roster && rememberedHub() !== sync.roster.id) {
                disconnect()
                location.reload()
            }
        }
        window.addEventListener('storage', changed)
        window.addEventListener('focus', poll)
        document.addEventListener('visibilitychange', poll)
        return () => {
            closed = true
            clearInterval(timer)
            window.removeEventListener('storage', changed)
            window.removeEventListener('focus', poll)
            document.removeEventListener('visibilitychange', poll)
            disconnect()
            void sync.close()
        }
    })
</script>

<svelte:window onpagehide={disconnect} onkeydown={e => { if (e.key === 'Escape') drawer = false }} />

<div class="shell">
    <header>
        {#if current}
            <button class="toggle" onclick={() => drawer = !drawer} aria-label="Toggle sessions" aria-expanded={drawer}>☰</button>
        {/if}
        <span class="brand">agex studio</span>
        <span class="title">{info?.title || current?.name || sync.roster?.name || 'Studio Hub'}</span>
        <span class="status" class:online={!!sync.remote}>
            <span></span>{sync.remote ? 'Connected' : 'Offline'}
        </span>
    </header>
    {#if problem || sync.problem}
        <p class="alert" role="alert">{problem || sync.problem}
            <button onclick={() => { problem = ''; sync.problem = '' }} aria-label="Dismiss">×</button>
        </p>
    {/if}
    <div class="body">
        {#if current && drawer}<button class="scrim" aria-label="Close sessions" onclick={() => drawer = false}></button>{/if}
        <aside class:drawer class:landing={!current}>
            <HostPicker connected name={sync.roster?.name} />
            {#if ready}
                {#if sync.remote}
                    <div class="tools">
                        <button class="btn secondary" disabled={sync.syncing} onclick={() => sync.refresh()}>Sync now</button>
                        <button class="btn secondary" onclick={disconnect}>Disconnect</button>
                    </div>
                {:else}
                    <form autocomplete="off" onsubmit={e => { e.preventDefault(); void act('Connecting', connect) }}>
                        <label>Hub URL<input class="input" placeholder="ws://127.0.0.1:8877/hub" bind:value={url} required spellcheck="false" /></label>
                        <label>Token<input class="input" type="password" bind:value={token} required autocomplete="off" /></label>
                        <button class="btn" disabled={!!busy}>{busy === 'Connecting' ? 'Connecting…' : 'Connect'}</button>
                    </form>
                    {#if sync.roster && !sync.copies.length}
                        <button class="quiet" disabled={!!busy} onclick={() => act('Forgetting', () => sync.forget())}>Forget Hub</button>
                    {/if}
                {/if}
                {#if sync.roster}
                    <h2>Downloaded</h2>
                    {#each sync.copies as copy (copy.name)}
                        {@const row = sessions.find(s => s.name === copy.name)}
                        {@const title = row?.title || copy.name}
                        <div class="row" class:selected={copy.name === selected}>
                            <button class="session" onclick={() => select(copy.name)}>{title}</button>
                            <button class="quiet" aria-label={'Remove download for ' + title} title="Remove download" onclick={() => removing = copy.name}>×</button>
                        </div>
                        {#if removing === copy.name}
                            <p>Remove this copy from this device? The session stays on the Hub.</p>
                            <div class="tools">
                                <button class="btn" disabled={!!busy} onclick={() => remove(copy.name)}>Remove copy</button>
                                <button class="btn secondary" onclick={() => removing = ''}>Cancel</button>
                            </div>
                        {/if}
                    {:else}
                        <p>Download a session to read its chat and files offline.</p>
                    {/each}
                    {#if cloud.length}
                        <h2>On Hub</h2>
                        {#each cloud as row (row.name)}
                            {@const title = row.title || row.name}
                            <button class="row download" disabled={!sync.remote || !!busy} aria-label={'Download ' + title}
                                onclick={() => download(row.name)}>
                                <span>{title}<small>{formatDate(row.updatedAt)}</small></span>
                                <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true">
                                    <path d="M5 17a5 5 0 0 1 1-10 7 7 0 0 1 13 2 4 4 0 0 1 0 8M12 10v11m-4-4 4 4 4-4"/>
                                </svg>
                            </button>
                        {/each}
                        {#if !sync.remote}<p>Reconnect to download these sessions.</p>{/if}
                    {/if}
                {:else}
                    <p>Use the URL and token from a trusted Hub on this computer. The token stays in memory.</p>
                {/if}
            {/if}
            {#if busy}<p role="status">{busy}…</p>{/if}
            {#if offline}<p role="status">{offline}</p>{/if}
        </aside>
        <main>
            {#if current && sync.library && sync.roster}
                {#key sync.roster.id + '/' + current.name}
                    <HubSession name={selected} head={current.head} syncedAt={current.syncedAt}
                        draft={drafts.get(sync.roster.id, current.name)} available={!!info} {sync} library={sync.library} />
                {/key}
            {:else}
                <div class="welcome">
                    <h1>{sync.roster?.name || 'Connect to a Studio Hub'}</h1>
                    <p>{sync.roster ? 'Choose a session to download to this device.' : 'Your Hub runs the agent and schedules. You choose which conversations and files to keep here.'}</p>
                </div>
            {/if}
        </main>
    </div>
</div>

<style>
    .shell, main, aside, form { display:flex; flex-direction:column; min-height:0; min-width:0; }
    .shell { height:100%; }
    header, .row, .tools, .status { display:flex; align-items:center; gap:.5rem; }
    header { border-bottom:1px solid var(--border); padding:.55rem 1rem; gap:1rem; }
    .brand { font-family:var(--font-display); font-size:1.2rem; white-space:nowrap; }
    .title, .session, .download span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
    .title, p, .quiet, .status { color:#aeb5ca; }
    .status { font-size:.85rem; }
    .status span { height:.5rem; width:.5rem; border-radius:50%; background:#acb4ce; }
    .online span { background:#6dcc84; }
    .body { flex:1; display:flex; position:relative; min-height:0; }
    main { flex:1; }
    aside { width:17rem; flex:none; padding:.8rem; overflow:auto; gap:.5rem; background:var(--surface); border-right:1px solid var(--border); }
    aside > * { flex-shrink:0; }
    .row { border-radius:6px; }
    .row:hover { background:var(--surface-hover); }
    .row.selected { background:var(--input-bg); }
    .tools { justify-content:space-between; }
    form { gap:.6rem; }
    input { margin-top:.25rem; }
    button { font:inherit; }
    button:not(.btn) { color:inherit; border:none; background:none; cursor:pointer; padding:.45rem; }
    button:disabled { cursor:default; opacity:.6; }
    button.btn { padding:.5rem .7rem; }
    button, label { font-size:.88rem; }
    .session, .download { text-align:left; }
    h2 { font:600 .8rem var(--font-body); color:#afb8cf; margin-top:.75rem; }
    small { display:block; color:#aeb5ca; }
    p { font-size:.84rem; line-height:1.5; }
    .welcome { margin:auto; width:min(30rem,85%); text-align:center; }
    .welcome p { margin:.7rem auto; font-size:1rem; }
    .alert { display:flex; align-items:center; justify-content:space-between; color:#ffd098; background:var(--surface); padding:.2rem .8rem; }
    .toggle, .scrim { display:none; }
    @media (max-width: 760px) {
        .brand, aside, aside.landing + main { display:none; }
        .toggle { display:block; }
        aside.landing { display:flex; width:100%; }
        aside.drawer:not(.landing) { display:flex; position:absolute; inset:0 auto 0 0; z-index:2; width:min(90vw,20rem); }
        button.scrim { display:block; position:absolute; inset:0; z-index:1; background:#0008; }
    }
</style>
