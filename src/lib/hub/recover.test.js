import { Repo, applyWire, walkDelta } from "@agex-ts/kvgit";
import { Memory } from "@agex-ts/kvgit/backends/memory";
import { MemoryDirectory, openDatabase, openLog } from "@agex-ts/kvsql";
import { expect, it, vi } from "vitest";
import { dbBranch } from "../app-db.js";
import { exportCheckpoint } from "./recover.js";

it("exports a rejected edit without moving the live database or staging any refs there", async () => {
    const id = "db-0123456789abcdef";
    const branch = dbBranch(id);
    const open = (repo) => openLog({ repo, branch, name: "events.db", dir: new MemoryDirectory() });
    const repo = await Repo.open(new Memory(), { codec: "bytes" });
    const other = await Repo.open(new Memory(), { codec: "bytes" });
    const host = await open(other);
    try {
        await host.query("CREATE TABLE events(id INTEGER PRIMARY KEY NOT NULL, title TEXT)");
        await host.query("INSERT INTO events VALUES (1, 'initial')");
        await host.flush();
        await applyWire(repo.store, walkDelta(other.store, { want: host.base }), { createBranch: branch });
        const db = await open(repo);
        try {
            await db.query("UPDATE events SET title = 'phone'");
            await db.flush();
            await host.query("UPDATE events SET title = 'desktop'");
            await host.flush();
            await applyWire(repo.store, walkDelta(other.store, { want: host.base }));
            expect((await db.rebase(host.base)).status).toBe("conflict");
            const { checkpoint } = await db.rebase(host.base, { keep: "theirs" });
            const handle = { repo, db, id, exclusive: vi.fn((fn) => fn()) };
            const create = vi.spyOn(repo.branches, "create");
            const tags = await repo.tags.entries();
            const bytes = await exportCheckpoint(handle, checkpoint.id);
            expect(handle.exclusive).toHaveBeenCalledTimes(1);
            expect(create).not.toHaveBeenCalled();
            expect(await repo.tags.entries()).toEqual(tags);
            expect(await repo.branches.list()).toEqual([branch]);
            expect(await repo.branches.get(branch)).toBe(host.base);
            expect((await db.query("SELECT title FROM events")).rows).toEqual([{ title: "desktop" }]);

            const file = await openDatabase(new MemoryDirectory(new Map([["saved.db", bytes]])), "saved.db");
            try {
                expect(file.db.selectValue("SELECT title FROM events")).toBe("phone");
                expect(file.db.selectValue("SELECT count(*) FROM sqlite_schema WHERE name LIKE '_kvsql%'")).toBe(0);
            } finally {
                file.close();
            }
            for (const key of [branch, host.base, checkpoint.commit, "__proto__", null]) {
                await expect(exportCheckpoint(handle, key)).rejects.toThrow("Unknown database checkpoint");
            }
        } finally {
            await db.close();
        }
    } finally {
        await host.close();
    }
});
