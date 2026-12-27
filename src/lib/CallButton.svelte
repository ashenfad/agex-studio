<script>
    /**
     * The composer's call button: the phone starts a call as the last one
     * was, and the arrow beside it opens the choice of service and voice.
     * Shown when there is a service to call with, and no call running.
     */
    import { chosen, setupOf } from './call-services.js'
    import { voiceName } from './calls.js'
    import Flyout from './Flyout.svelte'
    import { LIVE_VOICE, LIVE_VOICES } from './live-channel.js'
    import { personaCall } from './persona-call.svelte.js'
    import PhoneIcon from './PhoneIcon.svelte'
    import { PHONIC_VOICES } from './phonic-service.js'
    import { settingsStore, updateSettings } from './settings.js'

    /** @type {{ view: import('./call-view.svelte.js').CallView, source: import('./call-services.js').CallSource }} */
    let { view, source } = $props()
    const shown = $derived(view.page.shown())
    const service = $derived(chosen(source.services, $settingsStore))
    const id = $props.id()
    let open = $state(false)

    /** Phonic's voices, asked for as they're looked at: null when its list
     *  can't be had. @type {{ id: string, name: string, description: string }[] | null | undefined} */
    let listed = $state.raw()
    $effect(() => {
        if (!open || service?.id !== 'phonic') return
        let here = true
        source.phonicVoices().then(
            (voices) => { if (here) listed = voices.length > 0 ? voices : null },
            (e) => {
                console.warn('Phonic’s voices couldn’t be listed:', e)
                if (here) listed = null
            },
        )
        return () => { here = false }
    })
    const voices = $derived(listed ?? PHONIC_VOICES.map((id) => ({ id, name: voiceName(id), description: '' })))
    const voice = $derived(voices.find(({ id }) => id === $settingsStore.phonicVoice))
</script>

{#if service && !personaCall.active}
    <div class="call" role="group" aria-label="Call">
        <button
            class="start"
            onclick={() => view.start(shown)}
            disabled={shown === null || source.why !== ''}
            aria-label="Start a call about this session"
            title={source.why || `Talk instead of typing: a call on ${service.label}`}
        >
            <PhoneIcon />
        </button>
        <Flyout label="Call options" bind:open>
            {#snippet button(props)}
                <button class="more" {...props} disabled={source.why !== ''} aria-label="Call options" title={source.why || 'Choose the service and voice'}>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>
                </button>
            {/snippet}
            {#if source.services.length > 1}
                <fieldset>
                    <legend>Call with</legend>
                    {#each source.services as option (option.id)}
                        <label class="choice"><input type="radio" name={id} checked={option === service} onchange={() => updateSettings({ callService: option.id })} />{option.label}</label>
                    {/each}
                </fieldset>
            {:else}
                <p class="one">{service.label}</p>
            {/if}
            {#if service.id === 'nuance'}
                {#if service.setups.length > 1}
                    <label class="voice">
                        <span>Persona</span>
                        <select class="input" value={setupOf(service, $settingsStore)} onchange={(e) => updateSettings({ callSetup: e.currentTarget.value })}>
                            {#each service.setups as setup (setup.name)}<option value={setup.name} title={setup.description}>{setup.name}</option>{/each}
                        </select>
                    </label>
                {/if}
            {:else if service.id === 'gpt-live'}
                <label class="voice">
                    <span>Voice</span>
                    <select class="input" value={$settingsStore.liveVoice || LIVE_VOICE} onchange={(e) => updateSettings({ liveVoice: e.currentTarget.value })}>
                        {#each LIVE_VOICES as { language, voices } (language)}
                            <optgroup label={language}>
                                {#each voices as { id, accent } (id)}<option value={id}>{voiceName(id)}{accent ? ` (${accent})` : ''}</option>{/each}
                            </optgroup>
                        {/each}
                    </select>
                </label>
            {:else}
                <label class="voice">
                    <span>Voice</span>
                    <select class="input" value={$settingsStore.phonicVoice} onchange={(e) => updateSettings({ phonicVoice: e.currentTarget.value })}>
                        {#if !voice}<option value={$settingsStore.phonicVoice}>{voiceName($settingsStore.phonicVoice)}{listed ? ' (unavailable)' : ''}</option>{/if}
                        {#each voices as { id, name } (id)}<option value={id}>{name}</option>{/each}
                    </select>
                </label>
                {#if voice?.description}<p>{voice.description}</p>{/if}
                {#if listed === null}<p>Phonic’s list couldn’t be loaded, so these are its standard voices.</p>{/if}
            {/if}
        </Flyout>
    </div>
{/if}

<style>
    .call {
        display: flex;
        align-items: stretch;
        flex-shrink: 0;
        height: 2rem;
        border: 1px solid var(--border);
        border-radius: var(--round-lg);
    }
    .start,
    .more {
        display: flex;
        align-items: center;
        background: none;
        border: none;
        color: var(--text-muted);
        cursor: pointer;
    }
    .start {
        padding: 0 0.3rem 0 0.65rem;
        border-radius: var(--round-lg) 0 0 var(--round-lg);
    }
    .more {
        padding: 0 0.55rem 0 0.25rem;
        border-radius: 0 var(--round-lg) var(--round-lg) 0;
    }
    .start:hover:enabled,
    .more:hover:enabled {
        color: var(--text);
        background: var(--surface-hover);
    }
    button:disabled {
        opacity: 0.45;
        cursor: default;
    }
    fieldset {
        display: flex;
        flex-direction: column;
        border: none;
        margin: 0;
        padding: 0;
    }
    legend,
    .voice span,
    p {
        color: var(--text-muted);
        font-size: var(--size-xs);
    }
    .one {
        color: var(--text);
        font-size: inherit;
    }
    .choice {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        padding: 0.35rem 0.1rem;
        cursor: pointer;
    }
    .choice input {
        accent-color: var(--accent);
    }
    .voice {
        display: flex;
        flex-direction: column;
        gap: 0.25rem;
    }
</style>
