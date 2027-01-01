import { rmSync } from "node:fs";
import { join } from "node:path";
import { MAIL_WAITS } from "../src/lib/hub/mail.js";
import { replicaSource } from "../src/lib/hub/replica-source.js";
import { News } from "../src/lib/hub/news.js";
import { PortHost } from "../src/lib/hub/port-host.js";
import { DurableRequestLedger } from "./ledger.mjs";
import { HubAppAgent } from "./apps/agent.mjs";
import { HubCalls } from "./calls.mjs";
import { HubDatabases } from "./apps/databases.mjs";
import { LivePreviews } from "./apps/live.mjs";
import { createPublicFetch } from "./browser/public-fetch.js";
import { HubPreviews } from "./apps/previews.mjs";
import { SiteApprovals } from "./approvals.mjs";
import { HubClock } from "./clock.mjs";
import { HistoryExpiry, mounted } from "./expiry.mjs";
import { Allowance } from "../src/lib/allowance.js";
import { generateTitle } from "../src/lib/titles.js";
import { scheduledRunner } from "./delegates.mjs";
import { ScheduleHolds, scheduleControls } from "./schedule-controls.mjs";
import { manageSessions } from "./manage.mjs";
import { openChoices } from "./providers/choices.mjs";
import { publishSessions } from "./publish.mjs";
import { openSessions } from "./sessions.mjs";
import { Trash } from "./trash.mjs";

/** @typedef {import("agex-ts").AgentOptions["model"]} Model */
/** @typedef {import("../src/lib/hub/port-host.js").Models} Models */
/** @typedef {Awaited<ReturnType<typeof openRuntime>>} Runtime */
/**
 * An open Hub store, and what runs on it: `registry`'s models, or `model`
 * alone. `gistToken` is what sessions are published with, null when there is
 * none. History more than `historyDays` old goes: 0, the default, keeps it.
 * `deferStart` leaves starting the clock and that to the caller. `network`,
 * `router`, `fetch` and the rest of `scheduling` are for tests.
 *
 * @typedef {Pick<import("./store.mjs").HubStore, "directory" | "store" | "identity"> & {
 *   model?: Model,
 *   registry?: import("./providers/registry.mjs").Registry,
 *   scheduling?: { now?: () => number, interval?: number, capacity?: number, patience?: number, deferStart?: boolean },
 *   phonicKey?: string,
 *   openaiKey?: string,
 *   nuanceKey?: string,
 *   gistToken?: () => Promise<string | null>,
 *   historyDays?: number,
 *   fetch?: typeof fetch,
 * } & Pick<import("./sessions.mjs").SessionsOptions, "runner" | "browser" | "allowedSites" | "network" | "router" | "python">} RuntimeOptions
 */

