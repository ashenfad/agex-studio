import { describe, expect, it, vi } from "vitest";
import { ChatSession } from "../session.svelte.js";
import { sendDraft } from "../send-draft.js";
import { Spoke } from "./spoke.svelte.js";

function connect(live = null) {
    let tell;
    const leave = vi.fn();
    const hub = {
        watch(name, listener) {
            tell = listener;
            listener({ type: "snapshot", live });
            return leave;
        },
        getRuns: vi.fn(),
        send: vi.fn(),
        stop: vi.fn(),
    };
    const view = new Spoke(hub, "one");
    const detach = view.watch();
    return { view, hub, tell, leave, detach };
}

const run = { runId: "r1", status: "completed", messages: [] };
const ended = { type: "ended", status: "completed", reply: "Done", error: null };

describe("the chat Spoke", () => {
    it("continues a live tool from a snapshot and replaces it with its record once", async () => {
        const { view, hub, tell } = connect({
            prompt: "list files",
            events: [
                { kind: "RunStarted", runId: "r1" },
                { kind: "ToolStarted", callId: "t", name: "terminal", args: { command: "ls" } },
            ],
        });
        hub.getRuns.mockResolvedValue([run]);
        await view.refresh();
        expect(view.runs).toEqual([]);
        expect(view.prompt).toBe("list files");
        tell({ type: "event", event: { kind: "ToolEnded", callId: "t", name: "terminal", result: "one", isError: false } });
        for (const text of ["Do", "ne"]) tell({ type: "event", event: { kind: "TextDelta", text } });
        expect(view.live).toMatchObject([{ kind: "tool", result: "one" }, { kind: "text", text: "Done" }]);
        tell(ended);
        expect(view.busy).toBe(true);
        await vi.waitFor(() => expect(view.busy).toBe(false));
        expect(view.runs).toEqual([run]);
        expect(view.live).toEqual([]);
    });

    it("ignores a late history read and keeps a new turn visible when the previous one lands", async () => {
        const { view, hub, tell, leave, detach } = connect();
        const first = Promise.withResolvers();
        hub.getRuns.mockReturnValueOnce(first.promise).mockResolvedValueOnce([run]);
        const loading = view.refresh();
        tell({ type: "started", prompt: "one" });
        tell(ended);
        tell({ type: "started", prompt: "" });
        tell({ type: "event", prompt: "wake", event: { kind: "TextDelta", text: "two" } });
        await vi.waitFor(() => expect(view.runs).toEqual([run]));
        first.resolve([]);
        await loading;
        expect(view.runs).toEqual([run]);
        expect(view.prompt).toBe("wake");
        expect(view.busy).toBe(true);
        expect(view.live[0].text).toBe("two");
        detach();
        expect(leave).toHaveBeenCalledOnce();
        expect(hub.stop).not.toHaveBeenCalled();
    });

    it("allows retrying a failed history read and ignores reads after disposal", async () => {
        const { view, hub, detach } = connect();
        hub.getRuns.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce([run]).mockResolvedValueOnce([]);
        await view.refresh();
        expect(view.problem).toBe("offline");
        await view.refresh();
        expect(view.problem).toBe("");
        const late = view.refresh();
        detach();
        await late;
        expect(view.runs).toEqual([run]);
    });

    it("restores a refused draft to the original chat alongside newer typing, files and tabs", async () => {
        const { view, hub, detach } = connect();
        const source = new ChatSession("one", {});
        const tab = { tab: 2, title: "Site", url: "https://example.org/", domain: "example.org", acts: false };
        const shares = { told: vi.fn(), untell: vi.fn() };
        source.draft = "look";
        source.attached = ["uploads/a.txt"];
        source.sharedTabs = [tab];
        const admit = Promise.withResolvers();
        hub.send.mockReturnValueOnce(admit.promise);
        const sending = sendDraft(view, source, shares);
        expect(source.draft).toBe("");
        expect(hub.send).toHaveBeenCalledWith("one", expect.stringContaining("uploads/a.txt"));
        source.draft = "also";
        detach();
        admit.resolve({ type: "not-sent", message: "offline" });
        await sending;
        expect(source.draft).toBe("look\n\nalso");
        expect(source.attached).toEqual(["uploads/a.txt"]);
        expect(source.sharedTabs).toEqual([tab]);
        expect(shares.untell).toHaveBeenCalledWith("one", [tab]);
        expect(source.composerProblem).toBe("offline");
    });

    it("leaves uncertain input sent and stops only the named turn", async () => {
        const { view, hub } = connect();
        const source = new ChatSession("one", {});
        source.draft = "hello";
        hub.send.mockResolvedValueOnce({ type: "error", message: "lost reply" });
        await sendDraft(view, source, { told: vi.fn() });
        expect(source.draft).toBe("");
        expect(source.composerProblem).toBe("lost reply");
        await view.stop();
        expect(hub.stop).toHaveBeenCalledWith("one");
    });
});

it("refreshes a replica in place and hides any record still being streamed", async () => {
    const live = { prompt: "Resume", events: [{ kind: "RunStarted", runId: "r1" }] };
    let tell;
    const leave = vi.fn();
    const hub = {
        getRuns: vi.fn(),
        watch(name, listener) {
            tell = listener;
            listener({ type: "snapshot", live });
            return leave;
        },
    };
    const sync = vi.fn();
    const view = new Spoke(hub, "one", sync);
    const detach = view.watch();
    await view.refresh();
    expect(view.ready).toBe(true);
    expect(view.visible([run])).toEqual([]);
    const pull = Promise.withResolvers();
    sync.mockReturnValueOnce(pull.promise);
    tell(ended);
    expect(view.visible([run])).toEqual([]);
    pull.resolve();
    await vi.waitFor(() => expect(view.visible([run])).toEqual([run]));
    expect(sync).toHaveBeenCalledTimes(2);
    expect(hub.getRuns).not.toHaveBeenCalled();
    detach();
    expect(leave).toHaveBeenCalledOnce();
});

it("keeps only the safe outage hint through the interrupted turn's refresh", async () => {
    const { view, hub, tell, detach } = connect();
    hub.getRuns.mockResolvedValue([{ ...run, status: "interrupted" }]);
    const hint = "ChatGPT plan access is temporarily unavailable. Try again later.";
    tell({ ...ended, status: "interrupted", error: "private: " + hint });
    await vi.waitFor(() => expect(view.ready).toBe(true));
    expect(view.recovery).toBe(hint);
    tell({ type: "started", prompt: "retry" });
    expect(view.recovery).toBe("");
    detach();
});
