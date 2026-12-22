/**
 * The tools of a session's agent beside its workspace's own, and of its
 * delegates. `abilities.js` lists them for local Studio and the Hub.
 */

import { browserExtension } from "./browser-extension.svelte.js";
import { browserTool } from "./browser-tool.js";
import { keyRequests } from "./key-requests.svelte.js";
import { requestSecretTool } from "./request-secret.js";
import { requestSitesTool } from "./request-sites.js";
import { setVariablesTool } from "./set-variables.js";
import { testAppTool } from "./test-app.js";
import { vault } from "./vault.svelte.js";

/** @param {Parameters<typeof testAppTool>[0] & Parameters<typeof requestSecretTool>[0] & Parameters<typeof setVariablesTool>[0] & Parameters<typeof browserTool>[0]} session */
export const agentTools = (session) => [
    testAppTool(session),
    requestSecretTool(session, { vault, requests: keyRequests }),
    setVariablesTool(session),
    // the browser's tools only with the extension here to reach tabs through
    ...(browserExtension.status === "found" ? [requestSitesTool(session), browserTool(session)] : []),
];

/**
 * A delegate's, working in `ws`. It tests its own app, seeded with its top
 * session's storage, and drives a site step by step in its top session's
 * tabs. A key, a variable or a site it needs is refused: it says so in
 * its answer.
 *
 * @param {import("@agex-ts/world").Workspace} ws
 */
export function delegateTools(ws) {
    const session = { name: ws.session, delegate: true };
    return [
        testAppTool({ ws, name: ws.session.split(".")[0] ?? ws.session, delegate: true }),
        requestSecretTool(session, { vault, requests: keyRequests }),
        setVariablesTool(session),
        ...(browserExtension.status === "found" ? [requestSitesTool(session), browserTool(session)] : []),
    ];
}
