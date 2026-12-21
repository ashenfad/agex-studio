// In-memory GitHub Contents API shared by Node and Playwright Spokes.
// Deliberately omit headers and bodies from the request log.
export function githubFixture(repo = "owner/pairing") {
    const base = "https://api.github.com/repos/" + repo;
    const ref = "/git/ref/heads/studio-signaling";
    const path = "/contents/studio-signaling.json";
    let branch = false;
    let file;
    const fixture = {
        requests: [],
        offline: false,
        private: true,
        async fetch(url, init) {
            const { method } = init;
            if (!url.startsWith(base)) throw new Error("Unexpected repository");
            const endpoint = url.slice(base.length);
            fixture.requests.push({ method, path: endpoint });
            if (fixture.offline) throw new Error("Offline");
            const headers = new Headers(init.headers);
            if (!/^Bearer .+/.test(headers.get("authorization"))) return new Response(null, { status: 401 });
            const missing = () => new Response(null, { status: 404 });
            switch (method + " " + endpoint) {
                case "GET ":
                    return Response.json({ private: fixture.private, visibility: fixture.private ? "private" : "public" });
                case "GET " + ref:
                    return branch ? Response.json({}) : missing();
                case "GET /commits?per_page=1":
                    return Response.json([{ sha: "0".repeat(40) }]);
                case "POST /git/refs": {
                    const { ref, sha } = JSON.parse(init.body);
                    if (ref !== "refs/heads/studio-signaling" || sha !== "0".repeat(40)) return missing();
                    branch = true;
                    return Response.json({}, { status: 201 });
                }
                case "GET " + path + "?ref=studio-signaling": {
                    if (!file) return missing();
                    const etag = '"' + file.sha + '"';
                    if (headers.get("if-none-match") === etag) return new Response(null, { status: 304 });
                    return Response.json(file, { headers: { etag } });
                }
                case "PUT " + path: {
                    const body = JSON.parse(init.body);
                    if (!branch || body.branch !== "studio-signaling") return missing();
                    if (body.sha !== file?.sha) return new Response(null, { status: 409 });
                    const content = body.content.replace(/.{60}/g, "$&\n");
                    file = {
                        type: "file", encoding: "base64", content, size: atob(content).length,
                        sha: fixture.requests.length.toString(16).padStart(40, "0"),
                    };
                    return Response.json({});
                }
                default:
                    throw new Error("Unexpected GitHub request");
            }
        },
        async route(route) {
            const request = route.request();
            if (fixture.offline) return route.abort();
            const response = await fixture.fetch(request.url(), {
                method: request.method(), headers: request.headers(), body: request.postData(),
            });
            return route.fulfill({
                status: response.status, body: await response.text(),
                headers: {
                    ...Object.fromEntries(response.headers),
                    "access-control-allow-origin": "*",
                    "access-control-expose-headers": "ETag",
                },
            });
        },
    };
    return fixture;
}
