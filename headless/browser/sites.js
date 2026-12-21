// Browsing starts with anonymous, static pages. The Hub fetches just the
// top-level document. Chromium renders it offline without running site JS.
import { resolve4 } from "node:dns/promises";
import { get } from "node:https";
import { BlockList, isIP } from "node:net";
import { granted, isDomain } from "../../src/lib/site-grants.js";

const special = new BlockList();
for (const cidr of [
    "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
    "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "192.168.0.0/16",
    "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/3",
]) {
    const [address, prefix] = cidr.split("/");
    special.addSubnet(address, Number(prefix));
}

export function checkSite(url, domains) {
    if (url.protocol !== "https:" || url.port || url.username || url.password || isIP(url.hostname) ||
        !isDomain(url.hostname) || url.hostname === "localhost" || url.hostname.endsWith(".localhost") ||
        !granted(url.href, domains.filter(isDomain))) throw new Error("requires a granted HTTPS site on port 443");
}

// Pin a public IPv4 destination on each hop. Never forward cookies, ambient
// proxy credentials, the agent's arbitrary request headers or a request body.
export async function documentFor(url, allowedSites, signal) {
    for (let hop = 0; hop < 6; hop++) {
        signal.throwIfAborted();
        checkSite(url, allowedSites());
        const address = (await resolve4(url.hostname)).find((ip) => isIP(ip) === 4 && !special.check(ip));
        if (!address) throw new Error("site has no public IPv4 address");
        signal.throwIfAborted();
        checkSite(url, allowedSites());
        const response = await new Promise((resolve, reject) => {
            get(url, {
                agent: false, signal, family: 4,
                lookup: (_host, _options, callback) => callback(null, address, 4),
            }, resolve).once("error", reject);
        });
        const { statusCode, headers } = response;
        try {
            if ([301, 302, 303, 307, 308].includes(statusCode) && headers.location) {
                url = new URL(headers.location, url);
                continue;
            }
            const mime = headers["content-type"]?.split(";")[0].trim().toLowerCase();
            if (statusCode !== 200 || !["text/html", "text/plain"].includes(mime)) throw new Error("expected an HTML or text page");
            const chunks = [];
            let bytes = 0;
            for await (const chunk of response) {
                bytes += chunk.length;
                if (bytes > 4 * 1024 * 1024) throw new Error("document exceeds 4 MiB");
                chunks.push(chunk);
            }
            checkSite(url, allowedSites());
            return { url, contentType: headers["content-type"], body: Buffer.concat(chunks) };
        } finally {
            response.destroy();
        }
    }
    throw new Error("too many redirects");
}
