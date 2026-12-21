<script>
    import Dialog from '../Dialog.svelte'
    import FileTree from '../FileTree.svelte'
    import { filePreview } from './file-preview.js'
    import { errorText } from '../errors.js'

    /**
     * Only the published, read-only local copy is available here.
     * @type {{
     *   name: string,
     *   head: string | null,
     *   replica: {
     *     files(name: string): Promise<string[]>,
     *     readFile(name: string, path: string): Promise<Uint8Array>
     *   }
     * }}
     */
    let { name, head, replica } = $props()
    /** @type {string | null} */
    let opened = $state(null)
    const listing = $derived.by(() => {
        void head
        return replica.files(name)
    })

    /** @type {{ text?: string, url?: string, message?: string } | null} */
    let preview = $state.raw(null)
    $effect(() => {
        void head
        preview = null
        const path = opened
        if (path === null) return
        let active = true
        /** @type {string | undefined} */
        let url
        replica.readFile(name, path).then((bytes) => {
            if (!active) return
            const result = filePreview(path, bytes)
            if ('image' in result) {
                url = URL.createObjectURL(result.image)
                preview = { url }
            } else preview = result
        }).catch((error) => {
            if (active) preview = { message: `Couldn’t open this file. ${errorText(error)}` }
        })
        return () => {
            active = false
            if (url) URL.revokeObjectURL(url)
        }
    })
</script>

<div class="files">
    {#await listing}
        <p>Reading saved files…</p>
    {:then paths}
        {#if paths.length}
            <FileTree {paths} onOpen={(path) => (opened = path)} />
        {:else}
            <p>No files in this saved revision.</p>
        {/if}
    {:catch error}
        <p role="alert">Couldn’t list saved files. {errorText(error)}</p>
    {/await}
</div>

{#if opened !== null}
    <Dialog label={opened} onClose={() => (opened = null)} width="60rem" tall fill>
        {#snippet heading()}<span class="path">{opened}</span>{/snippet}
        {#if preview === null}
            <p>Reading…</p>
        {:else if preview.message}
            <p>{preview.message}</p>
        {:else if preview.url}
            <img src={preview.url} alt={opened} onerror={(event) => {
                if (event.currentTarget.getAttribute('src') === preview?.url) preview = { message: 'Couldn’t display this image.' }
            }} />
        {:else if preview.text}
            <pre><code>{preview.text}</code></pre>
        {:else}
            <p>Empty file.</p>
        {/if}
    </Dialog>
{/if}

<style>
    .files {
        flex: 1;
        min-height: 0;
        height: 100%;
        overflow: auto;
        background: var(--bg);
    }
    .files p { padding: 1rem; }
    p, .path { overflow-wrap: anywhere; color: var(--text-muted); font-size: 0.9rem; }
    .path, pre { font-family: var(--font-mono); font-size: 0.85rem; }
    pre { white-space: pre-wrap; overflow-wrap: anywhere; }
    img { align-self: start; max-width: 100%; }
</style>
