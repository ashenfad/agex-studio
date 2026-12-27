<script>
    /**
     * Above the sessions, where they run: this browser or the person's
     * Hub, and the way to connect one. It says how the place that isn't
     * showing is doing.
     */
    import Flyout from './Flyout.svelte'
    import { places } from './places.svelte.js'
    import StatusDot from './StatusDot.svelte'

    let open = $state(false)
    const rows = $derived([
        { place: /** @type {const} */ ('local'), name: 'This browser', note: 'Runs while this page is open' },
        ...(places.hasHub ? [{ place: /** @type {const} */ ('hub'), name: places.hubName, note: places.hubState }] : []),
    ])
    const here = $derived(rows.find(({ place }) => place === places.current) ?? rows[0])
    const other = $derived(rows.find((row) => row !== here))

    /** @param {import('./places.svelte.js').Place} place */
    function pick(place) {
        open = false
        if (place !== places.current) places.show(place)
    }

    function connect() {
        open = false
        places.connecting = true
    }
</script>

{#snippet icon(/** @type {import('./places.svelte.js').Place} */ place)}
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        {#if place === 'local'}<rect x="4" y="5" width="16" height="11" rx="1.5"></rect><line x1="2" y1="19" x2="22" y2="19"></line>
        {:else}<rect x="3" y="4" width="18" height="7" rx="1.5"></rect><rect x="3" y="13" width="18" height="7" rx="1.5"></rect><line x1="7" y1="7.5" x2="7.01" y2="7.5"></line><line x1="7" y1="16.5" x2="7.01" y2="16.5"></line>{/if}
    </svg>
{/snippet}

<Flyout label="Where sessions run" below bind:open>
    {#snippet button(props)}
        <button class="now" {...props} title="Where these sessions run">
            {@render icon(here.place)}
            <span class="name">{here.name}</span>
            {#if here.place === 'hub' && places.hubState !== 'Connected'}<span class="note">{places.hubState}</span>{/if}
            {#if other}<StatusDot status={places.status[other.place]} of={other.name} />{/if}
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg>
        </button>
    {/snippet}
    <ul>
        {#each rows as { place, name, note } (place)}
            <li>
                <button class="place" class:on={place === places.current} aria-current={place === places.current ? 'true' : undefined} onclick={() => pick(place)}>
                    {@render icon(place)}
                    <span class="name">{name}<span class="note">{note}</span></span>
                    <StatusDot status={places.status[place]} />
                </button>
            </li>
        {/each}
        {#if !places.hasHub}
            <li><button class="place" onclick={connect}><span class="plus" aria-hidden="true">+</span><span class="name">Connect a Hub<span class="note">Agents keep working when this page is closed</span></span></button></li>
        {/if}
    </ul>
</Flyout>

<style>
    button {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        width: 100%;
        background: none;
        border: 1px solid transparent;
        border-radius: var(--round-sm);
        color: var(--text);
        padding: 0.4rem 0.5rem;
        font: inherit;
        font-size: var(--size-md);
        text-align: left;
        cursor: pointer;
    }
    .now {
        border-color: var(--border);
    }
    button:hover,
    .on {
        background: var(--surface-hover);
    }
    svg,
    .plus {
        flex: none;
        color: var(--text-muted);
    }
    .plus {
        width: 16px;
        text-align: center;
    }
    .name {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        overflow-wrap: anywhere;
    }
    .now .name {
        white-space: nowrap;
    }
    .note {
        color: var(--text-muted);
        font-size: var(--size-xs);
    }
    .place .note {
        display: block;
    }
    ul {
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 0.15rem;
    }
</style>
