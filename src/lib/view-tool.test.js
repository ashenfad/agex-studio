import { describe, expect, it } from "vitest";
import { Layout } from "./layout.svelte.js";
import { viewTool } from "./view-tool.js";

/** A session's workspace holding `files`. @param {string[]} files */
function workspace(files) {
    return /** @type {any} */ ({
        session: "s1",
        files: {
            list: async () => files.map((f) => f.replace(/^app\//, "")),
            read: async () => new TextEncoder().encode("<!doctype html>"),
            readText: async () => "<!doctype html>",
        },
    });
}

/** @param {{ files?: string[], onScreen?: string | null, narrow?: boolean }} [opts] */
function setup({ files = ["app/index.html"], onScreen = "s1", narrow = false } = {}) {
    const layout = new Layout();
    layout.narrow = narrow;
    layout.setShowApp(false);
    const tool = viewTool({ name: "s1", ws: workspace(files) }, { layout, onScreen: async () => onScreen });
    return { layout, tool };
}

describe("the page's layout", () => {
    it("shows each view, and says which it shows", () => {
        const layout = new Layout();
        layout.show("split");
        expect([layout.view, layout.showApp, layout.fullscreen]).toEqual(["split", true, false]);
        layout.show("app");
        expect([layout.view, layout.fullscreen]).toEqual(["app", true]);
        layout.show("chat");
        expect([layout.view, layout.showApp, layout.fullscreen]).toEqual(["chat", false, false]);
    });

    it("shows one pane at a time on a narrow screen", () => {
        const layout = new Layout();
        layout.narrow = true;
        layout.show("split");
        expect([layout.view, layout.mobileView]).toEqual(["split", "app"]);
        layout.show("chat");
        expect(layout.mobileView).toBe("chat");
    });

    it("shows the app's pane for the app alone on a narrow screen", () => {
        const layout = new Layout();
        layout.narrow = true;
        layout.show("app");
        expect([layout.view, layout.fullscreen, layout.mobileView]).toEqual(["app", true, "app"]);
        layout.show("chat");
        expect([layout.view, layout.fullscreen, layout.mobileView]).toEqual(["chat", false, "chat"]);
    });

    it("closes the chat over a full-screen app first on Esc, and with full screen", () => {
        const layout = new Layout();
        layout.fullscreen = true;
        layout.chatOver = true;
        layout.escape();
        expect([layout.fullscreen, layout.chatOver]).toEqual([true, false]);
        layout.chatOver = true;
        layout.show("chat");
        expect([layout.fullscreen, layout.chatOver]).toEqual([false, false]);
        layout.fullscreen = true;
        layout.escape();
        expect(layout.fullscreen).toBe(false);
    });

    it("has the app's pane alone full screen, and on a narrow screen as the pane shown", () => {
        const layout = new Layout();
        layout.panes = 1;
        layout.show("split");
        expect(layout.appAlone).toBe(false);
        layout.show("app");
        expect(layout.appAlone).toBe(true);
        layout.show("chat");
        layout.narrow = true;
        expect(layout.appAlone).toBe(false);
        layout.show("split");
        expect(layout.appAlone).toBe(true);
        layout.show("app");
        expect(layout.appAlone).toBe(true);
        // no session, no pane: the page keeps its header
        layout.panes = 0;
        expect(layout.appAlone).toBe(false);
    });
});

describe("the workbench of a session with no app yet", () => {
    it("stays away until there's an app, then comes if the person has it", () => {
        const layout = new Layout();
        layout.setShowApp(true);
        layout.meet("new", false);
        expect(layout.view).toBe("chat");
        // half written, it waits for the turn to end
        layout.meet("new", true, false);
        expect(layout.view).toBe("chat");
        layout.meet("new", true);
        expect(layout.view).toBe("split");
        // an app deleted leaves it there
        layout.meet("new", false);
        expect(layout.view).toBe("split");
        layout.meet("busy", true, false);
        expect(layout.view).toBe("split");
    });

    it("comes when asked for, in that session alone", () => {
        const layout = new Layout();
        layout.setShowApp(false);
        layout.meet("new", false);
        layout.show("split");
        expect(layout.view).toBe("split");
        layout.meet("other", true);
        expect(layout.view).toBe("chat");
        layout.meet("new", false);
        expect(layout.view).toBe("split");
        layout.show("chat");
        layout.meet("new", true);
        expect(layout.view).toBe("chat");
        layout.part();
        expect(layout.showApp).toBe(false);
    });
});

describe("the view tool", () => {
    it("shows what it's asked for, in the session on screen", async () => {
        const { layout, tool } = setup();
        expect((await tool.call({ show: "app" })).text).toMatch(/^Now showing the app alone, full screen/);
        expect(layout.fullscreen).toBe(true);
        expect((await tool.call({ show: "split" })).text).toBe("Now showing the app beside the chat.");
        expect(layout.view).toBe("split");
        expect((await tool.call({ show: "split" })).text).toBe("Already showing the app beside the chat.");
    });

    it("leaves another session's view alone", async () => {
        const { layout, tool } = setup({ onScreen: "s2" });
        const out = await tool.call({ show: "app" });
        expect(out.isError).toBe(false);
        expect(out.text).toMatch(/looking at another session/);
        expect(layout.fullscreen).toBe(false);
    });

    it("shows no app full screen when there's none yet", async () => {
        const { layout, tool } = setup({ files: [] });
        const out = await tool.call({ show: "app" });
        expect(out.isError).toBe(true);
        expect(out.text).toMatch(/no app yet/);
        expect(layout.fullscreen).toBe(false);
    });

    it("says a narrow screen shows the app's pane for the two side by side", async () => {
        const { layout, tool } = setup({ narrow: true });
        expect((await tool.call({ show: "split" })).text).toMatch(/narrow/);
        expect(layout.mobileView).toBe("app");
    });

    it("refuses a view it doesn't know", async () => {
        const { tool } = setup();
        expect((await tool.call({ show: "sideways" })).isError).toBe(true);
    });
});
