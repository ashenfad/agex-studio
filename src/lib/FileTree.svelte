<script>
    import { SvelteSet } from 'svelte/reactivity'

    /** @type {{ paths: readonly string[], onOpen: (path: string) => void }} */
    let { paths, onOpen } = $props()
    /** @type {SvelteSet<string>} */
    const closed = new SvelteSet()

    /** @param {string} path */
    function toggle(path) {
        if (!closed.delete(path)) closed.add(path)
    }

    // A recursive workspace listing includes each parent directory.
    const entries = $derived.by(() => {
        const parents = new Set(paths.map((p) => p.slice(0, Math.max(0, p.lastIndexOf('/')))))
        return paths.map((path) => ({
            path,
            depth: path.split('/').length - 1,
            name: path.split('/').at(-1) ?? path,
            dir: parents.has(path),
        }))
    })
    const shown = $derived.by(() => {
        const hidden = [...closed]
        return entries.filter((e) => !hidden.some((dir) => e.path.startsWith(`${dir}/`)))
    })
</script>

<ul>
    {#each shown as e (e.path)}
        <li style:padding-left={`${e.depth * 0.9}rem`}>
            {#if e.dir}
                <button class="row dir" onclick={() => toggle(e.path)} aria-expanded={!closed.has(e.path)}>
                    <span class="chev" aria-hidden="true" class:shut={closed.has(e.path)}>⌄</span>{e.name}/
                </button>
            {:else}
                <button class="row" onclick={() => onOpen(e.path)}><span class="chev" aria-hidden="true"></span>{e.name}</button>
            {/if}
        </li>
    {/each}
</ul>

<style>
    ul {
        list-style: none;
        margin: 0;
        padding: 0.5rem 0.6rem;
    }
    .row {
        display: flex;
        align-items: baseline;
        gap: 0.3rem;
        width: 100%;
        background: none;
        border: none;
        border-radius: var(--round-sm);
        color: var(--text);
        cursor: pointer;
        font: inherit;
        font-size: var(--size-md);
        text-align: left;
        overflow-wrap: anywhere;
        padding: 0.18rem 0.4rem;
    }
    .row:hover {
        background: var(--surface-hover);
    }
    .dir {
        color: var(--text-muted);
    }
    .chev {
        display: inline-block;
        width: 0.8rem;
        font-size: var(--size-xs);
        transition: transform 0.15s ease;
    }
    .chev.shut {
        transform: rotate(-90deg);
    }
    @media (pointer: coarse) {
        .row { padding-block: 0.65rem; }
    }
</style>
