<script>
    /**
     * Something the person wrote: its words, the files attached to it as
     * chips (each opening the file), the tabs it shared as chips too, and a
     * label when it wasn't an
     * ordinary message (sent mid-turn, or waiting to be). One that came by
     * voice shows what the person said, with the voice's side of the call
     * quieter between, under a label saying so.
     */
    import FileModal from './FileModal.svelte'
    import { attachmentsOf, sharesOf } from './notes.js'
    import { voiceLines } from './persona-bridge.js'

    /** @type {{ session: import('./session.svelte.js').ChatSession, text: string, label?: string, faded?: boolean, onWithdraw?: () => void }} */
    let { session, text, label = '', faded = false, onWithdraw } = $props()

    const attachedTo = $derived(attachmentsOf(text))
    const parts = $derived({ paths: attachedTo.paths, ...sharesOf(attachedTo.text) })
    /** What was said, when it came by voice. */
    const spoken = $derived(voiceLines(parts.text))
    /** @type {string | null} */
    let opened = $state(null)

    /** @param {string} path */
    const inWorkspace = (path) => path.replace(/^\/workspace\//, '')
</script>

<div class="bubble" class:faded>
    {#if label || onWithdraw || spoken}
        <div class="label">
            {label || 'By voice'}
            {#if onWithdraw}<button class="withdraw" onclick={onWithdraw} title="Take it back" aria-label="Take it back">✕</button>{/if}
        </div>
    {/if}
    {#if parts.paths.length || parts.shares.length}
        <div class="chips">
            {#each parts.shares as s (s.tab)}
                <span class="chip tab" title="{s.url} · {s.acts ? 'its agent can use this page' : 'read only'} while it stays on {s.domain}">tab: {s.title || s.domain}{s.acts ? '' : ' · read only'}</span>
            {/each}
            {#each parts.paths as p (p)}
                <button class="chip" title={p} onclick={() => (opened = inWorkspace(p))}>{p.split('/').at(-1)}</button>
            {/each}
        </div>
    {/if}
    {#if spoken}
        <div class="spoken">
            {#each spoken as line, i (i)}
                <div class={line.who}>{#if line.who === 'voice'}<span class="tag">voice</span>{/if}{line.text}</div>
            {/each}
        </div>
    {:else if parts.text.trim() !== ''}<div class="text">{parts.text}</div>{/if}
</div>

{#if opened !== null}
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
    .spoken .tag {
        font-size: 0.66rem;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        margin-right: 0.35rem;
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
    .chip.tab {
        cursor: default;
    }
    .chip.tab::before {
        content: '🔗 ';
    }
</style>
