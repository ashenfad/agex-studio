/**
 * The studio's skills: each a directory here, its `SKILL.md` and any
 * files beside it (references, examples, templates), mounted read-only
 * at /workspace/skills/<name> in every session.
 */

import readmes from "virtual:package-readmes";
import { readmeFiles, skillsFrom } from "./files.js";

export const SKILLS = skillsFrom({
    .../** @type {Record<string, string>} */ (import.meta.glob("./*/**/*", { query: "?raw", import: "default", eager: true })),
    ...readmeFiles(readmes),
});
