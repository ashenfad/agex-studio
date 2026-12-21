<script>
    /**
     * Something the person wrote: its words, the files attached to it as
     * chips (each opening the file), the tabs it shared as chips too, and a
     * label when it wasn't an
     * ordinary message (sent mid-turn, or waiting to be). One that came by
     * voice shows what the person said, under a label saying so; the
     * voice's side of the call, between their words, opens from the label.
     */
    import FileModal from './FileModal.svelte'
    import { attachmentsOf, sharesOf } from './notes.js'
    import { voiceLines } from './persona-bridge.js'

    /** @type {{ session: import('./session.svelte.js').ChatSession | null, text: string, label?: string, faded?: boolean, onWithdraw?: () => void }} */
    let { session, text, label = '', faded = false, onWithdraw } = $props()

    const attachedTo = $derived(attachmentsOf(text))
    const parts = $derived({ paths: attachedTo.paths, ...sharesOf(attachedTo.text) })
    /** What was said, when it came by voice. */
    const spoken = $derived(voiceLines(parts.text))
    /** How many of the voice's lines a message by voice holds: they're
     *  folded away while the person's own words are there to show. */
    const voiceCount = $derived(spoken?.filter((line) => line.who === 'voice').length ?? 0)
    const foldable = $derived(voiceCount > 0 && spoken !== null && spoken.some((line) => line.who === 'person'))
    let unfolded = $state(false)
    const shown = $derived(foldable && !unfolded ? (spoken ?? []).filter((line) => line.who === 'person') : spoken)
    /** @type {string | null} */
    let opened = $state(null)

    /** @param {string} path */
    const inWorkspace = (path) => path.replace(/^\/workspace\//, '')
</script>

<div class="bubble" class:faded>
    {#if label || onWithdraw || spoken}
        <div class="label">
            {label || 'By voice'}
            {#if foldable}
                <button
                    class="fold"
                    onclick={() => (unfolded = !unfolded)}
                    aria-expanded={unfolded}
                    title={unfolded ? "Hide the voice's side of the call" : "Show the voice's side of the call, between your words"}
                >
                    <svg class="chevron" class:open={unfolded} width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 6 15 12 9 18"></polyline></svg>
                    {voiceCount} {voiceCount === 1 ? 'line' : 'lines'} from the voice
                </button>
            {/if}
            {#if onWithdraw}<button class="withdraw" onclick={onWithdraw} title="Take it back" aria-label="Take it back">✕</button>{/if}
        </div>
    {/if}
    {#if parts.paths.length || parts.shares.length}
        <div class="chips">
            {#each parts.shares as s (s.tab)}
                <span class="chip tab" title="{s.url} · {s.acts ? 'its agent can use this page' : 'read only'} while it stays on {s.domain}">tab: {s.title || s.domain}{s.acts ? '' : ' · read only'}</span>
            {/each}
            {#each parts.paths as p (p)}
                {#if session}
                    <button class="chip" title={p} onclick={() => (opened = inWorkspace(p))}>{p.split('/').at(-1)}</button>
                {:else}
                    <span class="chip" title={p}>{p.split('/').at(-1)}</span>
                {/if}
            {/each}
        </div>
    {/if}
    {#if shown}
        <div class="spoken">
            {#each shown as line, i (i)}
                <div class={line.who}>{line.text}</div>
            {/each}
        </div>
    {:else if parts.text.trim() !== ''}<div class="text">{parts.text}</div>{/if}
</div>

{#if session && opened !== null}
    <FileModal {session} path={opened} onClose={() => (opened = null)} />
{/if}

<style>
    .bubble {
        max-width: 80%;
        background: var(--user-bubble);
        padding: 0.5rem 0.8rem;
        border-radius: 10px;
    }
    .faded {
        opacity: 0.7;
        border: 1px dashed var(--border);
        background: transparent;
    }
    .text {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
    }
    .spoken {
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
        overflow-wrap: anywhere;
    }
    .spoken .voice {
        font-size: 0.82rem;
        color: var(--text-muted);
    }
    .label {
        display: flex;
        align-items: center;
        gap: 0.4rem;
        font-size: 0.68rem;
        font-weight: 600;
        letter-spacing: 0.06em;
        text-transform: uppercase;
        color: var(--text-muted);
        margin-bottom: 0.2rem;
    }
    /* the voice's side of the call, folded: quieter than the label it sits in */
    .fold {
        display: inline-flex;
        align-items: center;
        gap: 0.2rem;
        background: none;
        border: none;
        padding: 0;
        color: var(--text-muted);
        font: inherit;
        font-weight: 500;
        letter-spacing: normal;
        text-transform: none;
        font-size: 0.72rem;
        cursor: pointer;
    }
    .fold:hover {
        color: var(--text);
    }
    .chevron {
        transition: transform 0.15s;
    }
    .chevron.open {
        transform: rotate(90deg);
    }
    @media (prefers-reduced-motion: reduce) {
        .chevron {
            transition: none;
        }
    }
    .withdraw {
        margin-left: auto;
        background: none;
        border: none;
        color: var(--text-muted);
        cursor: pointer;
        padding: 0;
    }
    .withdraw:hover {
        color: var(--text);
    }
    .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 0.3rem;
        margin-bottom: 0.3rem;
    }
    .chip {
        background: rgb(255 255 255 / 8%);
        border: 1px solid var(--border);
        border-radius: 999px;
        color: var(--text);
        font-size: 0.72rem;
        padding: 0.1rem 0.55rem;
        max-width: 14rem;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        cursor: pointer;
    }
    .chip::before {
        content: '📎 ';
    }
    /* a tab shared, not a file to open */
    span.chip {
        cursor: default;
    }
    .chip.tab::before {
        content: '🔗 ';
    }
</style>
