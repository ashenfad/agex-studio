import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store } from "@agex-ts/world";
import { expect, it, vi } from "vitest";
import { ChatSession } from "./session.svelte.js";
import { openStore } from "./store.js";

vi.mock("./store.js", async (importOriginal) => ({ ...(await importOriginal()), openStore: vi.fn() }));

it("reads an earlier reply's part as it left it, and says so once that has expired", async () => {
    const store = await Store.open(new Memory());
    vi.mocked(openStore).mockResolvedValue(store);
    const ws = await store.open("s1");
    const session = new ChatSession("s1", { current: null, opened: () => undefined });
    await session.open(ws);
    const text = async (at) => new TextDecoder().decode(await session.readPart("/workspace/chart.html", at));
    const heads = [];
    for (const version of ["one", "two", "three"]) {
        await ws.files.write("chart.html", version);
        heads.push(ws.head);
    }
    expect(await text(heads[1])).toBe("two");
    await store.expire({ olderThan: 0, minAge: 0 });
    await expect(text(heads[0])).rejects.toThrow("this version is too old to open");
    expect(await text(null)).toBe("three");
    await expect(session.readPart("/workspace/none", null)).rejects.not.toThrow("too old");
    await session.close();
});
