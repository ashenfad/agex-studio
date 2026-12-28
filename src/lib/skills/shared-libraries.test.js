import { Memory } from "@agex-ts/kvgit/backends/memory";
import { Store, Toolset, wsGit } from "@agex-ts/world";
import { expect, it } from "vitest";
import { readApp } from "../app-files.js";
import { peerOptions } from "../peers.js";
import { SKILLS } from "./index.js";

it("releases, finds, copies and updates a library with the shared-libraries skill's commands", async () => {
    const store = await Store.open(new Memory());
    const sessions = async () => [{ name: "game", title: "Fox game" }, { name: "cast", title: "Character library" }];
    const open = (/** @type {string} */ name) => store.open(name, { profile: {
        commands: { "ws-git": wsGit },
        skills: SKILLS,
    } });
    const lib = await open("cast");
    const game = await open("game");
    try {
        const guide = await game.files.readText("skills/shared-libraries/SKILL.md");
        const examples = [...guide.matchAll(/```sh\n([\s\S]+?)```/g)].map((match) => match[1].trim().split("\n").map((line) => line.trim()));
        expect(examples).toHaveLength(6);
        const [find, look, log, copy, preview, release] = examples;
        const run = async (ws, commands, version = "1.1") => {
            let stdout = "";
            for (const command of commands) {
                const out = await ws.terminal(command.replaceAll("LIB", "cast").replaceAll("NAME", "characters").replaceAll("1.1", version));
                expect(out.exitCode, out.stderr).toBe(0);
                stdout += out.stdout;
            }
            return stdout;
        };
        /** The version of the newest release, as the log shows it. */
        const newest = async () => /\(tag: characters-([\d.]+)\)/.exec(await run(game, log))[1];
        const folder = "app/lib/characters";

        await lib.files.write(`${folder}/index.js`, "export { hero } from './hero.js'\n");
        await lib.files.write(`${folder}/hero.js`, "export const hero = 1\n");
        await lib.files.write(`${folder}/hero.png`, new Uint8Array([137, 80, 0, 255]));
        await lib.files.write(`${folder}/ABOUT.md`, "# Characters 1.1\n");
        const entry = /```md\n([\s\S]+?)```/.exec(guide)[1].replaceAll("NAME", "characters");
        await lib.files.write("shared/characters/ABOUT.md", entry);
        await run(lib, release);

        await game.files.write("app/index.js", "import { hero } from './lib/characters/index.js'\n");
        await game.files.write("app/lib/SOURCES.md", "characters\n");
        const terminal = new Toolset(game, peerOptions(sessions)).tools.find((tool) => tool.name === "terminal");
        const listed = async () => (await terminal.call({ command: find.join("\n") })).text;
        const offered = /^game@\w+ \[this session\] "Fox game"\ncast@\w+ "Character library"\n {2}cast:shared\/characters "Posable cartoon characters [^"]+"$/m;
        expect(await listed()).toMatch(offered);
        const seen = await run(game, look);
        expect(seen).toContain("characters/index.js");
        expect(seen).toContain("# Characters 1.1");
        const first = await newest();
        expect(first).toBe("1.1");
        await run(game, copy, first);
        // The copy, guide and all, isn't an offer of the game's.
        expect(await listed()).toMatch(offered);
        const app = await readApp(game);
        expect(app.files[`${folder}/hero.js`]).toBe("export const hero = 1\n");
        expect(app.binaries[`${folder}/hero.png`]).toEqual(new Uint8Array([137, 80, 0, 255]));

        // A second release drops a file. The first stays as it was until the game copies again.
        await lib.files.write(`${folder}/index.js`, "export const hero = 2\n");
        await lib.files.remove(`${folder}/hero.js`);
        await run(lib, release, "1.2");
        expect(await game.files.readText(`${folder}/index.js`)).toContain("./hero.js");
        const second = await newest();
        expect(second).toBe("1.2");
        await game.terminal("ws-git commit -m 'Take characters 1.1'");
        expect(await run(game, preview, first)).toBe("");
        expect(await run(game, preview, second)).toContain(`${folder}/hero.js`);
        await run(game, copy, first);
        expect(await game.files.readText(`${folder}/index.js`)).toContain("./hero.js");
        await run(game, copy, second);
        expect(Object.keys((await readApp(game)).files).sort()).toEqual([
            "app/index.js", "app/lib/SOURCES.md", `${folder}/ABOUT.md`, `${folder}/index.js`,
        ]);
    } finally {
        await lib.close();
        await game.close();
    }
});
