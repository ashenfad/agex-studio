<script>
    /** A first connection: pair with a Hub, or use one on this computer. */
    import { getSettings } from '../settings.js'
    import HubEnrollment from './HubEnrollment.svelte'

    /** @type {{ link: import('./link.svelte.js').HubLink, pairing?: boolean }} */
    let { link, pairing = true } = $props()
    const { syncRepo, syncToken } = getSettings()
    let enrolling = $state(false)
    let url = $state('')
    let token = $state('')

    /** @param {SubmitEvent} event */
    function connect(event) {
        event.preventDefault()
        const secret = token
        token = ''
        void link.connectLocal(url, secret)
    }
</script>

{#if enrolling}
    <HubEnrollment {syncRepo} {syncToken} connected={(result, controller) => { enrolling = false; void link.adopt(result, controller) }} cancel={() => (enrolling = false)} />
{:else}
    {#if pairing}<button class="btn" disabled={link.connecting} onclick={() => (enrolling = true)}>Pair with GitHub</button>{/if}
    <details open={!pairing}>
        <summary>Use a Hub on this computer</summary>
        <form autocomplete="off" onsubmit={connect}>
            <p>The Hub prints both when it starts. The token stays in memory, so you enter it again after a reload.</p>
            <label>Hub URL<input class="input" placeholder="ws://127.0.0.1:8877/hub" bind:value={url} required spellcheck="false" /></label>
            <label>Token<input class="input" type="password" bind:value={token} required autocomplete="off" /></label>
            <button class="btn secondary" disabled={link.connecting}>{link.connecting ? 'Connecting…' : 'Connect'}</button>
        </form>
    </details>
{/if}

<style>
    form { display: flex; flex-direction: column; gap: 0.6rem; margin-top: 0.5rem; }
    label { font-size: var(--size-md); color: var(--text-muted); }
    .input { margin-top: 0.25rem; }
    details { font-size: var(--size-md); }
    summary { cursor: pointer; color: var(--text-muted); padding: 0.3rem 0; }
    p { font-size: var(--size-md); color: var(--text-muted); line-height: 1.5; }
    form .btn { align-self: flex-start; }
</style>
