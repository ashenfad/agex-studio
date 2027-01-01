import { beforeEach, describe, expect, it, vi } from 'vitest'

// an in-memory localStorage: Node's own global (Node 22+) has none of
// the methods without a backing file
beforeEach(() => {
    const items = new Map()
    vi.stubGlobal('localStorage', {
        getItem: (k) => items.get(k) ?? null,
        setItem: (k, v) => items.set(k, String(v)),
        removeItem: k => items.delete(k),
        clear: () => items.clear(),
    })
    vi.resetModules()
})

describe('settings', () => {
    it('start from the defaults, persist an update, and tell subscribers', async () => {
        const { getSettings, settingsStore, updateSettings, STORAGE_KEY } = await import('./settings.js')
        expect(getSettings().accessMode).toBe('openrouter')
        const seen = []
        const stop = settingsStore.subscribe((s) => seen.push(s.routerModel))
        updateSettings({ routerModel: 'meta/muse-spark-1.3-contributor' })
        stop()
        expect(seen).toEqual(['google/gemini-3.8-flash', 'meta/muse-spark-1.3-contributor'])
        expect(JSON.parse(localStorage.getItem(STORAGE_KEY)).routerModel).toBe('meta/muse-spark-1.3-contributor')
    })

    it('say when a model can be reached', async () => {
        const { DEFAULTS, isConfigured } = await import('./settings.js')
        expect(isConfigured(DEFAULTS)).toBe(false)
        expect(isConfigured({ ...DEFAULTS, routerKey: 'k' })).toBe(true)
        expect(isConfigured({ ...DEFAULTS, accessMode: 'custom', baseUrl: 'http://localhost:3456' })).toBe(false)
        expect(isConfigured({ ...DEFAULTS, accessMode: 'custom', baseUrl: 'http://localhost:3456', endpointModel: 'local' })).toBe(true)
        expect(isConfigured({ ...DEFAULTS, accessMode: 'scripted' })).toBe(true)
    })

    it('move a saved apiKey to the key for its service, an OpenRouter one never to an endpoint', async () => {
        const { DEFAULTS, migrate } = await import('./settings.js')
        const saved = (over) => ({ ...DEFAULTS, ...over })
        expect(migrate(saved({ accessMode: 'openrouter', apiKey: 'sk-or-v1-abc' }))).toMatchObject({ routerKey: 'sk-or-v1-abc', endpointKey: '' })
        // left behind when the service changed: an OpenRouter key stays OpenRouter's
        expect(migrate(saved({ accessMode: 'custom', apiKey: 'sk-or-v1-abc' }))).toMatchObject({ routerKey: 'sk-or-v1-abc', endpointKey: '' })
        expect(migrate(saved({ accessMode: 'custom', apiKey: 'local-secret' }))).toMatchObject({ routerKey: '', endpointKey: 'local-secret' })
        expect(migrate(saved({ accessMode: 'openrouter', apiKey: 'old', routerKey: 'new' })).routerKey).toBe('new')
        expect(migrate(saved({ apiKey: 'x' }))).not.toHaveProperty('apiKey')
    })

    it('read a saved minter URL as the helper URL, for calls and the ChatGPT plan alike', async () => {
        const { DEFAULTS, migrate } = await import('./settings.js')
        const saved = (over) => ({ ...DEFAULTS, ...over })
        expect(migrate(saved({ minterUrl: 'http://127.0.0.1:9000' })).helperUrl).toBe('http://127.0.0.1:9000')
        expect(migrate(saved({ minterUrl: 'http://127.0.0.1:9000', helperUrl: 'http://127.0.0.1:9100' })).helperUrl).toBe('http://127.0.0.1:9100')
        expect(migrate(saved({ minterUrl: 'x' }))).not.toHaveProperty('minterUrl')
    })

    it('say a ChatGPT plan reaches a model once one is chosen', async () => {
        const { DEFAULTS, isConfigured } = await import('./settings.js')
        expect(isConfigured({ ...DEFAULTS, accessMode: 'chatgpt' })).toBe(false)
        expect(isConfigured({ ...DEFAULTS, accessMode: 'chatgpt', chatgptModel: 'gpt-6.1-sol' })).toBe(true)
    })

    it('read saved settings with one apiKey as two keys', async () => {
        localStorage.setItem('agex-studio-settings', JSON.stringify({ accessMode: 'custom', baseUrl: 'http://localhost:3456', apiKey: 'sk-or-v1-abc', model: 'm' }))
        const { getSettings } = await import('./settings.js')
        expect(getSettings()).toMatchObject({ routerKey: 'sk-or-v1-abc', endpointKey: '' })
    })

    it('forget what GitHub sync kept, its token in the browser too', async () => {
        const kept = { routerKey: 'k', publishToken: 'gist', syncRepo: 'me/agex-sync', syncToken: 'secret', syncApi: '' }
        localStorage.setItem('agex-studio-settings', JSON.stringify(kept))
        const { getSettings } = await import('./settings.js')
        expect(getSettings()).toMatchObject({ routerKey: 'k', publishToken: 'gist' })
        const stored = JSON.parse(localStorage.getItem('agex-studio-settings'))
        expect(stored).toMatchObject({ routerKey: 'k', publishToken: 'gist' })
        for (const key of ['syncRepo', 'syncToken', 'syncApi']) {
            expect(getSettings()).not.toHaveProperty(key)
            expect(stored).not.toHaveProperty(key)
        }
    })

    it('move a saved model to the model of its service', async () => {
        const { DEFAULTS, migrate } = await import('./settings.js')
        const saved = (over) => ({ ...DEFAULTS, ...over })
        expect(migrate(saved({ accessMode: 'openrouter', model: 'anthropic/claude-sonnet-5' }))).toMatchObject({ routerModel: 'anthropic/claude-sonnet-5', endpointModel: '' })
        expect(migrate(saved({ accessMode: 'custom', model: 'claude-local' }))).toMatchObject({ routerModel: DEFAULTS.routerModel, endpointModel: 'claude-local' })
        expect(migrate(saved({ model: 'x' }))).not.toHaveProperty('model')
        // cleared on purpose: still cleared, not the default, so nothing runs on a model never chosen
        expect(migrate(saved({ accessMode: 'openrouter', model: '' })).routerModel).toBe('')
    })
})


it('persists folding independently of model pins and shares it with delegates', async () => {
    const { getSettings, setPinnedFold, setPinnedModel, updateSettings } = await import('./settings.js')
    setPinnedFold('home', 0)
    setPinnedModel('home', 'custom:example')
    updateSettings({ foldBudget: 80000 })
    expect(getSettings('home.child').foldBudget).toBe(0)
    expect(getSettings('other').foldBudget).toBe(80000)
    expect(() => setPinnedFold('home', 9000)).toThrow()
    expect(() => setPinnedFold('home.child', null)).toThrow()
    vi.resetModules()
    const reloaded = await import('./settings.js')
    expect(reloaded.getSettings('home').foldBudget).toBe(0)
    reloaded.setPinnedFold('home', null)
    expect(reloaded.getSettings('home')).toMatchObject({ foldBudget: 80000, endpointModel: 'example' })
})
