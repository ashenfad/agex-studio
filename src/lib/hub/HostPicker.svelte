<script>
    import { paired } from './pairing/label.svelte.js'
    import { rememberedHub } from './replica-sync.svelte.js'
    /** @type {{ connected?: boolean, name?: string }} */
    let { connected = false, name = '' } = $props()
</script>

{#if connected || paired.name || rememberedHub()}
<select class="input" aria-label="Studio host" value={connected ? '/hub/' : '/'}
    onchange={event => {
        const target = event.currentTarget.value
        event.currentTarget.value = connected ? '/hub/' : '/'
        location.assign(target)
    }}>
    <option value="/">This device</option>
    <option value="/hub/">{name || paired.name || 'Studio Hub'}</option>
</select>
{/if}

<style>
    select { min-width: 0; font-size: .9rem; cursor: pointer; }
</style>
