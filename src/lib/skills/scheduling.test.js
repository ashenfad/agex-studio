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
        const [create, edit, monitor] = [...guide.matchAll(/```sh\n([\s\S]+?)```/g)].map((match) => match[1]);
        const run = async (example) => {
            let out;
            for (const command of example.trim().split("\n")) {
                out = await ws.terminal(command);
                expect(out.exitCode, out.stderr).toBe(0);
            }
            return out.stdout;
        };
        await run(create);
        const before = await ws.files.readText("cron/standup.cron");
        expect(await run(edit)).toContain("30 9 * * 1-5");
        expect(await ws.files.readText("cron/standup.cron")).toBe(before.replace(/^0 9 /m, "30 9 "));
        await run(monitor);
        // Use the same feature check the guide recommends during the SDK rollout.
        const help = await run("ws-cron --help");
        if (help.includes("--until")) {
            const option = guide.match(/`(--until \+2h)`/)[1];
            await run(`ws-cron add --name bounded --every 5m ${option} 'echo ok'`);
            expect(await ws.files.readText("cron/bounded.cron")).toMatch(/until=\d{4}-.*Z/);
            expect((await run("ws-cron next bounded -n 5")).trim().split("\n")).toHaveLength(6);
        }
        const listing = await run("ws-cron ls");
        for (const name of ["review", "standup", "stock"]) expect(listing).toContain(name);
        const reminders = await run("ws-at -l");
        expect(reminders).toContain("review");
        expect(reminders).not.toContain("standup");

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
