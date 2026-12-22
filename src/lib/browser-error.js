/** A refusal from the extension, or the port failing: `code` as the
 *  protocol's (`not-granted`, `stale`, ...), or `absent` and
 *  `disconnected` from this side. */
export class ExtensionError extends Error {
    /** @param {string} code @param {string} message */
    constructor(code, message) {
        super(message);
        this.name = "ExtensionError";
        this.code = code;
    }
}
