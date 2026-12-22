// For the browser checks, which reach no real site: a stand-in for the
// apps origin's page, which waits for Studio to say what to show.
export const appsPage = `<!doctype html><script>
addEventListener("message", function init(event) {
    if (event.source !== parent || event.data?.type !== "agex-host-init") return
    removeEventListener("message", init)
    window.__AGEX_PARENT_ORIGIN = event.origin
    document.open(); document.write(event.data.html); document.close()
})
parent.postMessage({ type: "agex-host-ready" }, "*")
</script>`;
