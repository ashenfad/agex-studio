<script>
    import { onMount, untrack } from 'svelte'
    import { errorText } from '../errors.js'
    import LiveTurn from '../LiveTurn.svelte'
    import RunView from '../RunView.svelte'
    import HubSchedules from './HubSchedules.svelte'
    import SiteApproval from './SiteApproval.svelte'
    import { Spoke } from './spoke.svelte.js'

    // The parent keys this component by downloaded session. Only the
    // subscription changes when a connection comes and goes.
    /** @type {{
     *  name: string,
     *  hub: import('./remote.js').RemoteHub | null,
     *  runs: readonly import('./contract.js').StoredRun[],
     *  draft: string,
     *  refresh: () => Promise<void>
     * }} */
    let { name, hub, runs, draft = $bindable(), refresh } = $props()
    const view = $derived(hub?.capabilities.includes('turns') ? new Spoke(hub, name, () => refresh()) : null)
    const visible = $derived(view?.visible(runs) ?? runs)
    const last = $derived(runs.at(-1))
    const interrupted = $derived(last?.status === 'interrupted')
    let pending = $state(false)
    let problem = $state('')

    $effect(() => {
        const current = view
        if (!current) return
        return untrack(() => {
            const leave = current.watch()
            void current.refresh()
            return leave
        })
    })

    /** @param {'send' | 'resume' | 'abandon' | 'stop'} action */
    async function command(action) {
        const current = view
        if (!hub || !current || pending) return
        pending = true
        problem = ''
        try {
            if (action === 'stop') return await current.stop()
            if (!current.ready || current.busy) return
            if (action === 'abandon' || action === 'resume') {
                if (last?.status !== 'interrupted' || !hub.capabilities.includes('recovery')) return
                if (action === 'abandon') {
                    await hub.abandon(name, last.runId)
                    if (view === current) await current.refresh()
                } else {
                    const result = await hub.resume(name, last.runId)
                    if (result.type === 'error' || result.type === 'not-sent') problem = result.message
                }
                return
            }
            if (interrupted || !draft.trim()) return
            // Only a confirmed refusal can safely return a sent prompt
            // to the composer. No command is replayed on reconnect.
            const sent = draft
            draft = ''
            const result = await current.send(sent.trim())
            if (result.type === 'not-sent') {
                draft = draft ? sent + '\n\n' + draft : sent
                problem = result.message
            } else if (result.type === 'error') {
                problem = result.message + ' Check the history before sending again.'
            }
        } catch (error) {
            problem = errorText(error) + ' Check the history before retrying.'
        } finally {
            pending = false
        }
    }

    /** @type {HTMLDivElement} */
    let messages
    /** @type {HTMLDivElement} */
    let content
    let following = true
    onMount(() => {
        const observer = new ResizeObserver(() => {
            if (following) messages.scrollTop = messages.scrollHeight
        })
        observer.observe(content)
        observer.observe(messages)
        return () => observer.disconnect()
    })
</script>

<div class="chat">
    {#if hub?.capabilities.includes('schedules')}
        <div class="schedules">
            {#key hub}<HubSchedules {hub} {name} />{/key}
        </div>
    {/if}
    <div class="messages" bind:this={messages}
        onscroll={() => following = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 80}>
        <div class="content" bind:this={content}>
            {#each visible as run (run.runId)}
                <RunView session={null} {run} />
            {:else}
                {#if !view?.busy}<p class="empty">No saved turns yet.</p>{/if}
            {/each}
            {#if view?.busy}
                <LiveTurn session={null} prompt={view.prompt} parts={view.live} />
                {#if hub?.capabilities.includes('approvals')}
                    {#key view}<SiteApproval {hub} {name} />{/key}
                {/if}
            {:else if interrupted}
                <section>
                    <h3>Interrupted turn</h3>
                    <p>External actions may have completed. Check the results before resuming. Abandoning keeps existing changes.</p>
                    {#if hub?.capabilities.includes('recovery')}
                        <button class="btn" disabled={pending || !view?.ready} onclick={() => command('resume')}>Resume</button>
                        <button class="btn secondary" disabled={pending || !view?.ready} onclick={() => command('abandon')}>Abandon</button>
                    {/if}
                </section>
            {/if}
        </div>
    </div>
    {#if problem || view?.problem}<p role="alert">{problem || view?.problem}</p>{/if}
    <form onsubmit={e => { e.preventDefault(); void command('send') }}>
        {#if !hub}<small>Offline · Your draft stays here until you send it.</small>{/if}
        <div class="composer">
            <textarea class="input" aria-label="Message" placeholder={hub ? 'Message the Hub' : 'Write a draft'}
                bind:value={draft} rows="2" onkeydown={e => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && hub) {
                        e.preventDefault()
                        void command('send')
                    }
                }}></textarea>
            {#if view?.busy}
                <button type="button" class="btn secondary" disabled={pending} onclick={() => command('stop')}>Stop</button>
            {:else}
                <button class="btn" disabled={!view?.ready || pending || interrupted || !draft.trim()}>Send</button>
            {/if}
        </div>
    </form>
</div>

<style>
    .chat {
        --gutter: max(1rem, calc((100% - 900px) / 2));
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        min-width: 0;
        overflow-wrap: anywhere;
    }
    .schedules { padding: .6rem var(--gutter) 0; max-height: 45%; overflow-y: auto; }
    .messages { overflow-y: auto; overflow-anchor: none; flex: 1; padding: 1rem var(--gutter); }
    .content { display: flex; flex-direction: column; gap: .6rem; line-height: 1.55; }
    .empty, small { color: #aeb5ca; }
    section { padding: .8rem; border-left: 3px solid var(--caution); background: var(--surface); }
    section p { margin: .4rem 0; }
    form, [role='alert'] { padding: 0 var(--gutter) .85rem; }
    [role='alert'] { color: #ffcd8a; }
    .composer { display: flex; align-items: flex-end; gap: .5rem; margin-top: .3rem; }
    .composer button { flex: none; white-space: nowrap; }
    textarea { min-width: 0; resize: none; padding: .65rem; }
    button { min-height: 2.6rem; font: inherit; }
</style>
