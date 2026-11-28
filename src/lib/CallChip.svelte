<script>
    /** The call in progress, in the header, wherever the person looks:
     *  whose session it is in, whether it is on hold, and its controls.
     *  Away from the call's session it offers to go back, or to move the
     *  call to the session being looked at. */
    import { PERSONA_NAME } from './minter-client.js'
    import { personaCall } from './persona-call.svelte.js'
    import PhoneIcon from './PhoneIcon.svelte'
    import { studio } from './studio.svelte.js'

    const title = $derived(studio.sessions.find((s) => s.name === personaCall.session)?.title || 'New session')
    const here = $derived(studio.current?.name === personaCall.session)

    function back() {
        if (personaCall.session !== null) void studio.switchTo(personaCall.session)
    }

    function moveHere() {
        if (studio.current !== null) void personaCall.move(studio.current.name)
    }
</script>

<div class="chip" class:held={personaCall.held} role="status">
    <span class="phone"><PhoneIcon size={14} /></span>
    {#if here}
        <span class="what">{personaCall.phase === 'live' ? `On a call with ${PERSONA_NAME}` : 'Calling…'}</span>
    {:else}
        <span class="what">{personaCall.held ? 'On hold' : 'Calling'} · <span class="title" title={title}>{title}</span></span>
        <button onclick={back} title="Back to the call's session">Back</button>
        <button class="move" onclick={moveHere} title="Move the call to this session: what you ask goes here from now on">Move here</button>
    {/if}
    <button class="hang" onclick={() => personaCall.hangUp()} disabled={personaCall.phase === 'ending'} aria-label="Hang up" title="Hang up">
        <span class="wide">Hang up</span><span class="narrow">End</span>
    </button>
</div>

<style>
    .chip {
        display: inline-flex;
        flex: none;
        align-items: center;
        gap: 0.4rem;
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
    .held .phone,
    .held .what {
        color: var(--text-muted);
    }
    .what {
        max-width: 18rem;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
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
    .narrow {
        display: none;
    }
    /* a phone's header has room for the phone, Back and End: the muted
       phone says it's on hold, and moving waits for a wider screen */
    @media (max-width: 700px) {
        .what,
        .move,
        .wide {
            display: none;
        }
        .narrow {
            display: inline;
        }
    }
</style>
