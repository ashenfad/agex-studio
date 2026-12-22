<script>
    /** Whether this browser tells the person of a turn that ended, for
     *  local Studio's settings and a Hub's. */
    import { notificationPermission, requestNotificationPermission } from './notify.js'

    /** @type {{ on: boolean, requesting?: boolean, onChange?: (on: boolean) => void }} */
    let { on = $bindable(), requesting = $bindable(false), onChange } = $props()
    let permission = $state(notificationPermission())

    /** Notifications turned on ask the browser first, from this click:
     *  refused, they stay off. */
    async function changed() {
        if (on && permission !== 'granted') {
            requesting = true
            try {
                permission = await requestNotificationPermission()
                on = permission === 'granted'
            } finally {
                requesting = false
            }
        }
        onChange?.(on)
    }
</script>

<label>
    <input type="checkbox" bind:checked={on} onchange={changed} disabled={requesting || permission === 'unsupported' || permission === 'denied'} />
    Notify me when a turn ends while I’m away
</label>
{#if permission === 'denied'}
    <p class="warn" role="status">Allow notifications for this site in your browser settings, then reopen Settings.</p>
{:else if permission === 'unsupported'}
    <p>This browser doesn’t support notifications.</p>
{:else}
    <p>Notifications arrive while Studio is open.
        {permission === 'granted' ? 'Your apps can show their own, even with this off.' : 'Turning this on asks your browser to allow them, which lets your apps show their own too.'}</p>
{/if}

<style>
    label {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        font-size: 0.85rem;
        cursor: pointer;
    }
    p {
        color: var(--text-muted);
        font-size: 0.8rem;
        line-height: 1.5;
    }
    .warn {
        color: var(--error);
    }
</style>
