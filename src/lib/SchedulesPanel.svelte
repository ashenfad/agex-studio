<script>
    import { scheduleStatuses } from '@agex-ts/world'
    import { onMount } from 'svelte'
    import { SvelteSet } from 'svelte/reactivity'
    import { errorText } from './errors.js'
    import { canDelegate, scheduleHold } from './schedules.js'

    /** @type {{ session: import('./session.svelte.js').ChatSession }} */
    let { session } = $props()

    /** @type {import('@agex-ts/world').ScheduleStatusSnapshot | null} */
    let snapshot = $state.raw(null)
    const commit = $derived(snapshot?.commit)
    const names = $derived(snapshot ? [...snapshot.schedules.keys(), ...snapshot.errors.keys()].sort() : [])
    const expanded = new SvelteSet()
    const running = new SvelteSet()
    const changing = new SvelteSet()
    /** @type {string | null} */
    let issue = $state(null)
    let loadError = $state('')
    let actionError = $state('')
    let version = 0
    let reading = false

    // A control action supersedes an older read. Ordinary ticks wait
    // for that read so a slow store can still show results.
    async function refresh() {
        const ws = session.ws
        if (!ws) return
        const read = ++version
        reading = true
        const problem = session.scheduleIssue
        try {
            const next = await scheduleStatuses(ws, { hold: problem ? () => problem : scheduleHold })
            if (read !== version) return
            issue = problem
            snapshot = next
            loadError = ''
        } catch (error) {
            if (read === version) loadError = errorText(error)
        } finally {
            if (read === version) reading = false
        }
    }

    onMount(() => {
        void refresh()
        const timer = setInterval(() => { if (!reading) void refresh() }, 3000)
        return () => clearInterval(timer)
    })

    /** Keep Pause available during a manual run, even a slow one.
     * @param {import('@agex-ts/world').ScheduleSpec} spec
     * @param {'pause' | 'resume' | 'run' | 'grant' | 'revoke'} action */
    async function act(spec, action) {
        const pending = action === 'run' ? running : changing
        pending.add(spec.name)
        actionError = ''
        try {
            const result = await session.controlSchedule(spec, action)
            await refresh()
            if (result?.error && result.error !== snapshot?.schedules.get(spec.name)?.last?.error)
                actionError = `${spec.name} · ${result.error}`
        } catch (error) {
            actionError = `${spec.name} · ${errorText(error)}`
            await refresh()
        } finally {
            pending.delete(spec.name)
        }
    }

    /** Read the exact committed definition, including invalid files.
     * @param {string} commit @param {string} path */
    async function definition(commit, path) {
        const ws = session.ws
        if (!ws) return ''
        const view = await ws.store.resolve(`${ws.session}@${commit}`, { root: ws.root })
        try {
            return new TextDecoder().decode(await view.files.read(path))
        } finally {
            await view.close()
        }
    }

    /** @param {number} seconds @param {string} timeZone */
    function time(seconds, timeZone) {
        return new Intl.DateTimeFormat(undefined, {
            month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
            second: seconds % 60 ? '2-digit' : undefined, timeZoneName: 'short', timeZone,
        }).format(seconds * 1000)
    }
</script>

