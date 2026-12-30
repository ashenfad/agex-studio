import { expect, it } from "vitest";
import { hubPrimer, hubProfile, hubTools } from "../../headless/agent.mjs";
import { SiteApprovals } from "../../headless/approvals.mjs";
import { createManagedBrowser } from "../../headless/browser/index.js";
import { pythonCommands } from "../../headless/python/command.mjs";
import { pythonTool } from "../../headless/python/tool.mjs";
import { HUB_LACKS, HUB_ONLY, LOCAL } from "./abilities.js";
import { agentTools } from "./agent-tools.js";
import { browserExtension } from "./browser-extension.svelte.js";
import { PROFILE } from "./profile.js";

/** What an agent has, listed as `LOCAL` is. */
const listed = (profile, tools) => ({
    code: Object.keys(profile.code).sort(),
    hosts: Object.keys(profile.hostObjects).sort(),
    commands: Object.keys(profile.commands).sort(),
    tools: tools.map((tool) => tool.name).sort(),
    skills: profile.skills.map((skill) => skill.name).sort(),
});
const sorted = (lists) => Object.fromEntries(Object.entries(lists).map(([kind, names]) => [kind, [...names].sort()]));

const profile = hubProfile({ worker: {}, db: {}, agex: {}, browser: () => /** @type {any} */ (null), hold: () => null, python: pythonCommands({ python: /** @type {any} */ (null) }) });
const tools = [...createManagedBrowser().tools({ ws: null }), new SiteApprovals().tool("home"), pythonTool({ python: /** @type {any} */ (null) }), ...hubTools({ name: "home" })];

it("local Studio's agent has everything listed", () => {
    browserExtension.status = "found";
    expect(listed(PROFILE, agentTools(/** @type {any} */ ({ name: "home", ws: null })))).toEqual(sorted(LOCAL));
});

it("the Hub's agent has all of that but what it's listed as lacking, and what only it has", () => {
    for (const { kind, name } of HUB_LACKS) expect(LOCAL[kind]).toContain(name);
    const lacks = (kind, name) => HUB_LACKS.some((lack) => lack.kind === kind && lack.name === name);
    const expected = Object.fromEntries(Object.entries(LOCAL).map(([kind, names]) => [kind, names.filter((name) => !lacks(kind, name))]));
    for (const { kind, name } of HUB_ONLY) expected[kind].push(name);
    expect(listed(profile, tools)).toEqual(sorted(expected));
});

it("the Hub's agent hears of Python only where it's installed", () => {
    expect(hubPrimer(profile, tools)).toContain("Read the python-data skill");
    const without = hubProfile({ worker: {}, hold: () => null });
    expect(without.skills.map(({ name }) => name)).toEqual(profile.skills.map(({ name }) => name).filter((name) => name !== "python-data"));
    expect(JSON.stringify([hubPrimer(without, tools), without.skills.filter(({ name }) => name !== "agex-ecosystem")])).not.toMatch(/python/i);
});

it("the Hub's agent is told of what it has, and of nothing it lacks but as lacking", () => {
    const text = hubPrimer(profile, tools);
    expect(text).toContain("Read the interactive-app skill");
    expect(text).toContain("await db.query(sql, params?)");
    expect(text).toContain("They run on this Hub");
    expect(text).toContain("ws-sessions ask --name scout");
    expect(text).toContain("read the app-services skill");
    expect(text).toContain("await http.fetch(url");
    expect(text).toContain("pdf.pages(path)");
    expect(text).toContain("OPENROUTER_API_KEY");
    expect(text).toContain("await browser.open(url)");
    expect(text).toContain("You have no keys for services");
    expect(text).toContain("set them with set_variables");
    for (const call of ["await web.search(query)", "await media.image({"]) expect(hubPrimer(profile, tools, { router: true })).toContain(call);
    const [has, lacks] = text.split("Here you don't have:");
    expect(has).not.toMatch(/media\.image|\(CORS\) can't be reached|Studio tab|shared tab|db\.restore/);
    for (const { say } of HUB_LACKS) if (say) expect(lacks).toContain(say);
    const skills = Object.fromEntries(profile.skills.map((skill) => [skill.name, skill.files["SKILL.md"]]));
    expect(skills["interactive-app"]).not.toMatch(/<!--\/?(tab|hub)-->|is looking at/);
    expect(skills["interactive-app"]).toContain("the person has open");
    expect(skills["interactive-app"]).not.toContain("WEATHER_KEY");
    expect(skills["app-agents"]).not.toContain("WEATHER_KEY");
    expect(skills["interactive-app"]).toContain("esbuild app/index.jsx --outfile=app/bundle.js");
    expect(skills.browsing).not.toMatch(/<!--\/?(tab|hub)-->|extension|toolbar/);
    expect(skills.scheduling).not.toMatch(/<!--\/?(tab|hub)-->|Studio tab|browser-accessible/);
});
