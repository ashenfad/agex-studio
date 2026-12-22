<script>
    import HelperPairing from './HelperPairing.svelte'
    import { KEY_NAMES, SERVICES, serviceOf } from './call-services.js'
    import { errorText } from './errors.js'
    import { LIVE_MODEL, LIVE_VOICES, checkLive, liveModelOf } from './live-channel.js'
    import { checkMinter, minterSetups } from './minter-client.js'
    import { PHONIC_VOICES, checkPhonic } from './phonic-service.js'

    /** `hub`: calls about a Hub's sessions, on the services and with the
     *  keys it has.
     *  @type {{ settings: import('./settings.js').Settings, hub?: import('./hub/hub-calls.svelte.js').HubCalls }} */
    let { settings: s = $bindable(), hub } = $props()

    const offered = $derived(hub ? hub.services ?? [] : SERVICES)
    const service = $derived((hub ? hub.serviceOf(s) : serviceOf(s))?.id)
    /** @type {boolean | null} */
    let paired = $state(null)
    const config = $derived.by(() => {
        if (!s.personaCalls) return null
        if (hub) {
            if (hub.why || !service) return null
            return /** @type {const} */ ({ service: 'hub', on: { service, model: liveModelOf(s), voice: s.liveVoice || LIVE_VOICES[0], setup: s.callSetup } })
        }
        if (service === 'gpt-live') {
            return /** @type {const} */ ({ service: 'gpt-live', key: s.openaiKey.trim(), model: liveModelOf(s), voice: s.liveVoice || LIVE_VOICES[0] })
        }
        // Pairing alone doesn't verify the call service. A new pairing or URL needs a new test.
        if (paired !== true || s.helperUrl.trim() === '') return null
        if (service === 'nuance') return /** @type {const} */ ({ service: 'nuance', url: s.helperUrl.trim(), setup: s.callSetup })
        return /** @type {const} */ ({ service: 'phonic', url: s.helperUrl.trim(), voice: s.phonicVoice })
    })
    /** @type {{ config: NonNullable<typeof config>, result: { ok: boolean, text: string } | null } | null} */
    let test = $state.raw(null)
    const activeTest = $derived(test !== null && test.config === config ? test : null)
    const testing = $derived(activeTest !== null && activeTest.result === null)
    /** @type {{ url: string, entries: Awaited<ReturnType<typeof minterSetups>> } | null} */
    let setupList = $state.raw(null)
    const setups = $derived(hub ? hub.serviceOf(s)?.setups ?? [] : setupList?.url === s.helperUrl.trim() ? setupList.entries : [])

    async function testConnection() {
        const checked = config
        if (checked === null || testing) return
        const pending = { config: checked, result: null }
        test = pending
        /** @type {{ ok: boolean, text: string }} */
        let result
        try {
            if (checked.service === 'hub') result = await /** @type {NonNullable<typeof hub>} */ (hub).check(checked.on)
            else if (checked.service === 'gpt-live') result = await checkLive(checked)
            else if (checked.service === 'nuance') {
                const [status, entries] = await Promise.all([
                    checkMinter(checked.url, fetch, checked.setup),
                    minterSetups(checked.url),
                ])
                if (test === pending && config === checked) setupList = { url: checked.url, entries }
                result = status
            } else result = await checkPhonic(checked.url)
        } catch (e) {
            result = { ok: false, text: errorText(e) }
        }
        if (test === pending && config === checked) test = { config: checked, result }
    }
</script>

