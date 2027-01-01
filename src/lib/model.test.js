import { describe, expect, it, vi } from 'vitest'
import {
    anthropicBaseUrl,
    buildModel,
    conversationKey,
    sessionAffinityFetch,
    thinkingOf,
    usesSessionAffinity,
} from './model.js'
import { DEFAULTS } from './settings.js'

const custom = (over = {}) => ({ ...DEFAULTS, accessMode: 'custom', wire: 'anthropic', baseUrl: 'http://localhost:3456', endpointModel: 'claude-sonnet-5', ...over })

const body = (messages) => JSON.stringify({ model: 'm', messages })

describe('the session affinity key', () => {
    it('goes to an Anthropic-shaped custom endpoint other than Anthropic', () => {
        expect(usesSessionAffinity(custom())).toBe(true)
        expect(usesSessionAffinity(custom({ baseUrl: 'https://api.anthropic.com' }))).toBe(false)
        expect(usesSessionAffinity(custom({ wire: 'openai' }))).toBe(false)
        expect(usesSessionAffinity({ ...DEFAULTS, accessMode: 'openrouter' })).toBe(false)
    })

    it('names the session and the conversation’s first tool_use, once there is one', () => {
        expect(conversationKey('main', body([{ role: 'user', content: 'hi' }]))).toBeNull()
        const later = body([
            { role: 'user', content: 'hi' },
            { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', id: 'toolu_1', name: 'x', input: {} }] },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'done' }] },
            { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_2', name: 'x', input: {} }] },
        ])
        expect(conversationKey('main', later)).toBe('agex-studio:main:toolu_1')
        expect(conversationKey('main', 'not json')).toBeNull()
    })

    it('rides a request with one, and is dropped for an origin whose CORS refuses it', async () => {
        const tagged = body([{ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'x', input: {} }] }])
        const seen = []
        const ok = vi.fn(async (_url, init) => {
            seen.push(init?.headers?.['x-session-affinity'] ?? null)
            return new Response('{}')
        })
        await sessionAffinityFetch('s', ok)('http://localhost:1/v1/messages', { method: 'POST', body: tagged })
        expect(seen).toEqual(['agex-studio:s:t1'])

        // a proxy that refuses the header fails like a network error
        const refusing = vi.fn(async (_url, init) => {
            if (init?.headers?.['x-session-affinity']) throw new TypeError('Failed to fetch')
            return new Response('{}')
        })
        const f = sessionAffinityFetch('s', refusing)
        await f('http://localhost:2/v1/messages', { method: 'POST', body: tagged })
        await f('http://localhost:2/v1/messages', { method: 'POST', body: tagged })
        // tagged, retried untagged, then untagged from the start
        expect(refusing.mock.calls.map(([, init]) => init?.headers?.['x-session-affinity'] ?? null)).toEqual([
            'agex-studio:s:t1',
            null,
            null,
        ])
    })
})

describe('the model', () => {
    it('takes an Anthropic endpoint’s root with or without /v1', () => {
        expect(anthropicBaseUrl('http://localhost:3456')).toBe('http://localhost:3456/v1')
        expect(anthropicBaseUrl('http://localhost:3456/v1/')).toBe('http://localhost:3456/v1')
    })

    it('is built for each service', () => {
        const or = buildModel({ ...DEFAULTS, routerKey: 'k', routerModel: 'meta/muse-spark-1.3-contributor' }, { session: 's' })
        expect(or.modelId).toBe('meta/muse-spark-1.3-contributor')
        expect(buildModel(custom(), { session: 's' }).provider).toMatch(/anthropic/)
        expect(buildModel(custom({ wire: 'openai', endpointModel: 'llama' }), { session: 's' }).modelId).toBe('llama')
        expect(() => buildModel({ ...DEFAULTS, accessMode: 'scripted' }, { session: 's' })).toThrow(/no model/)
    })

    it("sends each service its own key: the endpoint's to the endpoint, never the OpenRouter key", async () => {
        /** @type {Record<string, string>[]} */
        const sent = []
        const fetch = vi.fn(async (_url, init) => {
            sent.push(Object.fromEntries(Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)])))
            return new Response('{}', { status: 500 })
        })
        const call = (model) => model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }).catch(() => {})
        const both = { routerKey: 'sk-or-ROUTER', endpointKey: 'ENDPOINT' }
        await call(buildModel(custom({ ...both, baseUrl: 'https://api.anthropic.com' }), { session: 's', fetch }))
        await call(buildModel(custom({ ...both, wire: 'openai', baseUrl: 'http://localhost:8080/v1' }), { session: 's', fetch }))
        await call(buildModel({ ...DEFAULTS, ...both, routerModel: 'x/y' }, { session: 's', fetch }))
        expect(sent[0]?.['x-api-key']).toBe('ENDPOINT')
        expect(sent[1]?.authorization).toBe('Bearer ENDPOINT')
        expect(sent[2]?.authorization).toBe('Bearer sk-or-ROUTER')
        // the turns name the studio to OpenRouter as its tools do
        expect(sent[2]?.['x-title']).toBe('agex studio')
        expect(sent[2]?.['http-referer']).toBe('https://agex.studio')
        expect(JSON.stringify(sent.slice(0, 2))).not.toContain('sk-or-ROUTER')
    })

    it("carries the model's provider routing to OpenRouter, and none when it's left to OpenRouter", async () => {
        /** @type {any[]} */
        const bodies = []
        const fetch = vi.fn(async (_url, init) => {
            bodies.push(JSON.parse(String(init?.body)))
            return new Response('{}', { status: 500 })
        })
        const call = (model) => model.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }).catch(() => {})
        const s = { ...DEFAULTS, routerKey: 'k', routerModel: 'x/y' }
        await call(buildModel(s, { session: 's', fetch }))
        await call(buildModel({ ...s, routerZdr: true, routerRouting: { 'x/y': { provider: 'p/fast', only: true, sort: null } } }, { session: 's', fetch }))
        expect(bodies[0].provider).toBeUndefined()
        expect(bodies[1].provider).toEqual({ order: ['p/fast'], allow_fallbacks: false, zdr: true })
    })

    it('maps thinking off to false', () => {
        expect(thinkingOf({ ...DEFAULTS, thinking: 'off' })).toBe(false)
        expect(thinkingOf({ ...DEFAULTS, thinking: 'high' })).toBe('high')
    })
})

