<script>
    /** The dialog behind a Hub session's ⋯. */
    import { tick } from 'svelte'
    import { formatBytes } from '../bytes.js'
    import Choices from '../Choices.svelte'
    import { errorText } from '../errors.js'
    import { Publication } from '../publication.svelte.js'
    import PublishPage from '../PublishPage.svelte'
    import SessionSheet from '../SessionSheet.svelte'
    import SessionVariables from '../SessionVariables.svelte'

    /** @type {{ hub: import('./hub-sessions.svelte.js').HubSessions, name: string, onClose: () => void, onPicked: () => void }} */
    let { hub, name, onClose, onPicked } = $props()

    const title = $derived(hub.sessions.find((s) => s.name === name)?.title ?? '')
    const copy = $derived(hub.sync.copies.find((c) => c.name === name))
    /** Whether the Hub still has it. */
    const kept = $derived(hub.sync.roster?.sessions.some((s) => s.name === name) ?? false)
    const manage = $derived(kept && hub.manage !== null)

    /** The Hub, if it lets a device change variables. */
    const config = $derived(kept && hub.sync.remote?.capabilities.includes('config') ? hub.sync.remote : null)
    /** @type {Awaited<ReturnType<import('./remote.js').RemoteHub['variables']>> | null} */
    let variables = $state.raw(null)

    $effect(() => {
        const [from, session] = [config, name]
        variables = null
        if (!from) return
        let active = true
        from.variables(session).then((read) => { if (active) variables = read }).catch((error) => { if (active) failed = errorText(error) })
        return () => { active = false }
    })

    /** The Hub, if it can say what a session takes up. */
    const sizer = $derived(kept && hub.sync.remote?.capabilities.includes('sizes') ? hub.sync.remote : null)
    /** @type {import('./port-host.js').SessionSize | null} */
    let size = $state.raw(null)

    $effect(() => {
        const [from, session] = [sizer, name]
        size = null
        if (!from) return
        let active = true
        // Only worth a line when it's there.
        from.sessionSize(session).then((read) => { if (active) size = read }).catch(() => {})
        return () => { active = false }
    })

    /** Less than this isn't worth a mention. */
    const LITTLE = 1024 * 1024

    /** @param {Record<string, string | null>} changes */
    async function setVariables(changes) {
        if (!config) return null
        try {
            await config.setVariables(name, changes)
        } catch (error) {
            return [errorText(error)]
        }
        variables = await config.variables(name).catch(() => variables)
        return []
    }

    const headings = { overview: 'Session details', fork: 'Fork session', publish: 'Publish session', delete: 'Delete session' }
    /** @type {keyof typeof headings} */
    let view = $state('overview')
    /** @type {'full' | 'compact' | 'fresh'} */
    let inherit = $state('full')
    /** @type {'device' | 'all' | null} */
    let scope = $state(null)
    /** @type {Publication | null} */
    let publication = $state.raw(null)
    /** @type {SessionSheet | undefined} */
    let sheet = $state()
    let doing = $state('')
    /** @type {string | null} */
    let failed = $state(null)

    const contents = $derived([
        { value: 'full', label: 'With history', detail: 'Includes files, conversation, and the history needed to undo earlier turns.' },
        { value: 'compact', label: 'Current state', detail: `Keeps the files and conversation in a smaller copy. Earlier turns can no longer be undone.${size && size.freed >= LITTLE ? ` Deleting the original frees about ${formatBytes(size.freed)}.` : ''}` },
        { value: 'fresh', label: 'Files only', detail: 'Start a fresh conversation with the same files.' },
    ])
    const scopes = $derived([
        { value: 'device', label: 'This device only', detail: `Frees the space here. It stays on ${hub.name}, and you can download it again.` },
        { value: 'all', label: 'All devices', detail: `Move it to the trash on ${hub.name}, with its app’s data. Its schedules stop. You can restore it until the trash is emptied.` },
    ])
    /** Without a choice to make, there's only this device's copy to remove. */
    const everywhere = $derived(manage && scope === 'all')

    const submit = $derived.by(() => {
        if (view === 'fork') return { label: 'Create fork', disabled: !manage, run: fork }
        if (view === 'publish') return publication && { ...publication.submit, disabled: publication.submit.disabled || !hub.publishing, run: publish }
        if (view !== 'delete') return null
        const label = everywhere ? 'Move to trash' : scope === 'device' || !manage ? 'Remove from this device' : 'Delete session'
        return { label, disabled: manage && scope === null, run: remove }
    })

    /** @param {string} next */
    async function rename(next) {
        failed = null
        try {
            await hub.rename(name, next)
        } catch (error) {
            failed = errorText(error)
        }
    }

    async function fork() {
        failed = null
        doing = 'Creating fork…'
        try {
            await hub.fork(name, inherit)
            onClose()
            onPicked()
        } catch (error) {
            failed = errorText(error)
        } finally {
            doing = ''
        }
    }

    /** A page starts afresh each time. @param {string} next */
    function reset(next) {
        failed = null
        inherit = 'full'
        scope = null
        const from = hub.publishing
        if (next !== 'publish' || !from) {
            publication = null
            return
        }
        const page = publication = new Publication((shape, fresh) => hub.publish(name, shape, fresh), { app: from.capabilities.includes('publishApp') })
        const tell = (/** @type {string} */ text) => { if (page === publication) failed = text }
        Promise.all([from.published(name), page.app ? from.publishedApp(name) : null]).then(([session, app]) => { page.priors = { session, app } }).catch((error) => tell(errorText(error)))
        // What would stop it, before anything is chosen.
        from.publisher().then(({ problem }) => { if (problem) tell(problem) }).catch(() => {})
    }

    async function publish() {
        const page = publication
        if (!page) return
        failed = null
        doing = 'Publishing…'
        try {
            await page.publish()
            await tick()
            sheet?.focusHeading()
        } catch (error) {
            failed = errorText(error)
        } finally {
            doing = ''
        }
    }

    /** Goes on once the dialog closes, shown on the session's row. */
    function remove() {
        if (everywhere) void hub.trash(name)
        else void hub.removeHere(name)
        onClose()
    }
