import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store, httpHost, inboxAlerts, runFire, scheduleCommands } from "@agex-ts/world";
import { expect, it } from "vitest";
import { SKILLS } from "./index.js";

it("previews the scheduling skill's stock check and wakes only on fresh availability", async () => {
    let available = 0;
    const http = httpHost({ fetch: async () => Response.json({ available }) });
    const store = await Store.open(new Memory());
    const ws = await store.open("shop", { profile: { commands: scheduleCommands(), hostObjects: { http }, skills: SKILLS } });
    try {
        // Exercise the examples as mounted, with no network or wall-clock waits.
        const guide = await ws.files.readText("skills/scheduling/SKILL.md");
        const script = guide.match(/```ts\n([\s\S]+?)```/)[1];
        await ws.files.write("stock.ts", script);
        const commands = guide.match(/^ws-(?:at --name|cron add) .+$/gm);
        for (const command of commands) {
            const out = await ws.terminal(command);
            expect(out.exitCode, out.stderr).toBe(0);
        }
        const listing = (await ws.terminal("ws-cron ls")).stdout;
        for (const name of ["review", "standup", "stock"]) expect(listing).toContain(name);

        const inbox = ws.inbox();
        const alert = inboxAlerts(inbox);
        let now = Math.floor(Date.now() / 1000);
        const check = () => {
            now += 300;
            return runFire(ws, "stock", { manual: true, now, alert });
        };
        expect(await check()).toMatchObject({ state: "ok", wake: false });
        available = 3;
        expect(await ws.terminal("ws-cron run stock")).toMatchObject({ exitCode: 0 });
        expect(await inbox.pending()).toEqual([]);
        expect(await check()).toMatchObject({ state: "ok", wake: true });
        expect((await inbox.pending()).map((note) => note.text.trim())).toEqual(["In stock now (3 available)"]);
        expect(await check()).toMatchObject({ state: "ok", wake: false });
        available = 0;
        expect(await check()).toMatchObject({ state: "ok", wake: false });
        available = 2;
        expect(await check()).toMatchObject({ state: "ok", wake: true });

        available = -1;
        expect(await check()).toMatchObject({ state: "failed", wake: true });
        expect((await ws.terminal("ws-cron log stock -n 5 --failed")).stdout).toContain("Invalid stock count");
    } finally {
        await ws.close();
    }
});
