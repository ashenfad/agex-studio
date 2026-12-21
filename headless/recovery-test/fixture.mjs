import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import { openRuntime } from "../runtime.mjs";

export const name = "home";
export const prompt = "Finish the report";
export const requestId = "lost-ack";
export const sent = (dir) => join(dir, "messages");
export const reply = (fields) => ({
    kind: "model", text: "", thinking: "", tool_calls: [], fail: "", input_tokens: 0, ...fields,
});

// Keep a receipt outside the workspace, as a real remote service would.
// A process can die after a send succeeds but before its response arrives.
export async function start(handle, model, afterSend) {
    const tool = {
        name: "send_report",
        description: "Send the report",
        parameters: { type: "object", properties: {} },
        async call() {
            await appendFile(sent(handle.directory), "sent\n");
            if (afterSend) await afterSend();
            return { text: "sent", images: [], isError: false };
        },
    };
    const runner = {
        worker: { target: "browser", url: "reject", factory: async () => { throw new Error("unexpected code execution"); } },
    };
    const runtime = await openRuntime({ ...handle, model, runner, browser: { tools: () => [tool] } });
    await runtime.studio.hub.openSession(name);
    return runtime;
}
