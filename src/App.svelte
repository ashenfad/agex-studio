<script>
    /**
     * Studio's page: this browser's own sessions and, once the person has
     * connected one, their Hub's. Both stay mounted and `places` says
     * which shows. What they share is here: Settings, the dialog that
     * connects a Hub, the tab's icon and a call's sound.
     */
    import { onMount } from 'svelte'
    import CallAudio from './lib/CallAudio.svelte'
    import { setFaviconStatus } from './lib/favicon.js'
    import HubConnectDialog from './lib/hub/HubConnectDialog.svelte'
    import HubSettings from './lib/hub/HubSettings.svelte'
    import HubStudio from './lib/hub/HubStudio.svelte'
    import LocalStudio from './lib/LocalStudio.svelte'
    import { places } from './lib/places.svelte.js'
    import SettingsDialog from './lib/SettingsDialog.svelte'
    import { pressing } from './lib/status.js'

    import { FOLD_KEY, MODEL_KEY, STORAGE_KEY, reloadSettings } from './lib/settings.js'

    places.open(location)
    if (location.pathname === '/hub/') history.replaceState(null, '', '/')

    // the tab's icon carries the sessions' status, for a person in another tab
    $effect(() => { void setFaviconStatus(pressing([places.status.local, places.status.hub])) })

    onMount(() => {
        const other = (/** @type {StorageEvent} */ event) => {
            if (event.key === null || event.key === STORAGE_KEY || event.key.startsWith(MODEL_KEY) || event.key.startsWith(FOLD_KEY)) reloadSettings()
            places.reread()
        }
        window.addEventListener('storage', other)
        return () => window.removeEventListener('storage', other)
    })
</script>

{#if places.local}<LocalStudio shown={places.current === 'local'} />{/if}
{#if places.hubStarted}
    {#key places.round}<HubStudio shown={places.current === 'hub'} />{/key}
{/if}

<CallAudio />

{#if places.settings !== null}
    {#if places.current === 'hub' && places.hub}
        <HubSettings {...places.hub} onClose={() => (places.settings = null)} />
    {:else}
        <SettingsDialog tab={places.settings} onClose={() => (places.settings = null)} />
    {/if}
{/if}
{#if places.connecting && places.hub}<HubConnectDialog {...places.hub} />{/if}
