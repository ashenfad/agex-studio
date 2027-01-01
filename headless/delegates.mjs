import { Agent } from "agex-ts";

/** @typedef {import("agex-ts").AgentOptions["model"]} Model */

// World owns the child branch, the per-occurrence scope and quiet answers.
// Each new ask or resume enters run once. There are no child wake loops.
/** @param {{
 *   modelReady?: (name: string) => boolean,
 *   model?: Model, modelFor?: (name: string, session?: string) => Model,
 *   compaction?: import("agex-ts").Policy | null,
 *   compactionFor?: (name: string) => import("agex-ts").Policy | null,
 *   prepareWindow?: (name: string) => Promise<void>,
 *   allowance: (name: string) => import("../src/lib/allowance.js").Allowance,
 *   hold?: (name: string, spec: import("@agex-ts/world").ScheduleSpec) => string | null,
 *   open?: Set<import("@agex-ts/world").Workspace>,
 * }} options `modelFor` in place of `model`, where sessions choose theirs.
 *   `open` holds the workspaces of those at work.
 * @returns {import("@agex-ts/world").ScheduledRunner} */
export function scheduledRunner({ model, modelFor, modelReady, compaction = null, compactionFor, prepareWindow, allowance, hold, open }) {
    const agentFor = (/** @type {Model} */ model, name = "") => new Agent({
        model, settings: { maxTokens: 16000 }, maxToolCalls: 60, compaction: compactionFor && name ? compactionFor(name) : compaction,
        primer: "You are running an unattended check. Report findings in your reply. File changes stay on your branch. Database writes are live. You have no browser, approval tools, scheduling or further delegation.",
    });
    const fixed = modelFor ? null : agentFor(model);
    return (home, spec) => ({
        async run(name, task, { signal }) {
            signal.throwIfAborted();
            // Start from a closed set of capabilities. Only the managed
            // worker and the Hub's session-scoped, restore-free DB carry over.
            const { code, hostObjects } = home.settings.profile;
            if (code?.worker?.target !== "browser" || typeof code.worker.factory !== "function") {
                throw new Error("Scheduled delegation requires a managed Chromium worker");
            }
            const db = hostObjects?.db;
            // A long command may reach its first ask after the owner
            // paused the job, before cancellation reaches the command.
            await prepareWindow?.(home.session);
            signal.throwIfAborted();
            const reason = hold?.(home.session, spec);
            if (reason) throw new Error(reason);
            // Inherit the home choice, with separate provider affinity
            // for the child. Pin it before opening the child branch.
            if (modelReady && !modelReady(home.session)) throw new Error("Selected model unavailable for background work");
            const agent = fixed ?? agentFor(modelFor(home.session, name), home.session);
            allowance(home.session).spend();
            const child = await home.store.open(name, {
                ...home.settings,
                profile: { code, hostObjects: db ? { db } : {} },
            });
            /** @type {import("agex-ts").Session | undefined} */
            let delegate;
            const stop = () => delegate.cancel("stopped");
            open?.add(child);
            try {
                signal.throwIfAborted();
                delegate = agent.session(child, { toolOptions: { vision: true, detach: false } });
                signal.addEventListener("abort", stop, { once: true });
                const result = await delegate.say(`[Scheduled check for ${home.session}, ${spec.name}]\n\n${task}`);
                if (result.status === "completed") return result.text;
                return { status: "failed", text: result.message ?? result.status };
            } finally {
                signal.removeEventListener("abort", stop);
                open?.delete(child);
                try { await delegate?.close(); }
                finally { await child.close(); }
            }
        },
    });
}
