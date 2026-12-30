<script>
    /**
     * One workspace file shown in a reply, by its kind: a chart, a
     * table, a row of cards, an image, sandboxed HTML, or text. Read
     * as the reply's run left it (`at`, the commit the next turn started
     * from; the files as they are now for the latest reply), and again
     * when the record is (an undo rewinds them). In the chat it's read
     * and drawn once it comes near the view (`Deferred`).
     */
    import { artifactKind, looksLikePlotly } from '@agex-ts/world'
    import CardRow from './CardRow.svelte'
    import DataTable from './DataTable.svelte'
    import Deferred from './Deferred.svelte'
    import PlotlyChart from './PlotlyChart.svelte'
    import { theme } from './theme.svelte.js'
    import { Replaced, TooOld } from './artifacts.js'

    /** @type {{ session: import('./session-view.js').SessionView, path: string, name?: string, at?: string | null }} */
    let { session, path, name = '', at = null } = $props()

    const IMAGE_TYPES = /** @type {Record<string, string>} */ ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' })

    const kind = $derived(artifactKind(path))
    const label = $derived(name || (path.split('/').at(-1) ?? path))

    /** The file's text, or for an image its object URL; null until read. */
    /** @type {{ text?: string, url?: string, missing?: string } | null} */
    let file = $state(null)
    /** What was read last, so a re-read that finds the same leaves the
     *  rendering alone. */
    let lastKey = ''

    /** Whether it's near enough the view to be read and drawn. */
    let shown = $state(false)
    /** An image's pixels are in, so it has its height. */
    let decoded = $state(false)

    /** The room held for it until it's drawn, by its kind. */
    const PLACEHOLDER = /** @type {Record<string, number>} */ ({ plotly: 320, table: 400, image: 240, html: 322, cards: 140 })

    $effect(() => {
        // as the reply's run left it: a name reused later shows its
        // newer version only in the replies after
        const reading = shown ? session.readPart(path, at) : null
        if (reading === null) return
        let dead = false
        reading
            .then((bytes) => {
                if (dead) return
                const key = `${bytes.length}:${digest(bytes)}`
                if (key === lastKey) return
                lastKey = key
                if (file?.url) URL.revokeObjectURL(file.url)
                if (kind === 'image') {
                    const ext = (path.split('.').at(-1) ?? '').toLowerCase()
                    file = { url: URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: IMAGE_TYPES[ext] ?? 'application/octet-stream' })) }
                } else {
                    file = { text: new TextDecoder().decode(bytes) }
                }
            })
            .catch((e) => {
                if (dead) return
                lastKey = ''
                file = { missing: e instanceof Replaced || e instanceof TooOld ? e.message : `${path} isn't in the workspace now` }
            })
        return () => {
            dead = true
        }
    })

    $effect(() => () => {
        if (file?.url) URL.revokeObjectURL(file.url)
    })

    /** @param {Uint8Array} bytes */
    function digest(bytes) {
        let h = 0
        for (let i = 0; i < bytes.length; i++) h = (Math.imul(h, 31) + (bytes[i] ?? 0)) | 0
        return h
    }

    /** The file's JSON, or undefined when it isn't JSON. */
    const parsed = $derived.by(() => {
        if (file?.text === undefined || !/\.json$/i.test(path)) return undefined
        try {
            return JSON.parse(file.text)
        } catch {
            return undefined
        }
    })

    /** A table artifact's rows, as `{columns, data, total}`. */
    const table = $derived(
        kind === 'table' && Array.isArray(parsed?.columns) && Array.isArray(parsed?.data)
            ? { columns: parsed.columns.map(String), rows: parsed.data, total: typeof parsed.total === 'number' ? parsed.total : parsed.data.length }
            : null,
    )

    // the studio's theme, for HTML that brings none
    const prelude = $derived(`<style>:root{color-scheme:${theme.dark ? 'dark' : 'light'}}body{font-family:system-ui,sans-serif;margin:0.5rem;color:${theme.dark ? '#ddd' : '#1d1e23'};background:transparent}</style>`)
</script>

<div class="artifact">
    <Deferred height={PLACEHOLDER[kind] ?? 60} key={`${session.name}:${at ?? 'now'}:${path}`} label={label} ready={file !== null && (kind !== 'image' || file.url === undefined || decoded)} bind:shown>
        {#if file === null}
            <div class="muted">loading {label}…</div>
        {:else if file.missing}
            <div class="muted">{label}: {file.missing}</div>
        {:else if kind === 'image'}
            <img src={file.url} alt={label} title={path} onload={() => (decoded = true)} onerror={() => (decoded = true)} />
        {:else if (kind === 'plotly' || kind === 'json') && looksLikePlotly(parsed)}
            <PlotlyChart figure={parsed} />
        {:else if table !== null}
            <DataTable columns={table.columns} rows={table.rows} />
            {#if table.total > table.rows.length}
                <div class="muted">showing {table.rows.length.toLocaleString()} of {table.total.toLocaleString()} rows</div>
            {/if}
        {:else if kind === 'cards' && Array.isArray(parsed?.items)}
            <CardRow items={parsed.items} />
        {:else if kind === 'html'}
            <iframe title={label} sandbox="allow-scripts" srcdoc={prelude + file.text}></iframe>
        {:else if file.text !== undefined && kind !== 'binary'}
            <details open>
                <summary>{label}</summary>
                <pre>{file.text}</pre>
            </details>
        {:else}
            <div class="muted">{label}: {path}</div>
        {/if}
    </Deferred>
</div>

<style>
    .artifact {
        margin: 0.6rem 0;
    }
    img {
        display: block;
        max-width: 100%;
        border-radius: var(--round-md);
        border: 1px solid var(--border);
    }
    iframe {
        width: 100%;
        height: 320px;
        border: 1px solid var(--border);
        border-radius: var(--round-md);
    }
    details summary {
        cursor: pointer;
        color: var(--text-muted);
        font-size: var(--size-xs);
    }
    pre {
        max-height: 260px;
        overflow: auto;
        background: var(--tint);
        border-radius: var(--round-sm);
        padding: 0.5rem 0.7rem;
        font-size: var(--size-xs);
        white-space: pre-wrap;
    }
    .muted {
        color: var(--text-muted);
        font-size: var(--size-sm);
        margin-top: 0.3rem;
    }
</style>
