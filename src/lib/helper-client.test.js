import { beforeEach, describe, expect, it, vi } from 'vitest'
import { KEY_HEADER, helperHeaders, helperKey, helperPaired, pairHelper, unpairHelper } from './helper-client.js'

const URL = 'http://127.0.0.1:8791'

// an in-memory localStorage: Node's own global has none of the methods without a backing file
beforeEach(() => {
    const items = new Map()
    vi.stubGlobal('localStorage', {
        getItem: (k) => items.get(k) ?? null,
        setItem: (k, v) => items.set(k, String(v)),
        removeItem: (k) => items.delete(k),
    })
})

/** A helper answering `status` with `body` to every request, and the requests. */
function helper(status, body) {
    const calls = []
    const fetch = vi.fn(async (url, init = {}) => {
        calls.push({ url: String(url), init })
        return Response.json(body, { status })
    })
    return { fetch, calls }
}

describe('pairing with the helper', () => {
    it('keeps the key it gets in localStorage, by the helper URL, and sends it after', async () => {
        const { fetch, calls } = helper(200, { key: 'k-123' })
        await pairHelper(`${URL}/`, '7KQ2-M9XD', fetch)
        expect(calls[0].url).toBe(`${URL}/pair`)
        expect(JSON.parse(calls[0].init.body)).toEqual({ code: '7KQ2-M9XD' })
        expect(calls[0].init.credentials).toBe('omit')
        expect(helperKey(URL)).toBe('k-123')
        expect(helperHeaders(URL)).toEqual({ [KEY_HEADER]: 'k-123' })
        expect(helperHeaders('http://127.0.0.1:9999')).toEqual({})
        expect(JSON.parse(localStorage.getItem('agex-studio-helper-keys'))).toEqual({ [URL]: 'k-123' })
    })

    it('says a wrong code is one, and a helper that is down is down', async () => {
        await expect(pairHelper(URL, 'nope', helper(403, { error: 'code' }).fetch)).rejects.toThrow(/isn't the code/)
        await expect(pairHelper(URL, 'x', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))))).rejects.toThrow(/pnpm helper/)
        expect(helperKey(URL)).toBeNull()
    })

    it('asks the helper whether the key is still one it gave', async () => {
        const { fetch, calls } = helper(200, { paired: true })
        expect(await helperPaired(URL, fetch)).toBe(true)
        expect(await helperPaired(URL, helper(404, {}).fetch)).toBe('outdated')
        expect(await helperPaired(URL, helper(500, {}).fetch)).toBeNull()
        expect(await helperPaired(URL, vi.fn(async () => Promise.reject(new TypeError('down'))))).toBeNull()
        expect(calls[0].url).toBe(`${URL}/pair`)
    })

    it('forgets the key on both sides when unpairing, even with the helper down', async () => {
        await pairHelper(URL, 'c', helper(200, { key: 'k-1' }).fetch)
        const { fetch, calls } = helper(200, { paired: false })
        await unpairHelper(URL, fetch)
        expect(calls[0].url).toBe(`${URL}/pair/forget`)
        expect(new Headers(calls[0].init.headers).get(KEY_HEADER)).toBe('k-1')
        expect(helperKey(URL)).toBeNull()
        await pairHelper(URL, 'c', helper(200, { key: 'k-2' }).fetch)
        await unpairHelper(URL, vi.fn(async () => Promise.reject(new TypeError('down'))))
        expect(helperKey(URL)).toBeNull()
    })
})
