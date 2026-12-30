/**
 * What the studio's agent can do, in one list for local Studio
 * (`profile.js`, `session.svelte.js`) and the Hub (`headless/agent.mjs`).
 *
 * Each puts together what its own machine offers, so an ability added to
 * one is easily missed on the other. `abilities.test.js` holds both to
 * this file: local Studio has all of `LOCAL`, and the Hub has all of it
 * but `HUB_LACKS`, and `HUB_ONLY` besides. To add an ability, add it to
 * `LOCAL`, then give it to the Hub or say here that it lacks it.
 */

/** Seconds of its own time a `run_ts` call has before it is stopped.
 *  What it waits on a host object for doesn't count. */
export const CODE_TIMEOUT = 120;

/** What local Studio's agent has, by where it's put. */
export const LOCAL = {
    /** The profile's `code` settings. */
    code: ["worker", "resolve", "ui", "timeout"],
    /** What its TypeScript reaches by name. */
    hosts: ["web", "media", "pdf", "db", "http", "browser", "agex"],
    /** Terminal commands beyond the world's own. */
    commands: ["esbuild", "curl", "ws-git", "ws-ps", "ws-at", "ws-cron"],
    /** Tools beyond the workspace's own. */
    tools: ["test_app", "set_variables", "request_sites", "browser"],
    skills: ["agex-ecosystem", "app-agents", "browsing", "delegation", "interactive-app", "making-videos", "media", "pixel-art", "scheduling", "shared-libraries"],
};

/**
 * What of `LOCAL` the Hub's agent doesn't have yet: where it's missing
 * from, and how the agent is told (`say`), unless another entry says it.
 *
 * @type {readonly { kind: keyof typeof LOCAL, name: string, say?: string }[]}
 */
export const HUB_LACKS = [];

/** What the Hub's agent has and local Studio's doesn't.
 *  @type {readonly { kind: keyof typeof LOCAL, name: string }[]} */
export const HUB_ONLY = [
    { kind: "skills", name: "app-services" },
    // Where the owner installed it.
    { kind: "skills", name: "python-data" },
    { kind: "commands", name: "python" },
    { kind: "commands", name: "python3" },
    { kind: "tools", name: "run_python" },
];
