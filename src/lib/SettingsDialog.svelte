<script>
    /** The settings, in tabs, edited as a draft that Save keeps and
     *  Cancel drops (connecting sync, disconnecting it, and the keys are
     *  kept at once). Model: the model the studio talks to, in
     *  `ModelSettings`. Notifications: whether a turn that ends while
     *  they're away notifies them. Sync & sharing: syncing sessions
     *  through a GitHub repo of their own, the token publishing writes
     *  gists with, and (once images go by reference) how many turns keep
     *  their full images. Keys: the vault of keys the person gives apps
     *  and their agents, each with whether every agent has it, and the
     *  apps and sessions' agents granted it; and the sites each
     *  session's agent may open in this browser's tabs. Calls: whether
     *  the header offers calls with a live persona; a tab per service,
     *  the chosen tab being the service calls use, with its options and
     *  a Check; and what every service shares.
     *  The header and the buttons stay put; the tab's content scrolls. */
    import { tick, untrack } from 'svelte'
    import { errorText } from './errors.js'
    import Dialog from './Dialog.svelte'
    import ModelSettings from './ModelSettings.svelte'
    import HelperPairing from './HelperPairing.svelte'
    import { getSettings, updateSettings } from './settings.js'
    import { GIST_TOKEN_URL } from './gist.js'
    import { IMAGES_BY_REFERENCE } from './image-compact.js'
    import { notificationPermission, requestNotificationPermission } from './notify.js'
    import { NEW_REPO_URL, NEW_TOKEN_URL, connectSync, preferredRepo } from './sync-connect.js'
    import { studio } from './studio.svelte.js'
    import { VaultError, sessionsOf, vault } from './vault.svelte.js'
    import { browserExtension } from './browser-extension.svelte.js'
    import { EXTENSION_CRX, EXTENSION_DOWNLOAD } from '../../extension/src/protocol.js'
    import { SERVICES, serviceOf } from './call-services.js'
    import { checkMinter, minterSetups } from './minter-client.js'
    import { LIVE_MODEL, LIVE_VOICES, checkLive } from './live-channel.js'
    import { PHONIC_VOICES, checkPhonic } from './phonic-service.js'

    /** @type {{ onClose: () => void, tab?: 'model' | 'notify' | 'sync' | 'keys' | 'calls' }} */
    let { onClose, tab: firstTab = 'model' } = $props()

    let tab = $state(untrack(() => firstTab))
    /** The tabs the person shared with sessions, asked of the extension
     *  when the dialog opens and after each stop. */
    let sharedTabs = $state(studio.shares.sharedNow())

    /** @param {string} session @param {number} id */
    async function stopSharing(session, id) {
        await studio.shares.stop(session, id).catch(() => {})
        sharedTabs = studio.shares.sharedNow()
    }

    /** @param {string} session @param {number} id @param {boolean} acts */
    async function setMode(session, id, acts) {
        await studio.shares.setMode(session, id, acts).catch(() => {})
        sharedTabs = studio.shares.sharedNow()
    }

    let permission = $state(notificationPermission())
    // notifications on only while the browser allows them (it may have stopped since)
    let s = $state({ ...getSettings(), ...(notificationPermission() !== 'granted' && { notifyOnFinish: false }) })

    function save() {
        updateSettings($state.snapshot(s))
        onClose()
    }

    /** The browser was asked, from this dialog. */
    let asked = $state(false)

    /** Notifications turned on ask the browser first, from this click:
     *  refused, they stay off. */
    async function notifyChanged() {
        if (!s.notifyOnFinish) return
        if (permission !== 'granted') {
            permission = await requestNotificationPermission()
            asked = true
        }
        s.notifyOnFinish = permission === 'granted'
    }

    /** The service calls use, by id: the one saved, or the first for one this studio doesn't know. */
    const service = $derived(serviceOf(s).id)
    let checking = $state(false)
    /** @type {{ ok: boolean, text: string } | null} */
    let minterCheck = $state(null)
    /** The minter's setups, once a Check has asked. @type {{ name: string, description: string }[]} */
    let setups = $state([])
    /** Asks the minter whether it can mint, and its setups: only on this
     *  click, since Chrome asks the person before a public page reaches
     *  their machine. */
    /** @type {{ ok: boolean, text: string } | null} */
    let liveCheck = $state(null)
    /** Offers GPT-Live an empty connection with the OpenAI key, which it
     *  checks the key and model for and refuses: nothing starts. */
    async function checkGptLive() {
        checking = true
        liveCheck = await checkLive({ key: s.openaiKey, model: s.liveModel || LIVE_MODEL, voice: s.liveVoice })
        checking = false
    }
    /** @type {{ ok: boolean, text: string } | null} */
    let phonicCheck = $state(null)
    /** Has the helper mint a Phonic token, which starts nothing: only on
     *  this click, as for the minter. */
    async function checkThePhonicHelper() {
        checking = true
        phonicCheck = await checkPhonic(s.helperUrl)
        checking = false
    }
    async function checkTheMinter() {
        checking = true
        const [check, listed] = await Promise.all([checkMinter(s.helperUrl, fetch, s.callSetup), minterSetups(s.helperUrl)])
        minterCheck = check
        setups = listed
        checking = false
    }

    let token = $state('')
    /** @type {{ repo: string, private: boolean, ready: boolean }[]} */
    let choices = $state([])
    let chosen = $state('')
    let connecting = $state(false)
    let connectNote = $state('')

    async function connect() {
        connecting = true
        connectNote = ''
        try {
            const out = await connectSync(token.trim(), choices.length > 0 ? { repo: chosen } : {})
            if ('reason' in out) {
                connectNote = out.message
                if (out.reason === 'choose') {
                    choices = out.choices
                    chosen = preferredRepo(out.choices)
                }
            } else {
                // at once, beside the rest: connecting doesn't wait for Save;
                // the token was checked against GitHub's own API, so a
                // stand-in's (syncApi, set only in testing) goes
                s.syncRepo = out.repo
                s.syncToken = token.trim()
                s.syncApi = ''
                updateSettings({ syncRepo: out.repo, syncToken: token.trim(), syncApi: '' })
                token = ''
                choices = []
                connectNote = out.private ? '' : `${out.repo} is public: anyone can read the sessions synced there.`
            }
        } finally {
            connecting = false
        }
    }

    /** What a change to the vault was refused for, a line each.
     *  @param {unknown} e */
    const refusal = (e) => (e instanceof VaultError ? e.errors : [errorText(e)])
    /** Origins as typed, one per line. @param {string} text */
    const lines = (text) => text.split('\n')
    /** A refusal's lines, scrolled to once they render.
     *  @param {() => HTMLElement | undefined} el */
    const reveal = (el) => void tick().then(() => el()?.scrollIntoView({ block: 'nearest' }))

    /** A key being added. */
    let draft = $state({ label: '', value: '', origins: '' })
    /** @type {string[]} */
    let addErrors = $state([])
    /** @type {HTMLElement | undefined} */
    let addErrorsEl = $state()
    function addKey() {
        try {
            vault.add({ label: draft.label, value: draft.value, origins: lines(draft.origins) })
            draft = { label: '', value: '', origins: '' }
            addErrors = []
        } catch (e) {
            addErrors = refusal(e)
            reveal(() => addErrorsEl)
        }
    }

    /** The key being edited, if one is. @type {string | null} */
    let editing = $state(null)
    /** Its fields: `value` a new key, or empty to keep it. */
    let edited = $state({ label: '', origins: '', value: '' })
    /** @type {string[]} */
    let editErrors = $state([])
    /** @type {HTMLElement | undefined} */
    let editErrorsEl = $state()
    /** The key whose delete waits on a yes. @type {string | null} */
    let confirming = $state(null)
    /** @param {import('./vault.svelte.js').VaultEntry} entry */
    function edit(entry) {
        editing = entry.id
        edited = { label: entry.label, origins: entry.origins.join('\n'), value: '' }
        editErrors = []
        confirming = null
    }
    function saveEdit() {
        if (editing === null) return
        try {
            vault.update(editing, { label: edited.label, origins: lines(edited.origins), ...(edited.value.trim() !== '' && { value: edited.value }) })
            closeEdit()
        } catch (e) {
            editErrors = refusal(e)
            reveal(() => editErrorsEl)
        }
    }
    /** Leave the key being edited, its fields (a new key typed) dropped. */
    function closeEdit() {
        editing = null
        edited = { label: '', origins: '', value: '' }
        editErrors = []
    }
    /** @param {string} id */
    function removeKey(id) {
        vault.remove(id)
        confirming = null
    }

    /** Entry `id`'s name for agents, being typed (`agentNaming` the
     *  entry), and what it was refused for. */
    let agentNaming = $state(/** @type {string | null} */ (null))
    let agentName = $state('')
    /** @type {string[]} */
    let agentErrors = $state([])
    /** A name for agents from a label: "Stripe (personal)" is
     *  STRIPE_PERSONAL. @param {string} label */
    const suggestName = (label) =>
        label
            .toUpperCase()
            .replace(/[^A-Z0-9]+/g, '_')
            .replace(/^[^A-Z]+|_+$/g, '')
    /** @param {import('./vault.svelte.js').VaultEntry} entry @param {boolean} on */
    function toggleAgents(entry, on) {
        agentErrors = []
        if (on) {
            agentNaming = entry.id
            agentName = entry.agentName ?? suggestName(entry.label)
            return
        }
        agentNaming = null
        if (entry.agentName !== undefined) vault.setAgentName(entry.id, null)
    }
    function saveAgentName() {
        if (agentNaming === null) return
        try {
            vault.setAgentName(agentNaming, agentName.trim())
            agentNaming = null
            agentErrors = []
        } catch (e) {
            agentErrors = refusal(e)
        }
    }
    /** A session's title, for its agent's grants; null when it's gone.
     *  @param {string} name */
    function sessionTitle(name) {
        const found = studio.sessions.find((x) => x.name === name)
        return found === undefined ? null : found.title || 'Untitled'
    }

    /** An app's name, from the sessions it is open in; null when none is
     *  left. @param {string} appKey */
    function appName(appKey) {
        const titles = [...new Set(sessionsOf(appKey, studio.sessions).map((x) => x.title || 'Untitled'))]
        return titles.length === 0 ? null : titles.join(', ')
    }
    /** The apps and sessions' agents using entry `id`, named, for a
     *  delete's question. @param {string} id */
    function usersOf(id) {
        const apps = vault.usedBy(id).map((u) => appName(u.appKey) ?? 'a removed app')
        const agents = vault.agentsUsing(id).map((u) => `${sessionTitle(u.session) ?? 'a removed session'}'s agent`)
        return [...new Set([...apps, ...agents])]
    }

    function disconnect() {
        s.syncRepo = ''
        s.syncToken = ''
        s.syncApi = ''
        updateSettings({ syncRepo: '', syncToken: '', syncApi: '' })
        connectNote = ''
    }
