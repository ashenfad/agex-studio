<script>
    /** Where the call's voice plays: kept while the call runs, whichever
     *  session the person looks at. */
    import { personaCall } from './persona-call.svelte.js'

    /** @type {HTMLAudioElement | undefined} */
    let audio = $state()
    $effect(() => {
        if (audio) return personaCall.attachAudio(audio)
    })
</script>

{#if personaCall.active}<audio bind:this={audio} autoplay></audio>{/if}
