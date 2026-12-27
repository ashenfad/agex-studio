<script>
    /** Settings while the Hub's sessions are shown: this browser's
     *  theme and notifications, and the Hub. Both apply as they're changed. This
     *  browser's own sessions have `SettingsDialog`. */
    import Dialog from '../Dialog.svelte'
    import HelpLink from '../HelpLink.svelte'
    import NotifySettings from '../NotifySettings.svelte'
    import ThemeSetting from '../ThemeSetting.svelte'
    import { notificationPermission } from '../notify.js'
    import { getSettings, updateSettings } from '../settings.js'
    import HubPanel from './HubPanel.svelte'

    /** @type {import('../places.svelte.js').Connection & { onClose: () => void }} */
    let { link, hub, onClose } = $props()
    let notify = $state(getSettings().notifyOnFinish && notificationPermission() === 'granted')
</script>

<Dialog label="Settings" {onClose}>
    <div class="panel">
        <section>
            <ThemeSetting />
            <NotifySettings bind:on={notify} onChange={(notifyOnFinish) => updateSettings({ notifyOnFinish })} />
        </section>
        <HubPanel {link} {hub} />
        <HelpLink />
    </div>
</Dialog>

<style>
    .panel { display: flex; flex-direction: column; gap: 0.9rem; }
    section { display: flex; flex-direction: column; gap: 0.7rem; border-bottom: 1px solid var(--border); padding-bottom: 0.9rem; }
</style>
