<script>
    /**
     * The sessions of the Hub this browser is connected to: those on this
     * device, which open offline, and the rest, folded away until one is
     * downloaded.
     */
    import CloudSessions from '../CloudSessions.svelte'
    import Dialog from '../Dialog.svelte'
    import { errorText } from '../errors.js'
    import SessionRow from '../SessionRow.svelte'

    /** @type {{ hub: import('./hub-sessions.svelte.js').HubSessions, onPicked: () => void }} */
    let { hub, onPicked } = $props()

    let failed = $state('')
    /** The session whose dialog is open. */
    let dialogFor = $state('')
    let removing = $state(false)
    /** Closed to start with. A device with nothing on it yet has only
     *  this list to offer, so there it starts open.
     *  @type {boolean | null} */
    let cloudOpen = $state(null)

    const chosen = $derived(hub.sessions.find((s) => s.name === dialogFor))
    const copy = $derived(hub.sync.copies.find((c) => c.name === dialogFor))
    const kept = $derived(hub.sync.roster?.sessions.some((s) => s.name === dialogFor) ?? false)

    /** @param {string} name */
    async function download(name) {
        failed = ''
        cloudOpen = true
        try {
            if (await hub.download(name)) onPicked()
        } catch (error) {
            failed = errorText(error)
        }
    }

    async function remove() {
        if (removing) return
        failed = ''
        removing = true
        try {
            await hub.remove(dialogFor)
        } catch (error) {
            failed = errorText(error)
        } finally {
            removing = false
            dialogFor = ''
        }
    }
</script>

<nav class="sessions">
    {#if failed || hub.sync.problem}<p class="failed" role="alert">{failed || hub.sync.problem}</p>{/if}
    <ul>
        {#each hub.sessions as s (s.name)}
            <SessionRow
                title={s.title}
                updatedAt={s.updatedAt}
                current={hub.current?.name === s.name}
                status={hub.opened(s.name)?.busy ? 'working' : null}
                onOpen={() => { hub.switchTo(s.name); onPicked() }}
            >
                {#snippet tools()}
                    <button class="tool" aria-label="More for {s.title}" title="More for this session" onclick={() => (dialogFor = s.name)}>⋯</button>
                {/snippet}
            </SessionRow>
        {/each}
    </ul>
    {#if hub.sync.roster && !hub.sessions.length}
        <p class="hint">Download a session to read and continue it here. Its chat and files open offline too.</p>
    {/if}
    {#if hub.cloud.length > 0}
        <CloudSessions
            label="On Hub"
            sessions={hub.cloud}
            bind:open={() => cloudOpen ?? !hub.sessions.length, (open) => (cloudOpen = open)}
            disabled={!hub.sync.remote}
            doing={(name) => hub.progress(name)}
            done={(name) => hub.sync.downloading[name]}
            onDownload={download}
        >
            {#if !hub.sync.remote}<p class="hint">Reconnect to download these.</p>{/if}
        </CloudSessions>
    {/if}
</nav>

{#if chosen}
    <Dialog label={chosen.title} onClose={() => { if (!removing) dialogFor = '' }} width="26rem">
        {#if copy}<p>Last synced {new Date(copy.syncedAt).toLocaleString()}.</p>{/if}
        {#if kept}
            <p>Removing it frees the space here. The session stays on {hub.name}, and you can download it again.</p>
        {:else}
            <p class="failed">This session is no longer on {hub.name}. Removing this copy deletes it for good.</p>
        {/if}
        {#snippet actions()}
            <button class="btn secondary" disabled={removing} onclick={() => (dialogFor = '')}>Cancel</button>
            <button class="btn" disabled={removing} onclick={remove}>{removing ? 'Removing…' : 'Remove from this device'}</button>
        {/snippet}
    </Dialog>
{/if}

<style>
    .sessions {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        padding: 0.6rem;
    }
    ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
    }
    .failed {
        color: var(--error);
        font-size: 0.8rem;
        overflow-wrap: anywhere;
    }
    .hint {
        color: var(--text-muted);
        font-size: 0.8rem;
        line-height: 1.5;
        padding: 0 0.5rem;
    }
</style>
