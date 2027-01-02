/** Sleep `ms`, or until `signal` aborts: then throw its reason.
 *  @param {number} ms @param {AbortSignal | null} signal @returns {Promise<void>} */
export function napUnlessStopped(ms, signal) {
    if (signal === null) return new Promise((r) => setTimeout(r, ms));
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const stop = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", stop);
            resolve();
        }, ms);
        signal.addEventListener("abort", stop, { once: true });
    });
}
