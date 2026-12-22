/**
 * What the studio's agent can do, in one list for local Studio
 * (`profile.js`, `session.svelte.js`) and the Hub (`headless/agent.mjs`).
 *
 * Each puts together what its own machine offers, so an ability added to
 * one is easily missed on the other. `abilities.test.js` holds both to
 * this file: local Studio has all of `LOCAL`, and the Hub has all of it
 * but `HUB_LACKS`. To add an ability, add it to `LOCAL`, then give it to
 * the Hub or say here that it lacks it.
 */

/** What local Studio's agent has, by where it's put. */
export const LOCAL = {
    /** The profile's `code` settings. */
    code: ["worker", "resolve", "ui"],
    /** What its TypeScript reaches by name. */
    hosts: ["web", "media", "pdf", "db", "http", "browser", "agex"],
    /** Terminal commands beyond the world's own. */
    commands: ["esbuild", "curl", "ws-git", "ws-ps", "ws-at", "ws-cron"],
    /** Tools beyond the workspace's own. */
    tools: ["test_app", "request_secret", "set_variables", "request_sites", "browser"],
    skills: ["agex-ecosystem", "app-agents", "browsing", "delegation", "interactive-app", "making-videos", "media", "pixel-art", "scheduling"],
};

/**
 * What of `LOCAL` the Hub's agent doesn't have yet: where it's missing
 * from, and how the agent is told (`say`), unless another entry says it.
 *
 * @type {readonly { kind: keyof typeof LOCAL, name: string, say?: string }[]}
 */
export const HUB_LACKS = [
    { kind: "hosts", name: "web", say: "`web` (web search and page reading from code)" },
    { kind: "hosts", name: "media", say: "`media` (making images, speech and music)" },
    { kind: "skills", name: "media" },
    { kind: "hosts", name: "pdf", say: "`pdf`" },
    { kind: "hosts", name: "http", say: "`http`, `curl` or any other network access from your code or the terminal, beyond importing npm packages" },
    { kind: "commands", name: "curl" },
    { kind: "hosts", name: "browser", say: "`browser` from code (there is a browser tool, which reads pages but doesn't click or type)" },
    { kind: "skills", name: "browsing" },
    { kind: "hosts", name: "agex", say: "`agex.task` from your code (an app's own works)" },
    { kind: "commands", name: "esbuild", say: "`esbuild`: write apps without JSX, with htm" },
    { kind: "tools", name: "request_secret", say: "secrets (request_secret, or an app's `agex.fetch` with a key)" },
    { kind: "tools", name: "set_variables", say: "set_variables (an app still gets the variables already set)" },
    { kind: "commands", name: "ws-git", say: "delegates (`ws-sessions`), except from a schedule" },
    { kind: "commands", name: "ws-ps" },
    { kind: "skills", name: "delegation" },
];
