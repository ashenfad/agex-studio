import { execFile } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { dbOf } from "../../src/lib/app-db.js";
import { identifier } from "../../src/lib/hub/protocol.js";
import { authenticateHub } from "../../src/lib/hub/pairing/auth.js";
import { bridgePeer } from "../../src/lib/hub/pairing/bridge.js";
import { githubMailbox } from "../../src/lib/hub/pairing/github.js";
import { STUN } from "../../src/lib/hub/pairing/network.js";
import { hostPorts } from "../../src/lib/hub/pairing/ports.js";
import { openPairing } from "./owner.mjs";
import { createResponder } from "./rtc.mjs";

/** @typedef {import("../store.mjs").HubStore} HubStore */
/** @typedef {import("../runtime.mjs").Runtime} Runtime */
/** @typedef {import("./owner.mjs").Owner} Owner */
/** @typedef {import("./rtc.mjs").Responder} Responder */
/** @typedef {ReturnType<typeof githubMailbox>} Mailbox */
/** @typedef {import("../../src/lib/hub/pairing/github.js").Offer} Offer */
/** A database a device may copy, by its ID.
 * @typedef {Map<string, Parameters<Runtime["apps"]["serve"]>[1]>} Grants */
/** One device's connection. `quiet` once it's open and while nothing comes
 * from the device, which may be asleep.
 * @typedef {{ controller: AbortController, done: Promise<void>, key?: string, quiet?: () => boolean }} Active */
/** @typedef {{ mailbox: Mailbox, responder: Responder, owner: Owner, runtime: Pick<Runtime, "serve" | "apps">, grants: Grants }} Listening */

async function githubToken() {
    try {
        const { stdout } = await promisify(execFile)("gh", ["auth", "token", "--hostname", "github.com"], {
            timeout: 10000, maxBuffer: 8192,
        });
        if (stdout.trim()) return stdout.trim();
    } catch { /* Don't surface child output. */ }
    throw new Error("Sign in with gh auth login or set HUB_SIGNAL_TOKEN in the Hub .env");
}

// Resolve local grants once, under the Hub's store lock, and revalidate
// them through apps.serve on every connection. Never create a database.
/** @param {Pick<HubStore, "store" | "identity">} hub @param {readonly string[]} sessions */
export async function databaseGrants({ store, identity }, sessions) {
    /** @type {Grants} */
    const grants = new Map();
    for (const session of sessions) {
        const ref = identifier(session) && !/[.@/]/.test(session) && await store.repo.branches.has(session)
            && await dbOf(store, session);
        if (!ref || !/^db-[a-f0-9]{16}$/.test(ref.id)) throw new Error("Expected an existing session with an app database");
        grants.set(ref.id, { session, hubId: identity.id, databaseId: ref.id });
        if (grants.size > 32) throw new Error("Share up to 32 databases");
    }
    return grants;
}

/**
 * @param {Listening & {
 *   controller: AbortController, offer: Offer, hubId: string, stun: string[],
 *   opened: (key: string, quiet: () => boolean) => void,
 * }} options
 */
async function connect({ controller, responder, mailbox, offer, owner, hubId, runtime, grants, stun, opened }) {
    const { signal } = controller;
    const close = () => controller.abort();
    const lifetime = new DisposableStack();
    const deadline = setTimeout(close, Math.max(1, offer.expires - Date.now()));
    lifetime.defer(() => clearTimeout(deadline));
    try {
        const peer = await responder.answerPeer(offer.sdp, { stun, signal });
        lifetime.defer(peer.close);
        await mailbox.answer(offer, peer.answer, signal);
        const link = await peer.connect();
        void link.closed.then(close);
        clearTimeout(deadline);
        const approval = setTimeout(close, 150000);
        lifetime.defer(() => clearTimeout(approval));
        const key = await authenticateHub(link, {
            identity: owner.identity, hubId, offer: offer.sdp, answer: peer.answer,
            approve: request => owner.approve(request, signal),
        });
        clearTimeout(approval);
        signal.throwIfAborted();

        // A revocation must synchronously dispose the runtime port,
        // including calls already queued for delivery by the bridge.
        lifetime.defer(owner.track(key, close));
        opened(key, link.quiet);
        const { port1, port2 } = new MessageChannel();
        lifetime.defer(bridgePeer(link, port1, close));
        const ports = hostPorts(port2, [...grants.keys()]);
        lifetime.defer(ports.close);
        lifetime.defer(runtime.serve(ports.studio));
        const ended = /** @type {PromiseWithResolvers<void>} */ (Promise.withResolvers());
        signal.addEventListener("abort", () => {
            ended.resolve();
            lifetime.dispose();
        }, { once: true });
        for (const [id, port] of ports.apps) {
            // A stale grant should only disconnect the affected app.
            void runtime.apps.serve(port, grants.get(id)).then(stop => {
                if (signal.aborted) stop();
                else lifetime.defer(stop);
            }).catch(() => port.close());
        }
        await ended.promise;
    } finally {
        lifetime.dispose();
    }
}

