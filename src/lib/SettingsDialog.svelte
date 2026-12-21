<script>
    /** Draft preferences, with connection and vault actions applied as they happen. */
    import { tick, untrack } from 'svelte'
    import { errorText } from './errors.js'
    import Dialog from './Dialog.svelte'
    import CallSettings from './CallSettings.svelte'
    import ModelSettings from './ModelSettings.svelte'
    import { getSettings, updateSettings } from './settings.js'
    import HubEnrollment from './hub/HubEnrollment.svelte'
    import { paired } from './hub/pairing/label.svelte.js'
    import { HUB_NAME_LIMIT, hubIdentity, renameHub } from './hub/identity.js'
    import { GIST_TOKEN_URL } from './gist.js'
    import { IMAGES_BY_REFERENCE } from './image-compact.js'
    import { notificationPermission, requestNotificationPermission } from './notify.js'
    import { NEW_REPO_URL, NEW_TOKEN_URL, connectSync, preferredRepo } from './sync-connect.js'
    import { studio } from './studio.svelte.js'
    import { VaultError, sessionsOf, vault } from './vault.svelte.js'
    import { browserExtension } from './browser-extension.svelte.js'
    import { EXTENSION_CRX, EXTENSION_DOWNLOAD } from '../../extension/src/protocol.js'

    /** Hours a delegate sits idle before the sweep deletes it; 0 never. */
    const RETENTION_PRESETS = [1, 8, 24, 72, 168, 0]
    /** @param {number} hours */
    const retentionLabel = (hours) => {
        if (hours === 0) return 'Never'
        if (hours % 24 === 0) return `After ${hours / 24} day${hours === 24 ? '' : 's'} idle`
        return `After ${hours} hour${hours === 1 ? '' : 's'} idle`
    }

    const tabs = /** @type {const} */ ([
        ['model', 'Model'],
        ['notify', 'Notifications'],
        ['sync', 'Sync & sharing'],
        ['keys', 'Keys'],
        ['calls', 'Calls'],
    ])
    /** @typedef {(typeof tabs)[number][0]} Tab */
    /** @type {{ onClose: () => void, tab?: Tab }} */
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

    const initialPermission = notificationPermission()
    let permission = $state(initialPermission)
    const original = getSettings()
    const initial = { ...original, notifyOnFinish: original.notifyOnFinish && initialPermission === 'granted' }
    let saved = $state.raw(initial)
    let s = $state({ ...initial })
    /** @type {Partial<import('./settings.js').Settings>} */
    const changes = $derived.by(() => Object.fromEntries(Object.entries(s).filter(([name, value]) => {
        const key = /** @type {keyof typeof saved} */ (name)
        return key === 'routerRouting'
            ? JSON.stringify(value) !== JSON.stringify(saved.routerRouting)
            : value !== saved[key]
    })))
    let enrolling = $state(false)
    let hubName = $state('')
    let originalHubName = $state('')
    let hubError = $state('')
    let savingHub = $state(false)
    const hubChanged = $derived(hubName.trim() !== originalHubName)
    const dirty = $derived(hubChanged || Object.keys(changes).length > 0)

    // Load once, on first visit. Switching tabs keeps unsaved edits.
    let requestedHub = false
    $effect(() => {
        if (tab !== 'sync' || requestedHub) return
        requestedHub = true
        hubIdentity().then(({ name }) => {
            originalHubName = hubName = name
        }).catch((e) => { hubError = errorText(e) })
    })

    async function save() {
        if (hubChanged) {
            savingHub = true
            try {
                await renameHub(hubName)
            } catch (e) {
                tab = 'sync'
                hubError = errorText(e)
                return
            } finally {
                savingHub = false
            }
        }
        if (Object.keys(changes).length) updateSettings($state.snapshot(changes))
        onClose()
    }

    let requestingNotifications = $state(false)

    /** Notifications turned on ask the browser first, from this click:
     *  refused, they stay off. */
    async function notifyChanged() {
        if (!s.notifyOnFinish || permission === 'granted') return
        requestingNotifications = true
        try {
            permission = await requestNotificationPermission()
            s.notifyOnFinish = permission === 'granted'
        } finally {
            requestingNotifications = false
        }
    }

    let token = $state('')
    /** @type {{ repo: string, private: boolean, ready: boolean }[]} */
    let choices = $state([])
    let chosen = $state('')
    let connecting = $state(false)
    let connectNote = $state('')

    /** @param {string} repo @param {string} accessToken */
    function saveConnection(repo, accessToken) {
        const patch = { syncRepo: repo, syncToken: accessToken, syncApi: '' }
        updateSettings(patch)
        saved = { ...saved, ...patch }
        Object.assign(s, patch)
    }

    function setToken() {
        choices = []
        chosen = ''
        connectNote = ''
    }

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
                saveConnection(out.repo, token.trim())
                token = ''
                choices = []
                connectNote = out.private ? '' : `${out.repo} is public: anyone can read the sessions synced there.`
            }
        } catch (e) {
            connectNote = errorText(e)
        } finally {
            connecting = false
        }
    }

    /** What a change to the vault was refused for, a line each.
     *  @param {unknown} e */
    const refusal = (e) => (e instanceof VaultError ? e.errors : [errorText(e)])
    const modalId = $props.id()
    const keyFormId = `${modalId}-key-form`
    /** @typedef {'list' | 'details' | 'add' | 'edit' | 'access' | 'delete'} KeyView */
    let keyView = $state(/** @type {KeyView} */ ('list'))
    let selectedKey = $state(/** @type {string | null} */ (null))
    const key = $derived(vault.entries.find((entry) => entry.id === selectedKey))
    const keyTitles = {
        list: 'Settings',
        details: 'Key details',
        add: 'Add key',
        edit: 'Edit key',
        access: 'Manage key access',
        delete: 'Delete key',
    }
    const title = $derived(tab !== 'keys' ? 'Settings' : keyView === 'details' ? key?.label ?? keyTitles.details : keyTitles[keyView])
    /** @type {HTMLHeadingElement | undefined} */
    let viewHeading = $state()
    /** @type {HTMLDivElement | undefined} */
    let panel = $state()
    /** @type {HTMLElement | undefined} */
    let keyErrorsEl = $state()
    let keyFields = $state({ label: '', value: '', origins: '' })
    let keyErrors = $state(/** @type {string[]} */ ([]))
    let agentNaming = $state(false)
    let agentName = $state('')

    /** @param {KeyView} next @param {string} [focus] */
    async function showKeyView(next, focus) {
        keyFields = next === 'edit' && key
            ? { label: key.label, origins: key.origins.join('\n'), value: '' }
            : { label: '', origins: '', value: '' }
        keyErrors = []
        agentNaming = false
        keyView = next
        await tick()
        panel?.scrollIntoView({ block: 'start' })
        const target = /** @type {HTMLElement | null | undefined} */ (focus ? panel?.querySelector(focus) : null)
        const focused = target ?? viewHeading
        focused?.focus({ preventScroll: !target })
    }

    /** @param {string} id */
    function openKey(id) {
        selectedKey = id
        void showKeyView('details')
    }

    function keyBack() {
        if (keyView === 'add' || !key) void showKeyView('list', '[data-key-action="add"]')
        else if (keyView === 'details') void showKeyView('list', `[data-key-id="${CSS.escape(key.id)}"]`)
        else void showKeyView('details', `[data-key-action="${keyView}"]`)
    }

    /** @param {unknown} error */
    async function showKeyErrors(error) {
        keyErrors = refusal(error)
        await tick()
        keyErrorsEl?.scrollIntoView({ block: 'nearest' })
    }

    function saveKey() {
        try {
            const { label, value, origins } = keyFields
            const allowed = origins.split('\n')
            if (keyView === 'add') openKey(vault.add({ label, value, origins: allowed }))
            else if (key) {
                vault.update(key.id, { label, origins: allowed, ...(value.trim() !== '' && { value }) })
                void showKeyView('details', '[data-key-action="edit"]')
            }
        } catch (e) {
            void showKeyErrors(e)
        }
    }

    function removeKey() {
        if (!key) return
        try {
            vault.remove(key.id)
            void showKeyView('list', '[data-key-action="add"]')
        } catch (e) {
            void showKeyErrors(e)
        }
    }

    /** @param {import('./vault.svelte.js').VaultEntry} entry */
    function nameForAgents(entry) {
        keyErrors = []
        agentName = entry.agentName ?? entry.label.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^[^A-Z]+|_+$/g, '')
        agentNaming = true
    }

    /** @param {string | null} name */
    function setAgentAccess(name) {
        if (!key) return
        try {
            vault.setAgentName(key.id, name)
            cancelAgentName()
        } catch (e) {
            void showKeyErrors(e)
        }
    }

    function cancelAgentName() {
        agentNaming = false
        keyErrors = []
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
        saveConnection('', '')
        connectNote = ''
    }

    /** @param {KeyboardEvent & { currentTarget: HTMLButtonElement }} event @param {number} index */
    function tabKey(event, index) {
        const count = tabs.length
        const next = {
            ArrowLeft: (index + count - 1) % count,
            ArrowRight: (index + 1) % count,
            Home: 0,
            End: count - 1,
        }[event.key]
        if (next === undefined) return
        event.preventDefault()
        tab = tabs[next][0]
        event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
    }