describe('a ChatGPT plan', () => {
    const plan = (over = {}) => ({ ...DEFAULTS, accessMode: 'chatgpt', chatgptModel: 'gpt-x', helperUrl: 'http://127.0.0.1:8791', ...over })

    it("takes its window and images from the plan's model list, the settings standing in before it", async () => {
        const { planCatalogStore } = await import('./chatgpt-plan.js')
        const { contextOf, foldBudgetOf, visionOf, WINDOW_SHARE } = await import('./model.js')
        planCatalogStore.set(null)
        expect(contextOf(plan())).toBeNull()
        expect(visionOf(plan({ vision: false }))).toBe(false)
        expect(foldBudgetOf(plan({ foldBudget: 500_000 }))).toBe(500_000)
        planCatalogStore.set([{ slug: 'gpt-x', name: 'GPT-X', context: 272_000, images: true }])
        expect(contextOf(plan())).toBe(272_000)
        expect(visionOf(plan({ vision: false }))).toBe(true)
        expect(foldBudgetOf(plan({ foldBudget: 500_000 }))).toBe(Math.floor(272_000 * WINDOW_SHARE))
        expect(foldBudgetOf(plan({ foldBudget: 100_000 }))).toBe(100_000)
        planCatalogStore.set(null)
    })

    it("is OpenAI's Responses model, aimed at the helper", async () => {
        const model = buildModel(plan(), { session: 's' })
        expect(model.provider).toBe('openai.responses')
        expect(model.modelId).toBe('gpt-x')
    })
})

describe('local catalog preload', () => {
    it('only holds the matching provider and releases the first turn if discovery stalls', async () => {
        const { pendingCatalog, preloadCatalog } = await import('./model.js')
        const s = { ...DEFAULTS, accessMode: 'chatgpt' }
        const response = Promise.withResolvers()
        vi.useFakeTimers()
        vi.stubGlobal('fetch', () => response.promise)
        try {
            preloadCatalog('chatgpt', s.helperUrl)
            expect(pendingCatalog(custom())).toBeUndefined()
            const ready = pendingCatalog(s)
            expect(ready).toBeDefined()
            await vi.advanceTimersByTimeAsync(2000)
            expect(pendingCatalog(s)).toBeUndefined()
            await ready
        } finally {
            response.reject(new Error('offline'))
            vi.unstubAllGlobals()
            vi.useRealTimers()
        }
    })
})

it('limits local folding to the selected endpoint’s own context window', async () => {
    const { preloadEndpoint, pendingCatalog, foldBudgetOf } = await import('./model.js')
    vi.stubGlobal('fetch', async () => Response.json({ data: [{ id: 'small', context_length: 32000 }] }))
    try {
        const s = custom({ wire: 'openai', endpointModel: 'small', foldBudget: 100000 })
        preloadEndpoint(s)
        await pendingCatalog(s)
        expect(foldBudgetOf(s)).toBe(24000)
        expect(foldBudgetOf({ ...s, endpointKey: 'different' })).toBe(100000)
        expect(foldBudgetOf({ ...s, foldBudget: 0 })).toBe(0)
    } finally {
        vi.unstubAllGlobals()
    }
})
