/**
 * Connect an already installed database. A notification only asks for
 * another head comparison. Always check once on connect, even when the
 * last port went away before a change notification arrived.
 *
 * @param {{ connect(port: MessagePort): () => void, sync(): Promise<import("./replica.js").ReplicaResult> }} app
 * @param {MessagePort} port
 * @param {(result: import("./replica.js").ReplicaResult) => void} updated
 * @param {(error: unknown) => void} failed
 */
export function followDatabase(app, port, updated, failed) {
    const leave = app.connect(port);
    let closed = false;
    let running = false;
    let again = false;

    async function compare() {
        if (closed) return;
        if (running) {
            again = true;
            return;
        }
        running = true;
        try {
            do {
                again = false;
                const result = await app.sync();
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
