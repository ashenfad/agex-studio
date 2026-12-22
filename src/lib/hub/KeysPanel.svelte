<script>
    /** The keys the owner gave on this Hub, what may use each, and taking
     *  them back. New ones are added where they're asked for. */
    import { onMount } from 'svelte'
    import { errorText } from '../errors.js'

    /** @type {{ hub: import('./remote.js').RemoteHub, titleOf: (session: string) => string | null }} */
    let { hub, titleOf } = $props()

    /** @type {Awaited<ReturnType<import('./remote.js').RemoteHub['keys']>> | null} */
    let keys = $state.raw(null)
    let failed = $state('')
    let working = $state(true)
    /** The key whose deletion waits on a second click. */
    let deleting = $state('')

    /** @param {(() => Promise<unknown>) | null} change */
    async function act(change) {
        working = true
        failed = ''
        try {
            await change?.()
            keys = await hub.keys()
            deleting = ''
        } catch (error) {
            failed = errorText(error)
        } finally {
            working = false
        }
    }
    onMount(() => void act(null))

    /** @param {{ session: string, who: string }} grant */
    const user = ({ session, who }) => `${titleOf(session) ?? 'A session in the trash'}: its ${who}`
</script>

<p>Keys for services, kept on the Hub. An agent or app never sees one: the Hub puts it in requests to its allowed addresses only. When a session needs a key, it asks you.</p>
{#if failed}<p role="alert">{failed}</p>{/if}
{#if keys?.length === 0}<p>No keys yet.</p>{/if}
{#each keys ?? [] as key (key.id)}
    <section aria-labelledby="key-{key.id}">
        <div class="line">
            <h3 id="key-{key.id}">{key.label}</h3>
            {#if deleting === key.id}
                <button class="btn" disabled={working} onclick={() => act(() => hub.removeKey(key.id))}>Delete key</button>
                <button class="btn secondary" disabled={working} onclick={() => (deleting = '')}>Cancel</button>
            {:else}
                <button class="btn secondary" disabled={working} aria-label="Delete {key.label}" onclick={() => (deleting = key.id)}>Delete…</button>
            {/if}
        </div>
        <p>{#each key.origins as origin, i (origin)}{i > 0 ? ', ' : ''}<code>{origin}</code>{/each}</p>
        {#if deleting === key.id}<p role="alert">Whatever uses this key stops working until you give it another.</p>{/if}
        {#each key.grants as grant (grant.session + ' ' + grant.who + ' ' + grant.name)}
            <div class="line">
                <span>{user(grant)} · <code>{grant.name}</code></span>
                <button class="btn secondary" disabled={working} aria-label="Take {grant.name} back from {user(grant)}" onclick={() => act(() => hub.revokeKey(grant.session, grant.who, grant.name))}>Take back</button>
            </div>
        {:else}
            <p>Nothing uses it now.</p>
        {/each}
    </section>
{/each}

<style>
    section { display: flex; flex-direction: column; gap: 0.45rem; border-top: 1px solid var(--border); padding-top: 0.8rem; }
    h3 { font: 600 0.95rem var(--font-body); }
    .line { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }
    .line > :first-child { flex: 1; min-width: 9rem; overflow-wrap: anywhere; }
    p, span { color: var(--text-muted); font-size: 0.88rem; line-height: 1.5; overflow-wrap: anywhere; }
    [role='alert'] { color: var(--caution); }
    code { font-family: var(--font-mono); font-size: 0.8rem; }
</style>
