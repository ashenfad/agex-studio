<script>
    import { onMount } from 'svelte'

    /** @type {{ remote: import('./remote.js').RemoteHub }} */
    let { remote } = $props()
    /** @type {import('./contract.js').PlanStatus | null} */
    let plan = $state.raw(null)
    let working = $state(false)
    let note = $state('')
    const labels = {
        disabled: 'Disabled on this Hub',
        'sign-in': 'Sign-in required',
        permission: 'Plan access denied',
        ready: 'Signed in on the Hub',
        limit: 'Usage limit reached',
        unavailable: 'Model list temporarily unavailable',
    }

    async function read(refresh = false) {
        working = true
        note = ''
        try {
            if (refresh) await remote.modelList('chatgpt').catch(() => { note = 'Couldn’t refresh the list.' })
            plan = await remote.chatgptStatus()
            if (refresh && !note && plan.state === 'unavailable') note = 'Keeping the last list.'
            if (refresh && !note && plan.state === 'ready') note = 'Model list refreshed.'
        } catch {
            note = 'Couldn’t check ChatGPT status.'
        } finally {
            working = false
        }
    }
    onMount(() => { void read() })
</script>

<section aria-label="ChatGPT on the Hub">
    <h3>ChatGPT plan</h3>
    <p role="status">{plan ? labels[plan.state] : working ? 'Checking…' : ''} {note}</p>
    {#if plan}
        {#if plan.state === 'disabled' || plan.state === 'sign-in' || plan.state === 'permission'}
            <details open={plan.state !== 'disabled'}>
                <summary>Set up ChatGPT on the Hub computer</summary>
                <ol>
                    <li>Stop the Hub. Set <code>CHATGPT_ENABLED=true</code> in its <code>.env</code>. Keep your current default model.</li>
                    <li>From the Studio checkout, run <code>node headless/cli.mjs chatgpt login</code>. If you use <code>--dir</code>, include the same folder here.</li>
                    <li>Open the private link on that computer and approve plan access. Restart the Hub, reconnect and choose a ChatGPT model.</li>
                </ol>
            </details>
        {:else}
            {#if plan.state === 'limit'}
                <p>Background turns on this plan are paused. Once usage is available, send a message to resume them.</p>
            {/if}
            <p>{plan.lastSuccess ? 'Last successful reply on this Hub at ' + new Date(plan.lastSuccess).toLocaleString() : 'No successful replies since the Hub started.'}</p>
            <div>
                <button class="btn secondary" type="button" disabled={working} onclick={() => read(true)}>{working ? 'Refreshing…' : 'Refresh models'}</button>
                <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage</a>
            </div>
        {/if}
    {/if}
</section>

<style>
    section { display: grid; gap: .45rem; }
    h3, p, ol { margin: 0; }
    h3 { font: 600 .95rem var(--font-body); }
    p { color: var(--text-muted); }
    p, details, div { font-size: var(--size-md); line-height: 1.45; }
    summary { cursor: pointer; }
    ol { padding-left: 1.25rem; }
    li { margin-top: .45rem; overflow-wrap: anywhere; }
    div { display: flex; align-items: center; flex-wrap: wrap; gap: .8rem; }
</style>
