<script>
    /** Connects this browser to a Hub, over whatever is on the page, and
     *  goes to its sessions once it's there. */
    import { untrack } from 'svelte'
    import Dialog from '../Dialog.svelte'
    import { places } from '../places.svelte.js'
    import HubConnect from './HubConnect.svelte'

    /** @type {import('../places.svelte.js').Connection} */
    let { hub, link } = $props()

    $effect(() => {
        if (!hub.sync.roster) return
        untrack(() => {
            places.show('hub')
            places.connecting = false
        })
    })

    function close() {
        // A device already paired connects by itself. Anything else
        // half made isn't wanted any more.
        if (!link.profile) link.stop()
        places.connecting = false
    }
</script>

<Dialog label="Connect a Hub" onClose={close}>
    <div class="panel">
        <p>A Hub is a computer of yours that runs agents and their schedules, so they keep working when this page is closed. This browser’s own sessions stay as they are.</p>
        {#if link.problem}<p role="alert">{link.problem}</p>{/if}
        {#if link.status}<p role="status">{link.status}</p>{/if}
        <HubConnect {link} />
    </div>
</Dialog>

<style>
    .panel { display: flex; flex-direction: column; gap: 0.8rem; }
    p { color: var(--text-muted); font-size: var(--size-md); line-height: 1.5; overflow-wrap: anywhere; }
    p[role='alert'] { color: var(--caution); }
</style>
