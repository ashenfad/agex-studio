<script>
    /**
     * The session's files under /workspace, as a tree in the workbench:
     * folders open and close, and a file opens in a modal to read,
     * download, or delete. Files are added (uploaded, or from Google
     * Drive) under uploads/, from the workbench's bar.
     */
    import { errorText } from './errors.js'
    import { pickFromDrive } from './drive-import.js'
    import FileTree from './FileTree.svelte'
    import { readFiles } from './read-files.js'
    import FileModal from './FileModal.svelte'

    /** @type {{ session: import('./session-view.js').SessionView }} */
    let { session } = $props()

    /** @type {string | null} */
    let opened = $state(null)
    /** What came of the last add: the paths added, or what failed. */
    let added = $state('')
    /** @type {HTMLInputElement | undefined} */
    let picker = $state()

    // the list follows the work: a turn's tool calls may write files
    /** @type {ReturnType<typeof setTimeout> | null} */
    let timer = null
    $effect(() => {
        void session.appStamp
        if (timer !== null) clearTimeout(timer)
        timer = setTimeout(() => void session.refreshFiles(), 400)
        return () => {
            if (timer !== null) clearTimeout(timer)
        }
    })

    /** @param {{ name: string, bytes: Uint8Array }[]} files @param {string[]} [errors] */
    async function add(files, errors = []) {
        try {
            const paths = await session.importFiles(files)
            const done = paths.length > 0 ? `Added ${paths.map((p) => p.replace('/workspace/', '')).join(', ')}` : ''
            added = [done, ...errors].filter(Boolean).join('; ')
        } catch (e) {
            added = errorText(e)
        }
    }

    /** Ask for files from this device. */
    export function upload() {
        picker?.click()
    }

    async function uploadChosen() {
        const chosen = [...(picker?.files ?? [])]
        if (picker) picker.value = ''
        try {
            await add(await readFiles(session, chosen))
        } catch (e) {
            added = errorText(e)
        }
    }

    /** Ask for files from Google Drive. */
    export async function fromDrive() {
        try {
            const { files, errors } = await pickFromDrive()
            await add(files, errors)
        } catch (e) {
            added = errorText(e)
        }
    }
</script>

<input bind:this={picker} type="file" multiple hidden onchange={uploadChosen} />
<div class="files">
    {#if added}
        <p class="added">{added} <button class="dismiss" onclick={() => (added = '')} aria-label="Dismiss">✕</button></p>
    {/if}
    {#if session.files.length === 0}
        <p class="empty">No files yet. The agent's work lands here{#if session.can.attach}, and files you add go under <code>uploads/</code>{/if}.</p>
    {:else}
        <FileTree paths={session.files} onOpen={(path) => (opened = path)} />
    {/if}
</div>

{#if opened !== null}
    <FileModal {session} path={opened} onClose={() => (opened = null)} />
{/if}

<style>
    .files {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        background: var(--bg);
    }
    .added {
        display: flex;
        gap: 0.5rem;
        align-items: center;
        margin: 0;
        padding: 0.4rem 0.8rem;
        border-bottom: 1px solid var(--border);
        color: var(--text-muted);
        font-size: var(--size-sm);
    }
    .dismiss {
        margin-left: auto;
        background: none;
        border: none;
        color: var(--text-muted);
        cursor: pointer;
    }
    .empty {
        padding: 1rem;
        color: var(--text-muted);
        font-size: var(--size-md);
    }
</style>