</script>

<SessionSheet
    bind:this={sheet}
    label={publication?.made ? 'Session published' : headings[view]}
    {title}
    bind:view
    menu={[...(manage ? [{ view: 'fork', label: 'Fork…' }] : []), ...(kept && hub.publishing ? [{ view: 'publish', label: 'Publish…' }] : []), { view: 'delete', label: manage ? 'Delete…' : 'Remove from this device…', danger: true }]}
    {submit}
    settled={!!publication?.made}
    working={doing !== ''}
    {doing}
    {failed}
    onRename={manage ? rename : undefined}
    onAction={reset}
    onBack={() => (failed = null)}
    {onClose}
>
    {#snippet page()}
        {#if view === 'fork'}
            <p class="hint">Create a new session on {hub.name} from “{title}”. If its app has saved data, the fork gets a separate copy.</p>
            <Choices legend="Include" options={contents} bind:value={inherit} disabled={doing !== ''} />
        {:else if view === 'publish'}
            {#if publication}<PublishPage {publication} title={title || 'New session'} working={doing !== ''} bind:failed />{/if}
        {:else if manage}
            <Choices legend={`Remove “${title}” from`} options={scopes} bind:value={scope} />
        {:else if kept}
            <p class="hint">Remove “{title}” from this device? It stays on {hub.name}, and you can download it again.{#if hub.sync.remote} Restart the Hub on the latest version to delete it everywhere.{:else} Reconnect to delete it everywhere.{/if}</p>
        {:else}
            <p class="failed">“{title}” is no longer on {hub.name}. Removing this copy deletes it for good.</p>
        {/if}
    {/snippet}
    {#snippet more()}
        {#if variables}
            <SessionVariables variables={variables.values} disabled={!config} onChange={setVariables} />
        {/if}
        {#if size}<p class="hint">Takes up {formatBytes(size.current)} on {hub.name}{#if size.history >= LITTLE}, plus {formatBytes(size.history)} of history{/if}.</p>{/if}
        {#if copy}<p class="hint">Last synced {new Date(copy.syncedAt).toLocaleString()}.</p>{/if}
        {#if !kept}<p class="failed">This session is no longer on {hub.name}.</p>
        {:else if !manage}<p class="hint">{hub.unmanaged}</p>{/if}
    {/snippet}
</SessionSheet>

<style>
    .failed {
        color: var(--error);
        font-size: var(--size-sm);
        margin: 0;
    }
</style>
