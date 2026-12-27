<script>
    /**
     * One tool call in a run of work, as one quiet line ("Ran code
     * `const rows = …`", "Edited app/main.js", "Tested the app · 6
     * steps"), opening to what it was asked and what came back: code
     * highlighted, a command as a prompt, an edit as the lines it took
     * out and put in, and the result with any images. A command that
     * exited non-zero says so quietly; only what failed is red. A call
     * whose change no longer applied to the session says it is held, and
     * where. An image opens larger, and one kept by reference opens to its
     * full image (`ImageView`).
     */
    import { outcome, resultLines, stepLine } from './activity.js'
    import { highlightCode } from './highlight.js'
    import ImageView from './ImageView.svelte'

    /** @type {{ tool: import('./activity.js').ToolItem, live?: boolean }} */
    let { tool, live = false } = $props()

    let open = $state(false)
    /** Which of its images is open, if any. @type {number | null} */
    let viewing = $state(null)
    const line = $derived(stepLine(tool))
    const ended = $derived(outcome(tool))
    /** A call without a result is running while the turn is, and was
     *  cut off in a turn that ended. */
    const running = $derived(live && tool.result === null)
    const cutOff = $derived(!live && tool.result === null)
    const args = $derived(tool.args)

    /** What the line carries while folded, besides its subject. */
    const pictures = $derived.by(() => {
        const n = tool.name === 'view_image' ? 0 : tool.images.length
        if (n === 0) return ''
        const noun = tool.name === 'test_app' ? 'screenshot' : 'image'
        return `· ${n} ${noun}${n === 1 ? '' : 's'}`
    })

    /** The argument that says what the call does, and how to show it. */
    const shown = $derived.by(() => {
        // `path` picks the highlighting, by its extension
        if (tool.name === 'run_ts' && typeof args.code === 'string') return { kind: 'code', code: args.code, path: 'code.ts' }
        if (tool.name === 'terminal' && typeof args.command === 'string') return { kind: 'terminal', code: args.command }
        if (tool.name === 'file_write' && typeof args.path === 'string') return { kind: 'code', code: String(args.content ?? ''), path: args.path }
        if (tool.name === 'file_edit' && typeof args.path === 'string') {
            return { kind: 'edit', old: String(args.old_string ?? ''), new: String(args.new_string ?? '') }
        }
        if (tool.name === 'view_image') return null
        return { kind: 'code', code: JSON.stringify(args, null, 2), path: 'args.json' }
    })

    /** @param {string} text */
    const lines = (text) => (text === '' ? [] : text.split('\n'))
</script>

<div class="step">
    <button class="act-line step-line" class:open class:act-live={running} onclick={() => (open = !open)}>
        <span class="act-verb">{line.verb}</span>
        {#if line.subject}<span class="act-rest" class:code={line.code}>{line.subject}</span>{/if}
        {#if pictures}<span class="act-rest">{pictures}</span>{/if}
        {#if ended.kind === 'exit'}<span class="act-rest exited">· exit {ended.code}</span>{/if}
        {#if ended.kind === 'failed'}<span class="act-rest failed">· failed</span>{/if}
        {#if ended.kind === 'held'}<span class="act-rest held" title={`Its change wasn't applied to the session: it is held on session ${ended.session}. Open the call to see why.`}>· held</span>{/if}
        {#if ended.kind === 'stopped'}<span class="act-rest stopped">· stopped</span>{/if}
        {#if cutOff}<span class="act-rest">· no result</span>{/if}
        <span class="act-chev">⌄</span>
    </button>
    {#if open}
        <div class="act-body">
            {#if shown?.kind === 'terminal'}
                <pre class="block terminal">{'$ ' + shown.code.split('\n').join('\n$ ')}</pre>
            {:else if shown?.kind === 'edit'}
                <pre class="block edit">{#each lines(shown.old) as l, i (i)}<span class="del">- {l}</span>
{/each}{#each lines(shown.new) as l, i (i)}<span class="add">+ {l}</span>
{/each}</pre>
            {:else if shown?.kind === 'code'}
                <pre class="block"><code>{@html highlightCode(shown.code, shown.path)}</code></pre>
            {/if}
            {#if tool.result !== null && tool.result !== ''}
                <pre class="block result">{#each resultLines(tool) as l, i (i)}{#if i > 0}{'\n'}{/if}<span class={l.tone}>{l.text}</span>{/each}</pre>
            {/if}
            {#each tool.images as image, i (i)}
                <button class="shot-open" onclick={() => (viewing = i)} title="Open the image">
                    <img class="shot" src={`data:${image.mediaType};base64,${image.data}`} alt={`${tool.name} image ${i + 1}`} />
                </button>
            {/each}
        </div>
    {/if}
    {#if viewing !== null && tool.images[viewing] !== undefined}
        <ImageView image={tool.images[viewing]} label={`${tool.name} image ${viewing + 1}`} onClose={() => (viewing = null)} />
    {/if}
</div>

<style>
    .step-line {
        display: flex;
    }
    .block {
        font-family: var(--font-mono);
        font-size: var(--size-xs);
        line-height: 1.45;
        background: var(--tint);
        border-radius: var(--round-sm);
        padding: 0.4rem 0.6rem;
        margin: 0.25rem 0 0;
        max-height: 260px;
        overflow: auto;
        /* long lines scroll: code and terminal output read wrong soft-wrapped */
        white-space: pre;
    }
    .terminal {
        color: var(--code-tag);
    }
    .del {
        color: var(--error);
    }
    .add {
        color: var(--success);
    }
    .result {
        color: var(--text-muted);
    }
    .mark {
        opacity: 0.6;
    }
    /* how it ended stays whole; the subject is what shortens */
    .exited,
    .failed,
    .held,
    .stopped {
        flex-shrink: 0;
    }
    .warn,
    .exited,
    .held {
        color: var(--caution);
    }
    .bad,
    .failed {
        color: var(--error);
    }
    .shot-open {
        display: block;
        padding: 0;
        border: 0;
        background: none;
        cursor: zoom-in;
    }
    .shot {
        display: block;
        max-width: min(100%, 360px);
        max-height: 240px;
        margin-top: 0.3rem;
        border: 1px solid var(--border);
        border-radius: var(--round-sm);
    }
</style>
