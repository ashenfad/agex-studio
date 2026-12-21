// Mount the Studio pane with only the saved record, no local session.
import { mount } from "svelte";
import HubChat from "../../src/lib/hub/HubChat.svelte";

export function mountReplica() {
    const parts = [
        { kind: "thinking", text: 'Grouped thought ![pixel](https://example.org/test) <button>Unsafe</button>' },
        { kind: "tool_call", callId: "t", name: "terminal", args: { command: "ls" } },
        { kind: "text", text: 'Stored reply <style>body{display:none}</style><img src="/test">' },
    ];
    const runs = [{ runId: "saved", status: "completed", messages: [{ role: "assistant", parts }] }];
    mount(HubChat, {
        target: document.body.appendChild(document.createElement("aside")),
        props: { name: "chat", hub: null, draft: "Unsent", runs, refresh: async () => {} },
    });
}
