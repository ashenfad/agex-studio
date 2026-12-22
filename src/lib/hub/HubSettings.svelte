<script module>
    /** @typedef {'keys' | 'notify' | 'hub'} HubTab */
</script>

<script>
    /** Settings while connected to a Hub: the keys kept there, this browser's
     *  notifications, and the Hub itself. */
    import Dialog from '../Dialog.svelte'
    import DialogTabs from '../DialogTabs.svelte'
    import NotifySettings from '../NotifySettings.svelte'
    import { notificationPermission } from '../notify.js'
    import { getSettings, updateSettings } from '../settings.js'
    import { titleOf } from './title.js'
    import HubPanel from './HubPanel.svelte'
    import KeysPanel from './KeysPanel.svelte'

    /** @type {{
     *   link: import('./link.svelte.js').HubLink,
     *   hub: import('./hub-sessions.svelte.js').HubSessions,
     *   tab: HubTab,
     *   install: string,
     *   onClose: () => void,
     * }} */
    let { link, hub, tab = $bindable(), install, onClose } = $props()
    const id = $props.id()
    /** @type {readonly (readonly [HubTab, string])[]} */
    const tabs = [['notify', 'Notifications'], ['keys', 'Keys'], ['hub', 'Hub']]
    let notify = $state(getSettings().notifyOnFinish && notificationPermission() === 'granted')
    const { remote } = $derived(hub.sync)
</script>

<Dialog label="Settings" {onClose}>
    {#snippet head()}<DialogTabs label="Settings" {id} {tabs} {tab} onTab={(next) => (tab = next)} />{/snippet}
    <div class="panel" role="tabpanel" id="{id}-panel" aria-labelledby="{id}-{tab}">
        {#if tab === 'hub'}
            <HubPanel {link} {hub} {install} onForgotten={onClose} />
        {:else if tab === 'notify'}
            <NotifySettings bind:on={notify} onChange={(notifyOnFinish) => updateSettings({ notifyOnFinish })} />
        {:else if !remote}
            <p>Keys are kept on the Hub. Reconnect to see them.</p>
        {:else if !remote.capabilities.includes('config')}
            <p>This Hub is an earlier version. Restart it on the latest one to use keys.</p>
        {:else}
            {#key remote}<KeysPanel hub={remote} titleOf={(name) => { const row = hub.sessions.find((s) => s.name === name); return row ? titleOf(row) : null }} />{/key}
        {/if}
    </div>
</Dialog>

<style>
    .panel { display: flex; flex-direction: column; gap: 0.9rem; }
    p { color: var(--text-muted); font-size: 0.9rem; line-height: 1.5; }
</style>
