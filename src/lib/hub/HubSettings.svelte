<script>
    /** Settings while connected to a Hub: this browser's notifications, and
     *  the Hub itself. */
    import Dialog from '../Dialog.svelte'
    import NotifySettings from '../NotifySettings.svelte'
    import { notificationPermission } from '../notify.js'
    import { getSettings, updateSettings } from '../settings.js'
    import HubPanel from './HubPanel.svelte'

    /** @type {{
     *   link: import('./link.svelte.js').HubLink,
     *   hub: import('./hub-sessions.svelte.js').HubSessions,
     *   install: string,
     *   onClose: () => void,
     * }} */
    let { link, hub, install, onClose } = $props()
    let notify = $state(getSettings().notifyOnFinish && notificationPermission() === 'granted')
</script>

<Dialog label="Settings" {onClose}>
    <div class="panel">
        <section>
            <NotifySettings bind:on={notify} onChange={(notifyOnFinish) => updateSettings({ notifyOnFinish })} />
        </section>
        <HubPanel {link} {hub} {install} onForgotten={onClose} />
    </div>
</Dialog>

<style>
    .panel { display: flex; flex-direction: column; gap: 0.9rem; }
    section { display: flex; flex-direction: column; gap: 0.4rem; border-bottom: 1px solid var(--border); padding-bottom: 0.9rem; }
</style>
