// What the Hub's agent is given: the instructions and skills local
// Studio's has, for what's here. `src/lib/abilities.js` lists what's
// still missing, and its test holds this to that list.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { scheduleCommands } from "@agex-ts/world";
import { HUB_LACKS } from "../src/lib/abilities.js";
import { primerFor } from "../src/lib/primer-text.js";
import { readmeFiles, skillsFrom } from "../src/lib/skills/files.js";
import { packageReadmes } from "../scripts/ecosystem.mjs";
import { ESM } from "./chromium/packages.js";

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

let skills;

/** What a session's world opens with. `db` is its database's host
 *  object, `hold` says why a schedule may not run. */
export function hubProfile({ worker, db, hold }) {
    return {
        // `ui.chart = spec`: shown in the reply
        code: { worker, resolve: name => ESM + "/" + name, ui: true },
        commands: hold ? scheduleCommands({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, hold }) : {},
        hostObjects: db ? { db } : {},
        skills: skills ??= readSkills(),
    };
}

/** What its agent is told first. @param {ReturnType<typeof hubProfile>} profile */
export function hubPrimer(profile, tools) {
    return primerFor({
        hub: true, hosts: Object.keys(profile.hostObjects), tools: tools.map(({ name }) => name),
        schedules: Object.hasOwn(profile.commands, "ws-cron"),
    });
}
