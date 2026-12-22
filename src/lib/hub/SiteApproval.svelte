<script>
    import { onMount } from "svelte";
    import AskCard from "../AskCard.svelte";
    import ConfirmRequest from "../ConfirmRequest.svelte";
    import { errorText } from "../errors.js";

    // A fresh component per live view. The Hub owns the question and
    // checks its ID again when another Spoke might already have answered.
    /** @type {{ hub: import("./remote.js").RemoteHub, name: string }} */
    let { hub, name } = $props();
    /** @type {{id: string, kind: string, hostOnly: boolean, domains?: string[], why?: string, step?: string, title?: string, url?: string} | null} */
    let question = $state.raw(null);
    let pending = $state(false);
    let problem = $state("");
    let decision = 0;

    onMount(() => {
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
            if (!stopped) timer = setTimeout(poll, 750);
        }
        void poll();
        return () => {
            stopped = true;
            clearTimeout(timer);
        };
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
        }
    }
</script>

{#if problem}<p class="note" role="alert">{problem}</p>{/if}
{#if question}
    {#if question.kind === "sites" && question.hostOnly === false && question.domains?.length}
        {@const { id, domains, why } = question}
        {#key id}
            <AskCard why={why ?? ""}>
                {#snippet title()}Your agent asks to open {domains.length === 1 ? "a site" : `${domains.length} sites`} in the Hub’s browser{/snippet}
                <ul>{#each domains as domain (domain)}<li><code>{domain}</code></li>{/each}</ul>
                {#snippet note()}For this session until the Hub restarts: pages on {domains.length === 1 ? "this domain and its" : "these domains and their"} subdomains. <strong>If you’ve signed in there in the Hub’s browser, your agent can see and do what you can.</strong>{/snippet}
                {#snippet actions()}
                    <button class="btn" disabled={pending} onclick={() => answer(id, true)}>Allow {domains.length === 1 ? "it" : "them"}</button>
                    <button class="btn secondary" disabled={pending} onclick={() => answer(id, false)}>Not now</button>
                {/snippet}
            </AskCard>
        {/key}
    {:else if question.kind === "confirm" && question.hostOnly === false && question.step && question.url}
        {@const { id, step, title = "", url } = question}
        {#key id}
            <ConfirmRequest question={{ step, title, url }} hub disabled={pending} onanswer={(yes) => answer(id, yes)} />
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
    .note {
        margin: 0.5rem 0;
        color: var(--caution, #d9a441);
        font-size: 0.85rem;
    }
</style>
