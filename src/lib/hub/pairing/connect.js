import { authenticateSpoke } from "./auth.js";
import { bridgePeer } from "./bridge.js";
import { newDevice, saveDevice } from "./device.js";
import { STUN } from "./network.js";
import { spokePorts } from "./ports.js";
import { offerPeer } from "./rtc.js";

/** @typedef {import("./device.js").Profile} Profile */

/**
 * How long each step took, in order.
 * @returns {{ steps: [string, number][], step: (name: string) => void }}
 */
function stopwatch() {
    /** @type {[string, number][]} */
    const steps = [];
    let from = performance.now();
    return {
        steps,
        step(name) {
            const now = performance.now();
            steps.push([name, now - from]);
            from = now;
        },
    };
}

/** Start with a blank key only after a deliberate enrollment. Keep the
 * same controller for the lifetime of this connection. Closing a link
 * during setup must also dismiss a pending comparison.
 * @param {{
 *   mailbox: ReturnType<typeof import("./github.js").githubMailbox>,
 *   device: Profile | Pick<Profile, "repo" | "token" | "name">,
 *   expected: string | null, signal: AbortSignal,
 *   compare: (name: string, code: string) => Promise<boolean>,
 *   status: (message: string) => void
 * }} options */
export async function pairHub({ mailbox, device, expected, signal, compare, status }) {
    const saved = "identity" in device ? device : null;
    const { steps, step } = stopwatch();
    status("Looking for your Hub…");
    // The route depends only on this device, so find it meanwhile.
    const route = offerPeer({ stun: STUN, signal });
    route.catch(() => {});
    let timer;
    try {
        const { id: hubId, name } = await mailbox.discover(signal);
        if ((saved && hubId !== saved.hubId) || (expected && hubId !== expected)) {
            throw new Error("Different Hub. Check your signaling repository.");
        }
        const identity = saved?.identity ?? await newDevice();
        step("GitHub");
        status("Finding a direct route…");
        const peer = await route;
        step("route");
        const request = { id: crypto.randomUUID(), hubId, sdp: peer.offer, expires: Date.now() + 90000 };
        await mailbox.offer(request, signal);
        status("Waiting for the Hub to answer…");
        const answer = await mailbox.waitAnswer(request, signal);
        status("Connecting directly…");
        step("Hub");
        const link = await peer.connect(answer);
        timer = setTimeout(peer.close, saved ? 30000 : 150000);
        const pinned = await authenticateSpoke(link, {
            identity, hubId, name: device.name, pinned: saved?.pinned ?? null, offer: peer.offer, answer,
            onCode: code => compare(name, code),
        });
        signal.throwIfAborted();
        const { port1, port2 } = new MessageChannel();
        bridgePeer(link, port1);
        const ports = await spokePorts(port2);
        signal.throwIfAborted();
        const profile = saved ?? { ...device, identity, hubId, pinned };
        if (!saved) await saveDevice(profile);
        step("link");
        return { ports, profile, name, link, steps };
    } catch (error) {
        route.then(peer => peer.close(), () => {});
        throw error;
    } finally {
        clearTimeout(timer);
    }
}
