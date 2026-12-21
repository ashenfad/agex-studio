import { collectAssets } from "../../src/lib/app-assets.js";
import { hasApp, readApp } from "../../src/lib/app-files.js";

const origin = "https://workspace.invalid";
const headers = {
    "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'",
    "X-Content-Type-Options": "nosniff",
};

export async function render(context, ws, size) {
    const app = await readApp(ws);
    if (!hasApp(app)) throw new Error("expected app/index.html or app/main.js");
    app.files["app/index.html"] ??= '<!doctype html><div id="app"></div><script type="module" src="./main.js"></script>';
    const { urls, assets } = collectAssets(app.binaries);
    await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin || route.request().method() !== "GET") return route.abort();
        let key;
        try {
            key = decodeURIComponent(url.pathname.slice(1)) || "index.html";
        } catch {
            return route.abort();
        }
        const path = "app/" + key;
        if (Object.hasOwn(app.files, path)) {
            const mime = { js: "text/javascript", mjs: "text/javascript", css: "text/css", html: "text/html", json: "application/json" };
            const ext = key.split(".").at(-1).toLowerCase();
            const type = Object.hasOwn(mime, ext) ? mime[ext] : "text/plain";
            return route.fulfill({ headers, contentType: type + "; charset=utf-8", body: app.files[path] });
        }
        if (Object.hasOwn(urls, key)) {
            const asset = assets[Number(urls[key].split(":")[1])];
            return route.fulfill({ headers, contentType: asset.type, body: Buffer.from(asset.bytes) });
        }
        return route.fulfill({ status: 404, body: "missing app file" });
    });
    const page = await context.newPage();
    await page.setViewportSize(viewport(size));
    await page.goto(origin + "/index.html");
    return page;
}

function viewport(size) {
    const presets = { desktop: [1280, 800], tablet: [768, 1024], mobile: [390, 844] };
    if (size === undefined) return { width: 800, height: 600 };
    const [width, height] = typeof size === "string" && Object.hasOwn(presets, size)
        ? presets[size] : [size?.width, size?.height];
    if (![width, height].every((n) => Number.isInteger(n) && n >= 200 && n <= 4000)) throw new Error("invalid viewport");
    return { width, height };
}

export async function appStep(page, action, key, images) {
    const arg = action[key];
    if (key === "viewport") return page.setViewportSize(viewport(arg));
    if (key === "reload" && arg === true) {
        await page.reload();
        return;
    }
    const target = typeof arg === "string" ? page.locator("css=" + arg).first() : null;
    if (key === "screenshot" && (target || arg === true)) {
        const shot = await (target ?? page).screenshot();
        images.push({ format: "png", data: shot.toString("base64") });
        return "image " + images.length;
    }
    if (!target) throw new Error("expected a CSS selector");
    switch (key) {
        case "click": return target.click();
        case "read": return action.prop === "value" ? target.inputValue() : target.innerText();
        case "type": return target.fill(action.value);
        case "select": return (await target.selectOption(action.value)).join(", ");
        case "waitFor": return target.waitFor({ state: "attached" });
        default: throw new Error("unsupported app action");
    }
}
