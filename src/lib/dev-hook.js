/**
 * `window.__studio`, in dev builds only: what `scripts/drive.mjs` (and
 * a person at the console) drives the studio through, so a driver
 * doesn't break when the markup moves.
 *
 *     await __studio.configure({ accessMode: 'openrouter', routerKey, model })
 *     await __studio.say('write a haiku to /workspace/haiku.txt')
 *     await __studio.transcript()   // the stored runs, flattened
 *     await __studio.files('/workspace')
 *     await __studio.upload([{ name: 'doc.pdf', base64 }])   // into uploads/
 *     await __studio.fork('fresh'); await __studio.undo(0); __studio.sessions()
 *     await __studio.sync.sweep(); __studio.sync.state()   // with sync connected
 *     await __studio.db.query('SELECT 1 AS one')   // the session's app database
 *     await __studio.db.announceSync(); __studio.appBusy()   // agex.busy's offer
 *     __studio.vault.add({ label, value, origins }); __studio.vault.entries()   // never values
 *     __studio.extension.status(); await __studio.extension.call('tabs', { session })
 *     __studio.saveRuns()   // the session's runs, with usage, as a JSON download
 *     __studio.images(); await __studio.scriptSeen()   // images by reference
 *     await __studio.fullImage(sha256); await __studio.media()
 */

import { appDbs } from "./app-db-clients.js";
import { browserAsks } from "./browser-asks.svelte.js";
import { browserExtension } from "./browser-extension.svelte.js";
import { liveBusy } from "./app-busy.js";
import { dbRestores } from "./db-restore.svelte.js";
import { base64ToBytes, bytesToBase64 } from "./bytes.js";
import { distribution } from "./distribution.svelte.js";
import { script, scriptSent } from "./scripted.js";
import { sha256Hex } from "@agex-ts/world";
import { fullImages } from "./media-read.js";
import { openStore } from "./store.js";
import { getSettings, updateSettings } from "./settings.js";
import { vault } from "./vault.svelte.js";
import { keyRequests } from "./key-requests.svelte.js";
import { siteRequests } from "./site-requests.svelte.js";

/** @typedef {import("./studio.svelte.js").Studio} Studio */

/**
 * A run flattened for a reader: each message's role and its parts, a
 * tool call with its args and a tool result with its content.
 *
 * @param {import("agex-ts").Run} run
 */
function flatten(run) {
    return {
        runId: run.runId,
        status: run.status,
        messages: run.messages.map((m) => ({
            role: m.role,
            parts: m.parts.map((p) => {
                if (p.kind === "tool_call") return { kind: p.kind, name: p.name, args: p.args };
                if (p.kind === "tool_result") {
                    return { kind: p.kind, name: p.name, content: p.content, isError: p.isError ?? false };
                }
                if (p.kind === "image") return { kind: p.kind, mediaType: p.mediaType };
                return { kind: p.kind, text: p.text };
            }),
        })),
    };
}

/**
 * @param {Studio} studio
 * @param {import("./sync.svelte.js").Sync} sync
 */
