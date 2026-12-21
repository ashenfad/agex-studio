<script>
    /** @type {{ connected?: boolean, name?: string }} */
    let { connected = false, name = '' } = $props()
</script>

<select class="input" aria-label="Studio host" value={connected ? '/hub/' : '/'}
    onchange={event => {
        const target = event.currentTarget.value
        event.currentTarget.value = connected ? '/hub/' : '/'
        location.assign(target)
    }}>
    <option value="/">This device</option>
    <option value="/hub/">{name || (connected ? 'Studio Hub' : 'Connect to Hub…')}</option>
</select>

<style>
    select { min-width: 0; font-size: .9rem; cursor: pointer; }
</style>
