// What the Hub's agent is given: the instructions and skills local
// Studio's has, for what's here. `src/lib/abilities.js` lists what's
// still missing, and its test holds this to that list.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { curlCommand, httpHost, scheduleCommands, wsGit, wsPs } from "@agex-ts/world";
import { CODE_TIMEOUT, HUB_LACKS } from "../src/lib/abilities.js";
import { browserHost } from "../src/lib/browser-host.js";
import { esbuildCommand } from "../src/lib/esbuild-terminal.js";
import { mediaHost } from "../src/lib/media.js";
import { pdfHost } from "../src/lib/pdf.js";
import { primerFor } from "../src/lib/primer-text.js";
import { setVariablesTool } from "../src/lib/set-variables.js";
import { readmeFiles, skillsFrom } from "../src/lib/skills/files.js";
import { webHost } from "../src/lib/web.js";
import { packageReadmes } from "../scripts/ecosystem.mjs";
import { ESM } from "./chromium/packages.js";

/** @typedef {import("@agex-ts/world").HostObject} HostObject */
/** An OpenRouter account for `web` and `media`, `ready` once it has a key.
 * @typedef {{ ready?: boolean, options: import("../src/lib/media.js").MediaOptions }} Router */
/**
 * What `hubProfile` makes a session's world from.
 *
 * @typedef {{
 *   worker: import("@agex-ts/world").CodeSettings["worker"],
 *   db?: HostObject,
 *   agex?: HostObject,
 *   hold?: import("@agex-ts/world").ScheduleHold,
 *   network?: typeof fetch,
 *   openPdf?: Parameters<typeof pdfHost>[0],
 *   opus?: import("../src/lib/media.js").MediaOptions["opus"],
 *   bundle?: Parameters<typeof esbuildCommand>[0],
 *   browser?: Parameters<typeof browserHost>[0],
 *   router?: Router,
 *   variables?: () => Record<string, string>,
 *   python?: ReturnType<typeof import("./python/command.mjs").pythonCommands>,
 * }} ProfileOptions
 */

const SKILLS = fileURLToPath(new URL("../src/lib/skills", import.meta.url));
const lacking = new Set(HUB_LACKS.filter(({ kind }) => kind === "skills").map(({ name }) => name));

function readSkills() {
    const sources = readmeFiles(packageReadmes());
    for (const entry of readdirSync(SKILLS, { recursive: true, withFileTypes: true })) {
        const file = join(entry.parentPath, entry.name);
        const path = file.slice(SKILLS.length + 1).replaceAll("\\", "/");
        if (entry.isFile() && path.includes("/") && !entry.name.startsWith(".")) sources["./" + path] = readFileSync(file, "utf8");
    }
    return skillsFrom(sources, "hub").filter(({ name }) => !lacking.has(name));
}

/** @type {ReturnType<typeof readSkills> | undefined} */
let skills;

/** With a stand-in for the model, say. @type {Router} */
const NO_ROUTER = { options: { account: () => ({ key: null, missing: "this Hub has no account there" }) } };

/** What a session's world opens with. `db` is its database's host
 *  object, `agex` its code's helpers, `hold` says why a schedule may not
 *  run, `network` is the public web's `fetch`, and `openPdf`, `opus` and
 *  `bundle` the Hub's own ways to read a PDF, encode speech and run
 *  esbuild. `router` is its OpenRouter account, and `browser` gives the
 *  tabs that a workspace's code works in. `variables` gives its
 *  configuration as it is now. `python` is that command, where the owner
 *  installed it.
 *  @param {ProfileOptions} options */
export function hubProfile({ worker, db, agex, hold, network, openPdf, opus, bundle, browser, router = NO_ROUTER, variables, python }) {
    return {
        ...(variables && { variables }),
        // `ui.chart = spec`: shown in the reply
        code: { worker, resolve: (/** @type {string} */ name) => ESM + "/" + name, ui: true, timeout: CODE_TIMEOUT },
        commands: {
            esbuild: esbuildCommand(bundle), curl: curlCommand({ fetch: network }), "ws-git": wsGit, "ws-ps": wsPs, ...python,
            ...(hold && scheduleCommands({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, hold })),
        },
        hostObjects: {
            web: webHost(router.options), media: mediaHost({ ...router.options, opus }), pdf: pdfHost(openPdf), http: httpHost({ fetch: network }),
            ...(db && { db }), ...(browser && { browser: browserHost(browser) }), ...(agex && { agex }),
        },
        skills: (skills ??= readSkills()).filter(({ name }) => python || name !== "python-data"),
    };
}

/** What its agent is told first. A delegate can't set schedules
 *  or reach other sessions.
 *  `router`: `web` and `media` have an account to run on. `heard`: some of
 *  its messages came by voice. `voice`: who the owner is on a call with.
 *  @param {ReturnType<typeof hubProfile>} profile
 *  @param {readonly { name: string }[]} tools
 *  @param {{ delegate?: boolean, router?: boolean, heard?: boolean, voice?: string | null }} [now] */
export function hubPrimer(profile, tools, { delegate = false, router = false, heard = false, voice = null } = {}) {
    return primerFor({
        hub: true, router, browser: true, hosts: Object.keys(profile.hostObjects), tools: tools.map(({ name }) => name),
        delegates: true, peers: !delegate, schedules: !delegate && Object.hasOwn(profile.commands, "ws-cron"),
        python: Object.hasOwn(profile.commands, "python"), heard, voice,
    });
}

/** The tools it has beside the workspace's and the browser's.
 *  `setVariables` is its session's. A delegate has them to be told what to
 *  ask its session for.
 *  @param {{ name: string, delegate?: boolean, setVariables: (changes: Record<string, unknown>) => Promise<string[]> }} session */
export function hubTools({ name, delegate = false, setVariables }) {
    return [setVariablesTool({ name, delegate, ...(!delegate && { setVariables }) })];
}