// One controller for the lifetime of the locked installation. Recover
// every checkpoint before the first poll. Drain accepted fires while
// their session workspaces and databases are still open.
/** @param {RuntimeOptions} options */
export async function openRuntime(options) {
    const { directory, model, scheduling = {} } = options;
    const { now, interval, capacity } = scheduling;
    const resources = new AsyncDisposableStack();
    /** @type {Map<string, Allowance>} */
    const budgets = new Map();
    /** @param {string} name @returns {Allowance} */
    function allowance(name) {
        if (!budgets.has(name)) budgets.set(name, new Allowance({ now, capacity }));
        return budgets.get(name);
    }
    let closing = false;
    try {
        const ledger = new DurableRequestLedger(join(directory, "admissions.sqlite"));
        resources.defer(() => ledger.close());
        const holds = new ScheduleHolds(directory);
        resources.defer(() => holds.close());
        const trash = await Trash.open(options.store);
        const apps = new HubDatabases({ ...options, trash });
        resources.defer(() => apps.close());
        // The Hub kept the owner's keys for services here once.
        rmSync(join(directory, "keys.sqlite"), { force: true });
        const network = options.network ?? createPublicFetch();
        const approvals = new SiteApprovals({ patience: scheduling.patience });
        // World checks this again after claiming a run, so one on its way
        // when its session goes to the trash doesn't start.
        const hold = (/** @type {string} */ name, /** @type {import("@agex-ts/world").ScheduleSpec} */ spec) => trash.has(name) ? "This session is in the trash" : holds.hold(name, spec);
        const background = { allowance, now, hold, paused: () => closing || holds.paused, mailWait: () => MAIL_WAITS[holds.mail] };
        const choices = options.registry && openChoices(directory, options.registry);
        if (choices) resources.defer(() => choices.close());
        const { modelFor, modelReady } = choices ?? {};
        const folding = choices && { compactionFor: choices.compactionFor, prepareWindow: choices.prepareWindow };
        const agent = new HubAppAgent({
            store: options.store, worker: options.runner.worker, now,
            modelFor: modelFor ?? (() => model), modelOf: name => choices?.modelOptions(name).current ?? "",
        });
        const calls = new HubCalls({ phonicKey: options.phonicKey, openaiKey: options.openaiKey, nuanceKey: options.nuanceKey, fetch: options.fetch });
        const live = new LivePreviews();
        const news = new News();
        resources.defer(() => news.close());
        // On the session's own model, as its turns are.
        const titler = modelFor && ((/** @type {string} */ name, /** @type {string} */ transcript, /** @type {AbortSignal} */ signal) =>
            generateTitle(modelFor(name, `${name}:title`), transcript, { signal, thinking: null }));
        const studio = await openSessions({ ...options, calls, live, network, router: options.registry?.router ?? options.router, appAgent: agent, modelFor, modelReady, ...folding, ledger, apps, approvals, background, trash, titler, news });
        resources.defer(() => studio.close());
        resources.defer(() => approvals.close());
        const previews = new HubPreviews({ apps, agent, studio, store: options.store, identity: options.identity });
        resources.defer(() => previews.close());

        /** @type {import("@agex-ts/world").Workspace[]} */
        let open = [];
        /** The workspaces of schedules' delegates at work.
         *  @type {Set<import("@agex-ts/world").Workspace>} */
        const scheduled = new Set();
        const clock = new HubClock({
            now, interval, hold,
            async workspaces() {
                open = await studio.workspaces();
                return open;
            },
            scheduledRunner: scheduledRunner({ model, modelFor, modelReady, ...folding, allowance, hold, open: scheduled }),
            onWake: name => studio.opened(name)?.checkWake(),
            onRan: () => news.changed(),
            async afterTick() {
                // Also look for alerts left by a previous process, a busy
                // session or an exhausted budget. Wait only for admission.
                for (const ws of open) {
                    try { await studio.opened(ws.session)?.checkWake(); }
                    catch (error) { console.warn("Hub inbox check failed", ws.session, error); }
                }
            },
        });
        resources.defer(() => clock.close());
        const { manage, close } = manageSessions({
            store: options.store, studio, trash, apps, previews, holds, approvals, clock, choices, budgets,
        });
        resources.defer(close);
        const expiry = new HistoryExpiry({
            store: options.store, days: options.historyDays ?? 0, keep: () => [...studio.pointsAt(), ...[...scheduled].flatMap(mounted)],
            idle: () => !clock.busy && !studio.busy(),
        });
        resources.defer(() => expiry.close());
        const publishing = options.gistToken && publishSessions({
            store: options.store, studio, token: options.gistToken, shrinking: options.runner.shrinking, fetch: options.fetch,
        });
        if (publishing) resources.defer(publishing.close);
        /** @type {import("../src/lib/hub/port-host.js").Controls} */
        const controls = {
            ...scheduleControls({ holds, allowance, chat: studio.opened, clock }),
            ...approvals.controls,
        };
        /** @type {import("../src/lib/hub/port-host.js").Config} */
        const config = {
            variables: studio.variables,
            setVariables: studio.setVariables,
        };
        const replicas = replicaSource(options.store, options.identity, {
            hidden: trash.has, busy: async name => {
                const chat = studio.opened(name);
                return !!chat && (chat.busy || await chat.working());
            },
        });
        /** @type {Models | undefined} */
        const models = choices && {
            modelOptions: choices.modelOptions,
            chooseModel(name, spec, revision) {
                return studio.opened(name).changeModel(() => choices.chooseModel(name, spec, revision));
            },
            chooseFold(name, budget, revision) {
                return studio.opened(name).changeModel(() => choices.chooseFold(name, budget, revision));
            },
            modelList: options.registry.catalog,
            chatgptStatus: options.registry.chatgptStatus,
        };
        /** @type {import("../src/lib/hub/port-host.js").Calls} */
        const voice = { ...calls.starts, join: (...line) => calls.join(...line), recap: studio.recap, recordCall: studio.recordCall };
        const host = new PortHost(studio, { ledger, controls, replicas, models, manage, apps: previews, live, activity: studio.activity, config, calls: voice, browser: options.browser?.view && options.browser, publish: publishing?.service, news });
        resources.defer(() => host.close());
        const { hub } = studio;
        /** @template T @param {string} method @param {(name: string, arg: string, requestId: string) => T | Promise<T>} execute */
        const command = (method, execute) => (/** @type {string} */ name, /** @type {string} */ arg, /** @type {string} */ requestId) =>
            ledger.run(requestId, { name, method, args: [arg] }, () => execute(name, arg, requestId));
        const start = () => {
            clock.start();
            expiry.start();
        };
        if (!scheduling.deferStart) start();
        return {
            studio, apps, clock, trash, start,
            send: command("send", hub.sendTracked),
            resume: command("resume", hub.resume),
            abandon: command("abandon", hub.abandon),
            serve: (/** @type {MessagePort} */ port) => host.serve(port),
            close() {
                closing = true;
                return resources.disposeAsync();
            },
        };
    } catch (error) {
        closing = true;
        await resources.disposeAsync();
        throw error;
    }
}
