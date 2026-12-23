<script>
    import { untrack } from "svelte";
    import AskCard from "../AskCard.svelte";
    import ConfirmRequest from "../ConfirmRequest.svelte";
    import { errorText } from "../errors.js";

    // A fresh component per live view. The Hub owns the question and
    // checks its ID again when another Spoke might already have answered.
    /** @type {{ hub: import("./remote.js").RemoteHub, name: string, busy: boolean, browser: import("./hub-browser.svelte.js").HubBrowser }} */
    let { hub, name, busy, browser } = $props();
    /** @type {{id: string, kind: string, hostOnly: boolean, domains?: string[], why?: string, missed?: true, step?: string, title?: string, url?: string, what?: string, tab?: number} | null} */
    let question = $state.raw(null);
    let pending = $state(false);
    let problem = $state("");
    let decision = 0;
    /** Looks again after an answer, for the next question. */
    let answers = $state(0);

    $effect(() => {
        // Between turns only another device's answer changes it.
        const every = busy ? 750 : 10_000;
        void answers;
        let stopped = false;
        let timer;
        async function poll() {
            if (stopped) return;
            if (!pending) {
                const version = decision;
                try {
                    const [next] = await hub.approvals(name);
                    if (!stopped && decision === version) {
                        question = next ?? null;
                        problem = "";
                    }
                } catch (error) {
                    if (!stopped && decision === version) {
                        question = null;
                        problem = errorText(error);
                    }
                }
            }
            if (!stopped) timer = setTimeout(poll, every);
        }
        untrack(() => void poll());
        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    });

    // The browser's own view has its buttons too, where the person's hands are.
    $effect(() => {
        if (question?.kind !== "handoff" || !question.what || question.tab === undefined) return;
        const { id, what, tab } = question;
        browser.handoff = { id, session: name, what, tab, answer: (done) => answer(id, done) };
        return () => { if (browser.handoff?.id === id) browser.handoff = null; };
    });

    /** @param {string} id @param {boolean} allowed */
    async function answer(id, allowed) {
        if (pending || !id || id !== question?.id) return;
        decision++;
        pending = true;
        try {
            await hub.answer(name, id, allowed);
            question = null;
        } catch (error) {
            question = null;
            problem = errorText(error);
        } finally {
            pending = false;
            answers++;
        }
    }
</script>

{#if problem}<p class="note" role="alert">{problem}</p>{/if}
{#if question}
    {#if question.kind === "sites" && question.hostOnly === false && question.domains?.length}
        {@const { id, domains, why, missed } = question}
        {#key id}
            <AskCard why={why ?? ""}>
                {#snippet title()}Your agent {missed ? "asked" : "asks"} to open {domains.length === 1 ? "a site" : `${domains.length} sites`} {missed ? "while you were away" : "in the Hub’s browser"}{/snippet}
                <ul>{#each domains as domain (domain)}<li><code>{domain}</code></li>{/each}</ul>
                {#snippet note()}Includes subdomains, until the Hub restarts. <strong>Where you’re signed in, your agent can act as you.</strong>{/snippet}
                {#snippet actions()}
                    <button class="btn" disabled={pending} onclick={() => answer(id, true)}>Allow {domains.length === 1 ? "it" : "them"}</button>
                    <button class="btn secondary" disabled={pending} onclick={() => answer(id, false)}>Not now</button>
                {/snippet}
            </AskCard>
        {/key}
    {:else if question.kind === "confirm" && question.hostOnly === false && question.step && question.url}
        {@const { id, step, title = "", url, tab } = question}
        {#key id}
            <ConfirmRequest question={{ step, title, url }} hub disabled={pending} onanswer={(yes) => answer(id, yes)} onlook={tab !== undefined && browser.available ? () => browser.show(name, tab) : undefined} />
        {/key}
    {:else if question.kind === "handoff" && question.hostOnly === false && question.what && question.tab !== undefined && browser.available}
        {@const { id, what, tab, title: page, url } = question}
        {#key id}
            <AskCard why={what}>
                {#snippet title()}Your agent needs your hands in a tab{/snippet}
                <p class="page">On <strong>{page || "a tab"}</strong> · <code>{url}</code></p>
                {#snippet note()}The agent waits until you’re done. Sign-ins are kept for your agents.{/snippet}
                {#snippet actions()}
                    <button class="btn" disabled={pending} onclick={() => browser.show(name, tab, true)}>Open the tab</button>
                    <button class="btn secondary" disabled={pending} onclick={() => answer(id, true)}>Done</button>
                    <button class="btn secondary" disabled={pending} onclick={() => answer(id, false)}>Skip</button>
                {/snippet}
            </AskCard>
        {/key}
    {:else}
        <p class="note">A question needs attention at the Hub.</p>
    {/if}
{/if}

<style>
    ul {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-wrap: wrap;
        gap: 0.2rem 0.9rem;
    }
    .page {
        margin: 0;
        overflow-wrap: anywhere;
    }
    .note {
        margin: 0.5rem 0;
        color: var(--caution, #d9a441);
        font-size: 0.85rem;
    }
</style>
