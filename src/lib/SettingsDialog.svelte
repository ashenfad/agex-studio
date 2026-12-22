<script>
    /** Everything the person sets: draft preferences, with connections and
     *  what's allowed applied as they change. Most is for this browser's
     *  own sessions, and the Hub's tab for the Hub's. */
    import { untrack } from 'svelte'
    import { errorText } from './errors.js'
    import Dialog from './Dialog.svelte'
    import DialogTabs from './DialogTabs.svelte'
    import CallSettings from './CallSettings.svelte'
    import ModelSettings from './ModelSettings.svelte'
    import { getSettings, updateSettings } from './settings.js'
    import HubPanel from './hub/HubPanel.svelte'
    import { offline } from './offline-shell.svelte.js'
    import { places } from './places.svelte.js'
    import { HUB_NAME_LIMIT, hubIdentity, renameHub } from './hub/identity.js'
    import { GIST_TOKEN_URL } from './gist.js'
    import { IMAGES_BY_REFERENCE } from './image-compact.js'
    import NotifySettings from './NotifySettings.svelte'
    import { notificationPermission } from './notify.js'
    import { NEW_REPO_URL, NEW_TOKEN_URL, connectSync, preferredRepo } from './sync-connect.js'
    import { studio } from './studio.svelte.js'
    import { grants, sessionsOf } from './grants.svelte.js'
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
        ['calls', 'Calls'],
        ['browser', 'Browser'],
        ['hub', 'Hub'],
    ])
    /** @typedef {(typeof tabs)[number][0]} Tab */
    /** @type {{ onClose: () => void, tab?: string }} */
    let { onClose, tab: firstTab = 'model' } = $props()

    let tab = $state(untrack(() => /** @type {Tab} */ (tabs.find(([id]) => id === firstTab)?.[0] ?? 'model')))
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

    const original = getSettings()
    const initial = { ...original, notifyOnFinish: original.notifyOnFinish && notificationPermission() === 'granted' }
    let saved = $state.raw(initial)
    let s = $state({ ...initial })
    /** @type {Partial<import('./settings.js').Settings>} */
    const changes = $derived.by(() => Object.fromEntries(Object.entries(s).filter(([name, value]) => {
        const key = /** @type {keyof typeof saved} */ (name)
        return key === 'routerRouting'
            ? JSON.stringify(value) !== JSON.stringify(saved.routerRouting)
            : value !== saved[key]
    })))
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

    const modalId = $props.id()
    /** What isn't among this browser's sessions: removed, unless they
     *  haven't been read yet. @param {'app' | 'session'} what */
    const unknown = (what) => (places.local ? `A removed ${what}` : what === 'app' ? 'An app in this browser' : 'A session in this browser')

    function connectHub() {
        onClose()
        places.connecting = true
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
    function disconnect() {
        saveConnection('', '')
        connectNote = ''
    }
</script>

<Dialog label="Settings" onClose={() => { if (!savingHub) onClose() }}>
    {#snippet head()}
        <DialogTabs label="Settings" id={modalId} {tabs} {tab} onTab={(next) => (tab = next)} />
    {/snippet}

    <div class="panel" role="tabpanel" id={modalId + '-panel'} aria-labelledby={modalId + '-' + tab}>
        {#if places.current === 'hub' && tab !== 'hub' && tab !== 'notify'}
            <p class="hint">For the sessions in this browser. The Hub has its own.</p>
        {/if}
        {#if tab === 'model'}
            <ModelSettings bind:settings={s} />
            {#if Object.keys(grants.models).length > 0}
                <section class="group">
                    <h3>Apps using your model</h3>
                    <ul class="users">
                        {#each Object.keys(grants.models) as appKey (appKey)}
                            {@const name = appName(appKey) ?? unknown('app')}
                            <li>
                                <span>{name}</span>
                                <button class="btn secondary small" onclick={() => grants.revokeModel(appKey)} aria-label={'Revoke ' + name + '’s use of your model'}>Revoke</button>
                            </li>
                        {/each}
                    </ul>
                </section>
            {/if}
        {:else if tab === 'notify'}
            <NotifySettings bind:on={s.notifyOnFinish} bind:requesting={requestingNotifications} />
        {:else if tab === 'hub'}
            {#if places.hasHub && places.hub}
                <HubPanel {...places.hub} />
            {:else}
                <p class="hint">A Hub is a computer of yours that runs agents and their schedules, so they keep working when this page is closed. GitHub helps your devices find it, and sessions travel directly between them.</p>
                <div><button class="btn secondary" onclick={connectHub}>Connect a Hub</button></div>
            {/if}
        {:else if tab === 'calls'}
            <CallSettings bind:settings={s} />
        {:else if tab === 'browser'}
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
                {#if Object.keys(grants.agentSites).length === 0}
                    <p class="hint">No sites allowed.</p>
                {:else}
                    <ul class="users">
                        {#each Object.entries(grants.agentSites) as [agent, domains] (agent)}
                            {@const session = agent.slice('agent:'.length)}
                            {@const name = (sessionTitle(session) ?? unknown('session')) + '’s agent'}
                            <li class="sites">
                                <span>{name}</span>
                                {#each domains as domain (domain)}
                                    <span class="site"><code>{domain}</code><button class="btn secondary small" onclick={() => grants.revokeSites(session, domain)} aria-label={'Revoke ' + name + '’s access to ' + domain}>×</button></span>
                                {/each}
                                {#if domains.length > 1}
                                    <button class="btn secondary small" onclick={() => grants.revokeSites(session)} aria-label={'Revoke all sites for ' + name}>Revoke all</button>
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
                                    {@const name = sessionTitle(session) ?? unknown('session')}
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
        {:else}
            <section class="group">
                <h3>This browser</h3>
                <label class="row">
                    <span>Name</span>
                    <input class="input" bind:value={hubName} maxlength={HUB_NAME_LIMIT} autocomplete="off"
                        disabled={!originalHubName || savingHub} oninput={() => (hubError = '')} />
                </label>
                <p class="hint under">Renaming it keeps its apps and their data.</p>
                {#if offline.note}<p class="hint under">{offline.note}</p>{/if}
                {#if hubError}<p class="hint warn" role="alert">{hubError}</p>{/if}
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
        {#if dirty}
            <button class="btn secondary" onclick={onClose} disabled={savingHub}>Cancel</button>
            <button class="btn" onclick={save} disabled={requestingNotifications || savingHub}>Save changes</button>
        {:else}
            <button class="btn" onclick={onClose}>Done</button>
        {/if}
    {/snippet}
</Dialog>

<style>
    .panel,
    .group {
        display: flex;
        flex-direction: column;
        gap: 0.7rem;
    }
    .group {
        gap: 0.5rem;
        align-items: stretch;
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
        .row {
            grid-template-columns: 1fr;
            gap: 0.25rem;
        }
        .under {
            margin-left: 0;
        }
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
    .users {
        list-style: none;
        margin: 0;
        padding: 0;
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
