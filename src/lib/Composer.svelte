<script>
    /**
     * Where the person writes: one card holding the files attached to the
     * next message and the tabs shared with the session since the last one
     * (as chips), the message itself (growing as it does),
     * and a row with `+` to attach files (from this device, or Google
     * Drive), what the page adds (`extras`) and the send button, which is Stop while a turn runs with
     * nothing written.
     *
     * Files attach at once, added under uploads/ as one commit each time;
     * the chips say which the next message names to the agent, and so for a
     * tab shared from the extension's toolbar (`shared-tabs.svelte.js`): the
     * agent learns of it with the message, before it does anything. Pasting an
     * image attaches it too. Sent while a turn runs, a message is queued:
     * it reaches the agent with its next tool result.
     */
    import { errorText } from './errors.js'
    import ContextMeter from './ContextMeter.svelte'
    import { isDriveImportAvailable, pickFromDrive } from './drive-import.js'
    import { readFiles } from './read-files.js'
    import { sendDraft } from './send-draft.js'
    import { studio } from './studio.svelte.js'
    import { isConfigured, settingsStore, sessionSettings } from './settings.js'

    /** @type {{ session: import('./session-view.js').SessionView, spoke: import('./session-view.js').ChatView, extras?: import('svelte').Snippet, onSent?: () => void }} */
    let { session, spoke, extras, onSent = () => {} } = $props()

    /** @type {HTMLTextAreaElement | undefined} */
    let textarea = $state()
    let inputWidth = $state(0)
    /** @type {HTMLInputElement | undefined} */
    let picker = $state()
    let menuOpen = $state(false)
    const attaching = $derived(session.attaching > 0)
    /** Files can be added, or could once the Hub is connected. */
    const attachable = $derived(session.can.attach || session.offline !== undefined)
    const drive = isDriveImportAvailable()

    const configured = $derived(session.configured ?? isConfigured(sessionSettings(session.name, $settingsStore)))
    /** A turn runs, and the session takes no notes meanwhile. */
    const waiting = $derived(spoke.busy && !session.can.queue)
    const written = $derived(session.draft.trim() !== '' || session.attached.length > 0 || session.sharedTabs.length > 0)

    // A hidden pane measures zero. Its width binding wakes this effect
    // when the chat reopens and whenever a split changes the wrapping.
    $effect(() => {
        void session.draft
        void placeholder
        if (!textarea || !inputWidth) return
        textarea.style.height = 'auto'
        textarea.style.height = `${Math.min(textarea.scrollHeight, 220)}px`
    })

    /**
     * Attach files: added under uploads/ now, named with the next message.
     * Under way from the first step (a file's read included) to the last,
     * and for the session it began in, whichever is shown by then.
     *
     * @param {() => Promise<{ files: { name: string, bytes: Uint8Array }[], errors?: string[] }>} read
     */
    async function attachFiles(read) {
        const to = session
        to.attaching += 1
        try {
            const { files, errors = [] } = await read()
            to.composerProblem = errors.join('; ')
            if (files.length === 0) return
            const paths = await to.importFiles(files)
            to.attached = [...new Set([...to.attached, ...paths])]
        } catch (e) {
            to.composerProblem = errorText(e)
        } finally {
            to.attaching -= 1
        }
    }

    /** Attach files the browser handed over (picked, dropped, pasted).
     *  @param {Iterable<File>} list @param {(f: File, i: number) => string} [nameOf] */
    export function attach(list, nameOf = (f) => f.name) {
        const chosen = [...list]
        return attachFiles(async () => ({ files: await readFiles(session, chosen, nameOf) }))
    }

    function fromDrive() {
        menuOpen = false
        return attachFiles(pickFromDrive)
    }

    function send() {
        if (!written || !configured || attaching || waiting || spoke.hold) return
        void sendDraft(spoke, session, session.replica ? undefined : studio.shares)
        onSent()
    }

    function stop() {
        spoke.stop().catch((e) => (session.composerProblem = errorText(e)))
    }

    /** @param {KeyboardEvent} e */
    function onKey(e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault()
            send()
        }
    }

    /** A pasted image attaches, named for when it came.
     *  @param {ClipboardEvent} e */
    function onPaste(e) {
        const files = [...(e.clipboardData?.files ?? [])]
        if (files.length === 0 || !session.can.attach) return
        e.preventDefault()
        const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
        void attach(files, (f, i) => {
            const ext = f.type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'bin'
            return f.name && f.name !== 'image.png' ? f.name : `pasted-${stamp}${files.length > 1 ? `-${i + 1}` : ''}.${ext}`
        })
    }

    /** @param {string} path */
    function detach(path) {
        session.attached = session.attached.filter((p) => p !== path)
    }

    /** A shared tab left out of the next message: still shared, and the
     *  agent can find it in its tabs. @param {number} tab */
    function unmention(tab) {
        const left = session.sharedTabs.filter((s) => s.tab === tab)
        session.sharedTabs = session.sharedTabs.filter((s) => s.tab !== tab)
        if (!session.replica) studio.shares.told(session.name, left)
    }

    const placeholder = $derived(
        !configured ? (spoke.runs.length > 0 ? 'Choose a model to carry on the conversation' : 'Choose a model to start') : waiting ? 'Write what comes next. It can go when this turn ends.' : spoke.busy ? 'Add a note to the turn running (it reaches the agent with its next step)…' : 'Ask for something…',
    )
