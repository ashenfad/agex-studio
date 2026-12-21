import { expect, it } from "vitest";
import { filePreview } from "./file-preview.js";

it.each(["page.html", "diagram.svg", "notes.md", "png"])("keeps %s as inert text", (path) => {
    const text = '<script>alert(1)</script><img src="https://example.org/"> 你好';
    expect(filePreview(path, new TextEncoder().encode(text))).toEqual({ text });
});

it("assigns only a known raster type to an image preview", async () => {
    const bytes = Uint8Array.of(255, 216, 255, 217);
    const { image } = filePreview("photo.JPG", bytes);
    expect(image.type).toBe("image/jpeg");
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(bytes);
});

it("handles empty, binary and oversized files without rendering junk", () => {
    expect(filePreview("empty", new Uint8Array())).toEqual({ text: "" });
    expect(filePreview("file", Uint8Array.of(0)).message).toMatch(/Binary/);
    expect(filePreview("file", Uint8Array.of(255)).message).toMatch(/UTF-8/);
    expect(filePreview("large.txt", new Uint8Array(2 ** 21)).message).toMatch(/too large/);
    expect(filePreview("large.png", new Uint8Array(2 ** 24)).message).toMatch(/too large/);
});
