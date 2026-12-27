<script>
    /** What voice calls on this device run on: the keys and the local
     *  helper. The service and voice are chosen at the call button. */
    import HelperPairing from './HelperPairing.svelte'
    import { helperKey } from './helper-client.js'
    import { untrack } from 'svelte'

    /** @type {{ settings: import('./settings.js').Settings }} */
    let { settings: s = $bindable() } = $props()
    // Asking for the helper may have the browser ask the person first.
    let pairing = $state(untrack(() => helperKey(s.helperUrl) !== null))
</script>

<div class="call-settings">
    <p class="hint">With a service set up here, a call button shows next to Send. Choose its voice there. <a href="/docs/#calls" target="_blank" rel="noreferrer">Setup and billing</a></p>
    <h3>OpenAI GPT-Live</h3>
    <label class="row">
        <span>OpenAI API key</span>
        <input class="input" type="password" bind:value={s.openaiKey} placeholder="sk-…" autocomplete="off" spellcheck="false" />
    </label>
    <h3>Phonic and Nuance Live</h3>
    {#if pairing}
        <HelperPairing url={s.helperUrl} />
    {:else}
        <p class="hint">These need the local helper, which holds their keys.</p>
        <div><button class="btn secondary" onclick={() => (pairing = true)}>Pair the helper</button></div>
    {/if}
    <details>
        <summary>Advanced</summary>
        <div class="advanced">
            <label class="row">
                <span>Helper URL</span>
                <input class="input" bind:value={s.helperUrl} placeholder="http://127.0.0.1:8791" spellcheck="false" autocomplete="off" />
            </label>
            <label class="check">
                <input type="checkbox" bind:checked={s.callVoiceApprovals} />
                Approve site access by voice
            </label>
        </div>
    </details>
</div>

<style>
    .call-settings,
    .advanced {
        display: flex;
        flex-direction: column;
        gap: 0.7rem;
    }
    h3 {
        font-size: var(--size-md);
        margin-top: 0.4rem;
    }
    .row {
        display: grid;
        grid-template-columns: 6.5rem minmax(0, 1fr);
        align-items: center;
        gap: 0.6rem;
        color: var(--text-muted);
    }
    .check {
        display: flex;
        align-items: center;
        gap: 0.55rem;
    }
    .row,
    .check,
    summary {
        font-size: var(--size-md);
    }
    .check,
    summary {
        cursor: pointer;
    }
    .hint {
        color: var(--text-muted);
        font-size: var(--size-sm);
    }
    a {
        color: var(--accent);
    }
    details {
        border-top: 1px solid var(--border);
    }
    summary {
        padding-top: 0.55rem;
    }
    .advanced {
        padding-top: 0.65rem;
    }
    @media (max-width: 30rem) {
        .row {
            grid-template-columns: 1fr;
            gap: 0.25rem;
        }
    }
</style>
