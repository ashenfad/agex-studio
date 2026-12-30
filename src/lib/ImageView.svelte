<script>
    /**
     * An image from the transcript, opened, as large as the screen
     * takes it. One kept by reference shows the record's smaller copy
     * while its full image is read (from the media store), then the
     * full one; once that no longer keeps it, the smaller copy stays, and
     * says so.
     */
    import Dialog from './Dialog.svelte'
    import { formatBytes } from './bytes.js'
    import { readFullImage } from './full-image.js'
    import { openStore } from './store.js'

    /** @type {{ image: import('./full-image.js').RecordImage, label: string, onClose: () => void }} */
    let { image, label, onClose } = $props()

    const recorded = $derived(`data:${image.mediaType};base64,${image.data}`)
    /** The full image's object URL, once read. @type {string | null} */
    let fullUrl = $state(null)
    /** Whether the media store no longer keeps the full image. */
    let missing = $state(false)
    const src = $derived(fullUrl ?? recorded)

    $effect(() => {
        const shown = image
        fullUrl = null
        missing = false
        if (shown.ref === undefined) return
        /** @type {string | null} */
        let url = null
        let gone = false
        void (async () => {
            const blob = await readFullImage(shown, { get: async (sha256) => (await openStore()).media.get(sha256) })
            if (gone) return
            if (blob === null) missing = true
            else fullUrl = url = URL.createObjectURL(blob)
        })()
        return () => {
            gone = true
            if (url !== null) URL.revokeObjectURL(url)
        }
    })
</script>

<Dialog {label} {onClose} width="72rem" tall fill>
    <img {src} alt={label} />
    {#if image.ref !== undefined}
        <p class="note">
            {#if missing}
                Only this smaller copy is kept now: the full image has been let go.
            {:else if fullUrl === null}
                Reading the full image…
            {:else}
                The full image, {formatBytes(image.ref.bytes)}.
            {/if}
        </p>
    {/if}
</Dialog>

<style>
    img {
        display: block;
        max-width: 100%;
        margin: 0 auto;
    }
    .note {
        margin: 0.5rem 0 0;
        font-size: var(--size-sm);
        color: var(--text-muted);
        text-align: center;
    }
</style>
