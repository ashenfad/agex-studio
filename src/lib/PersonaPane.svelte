<script>
    /** The call with the live persona, as a band above its session: its
     *  face (its video, or for a voice alone a mark that moves with the
     *  call's audio), what was said, what the studio told the persona, and the
     *  call's controls. It shows in the call's session only (the header's
     *  chip shows the call elsewhere). Hanging up closes it; a call the
     *  studio or the service ended keeps its transcript here, saying why,
     *  until the person closes it. Its voice plays from the
     *  page, not here, so it is heard from any session. */
    import { personaCall } from './persona-call.svelte.js'
    import { FEW_SITES } from './call-asks.js'
    import VoiceMark from './VoiceMark.svelte'

    /** @type {HTMLVideoElement | undefined} */
    let video = $state()
    /** @type {HTMLOListElement | undefined} */
    let captions = $state()

    $effect(() => {
        if (video) return personaCall.attachVideo(video)
    })

    /** What each note was, as a label. */
    const NOTE_KINDS = { context: 'context', progress: 'progress', answer: 'to tell you', tell: 'to tell you', instruct: 'to say now' }

    // the latest words in view as they arrive
    $effect(() => {
        void personaCall.lines
        captions?.scrollTo({ top: captions.scrollHeight })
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
        <ol class="captions" bind:this={captions} aria-live="polite">
            {#each personaCall.lines as line, i (i)}
                {#if line.who === 'note'}
                    <li class="note" title="What the studio told {personaCall.name}">
                        <span class="who">→ {personaCall.name}</span>
                        <span class="kind">{NOTE_KINDS[line.kind ?? 'context']}</span>
                        {line.text}
                    </li>
                {:else}
                    <li class={line.who} class:live={line.live}>
                        <span class="who">{line.who === 'you' ? 'You' : personaCall.name}</span>
                        {line.text}{line.cut ? '…' : ''}
                    </li>
                {/if}
            {:else}
                {#if personaCall.phase === 'live'}<li class="hint">Say something: {personaCall.name} is listening.</li>{/if}
            {/each}
        </ol>
        <div class="controls">
            {#if personaCall.active}
                <button
                    class="mic"
                    class:off={personaCall.muted}
                    onclick={() => personaCall.toggleMute()}
                    disabled={personaCall.phase !== 'live'}
                    aria-pressed={personaCall.muted}
                    aria-label="Mute"
                    title={personaCall.muted ? 'Unmute your microphone' : 'Mute your microphone'}
                >
                    {#if personaCall.muted}
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="1" y1="1" x2="23" y2="23"></line><path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"></path><path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>
                    {:else}
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>
                    {/if}
                </button>
                <button class="btn hang" onclick={() => personaCall.hangUp()} disabled={personaCall.phase === 'ending'}>Hang up</button>
            {:else}
                <button class="btn" onclick={() => personaCall.session !== null && personaCall.start(personaCall.session)}>Call again</button>
                <button class="btn secondary" onclick={() => personaCall.dismiss()}>Close</button>
            {/if}
            {#if personaCall.allowed}
                {@const allowed = personaCall.allowed.domains}
                <span class="status allowed">Allowed {allowed.length > FEW_SITES ? `${allowed.length} sites` : allowed.join(', ')} by voice</span>
                <button class="btn secondary small" onclick={() => personaCall.undoAllowed()}>Undo</button>
            {/if}
            {#if status}
                <span class="status" class:warn={personaCall.failure !== null}>{status}</span>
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
        border-radius: 10px;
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
        font-size: 0.85rem;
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
        font-size: 0.9rem;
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
    .captions li.note {
        color: var(--text-muted);
        font-size: 0.8rem;
        font-style: italic;
    }
    .captions li.note .who {
        font-weight: 500;
    }
    .note .kind {
        font-style: normal;
        font-size: 0.7rem;
        border: 1px solid var(--border);
        border-radius: 4px;
        padding: 0 0.3rem;
        margin-right: 0.3rem;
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
    /* the microphone, on or off: an icon the size of the buttons beside it */
    .mic {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 1.75rem;
        height: 1.75rem;
        padding: 0;
        background: transparent;
        border: 1px solid var(--border);
        border-radius: 6px;
        color: var(--text);
        cursor: pointer;
    }
    .mic:hover:not(:disabled) {
        background: var(--surface-hover);
    }
    .mic.off {
        color: var(--error);
        border-color: var(--error);
        background: color-mix(in srgb, var(--error) 12%, transparent);
    }
    .mic:disabled {
        opacity: 0.5;
        cursor: default;
    }
    .status {
        font-size: 0.82rem;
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
        font-size: 0.8rem;
    }
    .you-speaking {
        color: var(--success);
        font-size: 0.7rem;
    }
    @media (max-width: 700px) {
        .call {
            height: 9rem;
            gap: 0.6rem;
            padding: 0.5rem 0.6rem;
        }
        .face {
            width: 7rem;
        }
    }
</style>
