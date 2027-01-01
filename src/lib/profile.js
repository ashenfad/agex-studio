/**
 * What every world the studio opens is given (`PROFILE`): how code runs,
 * the host objects, the terminal's commands, the skills. And what a
 * turn's tools are told beside (`toolOptionsNow`).
 */

import workerUrl from "@agex-ts/world/worker?worker&url";
import { curlCommand, httpHost, scheduleCommands, wsGit, wsPs } from "@agex-ts/world";
import { AGEX_GUIDE, Agent, AiSdkProvider, agentTasks } from "agex-ts";
import { CODE_TIMEOUT } from "./abilities.js";
import { esbuildCommand } from "./esbuild-terminal.js";
import { buildModel, thinkingOf, visionOf } from "./model.js";
import { dbHost } from "./agent-db.js";
import { mediaHost } from "./media.js";
import { pdfHost } from "./pdf.js";
import { scheduleHold } from "./schedules.js";
import { scriptedNow } from "./scripted.js";
import { getSettings } from "./settings.js";
import { SKILLS } from "./skills/index.js";
import { liveVariables } from "./variables.js";
import { webHost } from "./web.js";
import { browser } from "./browser.js";
import { browserHost } from "./browser-host.js";

/** esbuild-wasm loads on its first use. */
const esbuild = esbuildCommand(async (args) => (await import("./esbuild-bridge.js")).runEsbuild(args));

/** Resolve each agent-defined task against its owning session.
 * @param {string} name @returns {import("agex-ts").Provider} */
function currentModel(name) {
    return {
        name: "agex-studio:current",
        stream(messages, tools, settings, opts) {
            const s = getSettings(name);
            return providerNow(s).stream(messages, tools, { ...settings, thinking: thinkingOf(s) }, opts);
        },
        transient(error) {
            return providerNow(getSettings(name)).transient(error);
        },
        describe(error) {
            const now = /** @type {import("agex-ts").Provider} */ (providerNow(getSettings(name)));
            return now.describe?.(error) ?? null;
        },
    };
}

/** The provider the settings name now (in dev, possibly the scripted
 *  one the driver fills). @param {import("./settings.js").Settings} s */
function providerNow(s) {
    return scriptedNow(s) ?? new AiSdkProvider(buildModel(s, { session: "agex-tasks" }));
}

/**
 * `agex` in the agent's code: tasks it defines (`agex.task`) and calls,
 * each run by a helper agent on the person's model, in a scratch world
 * of its own (not a delegate: no branch, no strip, no waking).
 * @param {string} name */
const tasks = (name) => agentTasks(new Agent({ model: currentModel(name), settings: { maxTokens: 16000 } }), { scratch: true });

/**
 * What a turn's tools are told, beside the world's own: whether the
 * model takes images, how to use `agex`, and that each `terminal` and
 * `run_ts` call runs on a fork of the session, landed when it ends, so
 * the session is held only to start and to land one. A change that no
 * longer applies by then is held on the fork, and the call says where.
 */
export function toolOptionsNow(name = "") {
    return { vision: visionOf(getSettings(name)), codePrimer: AGEX_GUIDE, calls: /** @type {const} */ ("fork") };
}

/**
 * The network as the agent's `curl` and `http` reach it: never with the
 * studio's cookies or other credentials, so a request is the agent's
 * alone, not the person's signed-in studio.
 *
 * @type {typeof globalThis.fetch}
 */
const agentFetch = (input, init) => fetch(input, { ...init, credentials: "omit" });

/**
 * What every world the studio opens is given: code runs in the world's
 * worker, bundled by Vite; a bare import loads from esm.sh; what code
 * puts in `ui` is written under /workspace/ui to show in the reply; the
 * studio's host objects (`web`, `media`, `pdf`, `db` for the session's
 * app database, `http` for requests, `browser` for the session's tabs,
 * and `agex` for tasks the agent's code defines); `esbuild`, `curl`,
 * `ws-git`, `ws-ps`, `ws-at` and `ws-cron` in the terminal; and the studio's
 * skills (`skills/`: a directory each), mounted read-only under
 * /workspace/skills. A session's variables are its own (`profileFor`).
 */
export const PROFILE = {
    code: {
        worker: { target: /** @type {const} */ ("browser"), url: workerUrl },
        /** @param {string} name */
        resolve: (name) => `https://esm.sh/${name}`,
        // `ui.chart = spec`: shown in the reply
        ui: true,
        timeout: CODE_TIMEOUT,
    },
    hostObjects: { web: webHost(), media: mediaHost(), pdf: pdfHost(), db: dbHost(), http: httpHost({ fetch: agentFetch }), browser: browserHost(() => browser), agex: tasks("") },
    // ws-git: the agent's own git, which brings a delegate's work back;
    // ws-ps: its calls still running (a test, a delegate), to list and kill
    commands: {
        esbuild, curl: curlCommand({ fetch: agentFetch }), "ws-git": wsGit, "ws-ps": wsPs,
        ...scheduleCommands({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, hold: scheduleHold }),
    },
    skills: SKILLS,
};

/**
 * The profile session `name`'s world opens with: `PROFILE`, and
 * its variables (`variables.js`), read at each use, so one set while it is
 * open counts from the next tool call. Its delegates, opened with its
 * settings, have the same.
 *
 * @param {string} name
 */
export function profileFor(name) {
    return { ...PROFILE, hostObjects: { ...PROFILE.hostObjects, agex: tasks(name) }, variables: () => liveVariables(name) };
}
