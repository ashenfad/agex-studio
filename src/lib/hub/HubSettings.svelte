<script module>
    /** @typedef {'model' | 'notify' | 'hub'} HubTab */
</script>

<script>
    /** Settings while connected to a Hub: the session's model, which the
     *  Hub runs, this browser's notifications, and the Hub itself. */
    import Dialog from '../Dialog.svelte'
    import DialogTabs from '../DialogTabs.svelte'
    import NotifySettings from '../NotifySettings.svelte'
    import { notificationPermission } from '../notify.js'
    import { getSettings, updateSettings } from '../settings.js'
    import HubPanel from './HubPanel.svelte'
    import ModelPanel from './ModelPanel.svelte'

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
    const tabs = [['model', 'Model'], ['notify', 'Notifications'], ['hub', 'Hub']]
    let notify = $state(getSettings().notifyOnFinish && notificationPermission() === 'granted')
    const session = $derived(hub.current)
</script>

<Dialog label="Settings" {onClose}>
    {#snippet head()}<DialogTabs label="Settings" {id} {tabs} {tab} onTab={(next) => (tab = next)} />{/snippet}
    <div class="panel" role="tabpanel" id="{id}-panel" aria-labelledby="{id}-{tab}">
        {#if tab === 'hub'}
            <HubPanel {link} {hub} {install} onForgotten={onClose} />
        {:else if tab === 'notify'}
            <NotifySettings bind:on={notify} onChange={(notifyOnFinish) => updateSettings({ notifyOnFinish })} />
        {:else if !session}
            <p>Each session has its own model. Open one to choose it.</p>
        {:else if !session.remote}
            <p>{session.offline ? 'The model runs on the Hub. Reconnect to change it.' : 'Connecting to the Hub…'}</p>
        {:else if !session.remote.capabilities.includes('models')}
            <p>This Hub doesn’t let a device change the model.</p>
        {:else}
            {#key session.remote}
                <ModelPanel hub={session.remote} name={session.name} onSaved={() => void session.checkModel()} />
            {/key}
        {/if}
    </div>
</Dialog>

<style>
    .panel { display: flex; flex-direction: column; gap: 0.9rem; }
    p { color: var(--text-muted); font-size: 0.9rem; line-height: 1.5; }
</style>
