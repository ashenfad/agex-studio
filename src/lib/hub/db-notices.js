const PREFIX = "agex:changed:";

/**
 * Hints only. The receiving Spoke compares heads, as it does after a
 * reconnect. No database contents or identities cross the served port.
 * A blocked BroadcastChannel or lost port cannot fail a write or sync.
 *
 * @param {string} key @param {MessagePort} port
 */
export function watchDbChanges(key, port) {
    try {
        const channel = new BroadcastChannel(PREFIX + key);
        channel.onmessage = () => {
            try {
                port.postMessage({ type: "changed" });
            } catch { /* disconnected */ }
        };
        return channel;
    } catch { /* unavailable */ }
}

/** Use the accepting port's own channel so it never hears its own
 *  announcement. A local writer only needs a channel for the send.
 *  @param {string} key @param {BroadcastChannel} [source] */
export function announceDbChange(key, source) {
    try {
        const channel = source ?? new BroadcastChannel(PREFIX + key);
        try {
            channel.postMessage(null);
        } finally {
            if (!source) channel.close();
        }
    } catch { /* best effort */ }
}