</script>

<Dialog label="Settings" {onClose}>
    {#snippet head()}
        <div class="tabs" role="tablist">
            <button role="tab" class="tab" class:on={tab === 'model'} aria-selected={tab === 'model'} onclick={() => (tab = 'model')}>Model</button>
            <button role="tab" class="tab" class:on={tab === 'notify'} aria-selected={tab === 'notify'} onclick={() => (tab = 'notify')}>Notifications</button>
            <button role="tab" class="tab" class:on={tab === 'sync'} aria-selected={tab === 'sync'} onclick={() => (tab = 'sync')}>Sync &amp; sharing</button>
            <button role="tab" class="tab" class:on={tab === 'keys'} aria-selected={tab === 'keys'} onclick={() => (tab = 'keys')}>Keys</button>
            <button role="tab" class="tab" class:on={tab === 'calls'} aria-selected={tab === 'calls'} onclick={() => (tab = 'calls')}>Calls</button>
        </div>
    {/snippet}

    {#if tab === 'model'}
        <ModelSettings bind:settings={s} />
    {:else if tab === 'notify'}
        <label class="check" title="While the studio's tab is open: when you're in another session, another tab or another app.">
            <input type="checkbox" bind:checked={s.notifyOnFinish} onchange={notifyChanged} disabled={permission === 'unsupported' || permission === 'denied'} />
            Notify me when a turn ends while I'm away
        </label>
        {#if asked && permission !== 'granted'}
            <p class="hint warn">The browser didn't allow them, so they stay off.</p>
        {:else if permission === 'denied'}
            <p class="hint">Blocked in this browser: allow notifications for this site in its settings, then reopen this dialog.</p>
        {:else if permission === 'unsupported'}
            <p class="hint">This browser doesn't show notifications.</p>
        {/if}
        <p class="hint">Away: in another session, another tab or another app. They come only while the studio's tab is open. Apps can notify you too, once you've allowed it here.</p>
    {:else if tab === 'calls'}
        <label class="check" title="A call button in the header, beside settings.">
            <input type="checkbox" bind:checked={s.personaCalls} />
            Offer calls about a session
        </label>
        <p class="hint">Talk instead of typing: a voice hands your requests to the session's agent and tells you what it did.</p>
        <div class="services" role="tablist" aria-label="Call service">
            {#each SERVICES as one (one.id)}
                <button role="tab" class="service" class:on={service === one.id} aria-selected={service === one.id} onclick={() => (s.callService = one.id)}>{one.label}</button>
            {/each}
        </div>
        {#if service === 'nuance'}
            <p class="hint">A voice and a face. Needs the local helper, holding your Nuance key: run <code>pnpm helper</code> in a studio checkout, with <code>NUANCE_API_KEY</code> in its <code>.env</code>.</p>
            <label class="row">
                <span class="name">Helper</span>
                <input class="input" bind:value={s.helperUrl} placeholder="http://127.0.0.1:8791" spellcheck="false" autocomplete="off" />
            </label>
            <HelperPairing url={s.helperUrl} />
            {#if setups.length > 1}
                <label class="row">
                    <span class="name">Setup</span>
                    <select class="input" bind:value={s.callSetup}>
                        {#each setups as setup (setup.name)}<option value={setup.name} title={setup.description}>{setup.name}</option>{/each}
                    </select>
                </label>
            {/if}
            <div class="actions-row">
                <button class="btn secondary" onclick={checkTheMinter} disabled={checking || s.helperUrl.trim() === ''}>{checking ? 'Checking…' : 'Check'}</button>
                {#if minterCheck}<span class="hint" class:warn={!minterCheck.ok}>{minterCheck.text}</span>{/if}
            </div>
            <p class="hint">If your browser asks to let this page reach your device, that's the helper.</p>
        {:else if service === 'gpt-live'}
            <p class="hint">A voice only, on your OpenAI key (kept in this browser). OpenAI bills by the minute.</p>
            <label class="row">
                <span class="name">Key</span>
                <input class="input" type="password" bind:value={s.openaiKey} placeholder="sk-…" autocomplete="off" spellcheck="false" />
            </label>
            <label class="row">
                <span class="name">Model</span>
                <input class="input" bind:value={s.liveModel} placeholder={LIVE_MODEL} spellcheck="false" autocomplete="off" />
            </label>
            <label class="row">
                <span class="name">Voice</span>
                <select class="input" bind:value={s.liveVoice}>
                    {#each LIVE_VOICES as voice (voice)}<option value={voice}>{voice}</option>{/each}
                </select>
            </label>
            <div class="actions-row">
                <button class="btn secondary" onclick={checkGptLive} disabled={checking || s.openaiKey.trim() === ''}>{checking ? 'Checking…' : 'Check'}</button>
                {#if liveCheck}<span class="hint" class:warn={!liveCheck.ok}>{liveCheck.text}</span>{/if}
            </div>
        {:else if service === 'phonic'}
            <p class="hint">A voice only. Needs the local helper, holding your Phonic key: run <code>pnpm helper</code> in a studio checkout, with <code>PHONIC_API_KEY</code> in its <code>.env</code>. Phonic bills by the minute, long silences at a twentieth. <a href="/docs/#calls" target="_blank" rel="noreferrer">How it works</a></p>
            <label class="row">
                <span class="name">Helper</span>
                <input class="input" bind:value={s.helperUrl} placeholder="http://127.0.0.1:8791" spellcheck="false" autocomplete="off" />
            </label>
            <HelperPairing url={s.helperUrl} />
            <label class="row">
                <span class="name">Voice</span>
                <select class="input" bind:value={s.phonicVoice}>
                    {#each PHONIC_VOICES as voice (voice)}<option value={voice}>{voice}</option>{/each}
                </select>
            </label>
            <div class="actions-row">
                <button class="btn secondary" onclick={checkThePhonicHelper} disabled={checking || s.helperUrl.trim() === ''}>{checking ? 'Checking…' : 'Check'}</button>
                {#if phonicCheck}<span class="hint" class:warn={!phonicCheck.ok}>{phonicCheck.text}</span>{/if}
            </div>
        {/if}
        <h3>Every service</h3>
        <label class="row">
            <span class="name">On hold</span>
            <span class="inline">
                <input class="input minutes" type="number" min="1" max="60" bind:value={s.callHoldMinutes} />
                quiet minutes, then the call ends
            </span>
        </label>
        <p class="hint">In another session, a call waits on hold: your mic muted, its news still told. It waits while its session's agent works, however long, and ends once all has been quiet this long.</p>
        <label class="check">
            <input type="checkbox" bind:checked={s.callVoiceApprovals} />
            Allow sites by voice
        </label>
        <p class="hint">When the agent asks to reach a site, say "allow" and its name instead of using the card. Keys, steps to confirm and logins stay on screen.</p>
    {:else if tab === 'keys'}
        <h3>Your keys</h3>
        <p class="hint">Keys you give apps and your agents for other services, like Stripe. They're kept on this device only: not synced, not published, never shown to an app or an agent. One is used only once you grant it, or make it available to your agents, and only with the origins listed. Changes here are kept at once, without waiting for Save.</p>
        {#if vault.entries.length === 0}
            <p class="hint">No keys yet.</p>
        {:else}
            <ul class="keys">
                {#each vault.entries as entry (entry.id)}
                    {@const users = vault.usedBy(entry.id)}
                    {@const agents = vault.agentsUsing(entry.id)}
                    <li class="key">
                        {#if editing === entry.id}
                            <form class="fields" aria-label="Edit {entry.label}" onsubmit={(e) => (e.preventDefault(), saveEdit())}>
                                <label class="row">
                                    <span class="name">Label</span>
                                    <input class="input" bind:value={edited.label} autocomplete="off" />
                                </label>
                                <label class="row">
                                    <span class="name">Origins</span>
                                    <textarea class="input" rows="2" bind:value={edited.origins} spellcheck="false"></textarea>
                                </label>
                                <label class="row">
                                    <span class="name">Replace key</span>
                                    <input class="input" type="password" bind:value={edited.value} placeholder="empty keeps the saved key" autocomplete="off" />
                                </label>
                                {#if editErrors.length > 0}
                                    <ul class="hint warn errors" role="alert" bind:this={editErrorsEl}>{#each editErrors as err, i (i)}<li>{err}</li>{/each}</ul>
                                {/if}
                                <div class="actions-row">
                                    <button class="btn secondary" type="submit">Save key</button>
                                    <button class="btn secondary" type="button" onclick={closeEdit}>Cancel</button>
                                </div>
                            </form>
                        {:else}
                            <div class="key-head">
                                <span class="key-label">{entry.label}</span>
                                <span class="hint">key saved</span>
                            </div>
                            <p class="hint">Goes to {#each entry.origins as origin, i (origin)}{i > 0 ? ', ' : ''}<code>{origin}</code>{/each}</p>
                            <label class="check" title="Every session's agent has it, by this name, for its origins.">
                                <input type="checkbox" checked={entry.agentName !== undefined || agentNaming === entry.id} onchange={(e) => toggleAgents(entry, e.currentTarget.checked)} />
                                Available to my agents{#if entry.agentName !== undefined && agentNaming !== entry.id}&nbsp;as <code>{entry.agentName}</code>{/if}
                            </label>
                            {#if agentNaming === entry.id}
                                <form class="actions-row" aria-label="Name {entry.label} for agents" onsubmit={(e) => (e.preventDefault(), saveAgentName())}>
                                    <input class="input" bind:value={agentName} placeholder="STRIPE_KEY" autocomplete="off" spellcheck="false" aria-label="Name for agents" />
                                    <button class="btn secondary small" type="submit">Save name</button>
                                    <button class="btn secondary small" type="button" onclick={() => ((agentNaming = null), (agentErrors = []))}>Cancel</button>
                                </form>
                                {#if agentErrors.length > 0}
                                    <ul class="hint warn errors" role="alert">{#each agentErrors as err, i (i)}<li>{err}</li>{/each}</ul>
                                {:else}
                                    <p class="hint">Agents write it as <code>${agentName.trim() || 'NAME'}</code> in curl, or <code>secret('{agentName.trim() || 'NAME'}')</code> in code.</p>
                                {/if}
                            {:else if entry.agentName !== undefined}
                                <div class="actions-row">
                                    <button class="btn secondary small" onclick={() => toggleAgents(entry, true)} aria-label="Rename {entry.label} for agents">Rename</button>
                                </div>
                            {/if}
                            {#if users.length === 0 && agents.length === 0}
                                <p class="hint">Not granted to an app or a session's agent yet.</p>
                            {:else}
                                <p class="hint">Granted to</p>
                                <ul class="users">
                                    {#each users as u (`${u.appKey} ${u.name}`)}
                                        {@const name = appName(u.appKey)}
                                        <li>
                                            <span class="hint">{#if name === null}a removed app{:else}{name}{/if}, as <code>{u.name}</code></span>
                                            <button class="btn secondary small" onclick={() => vault.revoke(u.appKey, u.name)} aria-label="Revoke {name ?? 'a removed app'}'s use of {entry.label} as {u.name}">Revoke</button>
                                        </li>
                                    {/each}
                                    {#each agents as u (`${u.session} ${u.name}`)}
                                        {@const name = `${sessionTitle(u.session) ?? 'a removed session'}'s agent`}
                                        <li>
                                            <span class="hint">{name}, as <code>{u.name}</code></span>
                                            <button class="btn secondary small" onclick={() => vault.revokeAgent(u.session, u.name)} aria-label="Revoke {name}'s use of {entry.label} as {u.name}">Revoke</button>
                                        </li>
                                    {/each}
                                </ul>
                            {/if}
                            {#if confirming === entry.id}
                                {@const apps = usersOf(entry.id)}
                                <p class="hint warn">Delete “{entry.label}”?{apps.length > 0 ? ` ${apps.join(', ')} ${apps.length === 1 ? 'uses' : 'use'} it, and will lose it.` : ''}</p>
                                <div class="actions-row">
                                    <button class="btn secondary danger" onclick={() => removeKey(entry.id)}>Delete it</button>
                                    <button class="btn secondary" onclick={() => (confirming = null)}>Keep it</button>
                                </div>
                            {:else}
                                <div class="actions-row">
                                    <button class="btn secondary small" onclick={() => edit(entry)} aria-label="Edit {entry.label}">Edit</button>
                                    <button class="btn secondary small" onclick={() => (closeEdit(), (confirming = entry.id))} aria-label="Delete {entry.label}">Delete…</button>
                                </div>
                            {/if}
                        {/if}
                    </li>
                {/each}
            </ul>
        {/if}
        <h3>Add a key</h3>
        <form class="fields" aria-label="Add a key" onsubmit={(e) => (e.preventDefault(), addKey())}>
            <label class="row">
                <span class="name">Label</span>
                <input class="input" bind:value={draft.label} placeholder="Stripe (personal)" autocomplete="off" />
            </label>
            <label class="row">
                <span class="name">Key</span>
                <input class="input" type="password" bind:value={draft.value} placeholder="the key itself" autocomplete="off" />
            </label>
            <label class="row">
                <span class="name">Origins</span>
                <textarea class="input" rows="2" bind:value={draft.origins} placeholder="https://api.stripe.com" spellcheck="false"></textarea>
            </label>
            <div class="under"><p class="hint">Where the key may go, one per line: https: only, the origin alone.</p></div>
            {#if addErrors.length > 0}
                <ul class="hint warn errors" role="alert" bind:this={addErrorsEl}>{#each addErrors as err, i (i)}<li>{err}</li>{/each}</ul>
            {/if}
            <div class="actions-row">
                <button class="btn secondary" type="submit">Add key</button>
            </div>
        </form>
        <h3>Apps allowed your model</h3>
        <p class="hint">Apps from elsewhere that may run calls on your model and key. Your own apps use it without asking.</p>
        {#if Object.keys(vault.models).length === 0}
            <p class="hint">None yet.</p>
        {:else}
            <ul class="users">
                {#each Object.keys(vault.models) as appKey (appKey)}
                    {@const name = appName(appKey) ?? 'a removed app'}
                    <li>
                        <span class="hint">{name}</span>
                        <button class="btn secondary small" onclick={() => vault.revokeModel(appKey)} aria-label="Revoke {name}'s use of your model">Revoke</button>
                    </li>
                {/each}
            </ul>
        {/if}
        <h3>Sites your agents may open</h3>
        <p class="hint">
            The sites each session's agent may open in this browser's tabs, through the studio's extension, each with its subdomains. Its tabs load nothing else: a page that goes on to another site is stopped.
            {#if browserExtension.status === 'found'}The extension is here{browserExtension.version ? ` (${browserExtension.version})` : ''}.{#if browserExtension.newer}{' '}<span class="warn-text">A newer one is out ({browserExtension.newer}): {#if browserExtension.packed}your browser fetches it on its own within a few hours, or <a href={EXTENSION_CRX} download>download it</a> and install it over this one.{:else}<a href={EXTENSION_DOWNLOAD} download>download it</a>, put its folder in place of this one's, and reload it in <code>chrome://extensions</code>.{/if}</span>{/if}{:else if browserExtension.status === 'outdated'}<span class="warn-text">The extension here is out of date: {browserExtension.problem}. {#if browserExtension.packed}Your browser fetches the one this studio speaks on its own within a few hours, or <a href={EXTENSION_CRX} download>download it</a> and install it over this one.{:else}<a href={EXTENSION_DOWNLOAD} download>Download the one this studio speaks</a>, put its folder in place of this one's, and reload it in <code>chrome://extensions</code>.{/if}</span>{:else}The extension isn't installed in this browser, so they open nothing until it is: <a href="/docs/#browser" target="_blank" rel="noreferrer">how to install it</a>.{/if}
        </p>
        {#if Object.keys(vault.agentSites).length === 0}
            <p class="hint">None yet.</p>
        {:else}
            <ul class="users">
                {#each Object.entries(vault.agentSites) as [agent, domains] (agent)}
                    {@const session = agent.slice('agent:'.length)}
                    {@const name = `${sessionTitle(session) ?? 'a removed session'}'s agent`}
                    <li class="sites">
                        <span class="hint">{name}:</span>
                        {#each domains as domain (domain)}
                            <span class="site"><code>{domain}</code><button class="btn secondary small" onclick={() => vault.revokeSites(session, domain)} aria-label="Revoke {name}'s use of {domain}">×</button></span>
                        {/each}
                        {#if domains.length > 1}<button class="btn secondary small" onclick={() => vault.revokeSites(session)} aria-label="Revoke every site {name} may open">Revoke all</button>{/if}
                    </li>
                {/each}
            </ul>
        {/if}
        {#if browserExtension.status === 'found'}
            <h3>Tabs you shared</h3>
            <p class="hint">Each is usable only while it stays on the site you shared. Share a tab from the extension's toolbar button.</p>
            {#await sharedTabs}
                <p class="hint">Asking the extension…</p>
            {:then shared}
                {#if shared.length === 0}
                    <p class="hint">None.</p>
                {:else}
                    <ul class="users">
                        {#each shared as { session, tab } (tab.id)}
                            {@const name = sessionTitle(session) ?? 'a removed session'}
                            <li>
                                <span class="hint">{tab.title || tab.url} · <code>{tab.shared}</code> · {name}{tab.acts ? '' : ' · read only'}</span>
                                <button class="btn secondary small" onclick={() => setMode(session, tab.id, !tab.acts)} aria-label="{tab.acts ? 'Only let' : 'Let'} {name} {tab.acts ? 'read' : 'act in'} {tab.title || tab.url}">{tab.acts ? 'Only read' : 'Let it act'}</button>
                                <button class="btn secondary small" onclick={() => stopSharing(session, tab.id)} aria-label="Stop sharing {tab.title || tab.url} with {name}">Stop sharing</button>
                            </li>
                        {/each}
                    </ul>
                {/if}
            {:catch e}
                <p class="hint warn">{errorText(e)}</p>
            {/await}
        {/if}
    {:else}
        <h3>Sync</h3>
        {#if s.syncRepo}
            <p class="hint">Sessions sync through <code>{s.syncRepo}</code>{#if s.syncApi} on a stand-in for GitHub at <code>{s.syncApi}</code>{/if}: each one a few seconds after it changes, and every one when the studio opens or comes back into view. Apps' saved data syncs too.</p>
            {#if connectNote}<p class="hint warn">{connectNote}</p>{/if}
            <div class="actions-row">
                <button class="btn secondary" onclick={disconnect}>Disconnect</button>
                <span class="hint">Forgets the repo on this device only: the repo and its sessions stay.</span>
            </div>
        {:else}
            <p class="hint">Keep your sessions in a private GitHub repo of your own, to work on them from another device.</p>
            <ol class="hint">
                <li><a href={NEW_REPO_URL} target="_blank" rel="noreferrer">Make a private repo</a>, and tick "Add a README".</li>
                <li><a href={NEW_TOKEN_URL} target="_blank" rel="noreferrer">Make a fine-grained token</a>: only that repo, with Contents read and write.</li>
                <li>Paste the token here and connect.</li>
            </ol>
            <label class="row">
                <span class="name">Token</span>
                <input class="input" type="password" bind:value={token} placeholder="github_pat_…" autocomplete="off" />
            </label>
            {#if choices.length > 0}
                <label class="row">
                    <span class="name">Repo</span>
                    <select class="input" bind:value={chosen}>
                        {#each choices as c (c.repo)}<option value={c.repo}>{c.repo}{c.private ? '' : ' (public)'}</option>{/each}
                    </select>
                </label>
            {/if}
            {#if connectNote}<p class="hint warn">{connectNote}</p>{/if}
            <div class="actions-row">
                <button class="btn secondary" onclick={connect} disabled={connecting || token.trim() === ''}>{connecting ? 'Connecting…' : 'Connect'}</button>
                <span class="hint">Connects at once, without waiting for Save.</span>
            </div>
        {/if}
        <h3>Publishing</h3>
        <p class="hint">A session is published as a secret gist, which anyone with its link can open. It needs a token that can write gists: <a href={GIST_TOKEN_URL} target="_blank" rel="noreferrer">a classic one with the gist scope</a>, or a fine-grained one with Gists: read and write.{s.syncRepo ? ' Left empty, the sync token is tried.' : ''}</p>
        <label class="row">
            <span class="name">Token</span>
            <input class="input" type="password" bind:value={s.publishToken} placeholder="ghp_… or github_pat_…" autocomplete="off" />
        </label>
        {#if IMAGES_BY_REFERENCE}
            <h3>Images</h3>
            <label class="row">
                <span class="name">Full images</span>
                <span class="inline">
                    <input class="input minutes" type="number" min="1" max="1000" bind:value={s.mediaRuns} />
                    latest turns of each session
                </span>
            </label>
            <p class="hint">The conversation keeps a small copy of each screenshot, and the full image beside it while the agent may still be sent it or an undo may bring its turn back. Past this many turns, once a fold has covered it, only the small copy stays.</p>
        {/if}
    {/if}

    {#snippet actions()}
        <button class="btn secondary" onclick={onClose}>Cancel</button>
        <button class="btn" onclick={save}>Save</button>
    {/snippet}
</Dialog>

<style>
    .tabs {
        display: flex;
        gap: 1.1rem;
    }
    .tab {
        background: none;
        border: none;
        border-bottom: 2px solid transparent;
        border-radius: 0;
        color: var(--text-muted);
        padding: 0.2rem 0 0.45rem;
        font: inherit;
        font-size: 0.9rem;
        cursor: pointer;
    }
    .tab.on {
        color: var(--text);
        border-bottom-color: var(--accent);
    }
    /* the call services: a smaller tab strip inside the Calls tab */
    .services {
        display: flex;
        flex-wrap: wrap;
        gap: 0.4rem;
        margin: 0.2rem 0 0.4rem;
    }
    .service {
        background: none;
        border: 1px solid var(--border);
        border-radius: 999px;
        color: var(--text-muted);
        padding: 0.2rem 0.75rem;
        font: inherit;
        font-size: 0.85rem;
        cursor: pointer;
    }
    .service.on {
        color: var(--text);
        border-color: var(--accent);
        background: color-mix(in srgb, var(--accent) 12%, transparent);
    }
    .inline {
        display: inline-flex;
        align-items: center;
        gap: 0.5rem;
        font-size: 0.85rem;
        color: var(--text-muted);
    }
    .minutes {
        width: 4.5rem;
    }
    h3 {
        font-family: var(--font-body);
        font-size: 0.75rem;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        color: var(--text-muted);
        margin-top: 0.2rem;
    }
    /* a field: its name beside it, and above it on a narrow screen */
    .row {
        display: grid;
        grid-template-columns: 6.5rem 1fr;
        align-items: center;
        gap: 0.6rem;
        font-size: 0.85rem;
        color: var(--text-muted);
    }
    .row > :global(*:last-child) {
        min-width: 0;
    }
    /* what a field says of itself: under the field, not under its name */
    .under {
        margin-left: 7.1rem;
        margin-top: -0.35rem;
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
    }
    .under:empty {
        display: none;
    }
    @media (max-width: 30rem) {
        .row {
            grid-template-columns: 1fr;
            gap: 0.25rem;
        }
        .under {
            margin-left: 0;
        }
    }
    .check {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        font-size: 0.85rem;
        color: var(--text-muted);
    }
    .hint {
        font-size: 0.8rem;
        color: var(--text-muted);
        margin: 0;
    }
    ol.hint {
        padding-left: 1.2rem;
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
    }
    .hint a {
        color: var(--accent);
    }
    .warn {
        color: var(--error);
    }
    .warn-text {
        color: var(--caution, #d9a441);
    }
    .actions-row {
        display: flex;
        align-items: center;
        gap: 0.6rem;
    }
    .btn.small {
        padding: 0.2rem 0.6rem;
        font-size: 0.8rem;
        white-space: nowrap;
    }
    .btn.danger {
        border-color: var(--error);
        color: var(--error);
    }
    .fields {
        display: flex;
        flex-direction: column;
        gap: 0.7rem;
    }
    textarea.input {
        resize: vertical;
        font-family: var(--font-mono);
        font-size: 0.82rem;
    }
    .keys,
    .users,
    .errors {
        list-style: none;
        margin: 0;
        padding: 0;
    }
    .keys {
        display: flex;
        flex-direction: column;
        gap: 0.6rem;
    }
    .key {
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 0.6rem 0.7rem;
    }
    .key-head {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 0.6rem;
    }
    .key-label {
        font-size: 0.9rem;
        color: var(--text);
        overflow-wrap: anywhere;
    }
    .users {
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
        margin-top: -0.2rem;
    }
    .users li {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.6rem;
    }
    .errors {
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
    }
    code {
        overflow-wrap: anywhere;
    }
    .users li.sites {
        flex-wrap: wrap;
        justify-content: flex-start;
        gap: 0.3rem 0.5rem;
    }
    .site {
        display: inline-flex;
        align-items: center;
        gap: 0.2rem;
        font-size: 0.8rem;
    }
</style>
