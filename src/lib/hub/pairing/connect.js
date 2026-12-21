import { authenticateSpoke } from "./auth.js";
import { bridgePeer } from "./bridge.js";
import { newDevice, saveDevice } from "./device.js";
import { STUN } from "./network.js";
import { spokePorts } from "./ports.js";
import { offerPeer } from "./rtc.js";

/** @typedef {import("./device.js").Profile} Profile */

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
    status("Looking for your Hub…");
    const { id: hubId, name } = await mailbox.discover(signal);
    if ((saved && hubId !== saved.hubId) || (expected && hubId !== expected)) {
        throw new Error("Different Hub. Check your signaling repository.");
    }
    const identity = saved?.identity ?? await newDevice();
    status("Finding a direct route…");
    const peer = await offerPeer({ stun: STUN, signal });
    let timer;
    try {
        const request = { id: crypto.randomUUID(), hubId, sdp: peer.offer, expires: Date.now() + 90000 };
        await mailbox.offer(request, signal);
        status("Waiting for the Hub to answer…");
        const answer = await mailbox.waitAnswer(request, signal);
        status("Connecting directly…");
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
        return { ports, profile, name, closed: link.closed };
    } catch (error) {
        peer.close();
        throw error;
    } finally {
        clearTimeout(timer);
    }
}
