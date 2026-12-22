/** An Anthropic-shaped endpoint's API root, ending in `/v1`, as the AI
 *  SDK takes it: `http://localhost:3456` and `http://localhost:3456/v1/`
 *  are both `http://localhost:3456/v1`.
 *  @param {string} url */
export function anthropicBaseUrl(url) {
    const trimmed = url.trim().replace(/\/+$/, "");
    return /\/v1$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
}

/**
 * `agex-studio:<session>:<first tool_use id>`, or null before the
 * conversation has one. A key must not span two histories (Meridian
 * refuses a key whose history stops matching), and the first tool_use
 * id is the provider's own, unique per generation and fixed once it is
 * in the history; a fold that rewrites the history drops it, and the
 * conversation after starts a fresh key. The opening request goes
 * untagged.
 *
 * @param {string} session
 * @param {unknown} body
 * @returns {string | null}
 */
export function conversationKey(session, body) {
    if (typeof body !== "string") return null;
    let messages;
    try {
        messages = JSON.parse(body).messages;
    } catch {
        return null;
    }
    if (!Array.isArray(messages)) return null;
    for (const message of messages) {
        if (message?.role !== "assistant" || !Array.isArray(message.content)) continue;
        for (const part of message.content) {
            if (part?.type === "tool_use" && typeof part.id === "string") {
                return `agex-studio:${session}:${part.id}`;
            }
        }
    }
    return null;
}
