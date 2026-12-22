import { CALLS_LABEL, Inbox, Wake, renderNotes } from "@agex-ts/world";
import { describe, expect, it } from "vitest";
import { asOne, attachmentsOf, callEnd, gathered, notesIn, notesOf, openingNotes, sharesOf, withAttachments, withShares, wordsOf } from "./notes.js";

describe("attachments", () => {
    it("go first, for the agent, and come back off for the chat", () => {
        const text = withAttachments("Chart it.", ["/workspace/uploads/a.csv", "/workspace/uploads/b.png"]);
        expect(text).toBe('[attached: ["/workspace/uploads/a.csv","/workspace/uploads/b.png"]]\nChart it.');
        expect(attachmentsOf(text)).toEqual({ paths: ["/workspace/uploads/a.csv", "/workspace/uploads/b.png"], text: "Chart it." });
        expect(withAttachments("Hi", [])).toBe("Hi");
        expect(attachmentsOf("Hi [attached: x]")).toEqual({ paths: [], text: "Hi [attached: x]" });
        expect(attachmentsOf("[attached: not json]\nHi")).toEqual({ paths: [], text: "[attached: not json]\nHi" });
    });

    it("read back names with commas, brackets and line breaks whole", () => {
        const odd = ["/workspace/uploads/Smith, Jane.csv", "/workspace/uploads/a]b [c].txt", "/workspace/uploads/two\nlines.md"];
        const text = withAttachments("Merge these.\n[attached: no]", odd);
        expect(text.split("\n")[0]?.startsWith("[attached: [")).toBe(true);
        expect(attachmentsOf(text)).toEqual({ paths: odd, text: "Merge these.\n[attached: no]" });
    });

    it("of several messages go first when they're sent as one, once each", () => {
        const tab = { tab: 3, title: "Inbox", url: "https://mail.test/", domain: "mail.test", acts: true };
        const texts = ["Start here.", withAttachments("Then this.", ["/a", "/b"]), withAttachments(withShares("", [tab]), ["/b", "/c"])];
        expect(gathered(texts)).toEqual({ words: ["Start here.", "Then this."], paths: ["/a", "/b", "/c"], shares: [tab] });
        expect(asOne(texts)).toBe(withAttachments(withShares("Start here.\n\nThen this.", [tab]), ["/a", "/b", "/c"]));
        expect(asOne(["One", "Two"])).toBe("One\n\nTwo");
    });
});

describe("notes delivered with a result", () => {
    it("come apart from the result, the person's and the mechanism's", async () => {
        const inbox = new Inbox();
        await inbox.put("Use blue, not red.\n\nAnd bigger.");
        await inbox.put("Found three facts.", { kind: "mechanism", label: "delegate lead.scout" });
        const result = `wrote app/main.js${renderNotes(await inbox.drain())}`;
        expect(notesIn(result)).toEqual({
            bare: "wrote app/main.js",
            notes: [
                { kind: "principal", label: "", text: "Use blue, not red.\n\nAnd bigger." },
                { kind: "mechanism", label: "delegate lead.scout", text: "Found three facts." },
            ],
        });
    });

    it("leave a result without any as it is", () => {
        expect(notesIn("ok\n---- inbox ----\nnot a block")).toEqual({ bare: "ok\n---- inbox ----\nnot a block", notes: [] });
    });
});

describe("notes delivered apart", () => {
    it("come back whole from a message of their own, every kind", async () => {
        const inbox = new Inbox();
        await inbox.put("Use blue.\n\nAnd bigger.");
        await inbox.put("Found three facts.", { kind: "mechanism", label: "delegate lead.scout" });
        await inbox.put("build #7 finished", { kind: "mechanism", label: "ws-ps" });
        await inbox.put("deploy failed", { kind: "event", label: "ci" });
        expect(notesOf(renderNotes(await inbox.drain(), undefined, { marked: false }))).toEqual([
            { kind: "principal", label: "", text: "Use blue.\n\nAnd bigger." },
            { kind: "mechanism", label: "delegate lead.scout", text: "Found three facts." },
            { kind: "mechanism", label: "ws-ps", text: "build #7 finished" },
            { kind: "event", label: "ci", text: "deploy failed" },
        ]);
    });

    it("are none in a message that doesn't open on a frame", () => {
        expect(notesOf("Chart the sales")).toBeNull();
        expect(notesOf("Look at this:\n[message from the person you are working for — it is NOT part of any tool's output]\nhi")).toBeNull();
    });
});