// GitHub is outside the data path. A polling outage may delay new
// connections but must never take down active peers or the Hub clock.
/** @param {Listening & { identity: HubStore["identity"], stun?: string[], interval?: number, report?: (line: string) => void }} options */
export function listenOffers({ mailbox, responder, owner, identity, runtime, grants,
    stun = STUN, interval = 1000, report = console.error }) {
    const shutdown = new AbortController();
    const { signal } = shutdown;
    /** @type {Map<string, Active>} */
    const active = new Map();
    /** Let go of connections whose device went quiet: all that `key` had,
     * now that it's back on another, or the oldest to make room.
     * @param {string} [key] */
    function release(key) {
        for (const entry of active.values()) {
            if (!entry.quiet?.() || (key !== undefined && entry.key !== key)) continue;
            entry.controller.abort();
            if (key === undefined) return;
        }
    }
    /** When each offer answered expires, by its ID. @type {Map<string, number>} */
    const seen = new Map();
    async function poll() {
        let published = false;
        let failures = 0;
        while (!signal.aborted) {
            let pause = interval;
            try {
                if (!published) {
                    await mailbox.publish(identity, signal);
                    published = true;
                    report("Hub discovery published. Waiting for direct connections.");
                }
                const offers = await mailbox.offers(identity.id, signal);
                if (signal.aborted) return;
                if (failures) report("Hub discovery resumed.");
                failures = 0;
                for (const [id, expires] of seen) if (expires <= Date.now()) seen.delete(id);
                for (const offer of offers) {
                    if (offer.expires <= Date.now() || active.has(offer.id) || seen.has(offer.id)) continue;
                    // It leaves `active` a moment later, for the next look.
                    if (active.size >= 12) release();
                    if (active.size >= 12 || seen.size >= 64) break;
                    seen.set(offer.id, offer.expires);
                    const controller = new AbortController();
                    /** @type {Active} */
                    const entry = { controller, done: Promise.resolve() };
                    /** @param {string} key @param {() => boolean} quiet */
                    const opened = (key, quiet) => {
                        release(key);
                        Object.assign(entry, { key, quiet });
                    };
                    active.set(offer.id, entry);
                    entry.done = connect({ controller, responder, mailbox, offer, owner, hubId: identity.id, runtime, grants, stun, opened })
                        .catch(() => {
                            if (!signal.aborted) report("Direct connection failed, timed out or was declined.");
                        }).finally(() => {
                            active.delete(offer.id);
                            controller.abort();
                        });
                }
            } catch (error) {
                if (signal.aborted) return;
                if (!failures++) report("Hub discovery unavailable. Check GitHub access, repository and network. Retrying.");
                pause = Math.max(Math.min(60000, interval * 2 ** Math.min(failures, 6)), (error?.retryAt ?? 0) - Date.now());
            }
            await delay(Math.min(pause, 2147483647), undefined, { signal }).catch(() => {});
        }
    }
    const loop = poll();
    return async () => {
        shutdown.abort();
        for (const { controller } of active.values()) controller.abort();
        await Promise.all([loop, ...Array.from(active.values(), entry => entry.done)]);
    };
}

/**
 * @param {{
 *   hub: HubStore, config: { signalRepo?: string, signalToken?: string }, runtime: Pick<Runtime, "serve" | "apps" | "trash">,
 *   sessions: readonly string[], executablePath?: string,
 * }} options
 */
export async function startPairing({ hub, config, runtime, sessions, executablePath }) {
    const resources = new AsyncDisposableStack();
    try {
        // One since deleted for good must not keep the Hub from starting.
        const gone = await runtime.trash?.gone() ?? [];
        for (const name of sessions.filter(name => gone.includes(name))) console.warn(`${name} was deleted, so its database isn’t shared.`);
        const grants = await databaseGrants(hub, sessions.filter(name => !gone.includes(name)));
        const mailbox = githubMailbox({ repo: config.signalRepo, token: config.signalToken || await githubToken() });
        const owner = await openPairing(hub.directory);
        resources.defer(() => owner.close());
        const responder = await createResponder({ executablePath });
        resources.defer(() => responder.close());
        owner.terminal(process.stdin, process.stderr);
        resources.defer(listenOffers({ mailbox, responder, owner, identity: hub.identity, runtime, grants }));
        return () => resources.disposeAsync();
    } catch (error) {
        await resources.disposeAsync();
        throw error;
    }
}
