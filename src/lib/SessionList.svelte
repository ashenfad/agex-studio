<script>
    /**
     * The sessions: newest first, the one looked at marked, each with a
     * dot for its status (working; ended while the person was away,
     * gone wrong or not: see status.js), and a phone on the one a call
     * with the live persona is in (muted while it holds). A name is
     * renamed by a double-click; a row's tray, on hover, forks it (⑂,
     * with its conversation) or opens its dialog (⋯: its name, the
     * other forks, export, publish, delete). A bundle (.agex) opens as a
     * new session. A session being deleted shows what is under way on its
     * row, which can't be opened meanwhile, and a delete that failed says
     * so above the list until dismissed.
     */
    import { errorText } from './errors.js'
    import CallMark from './CallMark.svelte'
    import { statusOf } from './status.js'
    import PlaceMenu from './PlaceMenu.svelte'
    import SessionRow from './SessionRow.svelte'
    import SessionDialog from './SessionDialog.svelte'
    import { distribution } from './distribution.svelte.js'
    import { studio } from './studio.svelte.js'

    /** @type {HTMLInputElement | undefined} */
    let picker = $state()
    /** @type {string | null} */
    let importError = $state(null)

    async function importPicked() {
        const file = picker?.files?.[0]
        if (picker) picker.value = ''
        if (file === undefined) return
        importError = null
        try {
            await distribution.importBundle(new Uint8Array(await file.arrayBuffer()))
            onPicked()
        } catch (e) {
            importError = errorText(e)
        }
    }

    /** @type {{ call: import('./call-view.svelte.js').CallView, onPicked?: () => void }} */
    let { call, onPicked = () => {} } = $props()

    /** The session whose dialog is open. @type {string | null} */
    let dialogFor = $state(null)
    /** @type {string | null} */
    let failed = $state(null)

    /** @param {() => Promise<unknown>} fn */
    async function act(fn) {
        failed = null
        try {
            await fn()
        } catch (e) {
            failed = errorText(e)
        }
    }

    /** @param {string} name */
    async function pick(name) {
        await act(() => studio.switchTo(name))
        onPicked()
    }

    /** @param {string} name @param {string} title */
    async function rename(name, title) {
        await act(async () => {
            await studio.switchTo(name)
            await studio.current?.rename(title)
        })
    }
</script>

<nav class="sessions">
    <PlaceMenu />
    <button class="new" onclick={() => act(() => studio.create()).then(onPicked)}>+ New session</button>
    {#if failed}<p class="failed">{failed}</p>{/if}
    {#each studio.deleteFailures as f (f.id)}
        <p class="failed" role="alert">
            Couldn’t delete “{f.title}”: {f.error}
            <button class="small" onclick={() => studio.dismissDeleteFailure(f.id)}>Dismiss</button>
        </p>
    {/each}
    <ul>
        {#each studio.sessions as s (s.name)}
            {@const deleting = studio.deleting.get(s.name)}
            {@const shown = studio.opened(s.name)}
            <SessionRow
                title={s.title || 'New session'}
                updatedAt={s.updatedAt}
                current={studio.current?.name === s.name}
                status={shown ? statusOf(shown) : null}
                doing={deleting}
                deleting={deleting !== undefined}
                noted={shown?.inbox ? shown.notes.length > 0 : studio.noted.has(s.name)}
                onOpen={() => pick(s.name)}
                onRename={(title) => rename(s.name, title)}
            >
                {#snippet badges()}
                    {#if studio.opened(s.name)?.jobs.length}
                        {@const open = /** @type {import('./session.svelte.js').ChatSession} */ (studio.opened(s.name))}
                        {@const working = open.jobs.filter((j) => j.status === 'running').length}
                        {@const waiting = open.unread.length - working}
                        {#if working || waiting}
                            <span class="delegates" title={`${working} delegate(s) working, ${waiting} answer(s) unread`}>⑂{working || waiting}</span>
                        {/if}
                    {/if}
                    <CallMark name={s.name} view={call} />
                {/snippet}
                {#snippet tools()}
                    <button
                        class="tool"
                        aria-label="Fork it"
                        title="Create a fork with history"
                        onclick={() => act(async () => { await studio.switchTo(s.name); await studio.fork('full', { ownDb: true }) }).then(onPicked)}
                    >⑂</button>
                    <button class="tool" aria-label="More for this session" title="Rename, fork, export, publish, delete" onclick={() => (dialogFor = s.name)}>⋯</button>
                {/snippet}
                <!-- a session going has nothing more to offer -->
                {#if deleting === undefined}
                    {#if distribution.updates[s.name]}
                        <div class="menu">
                            <span>A newer version was published.</span>
                            <button onclick={() => act(() => distribution.update(s.name)).then(onPicked)}>Open it</button>
                            <button onclick={() => distribution.dismissUpdate(s.name)}>Not now</button>
                        </div>
                    {/if}
                {/if}
            </SessionRow>
        {/each}
    </ul>
    <div class="footer">
        <button class="import" onclick={() => picker?.click()} title="Open a session bundle (.agex)">Import session…</button>
        <input bind:this={picker} type="file" accept=".agex" hidden onchange={importPicked} />
        {#if importError}<p class="failed" role="alert">{importError}</p>{/if}
    </div>
</nav>

{#if dialogFor}
    <SessionDialog name={dialogFor} onClose={() => (dialogFor = null)} {onPicked} />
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
    .footer {
        margin-top: auto;
    }
    .import {
        background: none;
        border: none;
        border-radius: var(--round-sm);
        color: var(--text-muted);
        padding: 0.45rem 0.5rem;
        font-size: var(--size-sm);
        cursor: pointer;
    }
    .import:hover,
    .import:focus-visible {
        color: var(--text);
        text-decoration: underline;
    }
    .footer .failed {
        padding: 0 0.5rem;
    }
    ul {
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
    }
    .menu {
        width: 100%;
        display: flex;
        flex-wrap: wrap;
        gap: 0.3rem;
        padding: 0.3rem 0.5rem 0.5rem;
        font-size: var(--size-sm);
    }
    .menu button {
        background: var(--surface);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: var(--round-sm);
        padding: 0.2rem 0.5rem;
        cursor: pointer;
    }
    .failed {
        color: var(--error);
        font-size: var(--size-sm);
    }
    .failed .small {
        margin: 0 0 0 0.4rem;
    }
    .delegates {
        color: var(--accent);
        font-size: var(--size-xs);
        padding: 0 0.2rem;
    }
    .small {
        background: var(--surface);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: var(--round-sm);
        padding: 0.15rem 0.5rem;
        font-size: var(--size-xs);
        cursor: pointer;
        margin-right: 0.4rem;
    }
</style>
