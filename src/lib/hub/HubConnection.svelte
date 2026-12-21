<script>
    import { onMount } from 'svelte'
    import { connectHub } from '../../../headless/transport/client.js'
    import { errorText } from '../errors.js'
    import { rememberedHub } from './replica-sync.svelte.js'
    import HubEnrollment from './HubEnrollment.svelte'
    import { showPaired } from './pairing/label.svelte.js'
    import { RemoteHub } from './remote.js'
    import { githubMailbox } from './pairing/github.js'
    import { pairHub } from './pairing/connect.js'
    import { followInstalled } from './pairing/databases.js'
    import { loadDevice, forgetDevice, updateToken } from './pairing/device.js'

    /** @typedef {import('./pairing/device.js').Profile} Profile */
    /** @type {{sync: import('./replica-sync.svelte.js').ReplicaSync, busy: string, restored: () => void, warn: (text: string) => void}} */
    let { sync, busy, restored, warn } = $props()
    /** @type {Profile | null} */
    let profile = $state.raw(null)
    /** @type {ReturnType<typeof githubMailbox> | undefined} */
    let mailbox
    /** @type {AbortController | null} */
    let attempt = $state.raw(null)
    let initialized = $state(false)
    let damaged = $state(false)
    let editing = $state(false)
    let saving = $state(false)
    let forgetting = $state(false)
    let url = $state('')
    let secret = $state('')
    let status = $state('')
    let retry = false
    let failures = 0
    let timer = 0
    let closed = false

    function stop() {
        retry = false
        clearTimeout(timer)
        const prior = attempt
        attempt = null
        prior?.abort()
        sync.disconnect()
        status = secret = ''
    }

    function resume() {
        if (!closed && retry && !attempt && profile && !document.hidden && navigator.onLine) void connect()
    }

    /** @param {string} message */
    function lost(message) {
        stop()
        warn(message)
        if (!profile || closed) return
        retry = true
        const seconds = Math.min(120, 3 * 2 ** Math.min(6, failures++))
        status = 'Waiting to reconnect…'
        timer = window.setTimeout(resume, seconds * 1000)
    }

    async function restore() {
        try {
            const saved = await loadDevice()
            if (closed) return
            profile = saved
            if (profile) {
                status = 'Waiting for a network…'
                retry = true
                resume()
            }
        } catch (error) {
            damaged = true
            warn(errorText(error))
        } finally { initialized = true }
    }

    /** @param {Awaited<ReturnType<typeof pairHub>>} [initial] @param {AbortController} [controller] */
    async function connect(initial, controller = new AbortController()) {
        if (attempt || closed) return controller.abort()
        clearTimeout(timer)
        retry = false
        attempt = controller
        const { signal } = controller
        const token = secret.trim()
        secret = ''
        const remote = new RemoteHub()
        const dropped = () => {
            if (attempt === controller) lost('Connection lost. Check the saved conversation before repeating an action.')
        }
        signal.addEventListener('abort', () => remote.disconnect(), { once: true })
        warn('')
        try {
            let port
            if (profile || initial) {
                const device = initial?.profile ?? profile
                if (!device) return
                mailbox ??= githubMailbox(device)
                const connected = initial ?? await pairHub({
                    mailbox, device, expected: rememberedHub(), signal,
                    status: text => { if (!signal.aborted) status = text },
                    compare: async () => false,
                })
                if (signal.aborted) return
                profile = connected.profile
                showPaired(connected.name)
                editing = false
                port = connected.ports.studio
                void connected.closed.then(dropped)
                signal.addEventListener('abort', connected.ports.close, { once: true })
                await attach(port, profile.hubId)
                if (!signal.aborted) {
                    void followInstalled(profile.hubId, connected.ports.apps, signal, warn)
                        .catch(error => { if (!signal.aborted) warn(errorText(error)) })
                }
            } else {
                status = 'Connecting…'
                port = await connectHub({ url: url.trim(), token })
                if (signal.aborted) return port.close()
                await attach(port)
            }
            if (!signal.aborted) {
                failures = 0
                status = ''
                restored()
            }
        } catch (error) {
            if (signal.aborted) return
            const message = errorText(error)
            if (/Hub key changed|Different Hub|Contents read\/write/.test(message)) {
                stop()
                warn(message)
            } else lost(message)
        }

        /** @param {MessagePort} port @param {string} [expected] */
        async function attach(port, expected) {
            port.addEventListener('close', dropped, { once: true })
            port.addEventListener('message', ({ data }) => {
                if (data?.type === 'disconnect') dropped()
            })
            await remote.connect(port, { requires: ['replicas', 'sessions', 'turns'] })
            if (!signal.aborted) await sync.attach(remote, expected)
        }
    }

    async function changeToken() {
        if (!profile || saving) return
        saving = true
        const token = secret.trim()
        secret = ''
        try {
            const next = githubMailbox({ repo: profile.repo, token })
            if ((await next.discover()).id !== profile.hubId) throw new Error('Different Hub.')
            await updateToken(profile, token)
            profile = { ...profile, token }
            mailbox = next
            editing = false
            await connect()
        } catch (error) { warn(errorText(error)) }
        finally { saving = false }
    }

    async function forget() {
        stop()
        saving = true
        try {
            await sync.forget()
            if (profile || damaged) await forgetDevice()
            showPaired('')
            profile = null
            mailbox = undefined
            editing = damaged = forgetting = false
            warn('')
        } catch (error) { warn(errorText(error)) }
        finally { saving = false }
    }

    // Discard a live credential if another tab forgets the pairing.
    /** @param {StorageEvent} event */
    function checkPairing(event) {
        if (profile && (event.key === null || event.key === 'agex-paired-hub-name') && !event.newValue) {
            stop()
            location.reload()
        }
    }

    onMount(() => {
        void restore()
        return () => { closed = true; stop() }
    })
