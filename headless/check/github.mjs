// GitHub's gists as a Hub meets them, in memory.
import { randomBytes } from "node:crypto";

const hex = () => randomBytes(20).toString("hex");
const API = "https://api.github.com";

/** `scopes` is what the token may do, null for one that doesn't say.
 *  `before` runs ahead of each write's answer. */
export function fakeGitHub({ token = "gh-token", login = "ada", scopes = "gist, repo" } = {}) {
    /** @type {Map<string, { files: Record<string, { content: string }>, description: string, public: boolean, revisions: string[] }>} */
    const gists = new Map();
    const github = {
        gists, scopes, asked: [], before: async () => {},
        /** @param {string} url
         *  @param {{ method?: string, headers?: any, body?: any, signal?: AbortSignal }} [init] */
        async fetch(url, { method = "GET", headers = {}, body, signal } = {}) {
            const { origin, pathname } = new URL(url);
            if (origin !== API) throw new TypeError("fetch failed");
            github.asked.push(`${method} ${pathname}`);
            const answer = (status, value, extra = {}) => Response.json(value, { status, headers: extra });
            if (headers.Authorization !== `Bearer ${token}`) return answer(401, { message: "Bad credentials" });
            if (pathname === "/user") return answer(200, { login }, github.scopes === null ? {} : { "x-oauth-scopes": github.scopes });
            await Promise.race([github.before(), new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }))]);
            if (github.scopes !== null && !github.scopes.includes("gist")) return answer(404, { message: "Not Found" });
            const sent = JSON.parse(body);
            const id = method === "POST" ? hex() : pathname.split("/").at(-1);
            const was = gists.get(id);
            if (method === "PATCH" && !was) return answer(404, { message: "Not Found" });
            const gist = { ...was, ...sent, revisions: [hex(), ...was?.revisions ?? []] };
            gists.set(id, gist);
            return answer(method === "POST" ? 201 : 200, {
                id, owner: { login }, html_url: `https://gist.github.com/${login}/${id}`, history: gist.revisions.map(version => ({ version })),
            });
        },
        /** What a gist's file holds. */
        raw: id => Object.values(gists.get(id).files)[0].content,
    };
    return github;
}
