import { beforeEach, describe, expect, it, vi } from 'vitest'
import { get } from 'svelte/store'
import { helperRefusal, loadPlanModels, planCatalogStore, planModel, planModels, planNoticeSeen, notePlanNoticeSeen } from './chatgpt-plan.js'
import { KEY_HEADER } from './helper-client.js'

const URL = 'http://127.0.0.1:8791'

beforeEach(() => {
    const items = new Map([['agex-studio-helper-keys', JSON.stringify({ [URL]: 'paired-key' })]])
    vi.stubGlobal('localStorage', {
        getItem: (k) => items.get(k) ?? null,
        setItem: (k, v) => items.set(k, String(v)),
    })
})

const PROMPT = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] }

describe('a ChatGPT plan through the helper', () => {
    it("sends this browser's key and its session, never the SDK's placeholder bearer", async () => {
        const seen = []
        const fetch = vi.fn(async (url, init) => {
            seen.push({ url: String(url), headers: new Headers(init.headers), credentials: init.credentials })
            return Response.json({ error: { message: 'stop here', type: 'invalid_request_error' } }, { status: 400 })
        })
        await expect(planModel('gpt-x', { url: URL, fetch, session: 's-1' }).doStream(PROMPT)).rejects.toThrow(/stop here/)
        expect(seen[0].url).toBe(`${URL}/v1/responses`)
        expect(seen[0].headers.get(KEY_HEADER)).toBe('paired-key')
        expect(seen[0].headers.get('x-agex-session')).toBe('s-1')
        expect(seen[0].headers.get('authorization')).toBeNull()
        expect(seen[0].credentials).toBe('omit')
    })

    it("says the helper's own refusals in words, and leaves OpenAI's to the SDK", async () => {
        const unpaired = vi.fn(async () => Response.json({ error: 'unpaired', detail: 'x' }, { status: 401 }))
        await expect(planModel('gpt-x', { url: URL, fetch: unpaired }).doStream(PROMPT)).rejects.toThrow(/isn't paired/)
        await expect(planModels(URL, unpaired)).rejects.toThrow(/isn't paired/)
        const down = vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')))
        await expect(planModel('gpt-x', { url: URL, fetch: down }).doStream(PROMPT)).rejects.toThrow(/pnpm helper/)
        expect(helperRefusal(URL, 401, { error: 'sign_in_required' })?.message).toMatch(/Continue with ChatGPT/)
        expect(helperRefusal(URL, 403, { error: 'plan_not_enabled' })?.message).toMatch(/allow it/)
        expect(helperRefusal(URL, 403, { error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'm' } })).toBeNull()
    })

    it("lists the plan's models meant for a picker, with their windows and images", async () => {
        const fetch = vi.fn(async () =>
            Response.json({
                models: [
                    { slug: 'gpt-x', display_name: 'GPT-X', visibility: 'list', context_window: 500000, input_modalities: ['text', 'image'] },
                    { slug: 'gpt-t', display_name: 'GPT-T', visibility: 'list', context_window: 272000, input_modalities: ['text'] },
                    { slug: 'hidden', display_name: 'Hidden', visibility: 'hide' },
                ],
            }),
        )
        expect(await planModels(URL, fetch)).toEqual([
            { slug: 'gpt-x', name: 'GPT-X', context: 500000, images: true },
            { slug: 'gpt-t', name: 'GPT-T', context: 272000, images: false },
        ])
    })

    it('shows the first-use notice once', () => {
        expect(planNoticeSeen()).toBe(false)
        notePlanNoticeSeen()
        expect(planNoticeSeen()).toBe(true)
    })

    it("keeps the latest listing's models when an earlier one answers late", async () => {
        const answer = (slug) => Response.json({ models: [{ slug, display_name: slug, visibility: 'list' }] })
        let releaseSlow
        const slow = vi.fn(() => new Promise((resolve) => (releaseSlow = () => resolve(answer('from-a')))))
        const fast = vi.fn(async () => answer('from-b'))
        planCatalogStore.set(null)
        const first = loadPlanModels('http://127.0.0.1:1111', slow)
        await loadPlanModels('http://127.0.0.1:2222', fast)
        releaseSlow()
        await first
        expect(get(planCatalogStore)?.map((m) => m.slug)).toEqual(['from-b'])
        planCatalogStore.set(null)
    })
})
