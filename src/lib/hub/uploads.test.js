import { expect, it } from "vitest";
import { UPLOAD_LIMIT, stagedUploads, uploadParts, uploadProblem } from "./uploads.js";

const MB = 1024 * 1024;

it("says what a Hub won't take", () => {
    expect(uploadProblem([{ name: "a", size: UPLOAD_LIMIT }])).toBe("");
    expect(uploadProblem([{ name: "a", size: UPLOAD_LIMIT + 1 }])).toMatch(/^“a” is 50\.0 MB\. A Hub takes up to 50 MB/);
    expect(uploadProblem(Array(501).fill({ name: "a", size: 0 }))).toMatch(/501 files/);
    expect(uploadProblem([{ name: "x".repeat(256), size: 1 }])).toMatch(/too long a name/);
});

it("sends no more of a buffer than its own part", () => {
    const parts = [...uploadParts([{ bytes: new Uint8Array(new ArrayBuffer(10), 4, 2) }, { bytes: new Uint8Array(MB + 1) }])];
    expect(parts.map((part) => part.buffer.byteLength)).toEqual([2, MB, 1]);
});

it("holds a bounded number of uploads, each by its session, up to the limit", async () => {
    const uploads = stagedUploads();
    const part = new Uint8Array(MB);
    for (const id of ["1", "2", "3", "4"]) uploads.add("one", id, part);
    expect(() => uploads.add("one", "5", part)).toThrow("Too many");
    await expect(uploads.take("two", "1", [{ name: "a", size: MB }])).rejects.toThrow("incomplete");
    expect((await uploads.take("one", "1", [{ name: "a", size: MB }]))[0].bytes).toHaveLength(MB);
    for (let i = 0; i < 49; i++) uploads.add("one", "2", part);
    expect(() => uploads.add("one", "2", part)).toThrow("too large");
    await expect(uploads.take("one", "2", [{ name: "a", size: UPLOAD_LIMIT }])).rejects.toThrow("incomplete");
});
