<script>
    /**
     * The session's agent asks before a step that reads as committing (a
     * booking, a payment, a message sent): what the step is, and on which
     * page. Yes takes it; No answers the agent that it may not. On a Hub
     * (`hub`) the page is in the Hub's browser, where nobody can look.
     */
    import AskCard from './AskCard.svelte'

    /** @type {{ question: { step: string, title: string, url: string }, onanswer: (yes: boolean) => void, hub?: boolean, disabled?: boolean }} */
    let { question, onanswer, hub = false, disabled = false } = $props()
</script>

<AskCard why={question.step}>
    {#snippet title()}Your agent wants to take a step that may commit you{/snippet}
    <p class="page">On <strong>{question.title || 'a tab'}</strong> · <code>{question.url}</code></p>
    {#snippet note()}
        {#if hub}
            It acts in the Hub’s browser, as you wherever you've signed in there: a booking, a payment or a message it sends is yours. If you're not sure, say No and ask it for a screenshot first.
        {:else}
            It acts in your browser, signed in as you: a booking, a payment or a message it sends is yours. Look at the tab first if you're not sure.
        {/if}
    {/snippet}
    {#snippet actions()}
        <button class="btn" {disabled} onclick={() => onanswer(true)}>Yes, do it</button>
        <button class="btn secondary" {disabled} onclick={() => onanswer(false)}>No</button>
    {/snippet}
</AskCard>

<style>
    .page {
        margin: 0;
        overflow-wrap: anywhere;
    }
</style>
