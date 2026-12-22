// One authenticated ordered connection carries a Studio port and a
// bounded set of dedicated database exchange ports. Only the Hub names ports.
// A database ID on the wire is a routing label, never a session grant.

/** @param {string[]} ids */
function check(ids) {
    if (!Array.isArray(ids) || ids.length > 32 || new Set(ids).size !== ids.length ||
        ids.some(id => typeof id !== "string" || !/^db-[a-f0-9]{16}$/.test(id))) {
        throw new Error("Invalid Hub database list");
    }
}

/** @param {MessagePort} wire @param {string[]} databases */
function channels(wire, databases) {
    let closed = false;
    /** @type {Map<string, MessagePort>} */
    const live = new Map();

    /** @param {string} id */
    function drop(id) {
        const inner = live.get(id);
        if (!inner) return;
        live.delete(id);
        inner.postMessage(id ? { closed: true } : { type: "disconnect" });
        inner.close();
    }

    function close() {
        if (closed) return;
        closed = true;
        for (const id of live.keys()) drop(id);
        wire.onmessage = null;
        wire.postMessage({ type: "disconnect" });
        wire.close();
    }

    /** @param {string} id */
    function open(id) {
        const { port1, port2 } = new MessageChannel();
        live.set(id, port1);
        function end() {
            if (!live.has(id)) return;
            if (!id) return close();
            wire.postMessage({ id, body: { closed: true } });
            drop(id);
        }
        port1.onmessage = ({ data }) => {
            if (!live.has(id)) return;
            if (id ? data?.closed : data?.type === "disconnect") return end();
            wire.postMessage({ id, body: data });
        };
        port1.addEventListener("close", end, { once: true });
        port1.onmessageerror = end;
        return port2;
    }

    const studio = open("");
    const apps = new Map(databases.map(id => [id, open(id)]));
    wire.onmessage = ({ data }) => {
        if (closed) return;
        const { id, body } = data ?? {};
        if (!body || typeof body !== "object" || typeof id !== "string") return close();
        if (!id && body.type === "disconnect") return close();
        if (id && body.closed) return drop(id);
        // A final in-flight reply can race a closed database.
        live.get(id)?.postMessage(body);
    };
    wire.onmessageerror = close;
    wire.addEventListener("close", close, { once: true });
    return { studio, apps, close };
}

/** @param {MessagePort} wire @param {string[]} databases */
export function hostPorts(wire, databases) {
    check(databases);
    wire.postMessage({ databases });
    return channels(wire, databases);
}

/** @param {MessagePort} wire @returns {Promise<ReturnType<typeof channels>>} */
export function spokePorts(wire) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(fail, 10000);
        function clear() {
            clearTimeout(timer);
            wire.removeEventListener("close", fail);
        }
        function fail() {
            clear();
            wire.close();
            reject(new Error("Could not open paired Hub ports"));
        }
        wire.addEventListener("close", fail);
        wire.onmessageerror = fail;
        wire.onmessage = ({ data }) => {
            clear();
            try {
                check(data?.databases);
                resolve(channels(wire, data.databases));
            } catch { fail(); }
        };
    });
}
