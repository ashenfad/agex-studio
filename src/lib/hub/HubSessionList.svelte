<script>
    /**
     * The sessions of the Hub this browser is connected to: those on this
     * device, which open offline, then the rest and the Hub's trash, each
     * folded away.
     */
    import CloudSessions from '../CloudSessions.svelte'
    import UpdateProgress from './UpdateProgress.svelte'
    import CallMark from '../CallMark.svelte'
    import { errorText } from '../errors.js'
    import PlaceMenu from '../PlaceMenu.svelte'
    import SessionRow from '../SessionRow.svelte'
    import TrashSection from '../TrashSection.svelte'
    import { FORKING } from './hub-sessions.svelte.js'
    import HubSessionDialog from './HubSessionDialog.svelte'
    import { titleOf } from './title.js'

    /** @type {{ hub: import('./hub-sessions.svelte.js').HubSessions, call: import('../call-view.svelte.js').CallView, onPicked: () => void }} */
    let { hub, call, onPicked } = $props()

    let failed = $state('')
    /** The session whose dialog is open. */
    let dialogFor = $state('')
    let creating = $state(false)
    /** @type {string | undefined} */
    let emptying = $state()
    /** Closed to start with. A device with nothing on it yet has only
     *  this list to offer, so there it starts open.
     *  @type {boolean | null} */
    let cloudOpen = $state(null)

    /** @param {() => Promise<unknown>} fn */
    async function act(fn) {
        failed = ''
        try {
            await fn()
        } catch (error) {
            failed = errorText(error)
        }
    }

    /** @param {string} name */
    function download(name) {
        cloudOpen = true
        return act(async () => { if (await hub.download(name)) onPicked() })
    }

    async function create() {
        creating = true
        await act(async () => { await hub.create(); onPicked() })
        creating = false
    }

    /** With its history, as the row's own button does. @param {string} name */
    async function fork(name) {
        hub.doing.set(name, FORKING)
        await act(async () => { await hub.fork(name, 'full'); onPicked() })
        hub.doing.delete(name)
    }

    async function empty() {
        emptying = 'Emptying the trash…'
        await act(() => hub.emptyTrash())
        emptying = undefined
    }
</script>

<nav class="sessions">
    <PlaceMenu />
    <button class="new" disabled={!hub.manage || creating} title={hub.manage ? undefined : hub.unmanaged} onclick={create}>{creating ? 'Creating…' : '+ New session'}</button>
    {#if failed || hub.sync.problem}<p class="failed" role="alert">{failed || hub.sync.problem}</p>{/if}
    {#each hub.notices as n (n.id)}
        <p class={n.failed ? 'failed' : 'hint'} role={n.failed ? 'alert' : 'status'}>{n.text} <button class="small" onclick={() => hub.dismiss(n.id)}>Dismiss</button></p>
    {/each}
    <ul>
        {#each hub.arriving as s (s.name)}
            <SessionRow title={s.title} doing={hub.progress(s.name) ?? 'Opening…'} done={hub.sync.downloading[s.name]} />
        {/each}
        {#each hub.sessions as s (s.name)}
            {@const doing = hub.doing.get(s.name)}
            <SessionRow
                title={s.title}
                updatedAt={s.updatedAt}
                current={hub.current?.name === s.name}
                status={hub.statusOf(s.name)}
                {doing}
                deleting={hub.leaving(s.name)}
                noted={hub.noted(s.name)}
                onOpen={() => { hub.switchTo(s.name); onPicked() }}
                onRename={hub.manage ? (title) => act(() => hub.rename(s.name, title)) : undefined}
            >
                {#snippet badges()}
                    <UpdateProgress compact done={hub.sync.updating.get(s.name)} />
                    <CallMark name={s.name} view={call} />
                {/snippet}
                {#snippet tools()}
                    {#if hub.manage}<button class="tool" aria-label="Fork {s.title}" title="Create a fork with history" onclick={() => fork(s.name)}>⑂</button>{/if}
                    <button class="tool" aria-label="More for {s.title}" title={hub.manage ? 'Rename, fork, delete' : 'More for this session'} onclick={() => (dialogFor = s.name)}>⋯</button>
                {/snippet}
            </SessionRow>
        {/each}
    </ul>
    {#if hub.sync.roster && !hub.sessions.length && !hub.cloud.length}
        <p class="hint">No sessions yet.</p>
    {/if}
    {#if hub.cloud.length > 0}
        <CloudSessions
            label="On Hub"
            sessions={hub.cloud}
            bind:open={() => cloudOpen ?? !hub.sessions.length, (open) => (cloudOpen = open)}
            disabled={!hub.sync.remote}
            doing={(name) => hub.progress(name)}
            done={(name) => hub.sync.downloading[name]}
            onOpen={download}
        >
            {#if !hub.sync.remote}<p class="hint">Reconnect to download these.</p>{/if}
        </CloudSessions>
    {/if}
    {#if hub.sync.trash.length > 0}
        <TrashSection
            sessions={hub.sync.trash.map((s) => ({ name: s.name, title: titleOf(s) }))}
            doing={(name) => hub.doing.get(name)}
            {emptying}
            disabled={!hub.manage}
            onRestore={(name) => hub.untrash(name)}
            onEmpty={empty}
        />
    {/if}
</nav>

{#if dialogFor && hub.sessions.some((s) => s.name === dialogFor)}
    <HubSessionDialog {hub} name={dialogFor} onClose={() => (dialogFor = '')} {onPicked} />
{/if}

<style>
    .sessions {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        padding: 0.6rem;
        height: 100%;
        overflow-y: auto;
    }
    .new {
        background: var(--raised);
        color: var(--text);
        border: 1px solid var(--line);
        border-radius: var(--round-sm);
        padding: 0.45rem;
        font-weight: 550;
        cursor: pointer;
    }
    .new:hover:not(:disabled) {
        background: var(--selected);
    }
    .new:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .small {
        background: var(--surface);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: var(--round-sm);
        padding: 0.15rem 0.5rem;
        font-size: var(--size-xs);
        cursor: pointer;
        margin-left: 0.4rem;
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
        font-size: var(--size-sm);
        overflow-wrap: anywhere;
    }
    .hint {
        color: var(--text-muted);
        font-size: var(--size-sm);
        line-height: 1.5;
        padding: 0 0.5rem;
    }
</style>
