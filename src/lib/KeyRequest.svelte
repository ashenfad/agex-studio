<script>
    /**
     * The session's agent asks for a key (`request_secret`): its name,
     * where it goes and why, and a choice of the keys saved (`entries`,
     * in this device's vault or on a Hub) that cover those origins, or a
     * new one. Give it grants the choice to this session's agent; Not now
     * answers the agent so its turn goes on. The key is typed here, never
     * into a message.
     */
    import { untrack } from 'svelte'
    import AskCard from './AskCard.svelte'
    import { errorText } from './errors.js'
    import KeyChoice from './KeyChoice.svelte'
    import { VaultError, checkNewKey, covers, freshLabel } from './key-fields.js'

    /** @type {{
     *   question: { name: string, origins: string[], why: string },
     *   entries: import('./vault.svelte.js').VaultEntry[],
     *   hub?: boolean,
     *   onGive: (pick: import('./key-fields.js').KeyPick) => unknown,
     *   onDecline: () => unknown,
     * }} */
    let { question, entries, hub = false, onGive, onDecline } = $props()

    const uid = $props.id()

    /** The new key's fields, prefilled. */
    let draft = $state(
        untrack(() => ({
            label: freshLabel(question.origins, new Set(entries.map((e) => e.label.toLowerCase()))),
            value: '',
            origins: question.origins.join('\n'),
        })),
    )
    /** An entry's id or `new`; unpicked, the first entry that covers the
     *  request, else a new key. @type {string | null} */
    let picked = $state(null)
    const pick = $derived(picked ?? entries.find((e) => covers(e.origins, question.origins))?.id ?? 'new')
    /** @type {string[]} */
    let fieldErrors = $state([])
    /** @type {string[]} */
    let errors = $state([])

    const hosts = $derived(question.origins.map((o) => new URL(o).host).join(', '))

    let sending = $state(false)

    /** @param {() => unknown} answer */
    async function send(answer) {
        errors = []
        sending = true
        try {
            await answer()
        } catch (e) {
            errors = e instanceof VaultError ? e.errors : [errorText(e)]
        } finally {
            sending = false
        }
    }

    function give() {
        fieldErrors = []
        if (pick !== 'new') return send(() => onGive({ entry: pick }))
        const { errors: wrong, ...fields } = checkNewKey(draft, question.origins, { taken: entries.map((e) => e.label), sentBy: 'your agent' })
        if (wrong.length > 0) fieldErrors = wrong
        else return send(() => onGive(fields))
    }
</script>

<AskCard why={question.why} errors={errors}>
    {#snippet title()}Your agent asks for a key for {hosts} <code>{question.name}</code>{/snippet}
    <KeyChoice need={question} {entries} {hub} group="{uid}-key" bind:pick={() => pick, (v) => (picked = v)} bind:draft errors={fieldErrors} />
    {#snippet note()}
        Your agent can use it with {#each question.origins as origin, i (origin)}{i > 0 ? ', ' : ''}<code>{origin}</code>{/each} only, in this session and its delegates,
        and never sees it. A service there that echoes keys back could expose it.
    {/snippet}
    {#snippet actions()}
        <button class="btn" disabled={sending} onclick={give}>Give it</button>
        <button class="btn secondary" disabled={sending} onclick={() => send(onDecline)}>Not now</button>
    {/snippet}
</AskCard>
