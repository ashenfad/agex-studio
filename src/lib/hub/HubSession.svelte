<script>
    import { untrack } from 'svelte'
    import { errorText } from '../errors.js'
    import HubChat from './HubChat.svelte'
    import HubFiles from './HubFiles.svelte'

    /** @type {{
     *   name: string, head: string, syncedAt: number, available: boolean,
     *   sync: import('./replica-sync.svelte.js').ReplicaSync,
     *   library: Awaited<ReturnType<typeof import('./session-replicas.js').openReplicas>>
     * }} */
    let { name, head, syncedAt, available, sync, library } = $props()
    // The parent keys this view by Hub and session. A draft lives in
    // this tab across refreshes, independent of the connection.
    const key = untrack(() => JSON.stringify(['hub-draft', sync.roster?.id, name]))
    function initial() {
        try { return sessionStorage.getItem(key) || '' } catch { return '' }
    }
    let draft = $state(initial())
    $effect(() => {
        try {
            if (draft) sessionStorage.setItem(key, draft)
            else sessionStorage.removeItem(key)
        } catch { /* Remain usable if the browser has disabled session storage. */ }
    })

    let files = $state(false)
    let openError = $state('')
    let readError = $state('')
    /** @type {import('./remote.js').RemoteHub | null} */
    let opened = $state.raw(null)
    /** @type {readonly import('./contract.js').StoredRun[]} */
    let runs = $state.raw([])
    let read = 0
    async function load() {
        const ticket = ++read
        try {
            const saved = await library.runs(name)
            if (ticket === read) {
                runs = saved
                readError = ''
            }
        } catch (error) {
            if (ticket === read) readError = errorText(error)
        }
    }
    $effect(() => {
        void head
        void load()
        return () => { read++ }
    })
    $effect(() => {
        const remote = sync.remote
        opened = null
        openError = ''
        if (!available || !remote) return
        let active = true
        remote.openSession(name).then(() => {
            if (active) opened = remote
        }).catch(error => {
            if (active) openError = errorText(error)
        })
        return () => { active = false }
    })
    async function refresh() {
        await sync.refresh()
        await load()
    }
</script>

<div class="bar">
    <button class:active={!files} aria-pressed={!files} onclick={() => files = false}>Chat</button>
    <button class:active={files} aria-pressed={files} onclick={() => files = true}>Files</button>
    <small>{available ? 'Last synced' : 'Saved copy'} · {new Date(syncedAt).toLocaleString()}</small>
</div>
{#if openError || readError}<p role="alert">{openError || readError}</p>{/if}
<div class="pane" hidden={files}>
    <HubChat {name} hub={opened === sync.remote ? opened : null} {runs} bind:draft {refresh} />
</div>
{#if files}
    <div class="pane"><HubFiles {name} {head} replica={library} /></div>
{/if}

<style>
    .bar { display:flex; align-items:center; gap:.4rem; border-bottom:1px solid var(--border); padding:.4rem .8rem; }
    button { font:inherit; font-size:.9rem; color:#acb4ce; background:none; border:none; padding:.45rem .7rem; cursor:pointer; border-radius:5px; }
    button.active { background:var(--input-bg); color:white; }
    small { margin-left:auto; font-size:.76rem; color:#aeb5ca; text-align:right; }
    .pane { flex:1; min-height:0; min-width:0; }
    p { padding:.5rem 1rem; color:#ffcd8a; }
</style>
