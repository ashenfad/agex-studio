<script>
    /** A session dialog's publish page, whether this browser or a Hub runs
     *  the session: what to share and where, then its links. */
    import { formatBytes } from './bytes.js'
    import Choices from './Choices.svelte'
    import { errorText } from './errors.js'
    import { runUrl } from './gist.js'

    /** @type {{
     *   publication: import('./publication.svelte.js').Publication,
     *   title: string, working: boolean, failed: string | null,
     * }} `failed` is what the dialog shows, a copy's failure too */
    let { publication, title, working, failed = $bindable() } = $props()

    const contents = $derived([
        ...(publication.app ? [{ value: 'app', label: 'App only', detail: 'Just the app’s own files, and the variables they use.' }] : []),
        { value: 'everything', label: 'With history', detail: 'Includes files, conversation, and the history needed to undo earlier turns.' },
        { value: 'current', label: 'Current state', detail: 'Keeps the files and conversation in a smaller copy. Earlier turns can no longer be undone.' },
    ])
    const destinations = [
        { value: 'existing', label: 'Update existing link', detail: 'People can keep using the link they already have.' },
        { value: 'new', label: 'Create new link', detail: 'Publish a separate copy with its own link.' },
    ]

    const { made, prior, priors } = $derived(publication)
    const alone = $derived(publication.shape === 'app')
    let copied = $state('')

    /** @param {string} url */
    async function copy(url) {
        failed = null
        try {
            await navigator.clipboard.writeText(url)
            copied = url
        } catch (error) {
            failed = errorText(error)
        }
    }
</script>

{#snippet links(/** @type {import('./gist.js').GistRef} */ gist, /** @type {boolean} */ alone)}
    {@const app = runUrl(location.origin, gist, { play: true })}
    {#each alone ? [{ label: 'The app only', url: app }] : [{ label: 'The app full screen', url: app }, { label: 'The app and how it was made', url: runUrl(location.origin, gist) }] as link (link.url)}
        <div class="link">
            <span>{link.label}</span>
            <code>{link.url}</code>
            <button onclick={() => copy(link.url)} aria-label={`${copied === link.url ? 'Copied' : 'Copy link for'} ${link.label.toLowerCase()}`}>{copied === link.url ? 'Copied' : 'Copy'}</button>
        </div>
    {/each}
{/snippet}

{#if made}
    <p class="hint">{made.replaced ? 'The previous gist was gone, so this publication has new links.' : `Anyone with a link can open this ${alone ? 'app' : 'session'}.`} ({formatBytes(made.size)})</p>
    {@render links(made, alone)}
    <p class="hint"><a href={made.url} target="_blank" rel="noreferrer">View gist on GitHub</a></p>
{:else}
    <p class="hint">Share “{title}” through a GitHub gist.</p>
    {#if priors?.app || priors?.session}
        <details>
            <summary>Existing links</summary>
            <div class="links">
                {#if priors.app}{@render links(priors.app, true)}{/if}
                {#if priors.session}{@render links(priors.session, false)}{/if}
            </div>
        </details>
    {/if}
    <Choices legend="Include" options={contents} bind:value={publication.shape} disabled={working} />
    {#if prior === undefined && !failed}
        <p class="hint" role="status">Checking for an existing link…</p>
    {:else if prior}
        <Choices legend="Publish to" options={destinations} bind:value={publication.destination} disabled={working} />
    {/if}
    <label class="acknowledgment">
        <input type="checkbox" bind:checked={publication.understood} disabled={working} />
        <span>I understand that anyone with the link can see {alone ? 'the app’s files, and the variables they use' : 'the files, conversation, session variables, and app'}.</span>
    </label>
{/if}

<style>
    summary {
        cursor: pointer;
        font-size: var(--size-md);
    }
    .links {
        display: flex;
        flex-direction: column;
        gap: 0.5rem;
        padding-top: 0.5rem;
    }
    .link {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.4rem;
        font-size: var(--size-sm);
    }
    .link span {
        width: 100%;
        color: var(--text-muted);
    }
    .link code {
        flex: 1;
        min-width: 0;
        overflow-x: auto;
        white-space: nowrap;
        background: var(--input-bg);
        padding: 0.3rem 0.4rem;
        border-radius: var(--round-sm);
    }
    .acknowledgment {
        display: flex;
        align-items: flex-start;
        gap: 0.5rem;
        font-size: var(--size-md);
        cursor: pointer;
    }
    .acknowledgment input {
        margin-top: 0.15rem;
        accent-color: var(--accent);
    }
    button {
        background: var(--bg);
        border: 1px solid var(--border);
        color: var(--text);
        border-radius: var(--round-sm);
        padding: 0.3rem 0.7rem;
        font: inherit;
        font-size: var(--size-md);
        cursor: pointer;
    }
    button:hover {
        border-color: var(--text-muted);
    }
    .hint a {
        color: var(--accent);
    }
</style>