describe("tabs a message shares", () => {
    const shares = [
        { tab: 9, title: 'Inbox "3" ] [new', url: "https://mail.example/inbox", domain: "mail.example", acts: true },
        { tab: 4, title: "Order", url: "https://shop.example/o?id=1", domain: "shop.example", acts: false },
    ];

    it("are named first, a line each, after the files attached, and read back whole", () => {
        const message = withAttachments(withShares("Summarize this", shares), ["/workspace/uploads/a.pdf"]);
        expect(message).toBe(
            '[attached: ["/workspace/uploads/a.pdf"]]\n' +
                '[shared tab 9: "Inbox \\"3\\" ] [new" · https://mail.example/inbox; you may act in it while it\'s on mail.example]\n' +
                "[shared tab 4: \"Order\" · https://shop.example/o?id=1; read only while it's on shop.example]\n" +
                "Summarize this",
        );
        const { paths, text } = attachmentsOf(message);
        expect(paths).toEqual(["/workspace/uploads/a.pdf"]);
        expect(sharesOf(text)).toEqual({ shares, text: "Summarize this" });
        expect(wordsOf(message)).toBe("Summarize this");
    });

    it("are, in a message that came by voice, what the person said", () => {
        expect(wordsOf("[via: voice call]\nSam: Hi! What shall we build?\nPerson: A clock.\nPerson: A big one.")).toBe("A clock. A big one.");
    });

    it("leave a message that names none as it is", () => {
        expect(withShares("hi", [])).toBe("hi");
        expect(sharesOf("[shared tab x: nope]\nhi")).toEqual({ shares: [], text: "[shared tab x: nope]\nhi" });
    });
});

describe("the end of a call that ran on in the background", () => {
    it("is read off its note: the call, how it ended, after how long, and what it returned", () => {
        expect(callEnd("Call t3 (test_app: click #go, screenshot) finished after 42 s. Its result:\nread #n → 2\nscreenshot 1: attached")).toEqual({
            id: "t3",
            tool: "test_app",
            command: "click #go, screenshot",
            how: "finished",
            took: "42 s",
            body: "read #n → 2\nscreenshot 1: attached",
            held: null,
        });
        expect(callEnd("Call t4 (test_app: live: read (#n)) ended with an error after 1.5 s. Its result:\nno #n")).toMatchObject({
            command: "live: read (#n)",
            how: "error",
            took: "1.5 s",
            body: "no #n",
        });
        expect(callEnd("Call t5 (test_app: wait 60000) was stopped after 12 s. Its result:\n")).toMatchObject({ how: "stopped", body: "" });
        expect(callEnd("Call t6 (test_app: click #go) failed after 3.0 s and returned no result: TypeError: no frame")).toMatchObject({
            how: "failed",
            body: "TypeError: no frame",
        });
        expect(callEnd("build #7 finished")).toBeNull();
    });

    it("names the session a call run on a fork keeps its change on, when it no longer applied", () => {
        const text =
            "Call t2 (terminal: npm run build) ended with an error after 14 s. Its result:\nbuilt\n" +
            "[this call's changes were NOT applied to the workspace: /workspace/app/main.js changed in the workspace since the call began. They are held on session demo.call-3fa2c1.]";
        expect(callEnd(text)).toMatchObject({ how: "error", held: "demo.call-3fa2c1" });
        expect(callEnd("Call t3 (run_ts: build()) finished after 2.0 s. Its result:\nok")).toMatchObject({ held: null });
    });

    it("comes apart from what else woke the session, and what the person said beside it", async () => {
        const inbox = new Inbox();
        await inbox.put("Call t3 (test_app: click #go) finished after 42 s. Its result:\nok", { kind: "mechanism", label: CALLS_LABEL, call: "t3" });
        await inbox.put("deploy failed", { kind: "event", label: "ci" });
        const wake = new Wake(3);
        wake.heard();
        const [woken] = await wake.take(inbox, await wake.next(inbox));
        expect(openingNotes(woken)).toEqual({
            said: "",
            notes: [
                { kind: "mechanism", label: CALLS_LABEL, text: "Call t3 (test_app: click #go) finished after 42 s. Its result:\nok" },
                { kind: "event", label: "ci", text: "deploy failed" },
            ],
        });

        await wake.ended("completed");
        await inbox.put("Call t4 (test_app: read #n) finished after 2.0 s. Its result:\n2", { kind: "mechanism", label: CALLS_LABEL, call: "t4" });
        await inbox.put("And make it blue.");
        const [spoke] = await wake.take(inbox, await wake.next(inbox));
        expect(openingNotes(spoke)).toEqual({
            said: "And make it blue.",
            notes: [{ kind: "mechanism", label: CALLS_LABEL, text: "Call t4 (test_app: read #n) finished after 2.0 s. Its result:\n2" }],
        });
        expect(openingNotes("Chart the sales")).toBeNull();
    });

    it("leaves a message that only quotes the inbox's mark as the person's", () => {
        expect(openingNotes("---- inbox ----\nPlease explain this log format.")).toBeNull();
        expect(openingNotes("What is this?\n---- inbox ----\nsome log line\n---- /inbox:40 ----")).toBeNull();
        expect(openingNotes("see `---- inbox ----` in the docs")).toBeNull();
    });
});