</script>

<svelte:window onclick={() => (menuOpen = false)} />

<div class="card" class:disabled={!configured}>
    {#if session.attached.length || session.sharedTabs.length || attaching}
        <div class="chips">
            {#each session.sharedTabs as s (s.tab)}
                <span class="chip tab" title="{s.url} · {s.acts ? 'its agent can use this page' : 'read only'} while it stays on {s.domain}">
                    tab: {s.title || s.domain}{s.acts ? '' : ' · read only'}
                    <button class="remove" onclick={() => unmention(s.tab)} aria-label="Don't mention {s.title || s.domain}" title="Don't mention it (it stays shared)">×</button>
                </span>
            {/each}
            {#each session.attached as p (p)}
                <span class="chip" title={p}>
                    {p.split('/').at(-1)}
                    <button class="remove" onclick={() => detach(p)} aria-label="Don't attach {p.split('/').at(-1)}" title="Don't attach it (it stays in uploads/)">×</button>
                </span>
            {/each}
            {#if attaching}<span class="chip pending">adding…</span>{/if}
        </div>
    {/if}
    <textarea bind:this={textarea} bind:clientWidth={inputWidth} bind:value={session.draft} onkeydown={onKey} onpaste={onPaste} rows="1" disabled={!configured} {placeholder} aria-label="Message"></textarea>
    <div class="row">
        {#if attachable}
        <div class="attach">
            <button
                class="icon"
                onclick={(e) => {
                    e.stopPropagation()
                    menuOpen = !menuOpen
                }}
                disabled={!session.can.attach || !configured || spoke.busy || attaching}
                title={!session.can.attach ? 'Reconnect to the Hub to attach files' : spoke.busy ? 'Files attach once the turn ends' : 'Attach files'}
                aria-label="Attach files"
                aria-expanded={menuOpen}
            >
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
            </button>
            {#if menuOpen}
                <div class="menu" role="menu">
                    <button role="menuitem" onclick={() => { menuOpen = false; picker?.click() }}>Upload from this device</button>
                    {#if drive}<button role="menuitem" onclick={fromDrive}>From Google Drive</button>{/if}
                </div>
            {/if}
            <input bind:this={picker} type="file" multiple hidden onchange={() => { const files = [...(picker?.files ?? [])]; if (picker) picker.value = ''; void attach(files) }} />
        </div>
        {/if}
        {#if session.composerProblem}<span class="problem">{session.composerProblem}</span>{:else if spoke.hold}<span class="hold">{spoke.hold}</span>{/if}
        <span class="gap"></span>
        {#if extras}{@render extras()}{:else}<ContextMeter {session} />{/if}
        {#if (spoke.busy || session.folding) && (!written || waiting)}
            <button class="send stop" onclick={stop} title={session.folding ? 'Stop folding (nothing is folded)' : 'Stop this turn (the work so far is kept)'} aria-label="Stop">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"></rect></svg>
            </button>
        {:else}
            <button class="send" onclick={send} disabled={!written || !configured || attaching || !!spoke.hold} title={attaching ? 'Adding the files…' : spoke.busy ? 'Queue it for the turn running (Enter)' : 'Send (Enter)'} aria-label="Send">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"></line><polyline points="5 12 12 5 19 12"></polyline></svg>
            </button>
        {/if}
    </div>
</div>

<style>
    .card {
        /* what the page adds to its row fits itself to the width */
        container: composer / inline-size;
        background: var(--raised);
        border: 1px solid var(--line);
        border-radius: var(--round-lg);
        box-shadow: var(--lift);
        padding: 0.7rem 0.7rem 0.55rem 0.95rem;
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
        transition: border-color 0.15s;
    }
    .card:focus-within {
        border-color: var(--accent);
    }
    /* not the card, whose menus would show through */
    .card.disabled textarea {
        opacity: 0.7;
    }
    .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 0.35rem;
    }
    .chip {
        display: inline-flex;
        align-items: center;
        gap: 0.3rem;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 999px;
        font-size: var(--size-xs);
        padding: 0.12rem 0.55rem;
        max-width: 14rem;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .chip.pending {
        color: var(--text-muted);
    }
    .remove {
        background: none;
        border: none;
        color: var(--text-muted);
        cursor: pointer;
        font-size: var(--size-md);
        line-height: 1;
        padding: 0;
    }
    .remove:hover {
        color: var(--text);
    }
    textarea {
        resize: none;
        background: none;
        border: none;
        outline: none;
        color: var(--text);
        font: inherit;
        line-height: 1.45;
        padding: 0.15rem 0;
        min-height: calc(1lh + 0.3rem);
        max-height: 220px;
    }
    textarea::placeholder {
        color: var(--text-muted);
        opacity: 1;
    }
    /* an iPhone zooms in on a field with smaller text */
    @media (pointer: coarse) {
        textarea {
            font-size: 1rem;
        }
    }
    .row {
        position: relative;
        display: flex;
        align-items: center;
        gap: 0.4rem;
    }
    .gap {
        flex: 1;
    }
    .attach {
        position: relative;
    }
    .icon {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 1.9rem;
        height: 1.9rem;
        border-radius: 50%;
        background: none;
        border: none;
        color: var(--text-muted);
        cursor: pointer;
    }
    .icon:hover:not(:disabled) {
        color: var(--text);
        background: var(--surface-hover);
    }
    .icon:disabled {
        opacity: 0.45;
        cursor: default;
    }
    .menu {
        position: absolute;
        bottom: calc(100% + 0.4rem);
        left: 0;
        z-index: 15;
        display: flex;
        flex-direction: column;
        min-width: 13rem;
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: var(--round-md);
        padding: 0.25rem;
        box-shadow: var(--lift);
    }
    .menu button {
        background: none;
        border: none;
        border-radius: var(--round-sm);
        color: var(--text);
        cursor: pointer;
        font: inherit;
        font-size: var(--size-md);
        text-align: left;
        padding: 0.4rem 0.6rem;
    }
    .menu button:hover {
        background: var(--surface-hover);
    }
    .hold {
        color: var(--text-muted);
        font-size: var(--size-xs);
        min-width: 0;
    }
    .problem {
        color: var(--error);
        font-size: var(--size-xs);
        overflow-wrap: anywhere;
        min-width: 0;
    }
    .send {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 2rem;
        height: 2rem;
        border-radius: 50%;
        border: none;
        background: var(--text);
        color: var(--bg);
        cursor: pointer;
        flex-shrink: 0;
    }
    .send:disabled {
        background: var(--selected);
        color: var(--text-muted);
        cursor: default;
    }
</style>
