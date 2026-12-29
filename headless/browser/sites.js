// Where the Hub's browser may go. A grant covers the pages a tab loads,
// as the extension's does. What those pages load themselves isn't held to
// it, but everything is held to the public internet (`proxy.js`).
import { lookup } from "node:dns/promises";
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

const local = (/** @type {string} */ host) => !isDomain(host) || isIP(host) !== 0 || host === "localhost" || host.endsWith(".localhost");

/** @param {URL} url @param {readonly string[]} domains */
export function checkSite(url, domains) {
    if (url.protocol !== "https:" || url.port || url.username || url.password || local(url.hostname) ||
        !granted(url.href, domains.filter(isDomain))) throw new Error("requires a granted HTTPS site on port 443");
}

/** The public IPv4 addresses of `host`. One that also names a private
 *  address is refused whole. The system looks it up: `resolve4` goes on
 *  asking the DNS servers there were when the Hub started, after the
 *  computer has moved to another network. @param {string} host */
export async function publicAddresses(host) {
    const found = local(host) ? [] : (await lookup(host, { all: true, family: 4 })).map(({ address }) => address);
    if (!found.length || found.some((ip) => isIP(ip) !== 4 || special.check(ip))) throw new Error("site has no public IPv4 address");
    return found;
}
