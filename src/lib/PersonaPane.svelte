<script>
    /** The call with the live persona, as a band above its session: its
     *  face (its video, or for a voice alone a mark that moves with the
     *  call's audio), what was said, and the call's controls. What the
     *  studio told the persona is kept in the session's record of the
     *  call. The panel opens in the call's own session only. On a
     *  phone or a short window it is a strip: a small face, the latest
     *  lines, the controls. Hanging up closes it;
     *  a call the studio or the service ended keeps its transcript here,
     *  saying why, until the person closes it. Its voice plays from the
     *  page, not here, so it is heard from any session. */
    import { personaCall } from './persona-call.svelte.js'
    import { FEW_SITES } from './call-asks.js'
    import CallMic from './CallMic.svelte'
    import CallToggle from './CallToggle.svelte'
    import VoiceMark from './VoiceMark.svelte'

    /** @type {{ view: import('./call-view.svelte.js').CallView }} */
    let { view } = $props()

    /** @type {HTMLVideoElement | undefined} */
    let video = $state()
    /** @type {HTMLOListElement | undefined} */
    let captions = $state()

    $effect(() => {
        if (video) return personaCall.attachVideo(video)
    })

    /** What was said, either side: the notes the studio sent stay out. */
    const said = $derived(personaCall.lines.filter((line) => line.who !== 'note'))

    /** The captions follow the latest words, unless the person scrolled
     *  up to read; scrolled back down, they follow again. */
    let following = true
    /** How near the end counts as at it, in pixels. */
    const NEAR_END = 24

    function onScroll() {
        if (captions) following = captions.scrollHeight - captions.scrollTop - captions.clientHeight < NEAR_END
    }

    $effect(() => {
        void said
        if (following) captions?.scrollTo({ top: captions.scrollHeight })
    })

    // a band that changes size (a window resized, a phone turned) keeps the latest words in view
    $effect(() => {
        const el = captions
        if (!el) return
        const resized = new ResizeObserver(() => {
            if (following) el.scrollTop = el.scrollHeight
        })
        resized.observe(el)
        return () => resized.disconnect()
    })

    const veil = $derived(
        personaCall.phase === 'connecting' ? 'Calling…'
        : personaCall.phase === 'preparing' ? `${personaCall.name} is getting ready…`
        : personaCall.phase === 'ending' ? 'Hanging up…'
        : personaCall.phase === 'idle' ? 'Call over'
        : null,
    )
    const status = $derived(personaCall.failure ?? personaCall.ended ?? personaCall.note)
    const minutesLeft = $derived(personaCall.secondsLeft === null ? null : Math.max(1, Math.ceil(personaCall.secondsLeft / 60)))
</script>

<section class="call" aria-label="Call with {personaCall.name}">
    <div class="face" class:speaking={personaCall.personaSpeaking}>
        {#if personaCall.hasFace}
            <video bind:this={video} autoplay playsinline muted></video>
        {:else}
            <VoiceMark />
        {/if}
        {#if veil}<div class="veil">{veil}</div>{/if}
    </div>
    <div class="side">
        <ol class="captions" bind:this={captions} onscroll={onScroll} aria-live="polite">
            {#each said as line, i (i)}
                <li class={line.who} class:live={line.live}>
                    <span class="who">{line.who === 'you' ? 'You' : personaCall.name}</span>
                    {line.text}{line.cut ? '…' : ''}
                </li>
            {:else}
                {#if personaCall.phase === 'live'}<li class="hint">Say something: {personaCall.name} is listening.</li>{/if}
            {/each}
        </ol>
        <div class="controls">
            <CallToggle {view} />
            {#if personaCall.active}
                <CallMic />
                <button class="btn hang" onclick={() => personaCall.hangUp()} disabled={personaCall.phase === 'ending'}>Hang up</button>
            {:else}
                <button class="btn" onclick={() => view.restart()}>Call again</button>
                <button class="btn secondary" onclick={() => personaCall.dismiss()}>Close</button>
            {/if}
            {#if personaCall.allowed}
                {@const allowed = personaCall.allowed.domains}
                <span class="status allowed">Allowed {allowed.length > FEW_SITES ? `${allowed.length} sites` : allowed.join(', ')} by voice</span>
                <button class="btn secondary small" onclick={() => personaCall.undoAllowed()}>Undo</button>
            {/if}
            {#if status}
                <span class="status" class:warn={personaCall.failure !== null} title={status}>{status}</span>
            {:else if minutesLeft !== null}
                <span class="status">about {minutesLeft} min left</span>
            {/if}
            {#if personaCall.youSpeaking}<span class="you-speaking" title="You're speaking">●</span>{/if}
        </div>
    </div>
</section>

<style>
    .call {
        flex: none;
        display: flex;
        gap: 0.9rem;
        height: 12rem;
        padding: 0.6rem 0.9rem;
        border-bottom: 1px solid var(--border);
        background: var(--surface);
    }
    .face {
        position: relative;
        flex: none;
        width: 12rem;
        border-radius: var(--round-md);
        overflow: hidden;
        background: #111;
        outline: 2px solid transparent;
        transition: outline-color 0.15s;
    }
    .face.speaking {
        outline-color: var(--accent);
    }
    video {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
    }
    .veil {
        position: absolute;
        inset: 0;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 0.5rem;
        text-align: center;
        color: #ddd;
        background: rgba(0, 0, 0, 0.55);
        font-size: var(--size-md);
    }
    .side {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 0.45rem;
    }
    .captions {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        margin: 0;
        padding: 0;
        list-style: none;
        font-size: var(--size-md);
        line-height: 1.4;
    }
    .captions li {
        margin: 0 0 0.25rem;
    }
    .captions li.live {
        color: var(--text-muted);
    }
    .captions .hint {
        color: var(--text-muted);
    }
    .who {
        font-weight: 600;
        margin-right: 0.3rem;
    }
    .captions li.persona .who {
        color: var(--accent);
    }
    .controls {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        flex-wrap: wrap;
    }
    .btn.hang {
        background: var(--error);
    }
    .status {
        font-size: var(--size-sm);
        color: var(--text-muted);
    }
    .status.warn {
        color: var(--error);
    }
    .status.allowed {
        color: var(--text);
    }
    .btn.small {
        padding: 0.15rem 0.6rem;
        font-size: var(--size-sm);
    }
    .you-speaking {
        color: var(--success);
        font-size: var(--size-xs);
    }
    /* a phone, or a window with little height to spare: a strip with a
       small face, the latest couple of lines and the controls on one row */
    @media (max-width: 700px), (max-height: 640px) {
        .call {
            height: 5.25rem;
            gap: 0.6rem;
            padding: 0.4rem 0.6rem;
        }
        .face {
            width: 4.45rem;
            border-radius: var(--round-md);
        }
        .veil {
            padding: 0.2rem;
            font-size: var(--size-xs);
        }
        .side {
            gap: 0.3rem;
        }
        .captions {
            font-size: var(--size-sm);
            line-height: 1.35;
        }
        .captions li {
            margin: 0;
        }
        .controls {
            flex-wrap: nowrap;
            gap: 0.4rem;
            min-width: 0;
        }
        .controls .btn {
            flex: none;
            padding: 0.25rem 0.7rem;
            font-size: var(--size-sm);
        }
        .status {
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            font-size: var(--size-xs);
        }
    }
</style>
