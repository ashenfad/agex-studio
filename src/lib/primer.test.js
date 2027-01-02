import { describe, expect, it } from "vitest";
import { primer } from "./primer.js";
import { primerFor } from "./primer-text.js";
import { DEFAULTS } from "./settings.js";

describe("primer", () => {
    it("offers web and media on an OpenRouter key, and pdf always", () => {
        const text = primer({ ...DEFAULTS, routerKey: "sk-test" });
        expect(text).toContain("await web.search(query)");
        expect(text).toContain("media.image({ prompt, path })");
        expect(text).toContain("await pdf.pages(path)");
        expect(text).not.toContain("no OpenRouter key");
        expect(text).not.toContain("takes no images");
    });

    it("tells the agent to link a file by its workspace path", () => {
        expect(primer(DEFAULTS)).toContain("[the plan](/workspace/notes/plan.md)");
    });

    it("points to scheduling and explains browser timing only when given a clock", () => {
        expect(primer(DEFAULTS)).not.toMatch(/scheduling skill|ws-at|ws-cron/);
        const text = primer(DEFAULTS, { schedules: true });
        expect(text).toContain("read the scheduling skill");
        expect(text).toContain("must stay open in a Studio tab");
        expect(text).toContain("browser timers can run late");
    });

    it("points the agent at the delegation skill before it splits work", () => {
        const text = primer(DEFAULTS);
        expect(text).toContain("read the delegation skill");
        expect(text).toContain("ws-sessions ask --name");
        expect(text).toContain("ws-git tag --store");
        expect(text).not.toContain("`sessions` tool");
    });

    it("tells a session of the others, and not its delegates", () => {
        expect(primer(DEFAULTS)).toContain("ws-sessions send");
        expect(primer(DEFAULTS, { delegate: true })).not.toMatch(/ws-sessions (send|directory)/);
    });

    it("tells the agent it has no keys, never to take one in the chat, and how it reaches the network", () => {
        const text = primer(DEFAULTS);
        expect(text).toContain("Never ask the person to type it into the chat");
        expect(text).toContain("whoever uses it types their own");
        expect(text).toContain("(CORS) can't be reached from here");
        expect(text).not.toMatch(/request_secret|secret\('NAME'\)/);
    });

    it("tells the agent to keep public configuration in variables, set with set_variables, never a key", () => {
        const text = primer(DEFAULTS);
        expect(text).toContain("set them with set_variables");
        expect(text).toContain("`window.env.NAME`");
        expect(text).toContain("a secret (an API token, a password: anything that must stay private) is never a variable");
        expect(text).toContain("a key made to be public, like that anon key, is");
    });

    it("tells the agent it can draw a diagram in a mermaid block", () => {
        expect(primer(DEFAULTS)).toContain("```mermaid block in your reply");
    });

    it("tells a Hub's agent the same of links and diagrams", () => {
        const text = primerFor({ hub: true, hosts: [], tools: [] });
        expect(text).toContain("[the plan](/workspace/notes/plan.md)");
        expect(text).toContain("```mermaid block in your reply");
    });

    it("tells only a Hub's agent that /tmp isn't saved", () => {
        expect(primerFor({ hub: true, hosts: [], tools: [] })).toContain("in /tmp, which is always there");
        expect(primerFor({ hosts: [], tools: [] })).not.toContain("/tmp");
    });

    it("says web and media can't run without a key, and what to do without vision", () => {
        const text = primer({ ...DEFAULTS, accessMode: "custom", endpointKey: "k", vision: false });
        expect(text).not.toContain("await web.search");
        expect(text).toContain("the settings hold no OpenRouter key");
        expect(text).toContain("await pdf.pages(path)");
        expect(text).toContain("takes no images");
    });

    it("explains voice messages once a session has them, and the call and say only while one runs", () => {
        expect(primer(DEFAULTS)).not.toContain("[via: voice call]");
        const heard = primer(DEFAULTS, { heard: true });
        expect(heard).toContain("starts with `[via: voice call]`");
        expect(heard).toContain("`Voice` is the assistant they talked with on the call");
        expect(heard).toContain("not someone you work for or write to");
        expect(heard).not.toContain("goes through `say`");
        const onCall = primer(DEFAULTS, { voice: "Meridian" });
        expect(onCall).toContain("starts with `[via: voice call]`");
        expect(onCall).toContain("The person is on a voice call with Meridian right now");
        expect(onCall).toContain("goes through `say`, which Meridian tells them");
        expect(onCall).toContain("Use `say` to answer a spoken question");
        expect(onCall).toContain("Your final reply stays on screen");
    });

    it("offers web and media beside a model of the person's own, given an OpenRouter key", () => {
        const text = primer({ ...DEFAULTS, accessMode: "custom", baseUrl: "http://localhost:3456", routerKey: "sk-or-k" });
        expect(text).toContain("await web.search");
        expect(text).not.toContain("the settings hold no OpenRouter key");
    });
});
