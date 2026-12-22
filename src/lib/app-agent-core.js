/**
 * An app's agent calls (`agex.task`, `agex.model`), checked and made into
 * what runs them. Local Studio (`app-tasks.svelte.js`) and a Hub
 * (`headless/apps/agent.mjs`) both build on these.
 */

import { fromJsonSchema } from "agex-ts";

/** The most model calls one task call makes. */
export const TASK_STEPS = 30;
/** The most tokens each asks for. */
export const TASK_TOKENS = 8000;
/** The most tokens one model call of an app's own agent asks for, and
 *  what it asks for when the app's settings name none. */
const MODEL_MAX_TOKENS = 16_000;
const MODEL_DEFAULT_TOKENS = 8000;

/**
 * A task as an app defines it: the call's `spec`.
 *
 * @typedef {{ name: string, instructions: string, params?: Record<string, object>, returns?: object }} AppTaskSpec
 */

/**
 * The spec, checked: a refusal names what is wrong.
 *
 * @param {unknown} spec
 * @returns {AppTaskSpec}
 */
export function checkSpec(spec) {
    const s = /** @type {any} */ (spec);
    if (s === null || typeof s !== "object") throw new Error("agex.task: give it { name, instructions, params, returns }");
    if (typeof s.name !== "string" || !/^[A-Za-z_][\w-]{0,63}$/.test(s.name)) {
        throw new Error("agex.task: name is an identifier (letters, digits, _ and -; at most 64)");
    }
    if (typeof s.instructions !== "string" || s.instructions.trim() === "") throw new Error(`agex.task ${s.name}: say what to do in instructions`);
    if (s.instructions.length > 20_000) throw new Error(`agex.task ${s.name}: instructions are past 20,000 characters`);
    if (s.params !== undefined && (s.params === null || typeof s.params !== "object" || Array.isArray(s.params))) {
        throw new Error(`agex.task ${s.name}: params map each input's name to its JSON Schema`);
    }
    for (const [k, v] of Object.entries(s.params ?? {})) {
        if (v === null || typeof v !== "object") throw new Error(`agex.task ${s.name}: params.${k} is a JSON Schema (an object)`);
    }
    if (s.returns !== undefined && (s.returns === null || typeof s.returns !== "object")) {
        throw new Error(`agex.task ${s.name}: returns is a JSON Schema (an object)`);
    }
    return s;
}

/**
 * A model call as an app's own agent sends it: agex-ts messages, tool
 * specs and settings.
 *
 * @typedef {{ messages: import("agex-ts").Message[], tools: import("agex-ts").ToolSpec[], settings: import("agex-ts").Settings }} AppModelCall
 */

/**
 * The call, checked: a refusal names what is wrong.
 *
 * @param {{ messages: unknown, tools: unknown, settings: unknown }} call
 * @returns {AppModelCall}
 */
export function checkModelCall({ messages, tools, settings }) {
    if (!Array.isArray(messages) || messages.length === 0) throw new Error("agex.model: stream takes the messages so far, a non-empty list");
    for (const m of messages) {
        if (m === null || typeof m !== "object" || typeof m.role !== "string" || !Array.isArray(m.parts)) {
            throw new Error("agex.model: each message is an agex-ts Message ({ id, role, parts })");
        }
    }
    if (!Array.isArray(tools)) throw new Error("agex.model: tools is a list of { name, description, parameters }");
    for (const t of tools) {
        if (t === null || typeof t !== "object" || typeof t.name !== "string" || t.parameters === null || typeof t.parameters !== "object") {
            throw new Error("agex.model: each tool is { name, description, parameters }, its parameters a JSON Schema");
        }
    }
    if (settings !== undefined && settings !== null && typeof settings !== "object") throw new Error("agex.model: settings is an object");
    return { messages, tools, settings: /** @type {import("agex-ts").Settings} */ (settings ?? {}) };
}

/**
 * What an app's agent's request goes with: its own token cap (within
 * the studio's) and temperature, and the viewer's thinking. Provider-specific
 * settings (`extra`) are dropped: they could route the request to a
 * model the viewer didn't choose.
 *
 * @param {import("agex-ts").Settings} asked @param {import("agex-ts").Settings["thinking"]} thinking
 * @returns {import("agex-ts").Settings}
 */
export function modelSettings(asked, thinking) {
    const max = typeof asked.maxTokens === "number" && asked.maxTokens > 0 ? Math.min(Math.floor(asked.maxTokens), MODEL_MAX_TOKENS) : MODEL_DEFAULT_TOKENS;
    return {
        maxTokens: max,
        ...(typeof asked.temperature === "number" && { temperature: asked.temperature }),
        ...(thinking !== undefined && { thinking }),
    };
}

/** The spec as agex-ts takes a task. @param {AppTaskSpec} spec */
export function taskOf({ name, instructions, params = {}, returns }) {
    const schema = (/** @type {object} */ json) => fromJsonSchema(/** @type {any} */ (json));
    return {
        name,
        instructions,
        params: Object.fromEntries(Object.entries(params).map(([key, json]) => [key, schema(json)])),
        ...(returns !== undefined && { returns: schema(returns) }),
    };
}

/** A model call that failed, with what the viewer's provider makes of
 *  its error: whether it is worth resuming, and the error in words. */
export class AppModelError extends Error {
    /** @param {unknown} cause @param {import("agex-ts").Provider} provider */
    constructor(cause, provider) {
        super(cause instanceof Error ? cause.message : String(cause));
        this.name = cause instanceof Error ? cause.name : "Error";
        /** @type {boolean} */
        this.transient = provider.transient(cause);
        /** @type {string | null} */
        this.description = provider.describe?.(cause) ?? null;
    }
}

