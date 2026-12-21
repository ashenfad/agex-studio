/**
 * Connect an already installed database. A notification only asks for
 * another head comparison. Always check once on connect, even when the
 * last port went away before a change notification arrived.
 *
 * Stop automatic sync on rejection or blocked recovery. The caller can
 * sync manually after reviewing the warning, then subscribe again.
 * @param {{ status(): Promise<{warning: string}>, connect(port: MessagePort): () => void, sync(): Promise<import("./replica.js").ReplicaResult> }} app
 * @param {MessagePort} port
 * @param {(result: import("./replica.js").ReplicaResult) => void} updated
 * @param {(error: unknown) => void} failed
 */
export function followDatabase(app, port, updated, failed) {
    const leave = app.connect(port);
    let closed = false;
    let running = false;
    let paused = false;
    let again = false;

    async function compare() {
        if (closed || paused) return;
        if (running) {
            again = true;
            return;
        }
        running = true;
        try {
            do {
                again = false;
                // The receipt survives reloads, including a disconnect after
                // replacement but before this subscriber saw the result.
                if ((await app.status()).warning) paused = true;
                if (closed || paused) return;
                const result = await app.sync();
                if (result.state === "blocked" || result.state === "rejected") paused = true;
                if (!closed) updated(result);
                // A refusal or a conflict must stay visible. Don't retry
                // that batch automatically when other notices are waiting.
                if (result.state !== "synced") break;
            } while (!closed && again);
        } catch (error) {
            if (!closed) failed(error);
        } finally {
            running = false;
        }
    }
    /** @param {MessageEvent} event */
    function message(event) {
        if (event.data?.type === "changed") void compare();
    }
    port.addEventListener("message", message);
    void compare();
    return () => {
        if (closed) return;
        closed = true;
        port.removeEventListener("message", message);
        leave();
    };
}
