<script>
    /**
     * The session's agent asks before a step that reads as committing (a
     * booking, a payment, a message sent): what the step is, and on which
     * page. Yes takes it; No answers the agent that it may not. On a Hub
     * (`hub`) the page is in the Hub's browser, which `onlook` shows.
     */
    import AskCard from './AskCard.svelte'

    /** @type {{ question: { step: string, title: string, url: string }, onanswer: (yes: boolean) => void, onlook?: () => void, hub?: boolean, disabled?: boolean }} */
    let { question, onanswer, onlook, hub = false, disabled = false } = $props()
</script>

<AskCard why={question.step}>
    {#snippet title()}Your agent wants to take a step that may commit you{/snippet}
    <p class="page">On <strong>{question.title || 'a tab'}</strong> · <code>{question.url}</code></p>
    {#snippet note()}It acts as you. {hub && !onlook ? 'Not sure? Say No and ask for a screenshot.' : 'Not sure? Look at the tab first.'}{/snippet}
    {#snippet actions()}
        <button class="btn" {disabled} onclick={() => onanswer(true)}>Yes, do it</button>
        {#if onlook}<button class="btn secondary" onclick={onlook}>Look at the tab</button>{/if}
        <button class="btn secondary" {disabled} onclick={() => onanswer(false)}>No</button>
    {/snippet}
</AskCard>

<style>
    .page {
        margin: 0;
        overflow-wrap: anywhere;
    }
</style>
