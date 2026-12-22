<script module>
    /** @typedef {'model' | 'keys' | 'calls' | 'notify' | 'hub'} HubTab */
</script>

<script>
    /** Settings while connected to a Hub: the session's model, which the
     *  Hub runs, the keys kept there, this browser's calls and
     *  notifications, and the Hub itself. */
    import CallSettings from '../CallSettings.svelte'
    import Dialog from '../Dialog.svelte'
    import DialogTabs from '../DialogTabs.svelte'
    import NotifySettings from '../NotifySettings.svelte'
    import { notificationPermission } from '../notify.js'
    import { getSettings, updateSettings } from '../settings.js'
    import { titleOf } from './title.js'
    import HubPanel from './HubPanel.svelte'
    import KeysPanel from './KeysPanel.svelte'
    import ModelPanel from './ModelPanel.svelte'

    /** @type {{
     *   link: import('./link.svelte.js').HubLink,
     *   hub: import('./hub-sessions.svelte.js').HubSessions,
     *   calls: import('./hub-calls.svelte.js').HubCalls,
     *   tab: HubTab,
     *   install: string,
     *   onClose: () => void,
     * }} */
    let { link, hub, calls, tab = $bindable(), install, onClose } = $props()
    const id = $props.id()
    /** @type {readonly (readonly [HubTab, string])[]} */
    const tabs = [['model', 'Model'], ['keys', 'Keys'], ['calls', 'Calls'], ['notify', 'Notifications'], ['hub', 'Hub']]
    let notify = $state(getSettings().notifyOnFinish && notificationPermission() === 'granted')
    let settings = $state({ ...getSettings() })
    // kept as they change, as the notifications are
    $effect(() => {
        const { personaCalls, callService, phonicVoice, liveVoice, liveOverride, callSetup, callHoldMinutes } = settings
        updateSettings({ personaCalls, callService, phonicVoice, liveVoice, liveOverride, callSetup, ...(callHoldMinutes >= 1 && { callHoldMinutes }) })
    })
    const session = $derived(hub.current)
    const { remote } = $derived(hub.sync)
</script>

<Dialog label="Settings" {onClose}>
    {#snippet head()}<DialogTabs label="Settings" {id} {tabs} {tab} onTab={(next) => (tab = next)} />{/snippet}
    <div class="panel" role="tabpanel" id="{id}-panel" aria-labelledby="{id}-{tab}">
        {#if tab === 'hub'}
            <HubPanel {link} {hub} {install} onForgotten={onClose} />
        {:else if tab === 'notify'}
            <NotifySettings bind:on={notify} onChange={(notifyOnFinish) => updateSettings({ notifyOnFinish })} />
        {:else if tab === 'calls'}
            <CallSettings bind:settings hub={calls} />
        {:else if tab === 'keys'}
            {#if !remote}
                <p>Keys are kept on the Hub. Reconnect to see them.</p>
            {:else if !remote.capabilities.includes('config')}
                <p>This Hub is an earlier version. Restart it on the latest one to use keys.</p>
            {:else}
                {#key remote}<KeysPanel hub={remote} titleOf={(name) => { const row = hub.sessions.find((s) => s.name === name); return row ? titleOf(row) : null }} />{/key}
            {/if}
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
