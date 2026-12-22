import { join } from "node:path";
import { replicaSource } from "../src/lib/hub/replica-source.js";
import { PortHost } from "../src/lib/hub/port-host.js";
import { DurableRequestLedger } from "./ledger.mjs";
import { HubAppAgent } from "./apps/agent.mjs";
import { HubCalls } from "./calls.mjs";
import { HubDatabases } from "./apps/databases.mjs";
import { createPublicFetch } from "./browser/public-fetch.js";
import { HubKeys } from "./keys.mjs";
import { HubPreviews } from "./apps/previews.mjs";
import { SiteApprovals } from "./approvals.mjs";
import { HubClock } from "./clock.mjs";
import { Allowance } from "../src/lib/allowance.js";
import { scheduledRunner } from "./delegates.mjs";
import { ScheduleHolds, scheduleControls } from "./schedule-controls.mjs";
import { manageSessions } from "./manage.mjs";
import { openChoices } from "./providers/choices.mjs";
import { openSessions } from "./sessions.mjs";
import { Trash } from "./trash.mjs";

// One controller for the lifetime of the locked installation. Recover
// every checkpoint before the first poll. Drain accepted fires while
// their session workspaces and databases are still open.
export async function openRuntime(options) {
    const { directory, model, scheduling = {} } = options;
    const { now, interval, capacity } = scheduling;
    const resources = new AsyncDisposableStack();
    const budgets = new Map();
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
        const keys = new HubKeys(directory);
        resources.defer(() => keys.close());
        const network = options.network ?? createPublicFetch();
        const approvals = new SiteApprovals(keys);
        // World checks this again after claiming a run, so one on its way
        // when its session goes to the trash doesn't start.
        const hold = (name, spec) => trash.has(name) ? "This session is in the trash" : holds.hold(name, spec);
        const background = { allowance, now, hold, paused: () => closing || holds.paused };
        const choices = options.registry && openChoices(directory, options.registry);
        if (choices) resources.defer(() => choices.close());
        const { modelFor, modelReady } = choices ?? {};
        const compaction = options.registry?.compaction ?? null;
        const agent = new HubAppAgent({
            store: options.store, worker: options.runner.worker, now,
            modelFor: modelFor ?? (() => model), modelOf: name => choices?.modelOptions(name).current ?? "",
        });
        const calls = new HubCalls({ phonicKey: options.phonicKey, openaiKey: options.openaiKey, nuanceKey: options.nuanceKey, fetch: options.fetch });
        const studio = await openSessions({ ...options, calls, network, keys, router: options.registry?.router ?? options.router, appAgent: agent, modelFor, modelReady, compaction, ledger, apps, approvals, background, trash });
        resources.defer(() => studio.close());
        resources.defer(() => approvals.close());
        const previews = new HubPreviews({ apps, agent, keys, network, studio, store: options.store, identity: options.identity });
        resources.defer(() => previews.close());

        let live = [];
        const clock = new HubClock({
            now, interval, hold,
            async workspaces() {
                live = await studio.workspaces();
                return live;
            },
            scheduledRunner: scheduledRunner({ model, modelFor, compaction, allowance, hold }),
            onWake: name => studio.opened(name)?.checkWake(),
            async afterTick() {
                // Also look for alerts left by a previous process, a busy
                // session or an exhausted budget. Wait only for admission.
                for (const ws of live) {
                    try { await studio.opened(ws.session)?.checkWake(); }
                    catch (error) { console.warn("Hub inbox check failed", ws.session, error); }
                }
            },
        });
        resources.defer(() => clock.close());
        const { manage, close } = manageSessions({
            store: options.store, studio, trash, apps, previews, holds, approvals, keys, clock, choices, budgets,
        });
        resources.defer(close);
        const controls = {
            ...scheduleControls({ holds, allowance, chat: studio.opened, clock }),
            ...approvals.controls,
        };
        const config = {
            keys: async () => keys.overview(),
            removeKey: async id => keys.remove(id),
            revokeKey: async (name, who, secret) => keys.revoke(name, who, secret),
            giveKey: approvals.controls.giveKey,
            variables: studio.variables,
            setVariables: studio.setVariables,
        };
        const replicas = replicaSource(options.store, options.identity, { hidden: trash.has });
        const models = choices && {
            modelOptions: choices.modelOptions,
            chooseModel(name, spec, revision) {
                return studio.opened(name).changeModel(() => choices.chooseModel(name, spec, revision));
            },
            modelList: options.registry.catalog,
        };
        const capabilities = ["sessions", "turns", "files", "recovery", "approvals", "schedules", "background", "replicas", "undo", "manage", "apps", "activity", "config", "edits", "context", "calls", "voices"];
        if (models) capabilities.push("models", "catalog");
        const host = new PortHost(studio, { ledger, controls, replicas, models, manage, apps: previews, activity: studio.activity, config,
            calls: { ...calls.starts, join: (...line) => calls.join(...line), recap: studio.recap, record: studio.recordCall } });
        resources.defer(() => host.close());
        const { hub } = studio;
        const command = (method, execute) => (name, arg, requestId) =>
            ledger.run(requestId, { name, method, args: [arg] }, () => execute(name, arg, requestId));
        if (!scheduling.deferStart) clock.start();
        return {
            studio, apps, clock, trash,
            send: command("send", hub.sendTracked),
            resume: command("resume", hub.resume),
            abandon: command("abandon", hub.abandon),
            serve: port => host.serve(port, capabilities),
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