<div class="schedules">
    <p class="device" class:issue={!!issue}>
        {#if !snapshot}
            Checking scheduling on this device…
        {:else if issue}
            Scheduling inactive on this device. {issue}
        {:else}
            Scheduling active on this device while this chat is open in Studio.
        {/if}
    </p>
    {#if loadError || actionError}
        <p class="issue" role="alert">{actionError || loadError}</p>
    {/if}
    {#if snapshot && !names.length}
        <p>No schedules yet. Ask the agent to schedule a reminder or a command.</p>
    {/if}

    {#each names as name (name)}
        {@const status = snapshot?.schedules.get(name)}
        {@const invalid = snapshot?.errors.get(name)}
        {@const spec = status?.spec}
        {@const last = status?.last}
        {@const delegates = spec && canDelegate(session.name, spec)}
        {@const until = spec && 'until' in spec && typeof spec.until === 'number' ? spec.until : null}
        {@const ended = until != null && status?.state === 'done'}
        {@const open = expanded.has(name)}
        <article>
            <div class="row">
                <button class="toggle" aria-expanded={open} onclick={() => open ? expanded.delete(name) : expanded.add(name)}>
                    <span aria-hidden="true">{open ? '▾' : '▸'}</span>
                    <span class="overview">
                        <strong>{name || invalid?.path}</strong>
                        {#if delegates}<span>Delegation on</span>{/if}
                        {#if spec && status?.nextDue != null}
                            <span>Next run {time(status.nextDue, spec.tz)}</span>
                        {/if}
                        {#if spec && until != null}
                            <span>{ended ? 'Ended' : 'Until'} {time(until, spec.tz)}</span>
                        {/if}
                    </span>
                    <span class:issue={!!invalid}>{status?.state ?? 'invalid'}</span>
                </button>
                {#if !issue && spec?.home === session.name && status && status.state !== 'not enabled here'}
                    <div class="actions" role="group" aria-label={name}>
                        {#if !ended || status.hold}
                            <button disabled={changing.has(name) || !!loadError}
                                onclick={() => act(spec, status.hold ? 'resume' : 'pause')}>
                                {status.hold ? (ended ? 'Clear hold' : 'Resume') : 'Pause'}
                            </button>
                        {/if}
                        <button disabled={changing.has(name) || running.has(name) || !!status.hold || !!status.running || !!loadError || session.busy || session.folding}
                            title="Run this command once with its usual permissions"
                            onclick={() => act(spec, 'run')}>
                            {running.has(name) || status.running ? 'Running…' : 'Run now'}
                        </button>
                    </div>
                {/if}
            </div>
            {#if invalid}<p class="issue">{invalid.message}</p>{/if}
            {#if status?.hold && status.hold !== issue}<p class="issue">{status.hold}</p>{/if}
            {#if spec?.paused && !ended}<p>Paused in the schedule file. Ask the agent to resume automatic runs.</p>{/if}
            {#if last && last.state !== 'ok'}
                <p class="issue">Last run {last.state}{last.error ? ` · ${last.error}` : ''}</p>
            {/if}
            {#if open}
                <div class="details">
                    {#if spec}
                        <dl>
                            <dt>Command</dt>
                            <dd><code>{spec.command}</code></dd>
                            <dt>Schedule</dt>
                            <dd>{spec.when} · {spec.tz}</dd>
                            {#if until != null}
                                <dt>Automatic runs</dt>
                                <dd>No starts at or after {time(until, spec.tz)}. Runs in progress can finish.</dd>
                            {/if}
                            {#if status?.running?.started != null}
                                <dt>Running</dt>
                                <dd>Started {time(status.running.started, spec.tz)}</dd>
                            {/if}
                            <dt>Last run</dt>
                            <dd>
                                {#if last}
                                    {last.state}{last.manual ? ' · manual' : ''} · Due {time(last.due, spec.tz)}
                                    {#if last.started != null}<div>Started {time(last.started, spec.tz)}</div>{/if}
                                    {#if last.finished != null}<div>Finished {time(last.finished, spec.tz)}</div>{/if}
                                    {#if last.outputTail}<pre>{last.outputTail}</pre>{/if}
                                {:else}
                                    No runs yet
                                {/if}
                            </dd>
                        </dl>
                    {/if}
                    {#if !issue && spec?.home === session.name && spec}
                        <label class="grant">
                            <input type="checkbox" checked={!!delegates} disabled={changing.has(name) || !!loadError}
                                onchange={(event) => {
                                    event.currentTarget.checked = !!delegates
                                    void act(spec, delegates ? 'revoke' : 'grant')
                                }} />
                            Allow scheduled delegation
                        </label>
                        <p>Lets <code>ws-sessions</code> use your model on this device, including Run now. Each run can make multiple paid calls and use this session’s network and secret access. Approval covers this exact definition, even if files it reads change. Turning this off stops the current run.</p>
                    {/if}
                    {#if commit}
                        {@const path = spec?.path ?? invalid?.path ?? ''}
                        <div>Definition · <code>{path}</code></div>
                        {#await definition(commit, path) then contents}
                            <pre>{contents}</pre>
                        {:catch error}
                            <p class="issue">{errorText(error)}</p>
                        {/await}
                    {/if}
                </div>
            {/if}
        </article>
    {/each}
</div>

<style>
    .schedules {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding: 0.4rem 0.7rem;
        color: var(--text-muted);
        font-size: 0.84rem;
        overflow-wrap: anywhere;
        container-type: inline-size;
    }
    article, .device { border-bottom: 1px solid var(--border); padding: 0.4rem 0; }
    p, dl, pre { margin: 0.35rem 0; }
    .grant { display: flex; align-items: center; gap: 0.4rem; color: var(--text); cursor: pointer; }
    .row, .actions, .overview, .toggle { display: flex; align-items: center; gap: 0.4rem; flex-wrap: wrap; }
    .overview { flex: 1; gap: 0.15rem 0.6rem; min-width: 0; }
    button {
        padding: 0.25rem 0.5rem;
        border: 1px solid var(--border);
        border-radius: 4px;
        background: var(--surface);
        color: var(--text);
        font: inherit;
        cursor: pointer;
    }
    button:disabled { opacity: 0.5; cursor: default; }
    button:not(:disabled):hover { background: var(--surface-hover); }
    .toggle {
        flex: 1 1 13rem;
        min-width: 0;
        text-align: left;
        padding-inline: 0.2rem;
        background: transparent;
        color: inherit;
        border: 0;
    }
    strong, code, pre { color: var(--text); }
    .issue { color: var(--warning); }
    article p, .details { margin-left: 1.25rem; }
    dl {
        display: grid;
        grid-template-columns: auto minmax(0, 1fr);
        gap: 0.35rem 0.65rem;
    }
    dd { margin: 0; }
    pre, code { white-space: pre-wrap; }
    pre { max-height: 10rem; overflow: auto; }
    @container (max-width: 17rem) {
        dl { grid-template-columns: 1fr; }
        article p, .details { margin-left: 0; }
        .overview { flex-basis: 70%; }
    }
</style>