<div class="call-settings">
    <label class="check">
        <input class="switch" type="checkbox" role="switch" bind:checked={s.personaCalls} />
        Enable calls
    </label>
    {#if s.personaCalls}
        {#if offered.length > 0}
            <label class="row">
                <span>Call service</span>
                <select class="input" value={service} onchange={(e) => (s.callService = e.currentTarget.value)}>
                    {#each offered as option (option.id)}<option value={option.id}>{option.label}</option>{/each}
                </select>
            </label>
        {/if}
        {#if hub}
            {#if service}
                <p class="hint">Calls start with the {KEY_NAMES[service]} in the Hub’s .env. Your voice goes from this device to the service directly.</p>
            {/if}
        {:else if service === 'gpt-live'}
            <label class="row">
                <span>OpenAI API key</span>
                <input class="input" type="password" bind:value={s.openaiKey} placeholder="sk-…" autocomplete="off" spellcheck="false" />
            </label>
        {:else}
            <HelperPairing url={s.helperUrl} bind:paired />
        {/if}

        {#if service === 'nuance' && setups.length > 0}
            <label class="row">
                <span>Persona</span>
                <select class="input" bind:value={s.callSetup}>
                    {#if !setups.some((setup) => setup.name === s.callSetup)}<option value={s.callSetup}>{s.callSetup} (unavailable)</option>{/if}
                    {#each setups as setup (setup.name)}<option value={setup.name} title={setup.description}>{setup.name}</option>{/each}
                </select>
            </label>
        {:else if service === 'gpt-live'}
            <label class="row">
                <span>Voice</span>
                <select class="input" bind:value={s.liveVoice}>
                    {#each LIVE_VOICES as voice (voice)}<option value={voice}>{voice}</option>{/each}
                </select>
            </label>
        {:else if service === 'phonic'}
            <label class="row">
                <span>Voice</span>
                <select class="input" bind:value={s.phonicVoice}>
                    {#each PHONIC_VOICES as voice (voice)}<option value={voice}>{voice}</option>{/each}
                </select>
            </label>
        {/if}

        <div class="actions-row">
            <button class="btn secondary" onclick={testConnection} disabled={config === null || testing || (config.service === 'gpt-live' && !config.key)}>
                {testing ? 'Testing…' : 'Test connection'}
            </button>
            <a href={service === 'gpt-live' && !hub ? '/docs/#openai' : '/docs/#calls'} target="_blank" rel="noreferrer">Setup and billing</a>
        </div>
        {#if hub?.why}<p class="hint">{hub.why}</p>{/if}
        {#if activeTest?.result}
            <p class="hint" class:warn={!activeTest.result.ok} role="status">{activeTest.result.text}</p>
        {/if}

        <details>
            <summary>Advanced</summary>
            <div class="advanced">
                {#if service === 'gpt-live'}
                    <label class="row">
                        <span>Model override</span>
                        <input class="input" bind:value={s.liveOverride} placeholder={LIVE_MODEL} spellcheck="false" autocomplete="off" />
                    </label>
                {:else if !hub}
                    <label class="row">
                        <span>Helper URL</span>
                        <input class="input" bind:value={s.helperUrl} placeholder="http://127.0.0.1:8791" spellcheck="false" autocomplete="off" />
                    </label>
                {/if}
                <label class="row">
                    <span>Hold timeout</span>
                    <span class="duration">
                        <input class="input minutes" type="number" min="1" max="60" bind:value={s.callHoldMinutes} />
                        quiet minutes
                    </span>
                </label>
                <p class="hint">Agent activity keeps the call on hold.</p>
                {#if !hub}
                    <label class="check">
                        <input type="checkbox" bind:checked={s.callVoiceApprovals} />
                        Approve site access by voice
                    </label>
                {/if}
            </div>
        </details>
    {/if}
</div>

<style>
    .call-settings,
    .advanced {
        display: flex;
        flex-direction: column;
        gap: 0.7rem;
    }
    .row {
        display: grid;
        grid-template-columns: 6.5rem minmax(0, 1fr);
        align-items: center;
        gap: 0.6rem;
        color: var(--text-muted);
    }
    .check,
    .actions-row,
    .duration {
        display: flex;
        align-items: center;
        gap: 0.55rem;
    }
    .actions-row {
        flex-wrap: wrap;
    }
    .row,
    .check,
    summary {
        font-size: 0.85rem;
    }
    .check,
    summary {
        cursor: pointer;
    }
    .switch {
        appearance: none;
        position: relative;
        width: 2rem;
        height: 1.1rem;
        border: 1px solid var(--text-muted);
        border-radius: 1rem;
        background: var(--bg);
        cursor: pointer;
    }
    .switch::before {
        content: '';
        position: absolute;
        inset: 0.13rem auto auto 0.16rem;
        width: 0.7rem;
        height: 0.7rem;
        border-radius: 50%;
        background: var(--text);
    }
    .switch:checked {
        background: var(--accent);
        border-color: var(--accent);
    }
    .switch:checked::before {
        left: 1rem;
    }
    .switch:focus-visible {
        outline: 2px solid var(--text);
        outline-offset: 2px;
    }
    @media (forced-colors: active) {
        .switch {
            appearance: auto;
            width: auto;
            height: auto;
        }
        .switch::before {
            display: none;
        }
    }
    .hint,
    a {
        font-size: 0.8rem;
    }
    .hint {
        color: var(--text-muted);
    }
    .hint.warn {
        color: var(--error);
    }
    a {
        color: var(--accent);
    }
    .minutes {
        width: 4.5rem;
    }
    details {
        border-top: 1px solid var(--border);
    }
    summary {
        padding-top: 0.55rem;
    }
    .advanced {
        padding-top: 0.65rem;
    }
    @media (max-width: 30rem) {
        .row {
            grid-template-columns: 1fr;
            gap: 0.25rem;
        }
    }
</style>