export function installDevHook(studio, sync) {
    const session = () => {
        const s = studio.current;
        if (s === null || s.ws === null) throw new Error("no session is open yet");
        return s;
    };
    /** A run of the current session by its index, or by its id.
     *  @param {number | string} which */
    const runId = (which) => {
        const runs = session().runs;
        const run = typeof which === "number" ? runs.at(which) : runs.find((r) => r.runId === which);
        if (run === undefined) throw new Error(`no run ${JSON.stringify(which)}`);
        return run.runId;
    };
    /** @type {any} */ (window).__studio = {
        /** @param {Partial<import("./settings.js").Settings>} patch */
        configure(patch) {
            updateSettings(patch);
            const { routerKey, endpointKey, syncToken, publishToken, openaiKey, ...rest } = getSettings();
            const masked = (/** @type {string} */ key) => (key === "" ? "" : "(set)");
            return {
                ...rest,
                routerKey: masked(routerKey),
                endpointKey: masked(endpointKey),
                syncToken: masked(syncToken),
                publishToken: masked(publishToken),
                openaiKey: masked(openaiKey),
            };
        },
        /** The scripted model's next steps (accessMode 'scripted').
         *  @param {import("@agex-ts/world/conformance").ModelStep[]} steps */
        script(steps) {
            script.splice(0, script.length, ...steps);
        },
        /** Run a turn; its ending, once the record is read back.
         *  @param {string} prompt */
        async say(prompt) {
            const s = session();
            await s.say(prompt);
            const last = s.runs.at(-1);
            return { status: last?.status ?? null, error: s.error };
        },
        async wait() {
            await session().settled();
        },
        cancel() {
            session().cancel();
        },
        get busy() {
            return studio.current?.busy ?? false;
        },
        /** Whether a session is open, so the rest can be called. */
        get ready() {
            return (studio.current?.ws ?? null) !== null;
        },
        /** The session looked at: its name and title. */
        get current() {
            const s = studio.current;
            return s === null ? null : { name: s.name, title: s.title };
        },
        /** The current session's variables. */
        variables() {
            return { ...session().variables };
        },
        /** Set or remove the current session's variables (null removes
         *  one), as the session dialog does; what is wrong, a line each.
         *  @param {Record<string, string | null>} changes */
        setVariables(changes) {
            return session().setVariables(changes);
        },
        async transcript() {
            return session().runs.map(flatten);
        },
        /** The current session's tools' images, as its run records hold
         *  them: the image's media type and size, and its `ref` (the full
         *  image's SHA-256, media type and size) when it's kept by
         *  reference. Never the bytes. */
        images() {
            return session().runs.flatMap((run) =>
                run.messages.flatMap((m) =>
                    m.parts.flatMap((p) =>
                        p.kind === "tool_result" ? (p.images ?? []).map((i) => ({ mediaType: i.mediaType, bytes: base64ToBytes(i.data).length, ref: i.ref ?? null })) : [],
                    ),
                ),
            );
        },
        /** The images in what the scripted model was last sent: each
         *  one's SHA-256, size and media type. Never the bytes. */
        async scriptSeen() {
            const out = [];
            for (const m of scriptSent.last ?? []) {
                for (const p of m.parts) {
                    if (p.kind !== "tool_result") continue;
                    for (const i of p.images ?? []) {
                        const bytes = base64ToBytes(i.data);
                        out.push({ sha256: await sha256Hex(bytes), bytes: bytes.length, mediaType: i.mediaType });
                    }
                }
            }
            return out;
        },
        /** A full image as the transcript reads it (from the sync repo when
         *  not here): its SHA-256 and size, or null. @param {string} sha256 */
        async fullImage(sha256) {
            const bytes = await fullImages.get(sha256);
            return bytes === null ? null : { sha256: await sha256Hex(bytes), bytes: bytes.length };
        },
        /** The full images this device's media store holds: each one's
         *  SHA-256 and when it was put (seconds). */
        async media() {
            const out = [];
            for await (const entry of (await openStore()).media.list()) out.push(entry);
            return out;
        },
        /** @param {string} [dir] */
        async files(dir = "/workspace") {
            return session().ws?.files.list(dir, { recursive: true });
        },
        /** @param {string} path */
        async read(path) {
            return session().ws?.files.readText(path);
        },
        /** Add files as the drawer's Upload does: under uploads/.
         *  @param {{ name: string, base64: string }[]} files */
        async upload(files) {
            return session().importFiles(files.map((f) => ({ name: f.name, bytes: base64ToBytes(f.base64) })));
        },
        async sessions() {
            await studio.refresh();
            return studio.sessions.map((s) => ({ name: s.name, title: s.title }));
        },
        async create() {
            await studio.create();
            return this.current;
        },
        /** @param {string} name */
        async switchTo(name) {
            await studio.switchTo(name);
            return this.current;
        },
        /** @param {"full" | "fresh" | "compact"} inherit @param {{ ownDb?: boolean }} [options] */
        async fork(inherit = "full", options = {}) {
            await studio.fork(inherit, options);
            return this.current;
        },
        /** @param {string} name */
        async remove(name) {
            await studio.remove(name);
            return this.current;
        },
        /** @param {string} title */
        async rename(title) {
            await session().rename(title);
            return this.current;
        },
        /** Undo a run of the current session (by index or id) and what
         *  followed it. @param {number | string} which */
        async undo(which) {
            await session().undo(runId(which));
            return { runs: session().runs.length, redo: session().redoHead !== null };
        },
        async redo() {
            await session().redo();
            return { runs: session().runs.length };
        },
        async resume() {
            await session().resume();
            return { status: session().runs.at(-1)?.status ?? null, error: session().error };
        },
        /** The current session's runs as they're stored (each reply with
         *  its model and token usage), saved by the browser as a JSON file
         *  in its downloads: what a spike reads back. @param {string} [fileName] */
        saveRuns(fileName) {
            const s = session();
            const name = fileName ?? `${s.name}-runs.json`;
            const data = JSON.stringify({ session: s.name, title: s.title, runs: s.runs }, null, 1);
            const a = document.createElement("a");
            a.href = URL.createObjectURL(new Blob([data], { type: "application/json" }));
            a.download = name;
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
            return { fileName: name, runs: s.runs.length, bytes: data.length };
        },
        async folds() {
            return session().folds.map((f) => ({ through: f.through, summary: f.summary }));
        },
        /** The context the meter shows, in tokens (null: not known yet). */
        get context() {
            return session().context;
        },
        /** Fold the conversation so far now, as the meter's Fold now does;
         *  the context after, and the folds. */
        async foldNow() {
            const s = session();
            await s.foldNow();
            return { context: s.context, folds: s.folds.length, error: s.error };
        },
        /** The current session as a bundle: its file name, size, and
         *  bytes (base64). @param {"everything" | "current"} shape */
        async exportBundle(shape) {
            const { bytes, fileName } = await distribution.exportBundle(session().name, shape);
            return { fileName, size: bytes.length, base64: bytesToBase64(bytes) };
        },
        /** Open a bundle (base64), as Import does. @param {string} base64 */
        async importBundle(base64) {
            return distribution.importBundle(base64ToBytes(base64));
        },
        /** Publish the current session as a gist; its links.
         *  @param {"everything" | "current"} [shape] @param {boolean} [fresh] */
        async publish(shape = "current", fresh = false) {
            const gist = await distribution.publish(session().name, { shape, fresh });
            const { runUrl } = await import("./gist.js");
            return { ...gist, play: runUrl(location.origin, gist, { play: true }), run: runUrl(location.origin, gist) };
        },
        /** Look for newer revisions of opened gists now. */
        async checkUpdates() {
            await distribution.checkUpdates({ force: true });
            return { ...distribution.updates };
        },
        /** The current session's delegates: name, status, unread. */
        async jobs() {
            const s = session();
            await s.syncJobs();
            return s.jobs.map((j) => ({ name: j.name, status: j.status, unread: s.unread.includes(j.name) }));
        },
        /** Act on the preview the person sees, as test_app's live does.
         *  @param {object[]} actions */
        async live(actions) {
            const { getLiveIframe, runLiveApp, whenLiveSettled } = await import("./app-control.js");
            await whenLiveSettled();
            const iframe = getLiveIframe();
            if (iframe === null) throw new Error("the preview isn't showing an app");
            return runLiveApp({ iframe, actions });
        },
        /** The preview's app: its work in flight (`agex.busy`), and
         *  whether a reload a sync brought is offered rather than done;
         *  null without a preview. */
        appBusy() {
            return liveBusy();
        },
        /** The current session's app agent: its meter, whether the
         *  limiter holds it (paused, and whether by model calls;
         *  stopped), its own agent's model calls running, whether it is
         *  allowed the model, and the apps asking (by session: whether
         *  the panel asks for the model, and the keys it lists). */
        async appAgent() {
            const { appAgent } = await import("./app-tasks.svelte.js");
            const { needsAsk } = await import("./app-needs-ask.svelte.js");
            const name = session().name;
            return {
                meter: appAgent.meterOf(name),
                paused: appAgent.paused[name]?.calls ?? null,
                pausedModel: appAgent.paused[name]?.model ?? null,
                stopped: appAgent.stopped[name] === true,
                modelCalls: appAgent.modelCalls(name),
                modelAllowed: vault.modelAllowed(studio.appKey(name)),
                asking: Object.fromEntries(
                    Object.entries(needsAsk.asking).map(([k, v]) => [k, { model: v.model, own: v.own, keys: v.needs.secrets.map((s) => s.name) }]),
                ),
            };
        },
        /** Answer the current session's app's "This app needs…" panel, as
         *  its buttons do: Allow, with each key's vault entry (by the
         *  app's name for it), or Don't allow.
         *  @param {boolean} yes @param {Record<string, string | null>} [grants] */
        async consent(yes, grants = {}) {
            const { needsAsk } = await import("./app-needs-ask.svelte.js");
            needsAsk.answer(session().name, yes ? grants : null);
            return this.appAgent();
        },
        /** Answer the limiter's pause: go on, or stop the app's calls.
         *  @param {boolean} go */
        async goOn(go) {
            const { appAgent } = await import("./app-tasks.svelte.js");
            if (go) appAgent.goOn(session().name);
            else appAgent.paused[session().name]?.answer(false);
            return this.appAgent();
        },
        /** The current session's head. */
        head() {
            return session().ws?.head ?? null;
        },
        /** The current session's app database, named and opened on
         *  first use. */
        db: {
            /** @param {string} sql @param {unknown[]} [params] */
            async query(sql, params) {
                return (await appDbs.dbFor(session().name)).query(sql, /** @type {any} */ (params));
            },
            /** @param {[string, unknown[]?][]} statements */
            async transaction(statements) {
                return (await appDbs.dbFor(session().name)).transaction(/** @type {any} */ (statements));
            },
            /** The database's state, and this tab's part in serving it. */
            async info() {
                const client = await appDbs.dbFor(session().name);
                const [info, status] = await Promise.all([client.info(), client.status()]);
                return { ...info, status };
            },
            /** The database as the session dialog shows it; null if none. */
            async describe() {
                return appDbs.describe(session().name);
            },
            /** Export it as the dialog does: the file's size and header. */
            async export() {
                const bytes = await appDbs.exportFile(session().name);
                return { size: bytes.length, header: new TextDecoder().decode(bytes.subarray(0, 15)) };
            },
            /** The databases this page holds a client for, with the sessions using each. */
            held() {
                return Object.fromEntries(appDbs.held());
            },
            async release() {
                await appDbs.release(session().name);
                return this.held();
            },
            /** Take a checkpoint, as the dialog does. @param {string} [label] */
            async checkpoint(label) {
                return appDbs.checkpoint(session().name, label);
            },
            async checkpoints() {
                return appDbs.checkpoints(session().name);
            },
            /** Restore, as the dialog does (no asking). @param {string} id */
            async restore(id) {
                return appDbs.restore(session().name, id);
            },
            /** The restore the agent asks about, waiting on the person, if one is. */
            async asking() {
                const id = await appDbs.idOf(session().name);
                const open = id === null ? undefined : dbRestores.asking[id];
                return open === undefined ? null : { checkpoint: open.checkpoint, asker: open.asker };
            },
            /** Answer it as the preview's buttons do. @param {boolean} yes */
            async answer(yes) {
                const id = await appDbs.idOf(session().name);
                if (id !== null) dbRestores.asking[id]?.answer(yes);
            },
            /** How many restores this page has heard of. */
            restores() {
                return dbRestores.restored.count;
            },
            /** Announce a sync that brought another device's changes to
             *  the database, as one does, without a second device. */
            async announceSync() {
                const id = await appDbs.idOf(session().name);
                if (id === null) throw new Error("the session has no database yet");
                dbRestores.announce(id, "sync");
            },
            /** Start the database's next epoch. */
            async newEpoch() {
                return (await appDbs.dbFor(session().name)).newEpoch();
            },
        },
        /** The vault of keys for apps, and its grants. Nothing here
         *  returns a key's value. */
        vault: {
            /** The entries, each without its value. */
            entries() {
                return vault.entries.map((e) => ({ id: e.id, label: e.label, origins: [...e.origins], ...(e.agentName !== undefined && { agentName: e.agentName }), hasValue: true }));
            },
            /** Add a key, as settings do; its id.
             *  @param {{ label: string, value: string, origins: string[] }} fields */
            add(fields) {
                return vault.add(fields);
            },
            /** @param {string} id */
            remove(id) {
                vault.remove(id);
            },
            /** Grant app `appKey` the key in entry `entryId` for `need`
             *  (`{ name, origins }`). @param {string} appKey @param {import("./vault.svelte.js").Need} need @param {string} entryId */
            grant(appKey, need, entryId) {
                vault.grant(appKey, need, entryId);
                return vault.grantsOf(appKey);
            },
            /** @param {string} appKey @param {string} [name] */
            revoke(appKey, name) {
                vault.revoke(appKey, name);
                return vault.grantsOf(appKey);
            },
            /** @param {string} appKey */
            grantsOf(appKey) {
                return vault.grantsOf(appKey);
            },
            /** @param {string} id */
            usedBy(id) {
                return vault.usedBy(id);
            },
            /** The current session's app, as grants name it. */
            appKey() {
                return studio.appKey(session().name);
            },
            /** The apps allowed the model, by app key. */
            models() {
                return { ...vault.models };
            },
            /** @param {string} appKey */
            revokeModel(appKey) {
                vault.revokeModel(appKey);
                return this.models();
            },
            /** Make entry `id` available to every session's agent as
             *  `name`, or with null no longer. @param {string} id @param {string | null} name */
            setAgentName(id, name) {
                vault.setAgentName(id, name);
                return this.entries();
            },
            /** Grant the current session's agent entry `entryId` as
             *  `want.name`, for `want.origins`; its grants.
             *  @param {{ name: string, origins: string[] }} want @param {string} entryId */
            grantAgent(want, entryId) {
                vault.grantAgent(session().name, want, entryId);
                return vault.agentGrantsOf(session().name);
            },
            /** @param {string} [name] */
            revokeAgent(name) {
                vault.revokeAgent(session().name, name);
                return vault.agentGrantsOf(session().name);
            },
            /** The secrets the current session's agent has: names and
             *  origins, never values. */
            agentSecrets() {
                return Object.fromEntries(Object.entries(vault.agentSecrets(session().name)).map(([n, s]) => [n, s.origins]));
            },
            /** The key the current session's agent is asking for
             *  (`request_secret`), or null. */
            keyRequest() {
                const q = keyRequests.open(session().name);
                return q === undefined ? null : { name: q.name, origins: [...q.origins], why: q.why };
            },
            /** Answer it, as the chat's picker does: an entry's id to
             *  grant, or null for Not now. @param {string | null} entryId */
            answerKeyRequest(entryId) {
                keyRequests.answer(session().name, entryId);
                return vault.agentGrantsOf(session().name);
            },
            /** The sites the current session's agent may open. */
            sites() {
                return vault.sitesOf(session().name);
            },
            /** @param {string} [domain] */
            revokeSites(domain) {
                vault.revokeSites(session().name, domain);
                return vault.sitesOf(session().name);
            },
            /** The sites the current session's agent is asking to open
             *  (`request_sites`), or null. */
            sitesRequest() {
                const q = siteRequests.open(session().name);
                return q === undefined ? null : { domains: [...q.domains], why: q.why };
            },
            /** Answer it, as the card does: the domains allowed, or none
             *  for Not now. @param {string[]} domains */
            answerSitesRequest(domains) {
                siteRequests.answer(session().name, domains);
                return vault.sitesOf(session().name);
            },
        },
        /** What the current session's agent is asking the person about
         *  its browser tabs (a step to confirm, a handoff), or null. */
        browserAsk() {
            const q = browserAsks.openConfirm(session().name) ?? browserAsks.openHandoff(session().name);
            return q === undefined ? null : { ...q, answer: undefined };
        },
        /** Answer it, as its card does: yes (or Done), or no (or Skip).
         *  @param {boolean} yes */
        answerBrowserAsk(yes) {
            browserAsks.answer(session().name, yes);
        },
        /** The studio's browser extension: whether it's here, and a call
         *  of one of its ops (see `extension/src/protocol.js`). */
        extension: {
            status() {
                return { status: browserExtension.status, version: browserExtension.version, problem: browserExtension.problem, held: browserExtension.held };
            },
            /** @param {string} op @param {Record<string, unknown>} [args] */
            call(op, args) {
                return browserExtension.call(op, args);
            },
        },
        /** Sync, as the session list works it. */
        sync: {
            /** Each session's sync, the cloud sessions and the trash. */
            state() {
                return {
                    connected: sync.connected,
                    problem: sync.problem,
                    status: Object.fromEntries(Object.entries(sync.status).map(([k, v]) => [k, v.state + (v.detail ? `: ${v.detail}` : "")])),
                    cloud: sync.cloud.map((c) => ({ ...c })),
                    trash: sync.trash.map((t) => ({ ...t })),
                    dbs: Object.fromEntries(Object.entries(sync.dbs).map(([k, v]) => [k, v.state + (v.detail ? `: ${v.detail}` : "")])),
                };
            },
            /** Settle the current session's database's conflict, as the dialog will. @param {"mine" | "theirs"} keep */
            async resolveDb(keep) {
                await sync.resolveDb(session().name, keep);
                return this.state();
            },
            async sweep() {
                await sync.sweep({ force: true });
                return this.state();
            },
            /** @param {string} [name] the current session's when left out */
            async now(name) {
                await sync.syncNow(name ?? session().name);
                return this.state();
            },
            /** @param {string} name */
            async download(name) {
                await sync.download(name);
                return this.state();
            },
            /** @param {string} name */
            async useSynced(name) {
                await sync.useSynced(name);
                return this.state();
            },
            /** @param {string} name */
            async keepMine(name) {
                await sync.keepMine(name);
                return this.state();
            },
            /** @param {string} name */
            async deleteEverywhere(name) {
                await sync.deleteEverywhere(name);
                return this.state();
            },
            /** @param {string} name */
            async restore(name) {
                await sync.restore(name);
                return this.state();
            },
            async emptyTrash() {
                await sync.emptyTrash();
                return this.state();
            },
        },
    };
}