</script>

<Dialog label={title} onClose={() => { if (!savingHub) onClose() }}>
    {#snippet heading()}
        <h2 bind:this={viewHeading} tabindex="-1">{title}</h2>
    {/snippet}
    {#snippet head()}
        <div class="tabs" role="tablist" aria-label="Settings">
            {#each tabs as [id, label], index (id)}
                <button
                    type="button"
                    role="tab"
                    class="tab"
                    class:on={tab === id}
                    id={modalId + '-' + id}
                    aria-controls={modalId + '-panel'}
                    aria-selected={tab === id}
                    tabindex={tab === id ? 0 : -1}
                    onclick={() => (tab = id)}
                    onkeydown={(e) => tabKey(e, index)}
                >{label}</button>
            {/each}
        </div>
    {/snippet}

    <div class="panel" role="tabpanel" id={modalId + '-panel'} aria-labelledby={modalId + '-' + tab} bind:this={panel}>
        {#if tab === 'model'}
            <ModelSettings bind:settings={s} />
        {:else if tab === 'notify'}
            <label class="check">
                <input type="checkbox" bind:checked={s.notifyOnFinish} onchange={notifyChanged} disabled={requestingNotifications || permission === 'unsupported' || permission === 'denied'} />
                Notify me when a turn ends while I’m away
            </label>
            {#if permission === 'denied'}
                <p class="hint warn" role="status">Allow notifications for this site in your browser settings, then reopen Settings.</p>
            {:else if permission === 'unsupported'}
                <p class="hint">This browser doesn’t support notifications.</p>
            {:else}
                <p class="hint">Notifications arrive while Studio is open.</p>
            {/if}
        {:else if tab === 'calls'}
            <CallSettings bind:settings={s} />
        {:else if tab === 'keys'}
            {#if keyView === 'add' || keyView === 'edit'}
                <form id={keyFormId} class="fields" aria-label={title} onsubmit={(e) => { e.preventDefault(); saveKey() }}>
                    <label class="row">
                        <span>Name</span>
                        <input class="input" bind:value={keyFields.label} placeholder="Stripe" autocomplete="off" />
                    </label>
                    <label class="row">
                        <span>{keyView === 'add' ? 'API key' : 'Replace key'}</span>
                        <input class="input" type="password" bind:value={keyFields.value} placeholder={keyView === 'edit' ? 'Leave blank to keep the saved key' : undefined} autocomplete="off" spellcheck="false" />
                    </label>
                    <label class="row">
                        <span>Allowed origins</span>
                        <textarea class="input" rows="2" bind:value={keyFields.origins} placeholder="https://api.stripe.com" spellcheck="false" aria-describedby={keyFormId + '-origins'}></textarea>
                    </label>
                    <p class="hint under" id={keyFormId + '-origins'}>One HTTPS origin per line, without a path.</p>
                </form>
            {:else if keyView === 'list' || !key}
                <div class="action-row">
                    <p class="hint">Keys stay in this browser. Changes apply immediately.</p>
                    <button class="btn secondary" data-key-action="add" onclick={() => showKeyView('add')}>Add key…</button>
                </div>
                {#if vault.entries.length > 0}
                    <ul class="keys">
                        {#each vault.entries as entry (entry.id)}
                            {@const grants = vault.usedBy(entry.id).length + vault.agentsUsing(entry.id).length}
                            <li>
                                <button class="key-row" data-key-id={entry.id} onclick={() => openKey(entry.id)}>
                                    <strong>{entry.label}</strong>
                                    <span>
                                        {entry.origins.slice(0, 2).map((origin) => new URL(origin).host).join(', ')}{#if entry.origins.length > 2} +{entry.origins.length - 2}{/if}
                                        {#if entry.agentName} · All agents{/if}{#if grants > 0} · {grants} {grants === 1 ? 'grant' : 'grants'}{/if}
                                    </span>
                                </button>
                            </li>
                        {/each}
                    </ul>
                {/if}
                {@render otherAccess()}
            {:else if keyView === 'details'}
                <div class="fields">
                    <div>
                        <h3>Allowed origins</h3>
                        <p class="hint">{#each key.origins as origin, i (origin)}{i ? ', ' : ''}<code>{origin}</code>{/each}</p>
                    </div>
                    <div class="actions-row">
                        <button class="btn secondary" data-key-action="edit" onclick={() => showKeyView('edit')}>Edit key…</button>
                        <button class="btn secondary" data-key-action="access" onclick={() => showKeyView('access')}>Manage access…</button>
                        <button class="btn secondary danger" data-key-action="delete" onclick={() => showKeyView('delete')}>Delete key…</button>
                    </div>
                </div>
            {:else if keyView === 'access'}
                {@const entry = key}
                {@const apps = vault.usedBy(entry.id)}
                {@const agents = vault.agentsUsing(entry.id)}
                <section class="group">
                    <h3>All session agents</h3>
                    {#if agentNaming}
                        <form class="fields" aria-label="Name for agents" onsubmit={(e) => { e.preventDefault(); setAgentAccess(agentName.trim()) }}>
                            <label class="row">
                                <span>Agent key name</span>
                                <input class="input" bind:value={agentName} placeholder="STRIPE_KEY" autocomplete="off" spellcheck="false" />
                            </label>
                            <div class="actions-row">
                                <button type="submit" class="btn secondary">Save access</button>
                                <button type="button" class="btn secondary" onclick={cancelAgentName}>Cancel</button>
                            </div>
                        </form>
                    {:else if entry.agentName}
                        <p class="hint">All session agents can use <code>{entry.agentName}</code> with its allowed origins.</p>
                        <div class="actions-row">
                            <button class="btn secondary" onclick={() => nameForAgents(entry)}>Rename…</button>
                            <button class="btn secondary" onclick={() => setAgentAccess(null)}>Turn off access for all agents</button>
                        </div>
                    {:else}
                        <button class="btn secondary" onclick={() => nameForAgents(entry)}>Allow all session agents…</button>
                    {/if}
                </section>
                <section class="group">
                    <h3>Individual grants</h3>
                    {#if apps.length === 0 && agents.length === 0}
                        <p class="hint">No individual grants.</p>
                    {:else}
                        <ul class="users">
                            {#each apps as app (app.appKey + ' ' + app.name)}
                                {@const name = appName(app.appKey) ?? 'A removed app'}
                                <li>
                                    <span>{name} · <code>{app.name}</code></span>
                                    <button class="btn secondary small" onclick={() => vault.revoke(app.appKey, app.name)} aria-label={'Revoke ' + name + ' grant for ' + app.name}>Revoke</button>
                                </li>
                            {/each}
                            {#each agents as agent (agent.session + ' ' + agent.name)}
                                {@const name = (sessionTitle(agent.session) ?? 'A removed session') + '’s agent'}
                                <li>
                                    <span>{name} · <code>{agent.name}</code></span>
                                    <button class="btn secondary small" onclick={() => vault.revokeAgent(agent.session, agent.name)} aria-label={'Revoke ' + name + ' grant for ' + agent.name}>Revoke</button>
                                </li>
                            {/each}
                        </ul>
                    {/if}
                </section>
                <p class="hint">Access changes apply immediately.</p>
            {:else}
                {@const users = usersOf(key.id)}
                <p>Delete “{key.label}” from this browser?</p>
                {#if key.agentName}<p class="hint">All session agents will lose access to <code>{key.agentName}</code>.</p>{/if}
                {#if users.length > 0}<p class="hint">This also removes access for {users.join(', ')}.</p>{/if}
            {/if}
            {#if keyErrors.length > 0}
                <ul class="hint warn errors" role="alert" bind:this={keyErrorsEl}>
                    {#each keyErrors as error, i (i)}<li>{error}</li>{/each}
                </ul>
            {/if}
        {:else}
            <section class="group">
                <h3>This Hub</h3>
                <label class="row">
                    <span>Hub name</span>
                    <input class="input" bind:value={hubName} maxlength={HUB_NAME_LIMIT} autocomplete="off"
                        disabled={!originalHubName || savingHub} oninput={() => (hubError = '')} />
                </label>
                <p class="hint under">Renaming this Hub keeps its ID and app data.</p>
                {#if hubError}<p class="hint warn" role="alert">{hubError}</p>{/if}
            </section>
            <section class="group">
                <h3>Remote Hub</h3>
                {#if paired.name}
                    <div class="action-row">
                        <span class="connection">{paired.name}</span>
                        <a class="btn secondary" href="/hub/">Open Hub</a>
                    </div>
                {:else if enrolling}
                    <HubEnrollment syncRepo={s.syncRepo} syncToken={s.syncToken} cancel={() => enrolling = false} />
                {:else}
                    <p class="hint">Your Hub runs agents and schedules. GitHub helps the devices connect. Sessions travel directly between them.</p>
                    <div class="action-row">
                        <button class="btn secondary" onclick={() => enrolling = true}>Pair a Hub</button>
                        <a href="/hub/">Open Hub view</a>
                    </div>
                {/if}
            </section>
            <section class="group">
                <h3>GitHub sync</h3>
                {#if s.syncRepo}
                    <div class="action-row">
                        <span class="connection"><code>{s.syncRepo}</code><span class="hint">Connected</span></span>
                        <button class="btn secondary" onclick={disconnect}>Disconnect</button>
                    </div>
                    <p class="hint">Disconnecting removes the connection on this device. The repo keeps its sessions.</p>
                {:else}
                    <label class="row">
                        <span>Sync token</span>
                        <input class="input" type="password" bind:value={token} oninput={setToken} disabled={connecting} placeholder="github_pat_…" autocomplete="off" />
                    </label>
                    {#if choices.length > 0}
                        <label class="row">
                            <span>Repository</span>
                            <select class="input" bind:value={chosen} disabled={connecting}>
                                {#each choices as c (c.repo)}<option value={c.repo}>{c.repo}{c.private ? '' : ' (public)'}</option>{/each}
                            </select>
                        </label>
                    {/if}
                    <div class="actions-row">
                        <button class="btn secondary" onclick={connect} disabled={connecting || token.trim() === ''}>{connecting ? 'Connecting…' : 'Connect GitHub'}</button>
                        <span class="hint">Connects immediately.</span>
                    </div>
                    <details>
                        <summary>Set up GitHub sync</summary>
                        <ol class="hint disclosure">
                            <li><a href={NEW_REPO_URL} target="_blank" rel="noreferrer">Create a private repository</a> with a README.</li>
                            <li><a href={NEW_TOKEN_URL} target="_blank" rel="noreferrer">Create a fine-grained token</a> with Contents read and write access to that repository.</li>
                        </ol>
                    </details>
                {/if}
                {#if connectNote}<p class="hint warn" role="status">{connectNote}</p>{/if}
            </section>
            <section class="group publishing">
                <h3>Publishing</h3>
                <label class="row">
                    <span>Publishing token</span>
                    <input class="input" type="password" bind:value={s.publishToken} placeholder="ghp_… or github_pat_…" autocomplete="off" />
                </label>
                <p class="hint under"><a href={GIST_TOKEN_URL} target="_blank" rel="noreferrer">Use a token with gist write access.</a>{s.syncRepo ? ' Leave blank to try the sync token.' : ''}</p>
            </section>
            <details>
                <summary>Advanced</summary>
                <div class="disclosure group">
                    {#if IMAGES_BY_REFERENCE}
                        <label class="row">
                            <span>Keep full images</span>
                            <span class="inline">
                                <input class="input minutes" type="number" min="1" max="1000" bind:value={s.mediaRuns} />
                                recent turns per session
                            </span>
                        </label>
                        <p class="hint">Older images switch to smaller versions after the agent summarizes those turns.</p>
                    {/if}
                    <label class="row">
                        <span>Clean up</span>
                        <select class="input" bind:value={s.retentionHours}>
                            {#each RETENTION_PRESETS as n (n)}<option value={n}>{retentionLabel(n)}</option>{/each}
                            {#if !RETENTION_PRESETS.includes(s.retentionHours)}<option value={s.retentionHours}>{retentionLabel(s.retentionHours)}</option>{/if}
                        </select>
                    </label>
                    <p class="hint">Deletes a delegate's session once it has sat idle this long, and a change a call couldn't apply to its session. Pinned delegates and sessions open in a tab are kept.</p>
                </div>
            </details>
        {/if}
    </div>

    {#snippet actions()}
        {#if tab === 'keys' && keyView !== 'list'}
            <button class="btn secondary" onclick={keyBack}>Back</button>
            {#if keyView === 'add' || (keyView === 'edit' && key)}
                <button class="btn" type="submit" form={keyFormId}>{keyView === 'add' ? 'Add key' : 'Save key'}</button>
            {:else if keyView === 'delete' && key}
                <button class="btn" onclick={removeKey}>Delete key</button>
            {/if}
        {:else if dirty}
            <button class="btn secondary" onclick={onClose} disabled={savingHub}>Cancel</button>
            <button class="btn" onclick={save} disabled={requestingNotifications || savingHub}>Save changes</button>
        {:else}
            <button class="btn" onclick={onClose}>Done</button>
        {/if}
    {/snippet}
</Dialog>

{#snippet otherAccess()}
    <details>
        <summary>Model access</summary>
        <div class="disclosure">
            {#if Object.keys(vault.models).length === 0}
                <p class="hint">No grants for apps from elsewhere.</p>
            {:else}
                <ul class="users">
                    {#each Object.keys(vault.models) as appKey (appKey)}
                        {@const name = appName(appKey) ?? 'A removed app'}
                        <li>
                            <span>{name}</span>
                            <button class="btn secondary small" onclick={() => vault.revokeModel(appKey)} aria-label={'Revoke ' + name + '’s use of your model'}>Revoke</button>
                        </li>
                    {/each}
                </ul>
            {/if}
        </div>
    </details>
    <details>
        <summary>Browser access</summary>
        <div class="disclosure group">
            {#if browserExtension.status === 'found'}
                <div class="action-row">
                    <span class="hint">Extension connected{browserExtension.version ? ' · ' + browserExtension.version : ''}</span>
                    {#if browserExtension.newer}
                        <a href={browserExtension.packed ? EXTENSION_CRX : EXTENSION_DOWNLOAD} download>Update extension</a>
                    {/if}
                </div>
            {:else if browserExtension.status === 'outdated'}
                <div class="action-row">
                    <span class="hint warn">Extension needs an update.</span>
                    <a href={browserExtension.packed ? EXTENSION_CRX : EXTENSION_DOWNLOAD} download>Update extension</a>
                </div>
            {:else}
                <div class="action-row">
                    <span class="hint">Extension isn’t installed.</span>
                    <a href="/docs/#browser" target="_blank" rel="noreferrer">Install the extension</a>
                </div>
            {/if}
            <section class="group">
                <h3>Allowed sites</h3>
                {#if Object.keys(vault.agentSites).length === 0}
                    <p class="hint">No sites allowed.</p>
                {:else}
                    <ul class="users">
                        {#each Object.entries(vault.agentSites) as [agent, domains] (agent)}
                            {@const session = agent.slice('agent:'.length)}
                            {@const name = (sessionTitle(session) ?? 'A removed session') + '’s agent'}
                            <li class="sites">
                                <span>{name}</span>
                                {#each domains as domain (domain)}
                                    <span class="site"><code>{domain}</code><button class="btn secondary small" onclick={() => vault.revokeSites(session, domain)} aria-label={'Revoke ' + name + '’s access to ' + domain}>×</button></span>
                                {/each}
                                {#if domains.length > 1}
                                    <button class="btn secondary small" onclick={() => vault.revokeSites(session)} aria-label={'Revoke all sites for ' + name}>Revoke all</button>
                                {/if}
                            </li>
                        {/each}
                    </ul>
                {/if}
            </section>
            {#if browserExtension.status === 'found'}
                <section class="group">
                    <h3>Shared tabs</h3>
                    {#await sharedTabs}
                        <p class="hint">Checking shared tabs…</p>
                    {:then shared}
                        {#if shared.length === 0}
                            <p class="hint">No shared tabs. Share one from the extension’s toolbar button.</p>
                        {:else}
                            <ul class="users">
                                {#each shared as { session, tab } (tab.id)}
                                    {@const name = sessionTitle(session) ?? 'A removed session'}
                                    <li class="shared-tab">
                                        <div><strong>{tab.title || tab.url}</strong><p class="hint">{tab.shared} · {name} · {tab.acts ? 'Can act' : 'Read only'}</p></div>
                                        <div class="actions-row">
                                            <button class="btn secondary small" onclick={() => setMode(session, tab.id, !tab.acts)} aria-label={(tab.acts ? 'Make read only: ' : 'Let the agent act in ') + (tab.title || tab.url)}>{tab.acts ? 'Make read only' : 'Let agent act'}</button>
                                            <button class="btn secondary small" onclick={() => stopSharing(session, tab.id)} aria-label={'Stop sharing ' + (tab.title || tab.url) + ' with ' + name}>Stop sharing</button>
                                        </div>
                                    </li>
                                {/each}
                            </ul>
                        {/if}
                    {:catch error}
                        <p class="hint warn" role="alert">{errorText(error)}</p>
                    {/await}
                </section>
            {/if}
        </div>
    </details>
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
    .tabs {
        display: flex;
        flex-wrap: wrap;
        gap: 0 0.85rem;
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
    .panel,
    .fields,
    .group {
        display: flex;
        flex-direction: column;
        gap: 0.7rem;
    }
    .group {
        gap: 0.5rem;
        align-items: stretch;
    }
    .group > button {
        align-self: flex-start;
    }
    .action-row,
    .connection {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.45rem 0.65rem;
    }
    .action-row {
        justify-content: space-between;
    }
    .action-row > .hint {
        flex: 1 1 11rem;
    }
    .publishing {
        border-top: 1px solid var(--border);
        padding-top: 0.65rem;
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
        .tabs {
            column-gap: 0.6rem;
        }
        .tab {
            font-size: 0.82rem;
        }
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
        cursor: pointer;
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
    a {
        color: var(--accent);
        font-size: 0.8rem;
    }
    .warn {
        color: var(--error);
    }
    .actions-row {
        display: flex;
        flex-wrap: wrap;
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
    .key-row {
        position: relative;
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
        width: 100%;
        background: var(--bg);
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 8px;
        padding: 0.6rem 1.85rem 0.6rem 0.7rem;
        font: inherit;
        font-size: 0.85rem;
        text-align: left;
        overflow-wrap: anywhere;
        cursor: pointer;
    }
    .key-row:hover {
        border-color: var(--text-muted);
    }
    .key-row::after {
        content: '';
        position: absolute;
        right: 0.85rem;
        top: calc(50% - 0.2rem);
        width: 0.4rem;
        height: 0.4rem;
        border-right: 1px solid currentColor;
        border-top: 1px solid currentColor;
        transform: rotate(45deg);
    }
    .key-row span {
        font-size: 0.75rem;
        color: var(--text-muted);
    }
    details {
        border-top: 1px solid var(--border);
        font-size: 0.85rem;
    }
    summary {
        padding-top: 0.55rem;
        cursor: pointer;
    }
    .disclosure {
        margin-top: 0.6rem;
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
        font-size: 0.85rem;
        overflow-wrap: anywhere;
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
    .users .shared-tab {
        flex-wrap: wrap;
        border-bottom: 1px solid var(--border);
        padding: 0.4rem 0;
    }
</style>