</script>

<svelte:window onstorage={checkPairing} ononline={resume} onpagehide={stop} onpageshow={e => { if (e.persisted && profile) { retry = true; resume() } }} />
<svelte:document onvisibilitychange={resume} />

{#if sync.remote}
    <div class="tools">
        <button class="btn secondary" disabled={sync.syncing} onclick={() => sync.refresh()}>Sync now</button>
        <button class="btn secondary" onclick={stop}>Disconnect</button>
    </div>
{:else if initialized}
    {#if attempt}
        <button class="btn secondary" onclick={stop}>Cancel connection</button>
    {:else if forgetting}
        <p>Forget this Hub and its saved credentials? Revoke the device separately in the Hub terminal. Installed apps keep their local data.</p>
        <div class="tools">
            <button class="btn" disabled={saving} onclick={forget}>Forget Hub</button>
            <button class="btn secondary" disabled={saving} onclick={() => forgetting = false}>Cancel</button>
        </div>
    {:else}
        {#if editing && !profile}
            <HubEnrollment connected={connect} cancel={() => editing = false} />
        {:else if editing}
            <form autocomplete="off" onsubmit={e => { e.preventDefault(); void changeToken() }}>
                <label>GitHub token<input class="input" type="password" bind:value={secret} required maxlength="1024" autocomplete="off" /></label>
                <button class="btn" disabled={!!busy || saving}>Save and reconnect</button>
                <button class="btn secondary" type="button" disabled={saving} onclick={() => { editing = false; secret = '' }}>Cancel</button>
            </form>
        {:else if profile}
            <p>{profile.name} · {profile.repo}</p>
            <button class="btn" onclick={() => connect()}>Reconnect</button>
            <button class="btn secondary" onclick={() => { stop(); editing = true }}>Update token</button>
        {:else if !damaged}
            <button class="btn" disabled={!!busy} onclick={() => { secret = ''; editing = true }}>Pair with GitHub</button>
            <p>Or use a temporary connection on this computer. The loopback token stays in memory.</p>
            <form autocomplete="off" onsubmit={e => { e.preventDefault(); void connect() }}>
                <label>Hub URL<input class="input" placeholder="ws://127.0.0.1:8877/hub" bind:value={url} required spellcheck="false" /></label>
                <label>Token<input class="input" type="password" bind:value={secret} required autocomplete="off" /></label>
                <button class="btn secondary" disabled={!!busy}>Connect</button>
            </form>
        {/if}
        {#if !editing && (sync.roster || profile || damaged) && !sync.copies.length}
            <button class="btn secondary" disabled={!!busy} onclick={() => { stop(); forgetting = true }}>Forget Hub</button>
        {/if}
    {/if}
    {#if status}<p role="status">{status}</p>{/if}
{/if}

<style>
    form { display:flex; flex-direction:column; gap:.6rem; }
    input { margin-top:.25rem; }
    button, label { font-size:.88rem; }
    button.btn { padding:.5rem .7rem; }
    .tools { display:flex; gap:.5rem; justify-content:space-between; }
    p { font-size:.84rem; color:#aeb5ca; line-height:1.5; overflow-wrap:anywhere; }
</style>
