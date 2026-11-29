<script>
    /**
     * The session's agent asks to open sites in its browser tabs
     * (`request_sites`): the domains, each ticked, and why. Allow grants
     * the ticked ones to this session's agent, each with its subdomains;
     * Not now answers the agent so its turn goes on. On a call in this
     * session, with sites allowed by voice, it says what to say.
     */
    import { untrack } from 'svelte'
    import AskCard from './AskCard.svelte'
    import { errorText } from './errors.js'
    import { siteRequests } from './site-requests.svelte.js'
    import { personaCall } from './persona-call.svelte.js'
    import { settingsStore } from './settings.js'
    import { FEW_SITES } from './call-asks.js'

    /** @type {{ session: string, question: import('./site-requests.svelte.js').SitesQuestion }} */
    let { session, question } = $props()

    /** The domains the person leaves ticked; all of them to begin with
     *  (the card is made again for each question). @type {Record<string, boolean>} */
    let ticked = $state(untrack(() => Object.fromEntries(question.domains.map((d) => [d, true]))))
    const allowed = $derived(question.domains.filter((d) => ticked[d]))
    /** A call that can hear this answered: live, in this session, in view. */
    const byVoice = $derived(
        $settingsStore.callVoiceApprovals && personaCall.phase === 'live' && personaCall.session === session && !personaCall.held,
    )
    /** What to say to allow them, loaded when a call can hear it (the suffix list is large). */
    let spoken = $state('')
    $effect(() => {
        if (!byVoice) return
        // many sites are allowed all at once: "allow all"
        if (question.domains.length > FEW_SITES) {
            spoken = 'all'
            return
        }
        const domains = question.domains
        let current = true
        import('./spoken-sites.js').then(
            (m) => {
                if (current) spoken = m.spokenNames(domains).join(' and ')
            },
            () => {},
        )
        return () => {
            current = false
        }
    })
    /** @type {string[]} */
    let errors = $state([])

    function allow() {
        errors = []
        try {
            siteRequests.answer(session, allowed)
        } catch (e) {
            errors = [errorText(e)]
        }
    }
</script>

<AskCard why={question.why} {errors}>
    {#snippet title()}Your agent asks to open {question.domains.length === 1 ? 'a site' : `${question.domains.length} sites`} in this browser{/snippet}
    <ul class="domains">
        {#each question.domains as domain (domain)}
            <li><label><input type="checkbox" bind:checked={ticked[domain]} /> <code>{domain}</code></label></li>
        {/each}
    </ul>
    {#snippet note()}
        {#if byVoice && spoken}<strong class="say">Or say "allow {spoken}".</strong>{/if}
        For this session and its delegates, in tabs of their own: pages on these domains and their subdomains, signed in wherever you are in this browser. A step there that books, pays or sends asks you first.
    {/snippet}
    {#snippet actions()}
        <button class="btn" onclick={allow} disabled={allowed.length === 0}>Allow {allowed.length === question.domains.length ? (allowed.length === 1 ? 'it' : 'them') : `${allowed.length}`}</button>
        <button class="btn secondary" onclick={() => siteRequests.answer(session, [])}>Not now</button>
    {/snippet}
</AskCard>

<style>
    .domains {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-wrap: wrap;
        gap: 0.2rem 0.9rem;
    }
    .say {
        display: block;
        color: var(--text);
        font-weight: 500;
        margin-bottom: 0.2rem;
    }
    label {
        display: inline-flex;
        align-items: center;
        gap: 0.3rem;
    }
</style>
