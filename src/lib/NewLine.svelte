<script>
    /** Where what came since the person last looked starts. */
</script>

<div class="new" data-new role="separator" aria-label="New">New</div>

<style>
    .new {
        display: flex;
        align-items: center;
        gap: 0.7rem;
        margin: 0.4rem 0;
        color: var(--accent);
        font-size: var(--size-xs);
        font-weight: 600;
    }
    .new::before,
    .new::after {
        content: '';
        flex: 1;
        border-top: 1px solid color-mix(in srgb, var(--accent) 45%, transparent);
    }
</style>
