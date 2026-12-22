// Mount the Studio chat with only the saved record, no Hub to ask.
import { mount } from "svelte";
import { HubDrafts } from "../../src/lib/hub/drafts.svelte.js";
import { HubSession } from "../../src/lib/hub/hub-session.svelte.js";
import Chat from "../../src/lib/Chat.svelte";

export function mountReplica() {
    const parts = [
        { kind: "thinking", text: 'Grouped thought ![pixel](https://example.org/test) <button>Unsafe</button>' },
        { kind: "tool_call", callId: "t", name: "terminal", args: { command: "ls" } },
        { kind: "text", text: 'Stored reply <style>body{display:none}</style><img src="/test">' },
    ];
    const runs = [{ runId: "saved", status: "completed", messages: [{ role: "assistant", parts }] }];
    const draft = new HubDrafts().get("fixture", "chat");
    draft.text = "Unsent";
    const library = { runs: async () => runs, files: async () => [] };
    const sync = { remote: null, library, roster: { sessions: [] }, copies: [], refresh: async () => {} };
    const session = new HubSession({ name: "Fixture", sync }, "chat", draft);
    void session.load();
    mount(Chat, {
        target: document.body.appendChild(document.createElement("aside")),
        props: { session },
    });
}
