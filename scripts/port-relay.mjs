// A test cable between MessageChannels in independent browser profiles.
// Playwright's binding can't carry all of kvgit's structured-clone values.
let next = 0;

export async function attach({ id, bind }) {
    const { port1, port2 } = new MessageChannel();
    const dispose = await window[bind](port1);
    function pack(_, value) {
        if (value instanceof Map) return { $map: [...value] };
        if (value instanceof Set) return { $set: [...value] };
        if (value instanceof Uint8Array) return { $bytes: value.toBase64() };
        return value;
    }
    function unpack(_, value) {
        if (value?.$map) return new Map(value.$map);
        if (value?.$set) return new Set(value.$set);
        if (typeof value?.$bytes === "string") return Uint8Array.fromBase64(value.$bytes);
        return value;
    }
    window[id] = {
        deliver: (wire) => port2.postMessage(JSON.parse(wire, unpack)),
        async close() {
            port2.close();
            delete window[id];
            await dispose();
        },
    };
    port2.onmessage = ({ data }) => window[id + "Send"]({
        request: data.request, method: data.method, accepted: data.result === true,
        wire: JSON.stringify(data, pack),
    });
}

export async function relay(hubPage, spokePage, { dropAck = false } = {}) {
    const id = "__dbRelay" + ++next;
    const accepts = new Set();
    let closing;
    async function close(page) {
        if (!page.isClosed()) await page.evaluate((id) => window[id]?.close(), id);
    }
    async function disconnect() {
        closing ??= Promise.all([close(hubPage), close(spokePage)]);
        await closing;
    }
    async function link(from, to, bind) {
        let tail = Promise.resolve();
        await from.exposeBinding(id + "Send", ({ frame }, { request, method, accepted, wire }) => {
            if (frame !== from.mainFrame()) return;
            tail = tail.then(async () => {
                if (closing) return;
                if (dropAck && from === spokePage && method === "accept") accepts.add(request);
                if (from === hubPage && accepts.delete(request) && accepted) return disconnect();
                await to.evaluate(({ id, wire }) => window[id]?.deliver(wire), { id, wire });
            });
            return tail;
        });
        await from.evaluate(attach, { id, bind });
    }
    try {
        await link(hubPage, spokePage, "serveDb");
        await link(spokePage, hubPage, "connectDb");
        return disconnect;
    } catch (error) {
        await disconnect();
        throw error;
    }
}
