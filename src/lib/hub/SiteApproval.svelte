<script>
    import { onMount } from "svelte";
    import { errorText } from "../errors.js";

    // A fresh component per live view. The Hub owns the question and
    // checks its ID again when another Spoke might already have answered.
    /** @type {{ hub: import("./remote.js").RemoteHub, name: string }} */
    let { hub, name } = $props();
    /** @type {{id: string, kind: string, hostOnly: boolean, domains?: string[], why?: string} | null} */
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

{#if problem}<p role="alert">{problem}</p>{/if}
{#if question}
    {#if question.kind === "sites" && question.hostOnly === false && question.domains?.length}
        {#key question.id}
            <section>
                <h3>Allow this session to read these sites and their subdomains?</h3>
                <ul>{#each question.domains as domain}<li><code>{domain}</code></li>{/each}</ul>
                <p>{question.why}</p>
                <button disabled={pending} onclick={(e) => answer(e.currentTarget.value, true)} value={question.id}>Allow sites</button>
                <button disabled={pending} onclick={(e) => answer(e.currentTarget.value, false)} value={question.id}>Deny sites</button>
            </section>
        {/key}
    {:else}
        <p>A question needs attention at the Hub.</p>
    {/if}
{/if}

<style>
    section { border-block: 1px solid #656e92; margin-block: 1rem; padding-bottom: 1rem; }
    code, [role="alert"] { color: #ffdfad; }
    button { color: #eeeef5; font: inherit; padding: .65rem; border-radius: .45rem; border: 1px solid #656e92; background: #34456d; cursor: pointer; }
    button:disabled { opacity: .55; cursor: default; }
</style>
