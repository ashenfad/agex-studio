/**
 * Follow an open, top-level chat. Delegate views follow their runner
 * separately. The persona bridge keeps watchTurns' future-only semantics.
 *
 * @param {(name: string) => import("../session.svelte.js").ChatSession | undefined} opened
 * @returns {Pick<import("./contract.js").Hub, "watch">}
 */
export function turnEvents(opened) {
    return {
        watch(name, listener) {
            const session = opened(name);
            if (!session?.ws) throw new Error("the session isn't open");
            if (session.readonly) throw new Error("a delegate's turn is observed through its runner");

            // Subscribe and snapshot in the same tick. Each consumer gets
            // its own copy, including nested tool arguments. watchTurns
            // isolates exceptions in subsequent callbacks.
            const live = session.turnSnapshot();
            let prompt = live?.prompt ?? "";
            const dispose = session.watchTurns((update) => {
                if (update.type === "started") prompt = update.prompt;
                // A wake learns its opening from the inbox after "started".
                if (update.type === "event" && session.prompt !== prompt) {
                    prompt = session.prompt;
                    listener({ ...structuredClone(update), prompt });
                } else listener(structuredClone(update));
            });
            try {
                listener({ type: "snapshot", live });
            } catch (error) {
                console.warn("a watcher of the session's turns failed:", error);
            }
            return dispose;
        },
    };
}
