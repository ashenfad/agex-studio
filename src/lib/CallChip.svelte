<script>
    /** The compact call controls in the header or app bar, when the
     *  panel is minimized or the person looks at another session. It
     *  says whose session the call is in and whether it is on hold, with
     *  the band's controls: the microphone (not on hold, which mutes it),
     *  Hang up, and away from the call's session, Back to it or Move
     *  here. A call that ended says why here, with Call again and
     *  Close. On a phone the app's bar has
     *  room for a few words ("On a call", "On hold"), which give way to
     *  the controls when the bar is full; the header has room for the
     *  icons alone. */
    import { personaCall } from './persona-call.svelte.js'
    import CallMic from './CallMic.svelte'
    import PhoneIcon from './PhoneIcon.svelte'
    import { studio } from './studio.svelte.js'

    /** @type {{ bar?: boolean, toggleView?: import('svelte').Snippet, onRestart: () => void }} */
    let { bar = false, toggleView, onRestart } = $props()

    const title = $derived(studio.sessions.find((s) => s.name === personaCall.session)?.title || 'New session')
    const here = $derived(studio.current?.name === personaCall.session)
    const doing = $derived(
        personaCall.phase === 'live' ? `On a call with ${personaCall.name}`
        : personaCall.phase === 'ending' ? 'Hanging up…'
        : 'Calling…',
    )
    /** The same, in the few words a phone has room for. */
    const doingShort = $derived(personaCall.phase === 'live' ? 'On a call' : doing)
    /** Why the call is over, once it is. */
    const over = $derived(personaCall.failure ?? personaCall.ended ?? 'The call is over.')

    /** The call's session is being deleted: there's no going back to it. */
    const leaving = $derived(personaCall.session !== null && studio.beingDeleted(personaCall.session))

    function back() {
        if (personaCall.session === null) return
        studio.switchTo(personaCall.session).catch((e) => console.warn("couldn't go back to the call's session:", e))
    }

    function moveHere() {
        if (studio.current !== null) void personaCall.move(studio.current.name)
    }
</script>

<div class="chip" class:bar class:held={personaCall.held} class:over={!personaCall.active} role="status">
    <span class="phone"><PhoneIcon size={14} /></span>
    {@render toggleView?.()}
    {#if !personaCall.active}
        <span class="what" class:warn={personaCall.failure !== null} title={over}>{over}</span>
        <button onclick={onRestart}>Call again</button>
        <button class="close" onclick={() => personaCall.dismiss()} aria-label="Close" title="Close">✕</button>
    {:else}
        {#if here}
            <span class="what"><span class="wide">{doing}</span><span class="narrow">{doingShort}</span></span>
        {:else}
            <span class="what">{personaCall.held ? 'On hold' : 'Calling'}<span class="wide"> · <span class="title" title={title}>{title}</span></span></span>
            <button onclick={back} disabled={leaving} title={leaving ? "The call's session is being deleted" : "Back to the call's session"}>Back</button>
            <button class="move" onclick={moveHere} title="Move the call to this session: what you ask goes here from now on">Move here</button>
        {/if}
        {#if !personaCall.held}<CallMic small />{/if}
        {#if here && personaCall.allowed}
            <button class="undo" onclick={() => personaCall.undoAllowed()} aria-label="Undo site access granted by voice" title="Undo site access granted by voice">
                <span class="wide">Undo</span><span class="narrow" aria-hidden="true">↶</span>
            </button>
        {/if}
        <button class="hang" onclick={() => personaCall.hangUp()} disabled={personaCall.phase === 'ending'} aria-label="Hang up" title="Hang up">
            <span class="wide">Hang up</span><span class="narrow">End</span>
        </button>
    {/if}
</div>

<style>
    .chip {
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 0.4rem;
        min-width: 0;
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0.15rem 0.2rem 0.15rem 0.6rem;
        font-size: 0.8rem;
        color: var(--text);
        background: var(--surface);
    }
    .phone {
        display: inline-flex;
        color: var(--accent);
    }
    /* in the app's bar, beside the tabs: its words give way before its controls */
    .chip.bar,
    .chip.over {
        flex: 0 1 auto;
    }
    .held .phone,
    .held .what,
    .over .phone {
        color: var(--text-muted);
    }
    .what {
        max-width: 18rem;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
    .what.warn {
        color: var(--error);
    }
    .title {
        font-weight: 600;
    }
    button {
        flex: none;
        background: transparent;
        color: var(--text);
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0.12rem 0.6rem;
        font: inherit;
        cursor: pointer;
    }
    button.hang {
        background: var(--error);
        border-color: var(--error);
        color: white;
    }
    button.close {
        border: none;
        padding: 0.12rem 0.4rem;
        color: var(--text-muted);
    }
    button.close:hover {
        color: var(--text);
    }
    .narrow {
        display: none;
    }
    /* on a phone, moving waits for a wider screen. The app's bar has
       room for a few words ("On a call", "On hold", or why a call
       ended); the header, beside the studio's name and the session's,
       for the phone, Back and End, the muted phone saying it's on hold */
    @media (max-width: 700px) {
        .move,
        .wide,
        .chip:not(.bar):not(.over) .what {
            display: none;
        }
        .over .what {
            max-width: 8rem;
        }
        .narrow {
            display: inline;
        }
        .undo {
            display: grid;
            place-items: center;
            width: 1.45rem;
            height: 1.45rem;
            padding: 0;
            font-size: 0.95rem;
        }
    }
</style>
