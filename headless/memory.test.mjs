import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { browsersIn, heldBy, MemoryLog, readFootprints, readMemoryLog, summary, watchMemory } from "./memory.mjs";

function folder() {
    const at = mkdtempSync(join(tmpdir(), "hub-memory-"));
    onTestFinished(() => rmSync(at, { recursive: true, force: true }));
    return at;
}

it("reads what a Mac says each process holds, and the most it held", () => {
    const text = `======
chrome-headless-shell [51942]: 64-bit    Footprint: 4935000000 B (16384 bytes per page)
======

Auxiliary data:
    phys_footprint: 4935032768 B
    phys_footprint_peak: 5000000000 B

zsh [7]: 64-bit    Footprint: 2294168 B (16384 bytes per page)
`;
    expect([...readFootprints(text)]).toEqual([[51942, { now: 4935000000, peak: 5000000000 }], [7, { now: 2294168, peak: 2294168 }]]);
});

it.runIf(["darwin", "linux"].includes(process.platform))("reads this process, and leaves out one that's gone", async () => {
    const held = await heldBy([process.pid, 2 ** 22 + 5]);
    expect([...held.keys()]).toEqual([process.pid]);
    expect(held.get(process.pid).now).toBeGreaterThan(20e6);
    expect(held.get(process.pid).peak).toBeGreaterThanOrEqual(held.get(process.pid).now);
});

it("finds this process's browsers and what's in them, and no one else's", () => {
    const ps = `
  100     1 node headless/cli.mjs serve
  200   100 /x/Google Chrome for Testing --user-data-dir=/hub/browser/profile --load-extension=/a
  201   200 /x/Helper --type=gpu-process --user-data-dir=/hub/browser/profile
  202   201 /x/Helper --type=renderer
  300     1 /x/Chrome --user-data-dir=/theirs
  400   100 git status`;
    expect(browsersIn(ps, 100)).toEqual([{ pid: 200, command: expect.stringContaining("--load-extension"), pids: [200, 201, 202] }]);
});

it("keeps its log for the owner alone, and starts another when it's long", async () => {
    const at = folder();
    const log = new MemoryLog(at);
    log.write("hub", { hub: 1 });
    await log.close();
    expect(statSync(join(at, "memory.jsonl")).mode & 0o777).toBe(0o600);
    writeFileSync(join(at, "memory.jsonl"), readFileSync(join(at, "memory.jsonl"), "utf8") + "{half");
    writeFileSync(join(at, "memory.jsonl"), readFileSync(join(at, "memory.jsonl"), "utf8") + " ".repeat(4_000_000) + "\n");
    const next = new MemoryLog(at);
    next.write("hub", { hub: 2 });
    await next.close();
    expect(readdirSync(at).sort()).toEqual(["memory.jsonl", "memory.old.jsonl"]);
    expect((await readMemoryLog(at)).map(({ hub }) => hub)).toEqual([1, 2]);
    expect(await readMemoryLog(folder())).toEqual([]);
});

it("doesn't fail when it can't be written", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    onTestFinished(() => warn.mockRestore());
    const log = new MemoryLog("/absent/hub");
    log.write("hub", {});
    await log.close();
    expect(warn).toHaveBeenCalledOnce();
});

it("looks every time while the Hub is busy, and now and then when it isn't", async () => {
    let busy = false;
    const lines = [];
    const stop = watchMemory({ log: { write: (kind, entry) => lines.push(entry) }, names: () => new Map(), state: () => ({ busy, sessions: 2 }), every: 100, quiet: 1000 });
    onTestFinished(stop);
    await vi.waitFor(() => expect(lines).toHaveLength(1), 5000);
    expect(lines[0]).toMatchObject({ busy: false, sessions: 2, heap: expect.any(Number), browsers: [] });
    busy = true;
    await vi.waitFor(() => expect(lines.length).toBeGreaterThan(2), 5000);
});

it("sums it up", () => {
    expect(summary([])).toContain("Nothing recorded yet");
    const at = "2026-12-29T18:00:00.000Z";
    const text = summary([
        { at, kind: "hub", hub: 400e6, browsers: [{ name: "tests", held: 5e9 }] },
        { at, kind: "test", session: "home", ahead: true, used: true, seconds: 12, open: 1, before: 100e6, after: 1.3e9, canvases: 2, largest: "1440×1000" },
        { at, kind: "test", session: "calm", seconds: 2, open: 0, before: 100e6, after: 101e6 },
        { at, kind: "closed", name: "tests", why: "large", freed: 1.4e9, pages: 9, minutes: 12 },
        { at, kind: "breakdown", name: "tests", gpu: 1.3e9, parts: [["ioaccelerator", 1.2e9]] },
        { at, kind: "hub", hub: 300e6, browsers: [{ name: "connections", held: 90e6 }] },
    ]);
    expect(text).toContain("The Hub itself: 300 MB (at most 400 MB)");
    expect(text).toContain("Device connections: 90 MB (at most 90 MB)");
    expect(text).toContain("of 2\n");
    expect(text).toContain("+1.2 GB to 1.3 GB  home: 12s, set up ahead, 2 3D canvases up to 1440×1000, with 1 page still open");
    expect(text).toContain("With no app test open, their browser held at most 101 MB, after calm");
    expect(text).not.toContain("  calm:");
    expect(text).toContain("App tests: 1.4 GB freed, grown too large, after 9 pages in 12 min");
    expect(text).toContain("1.2 GB  ioaccelerator");
});
