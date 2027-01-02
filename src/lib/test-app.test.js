import { Memory } from '@agex-ts/kvgit/backends/memory'
import { Store } from '@agex-ts/world'
import { describe, expect, it, vi } from 'vitest'
import { appDigest, hasApp, readApp } from './app-files.js'
import { GRID_MAX, gridLayout } from './grid.js'
import { COMPACT_MIN } from './image-compact.js'
import { HIDDEN_NOTE, watchHidden } from './page-hidden.js'
import { withCaptures } from './capture-files.js'
import { testAppTool } from './test-app.js'
import { resultOf } from './test-app-run.js'
import { compactShot, formatResults } from './capture-results.js'
import { actionsSummary } from './test-app-spec.js'

describe('the app’s files', () => {
    it('are read by app/ path, text apart from binary, with a fingerprint that follows them', async () => {
        const ws = await (await Store.open(new Memory())).open('s')
        expect(hasApp(await readApp(ws))).toBe(false)
        await ws.files.write('/workspace/app/index.html', '<div id="app"></div>')
        await ws.files.write('/workspace/app/img/logo.png', new Uint8Array([137, 80, 78, 71]))
        await ws.files.write('/workspace/notes.md', 'not the app')
        const app = await readApp(ws)
        expect(Object.keys(app.files)).toEqual(['app/index.html'])
        expect(Object.keys(app.binaries)).toEqual(['app/img/logo.png'])
        expect(hasApp(app)).toBe(true)
        const before = appDigest(app)
        await ws.files.write('/workspace/app/index.html', '<div id="app">!</div>')
        const edited = appDigest(await readApp(ws))
        expect(edited).not.toBe(before)
        // an asset replaced by other bytes of the same size
        await ws.files.write('/workspace/app/img/logo.png', new Uint8Array([137, 80, 78, 72]))
        expect(appDigest(await readApp(ws))).not.toBe(edited)
        await ws.close()
    })
})

describe('test_app’s result', () => {
    it('lists logs and results, with screenshots attached as images', async () => {
        const out = await formatResults([
            { type: 'log', level: 'log', message: 'ready' },
            { type: 'eval', expr: '1 + 1', value: '2' },
            { type: 'read', selector: '#n', value: 'two' },
            { type: 'screenshot', data: 'iVBORw0KGgo=' },
        ])
        expect(out.text).toBe('[log] ready\neval 1 + 1 → 2\nread #n → two\nscreenshot 1: attached')
        expect(out.images).toEqual([{ data: 'iVBORw0KGgo=', format: 'png' }])
        expect(out.isError).toBe(false)
        expect((await formatResults([])).text).toMatch(/no console output/)
    })

    it('says when an eval threw', async () => {
        const out = await formatResults([{ type: 'eval', expr: 'boom()', value: null, error: 'ReferenceError: boom is not defined (in: boom())' }])
        expect(out.text).toBe('eval boom() threw: ReferenceError: boom is not defined (in: boom())')
    })

    it('names a labelled eval by its label, in place of its code', async () => {
        const out = await formatResults([
            { type: 'eval', expr: 'buyPerks(3)', label: 'buy perks', value: '3' },
            { type: 'eval', expr: 'boom()', label: 'setup', value: null, error: 'ReferenceError: boom is not defined (in: setup)' },
        ])
        expect(out.text).toBe('eval [buy perks] → 3\neval [setup] threw: ReferenceError: boom is not defined (in: setup)')
    })

    it('counts the soft asserts that failed, at the end, and is then an error', async () => {
        const out = await formatResults([
            { type: 'assert', soft: true, message: 'AssertionError: heat — heat() === 5 (got false)' },
            { type: 'read', selector: '#n', value: '4' },
            { type: 'assert', soft: true, message: 'AssertionError: stokes — n === 5 (got false)' },
        ])
        expect(out.text).toBe(
            'soft assert failed: AssertionError: heat — heat() === 5 (got false)\n' +
                'read #n → 4\n' +
                'soft assert failed: AssertionError: stokes — n === 5 (got false)\n' +
                '2 soft asserts failed',
        )
        expect(out.isError).toBe(true)
        expect((await formatResults([{ type: 'read', selector: '#n', value: '4' }])).isError).toBe(false)
    })

    it('tiles a grid’s frames into one image at the end, in order, labelled', async () => {
        /** @type {{ data: string, label: string }[][]} */
        const tiled = []
        const tile = async (/** @type {{ data: string, label: string }[]} */ frames) => {
            tiled.push(frames)
            return `TILE${tiled.length}`
        }
        const out = await formatResults(
            [
                { type: 'screenshot', data: 'A', grid: 'scenes', label: '1.5s title' },
                { type: 'eval', expr: 'seek(6)', value: true },
                { type: 'screenshot', data: 'ONE' },
                { type: 'screenshot', data: 'B', grid: 'scenes', label: '6s chart' },
                { type: 'screenshot', data: 'C', grid: 'mobile' },
            ],
            { tile },
        )
        expect(tiled).toEqual([
            [{ data: 'A', label: '1.5s title' }, { data: 'B', label: '6s chart' }],
            [{ data: 'C', label: '' }],
        ])
        expect(out.images).toEqual([
            { data: 'ONE', format: 'png' },
            { data: 'TILE1', format: 'png' },
            { data: 'TILE2', format: 'png' },
        ])
        expect(out.text).toBe(
            [
                'screenshot: grid scenes, frame 1 (1.5s title)',
                'eval seek(6) → true',
                'screenshot 1: attached',
                'screenshot: grid scenes, frame 2 (6s chart)',
                'screenshot: grid mobile, frame 1',
                'grid scenes: 2 frames (1 1.5s title · 2 6s chart), attached as image 2',
                'grid mobile: 1 frame (1), attached as image 3',
            ].join('\n'),
        )
    })

    it('holds a grid to its most frames, and shows the frames one by one when tiling fails', async () => {
        const many = Array.from({ length: GRID_MAX + 2 }, (_, i) => ({ type: 'screenshot', data: `F${i}`, grid: 'g' }))
        const full = await formatResults(many, { tile: async (frames) => `T${frames.length}` })
        expect(full.images).toEqual([{ data: `T${GRID_MAX}`, format: 'png' }])
        expect(full.text).toMatch(new RegExp(`grid g is full \\(${GRID_MAX} frames\\)`))
        const broken = await formatResults(many.slice(0, 2), {
            tile: async () => {
                throw new Error('no canvas')
            },
        })
        expect(broken.images.map((i) => i.data)).toEqual(['F0', 'F1'])
        expect(broken.text).toMatch(/couldn't be tiled \(no canvas\): its 2 frames attached one by one/)
    })

    it('attaches each image as the record keeps it, a grid’s after it is tiled', async () => {
        /** @type {string[]} */
        const seen = []
        const compact = async (/** @type {import('@agex-ts/world').ToolImage} */ image) => {
            seen.push(image.data)
            return { data: `small ${image.data}`, format: /** @type {const} */ ('webp') }
        }
        const out = await formatResults(
            [
                { type: 'screenshot', data: 'ONE' },
                { type: 'screenshot', data: 'A', grid: 'g' },
                { type: 'screenshot', data: 'B', grid: 'g' },
            ],
            { tile: async (frames) => `TILE ${frames.map((f) => f.data).join('')}`, compact },
        )
        expect(seen).toEqual(['ONE', 'TILE AB'])
        expect(out.images).toEqual([
            { data: 'small ONE', format: 'webp' },
            { data: 'small TILE AB', format: 'webp' },
        ])
    })
})

describe('a screenshot the app’s page encoded', () => {
    it('goes as it came, never decoded here', async () => {
        /** @type {string[]} */
        const seen = []
        const compact = async (/** @type {import('@agex-ts/world').ToolImage} */ image) => {
            seen.push(image.data)
            return { data: `small ${image.data}`, format: /** @type {const} */ ('webp') }
        }
        const out = await formatResults(
            [
                { type: 'screenshot', data: 'W', format: 'webp' },
                { type: 'screenshot', data: 'P', format: 'png' },
                { type: 'screenshot', data: 'OLD' },
            ],
            { compact },
        )
        expect(seen).toEqual(['OLD'])
        expect(out.images).toEqual([
            { data: 'W', format: 'webp' },
            { data: 'P', format: 'png' },
            { data: 'small OLD', format: 'webp' },
        ])
    })
})

describe('a screenshot as the record keeps it', () => {
    it('is WebP when that is much smaller, and as it came otherwise', async () => {
        const webp = async () => ({ data: 'w'.repeat(10), mediaType: 'image/webp' })
        const big = { data: 'p'.repeat(COMPACT_MIN + 1), format: /** @type {const} */ ('png') }
        expect(await compactShot(big, { reencode: webp })).toEqual({ data: 'w'.repeat(10), format: 'webp' })
        // a browser that can't write WebP gives JPEG
        const jpeg = async () => ({ data: 'j'.repeat(10), mediaType: 'image/jpeg' })
        expect(await compactShot(big, { reencode: jpeg })).toEqual({ data: 'j'.repeat(10), format: 'jpeg' })
        const small = { data: 'iVBORw0KGgo=', format: /** @type {const} */ ('png') }
        expect(await compactShot(small, { reencode: webp })).toBe(small)
    })
})

describe('a grid’s layout', () => {
    it('picks columns by count and keeps the image within bounds', () => {
        const hd = { width: 1920, height: 1080 }
        const columnsOf = (/** @type {number} */ n) => new Set(gridLayout(Array(n).fill(hd)).cells.map((c) => c.x)).size
        expect([1, 2, 4, 5, 9, 10, 12].map(columnsOf)).toEqual([1, 2, 2, 3, 3, 4, 4])
        for (const n of [1, 4, 12]) expect(gridLayout(Array(n).fill(hd)).width).toBeLessThanOrEqual(1600)
        const four = gridLayout(Array(4).fill(hd))
        // frames keep their shape, rows below rows, captions under frames
        expect(four.cells[0]).toMatchObject({ width: 640, height: 360 })
        expect(four.cells[2]?.y).toBeGreaterThan(/** @type {any} */ (four.cells[0]).captionY)
        expect(four.cells[0]?.captionY).toBe(/** @type {any} */ (four.cells[0]).y + 360)
    })

    it('makes a row as tall as its tallest frame', () => {
        const out = gridLayout([{ width: 1280, height: 600 }, { width: 390, height: 844 }])
        expect(out.cells[0]?.captionY).toBe(out.cells[1]?.captionY)
        expect(out.cells[1]?.height).toBeGreaterThan(/** @type {any} */ (out.cells[0]).height)
    })

    it('scales every frame alike, so a phone beside a desktop keeps its size against it', () => {
        const out = gridLayout([{ width: 1280, height: 800 }, { width: 390, height: 844 }])
        expect(out.cells[0]).toMatchObject({ width: 640, height: 400 })
        expect(out.cells[1]).toMatchObject({ width: 195, height: 422 })
        // the caption takes the column, not the narrower frame
        expect(out.cells[1]?.captionWidth).toBe(640)
    })

    it('never scales a frame up', () => {
        const out = gridLayout([{ width: 300, height: 200 }, { width: 150, height: 100 }])
        expect(out.cells.map((c) => [c.width, c.height])).toEqual([[300, 200], [150, 100]])
        expect(out.width).toBe(8 + 2 * (300 + 8))
    })
})

describe('a test while the studio’s page is hidden', () => {
    /** A page whose visibility a test sets, telling its listeners as a browser does. */
    const page = (/** @type {DocumentVisibilityState} */ state) => {
        const doc = /** @type {any} */ (new EventTarget())
        doc.visibilityState = state
        doc.become = (/** @type {DocumentVisibilityState} */ next) => {
            doc.visibilityState = next
            doc.dispatchEvent(new Event('visibilitychange'))
        }
        return doc
    }

    it('is seen hidden at the start, the end, or between', () => {
        expect(watchHidden(page('visible'))()).toBe(false)
        expect(watchHidden(page('hidden'))()).toBe(true)
        const between = page('visible')
        const stop = watchHidden(between)
        between.become('hidden')
        between.become('visible')
        expect(stop()).toBe(true)
        const atEnd = page('visible')
        const stopAtEnd = watchHidden(atEnd)
        atEnd.visibilityState = 'hidden'
        expect(stopAtEnd()).toBe(true)
    })

    it('is watched no longer once stopped, and says why timing may be off', () => {
        const doc = page('visible')
        const stop = watchHidden(doc)
        expect(stop()).toBe(false)
        doc.become('hidden')
        doc.become('visible')
        expect(stop()).toBe(false)
        expect(watchHidden(undefined)()).toBe(false)
        expect(HIDDEN_NOTE).toMatch(/background.*animation frames were paused and timers slowed/)
    })
})

describe('test_app on an app whose app/agex.json has a mistake', () => {
    it('says what to fix, as it does any build error', async () => {
        const ws = await (await Store.open(new Memory())).open('s')
        await ws.files.write('/workspace/app/index.html', '<div id="app"></div>')
        await ws.files.write('/workspace/app/agex.json', '{ "needs": { "model": "yes" } }')
        const out = await testAppTool({ ws, name: 's' }).call({ fresh: true })
        expect(out.text).toBe('[error] test_app failed: app/agex.json: needs.model: must be true or false; got "yes"')
        await ws.close()
    })
})

describe('test_app in the call table', () => {
    it('is named by its actions’ verbs and the start of each argument', () => {
        expect(
            actionsSummary({
                actions: [
                    { click: '#add' },
                    { type: '#name', value: 'Ada' },
                    { eval: 'window.app.state.items.map((x) => x.name)', label: 'names' },
                    { screenshot: true, grid: 'steps' },
                    { waitFor: '.done' },
                    { wait: 500 },
                    { viewport: { width: 400, height: 800 } },
                    'not an action',
                ],
            }),
        ).toBe('click #add, type #name, eval window.app.state.items.…, screenshot, waitFor .done, wait 500, viewport, ?')
        expect(actionsSummary({})).toBe('(no actions)')
        expect(actionsSummary({ live: true, actions: [{ read: '#n' }] })).toBe('live: read #n')
    })

    it('can run on in the background, and stops on its signal', async () => {
        const ws = await (await Store.open(new Memory())).open('s')
        await ws.files.write('/workspace/app/index.html', '<div id="app"></div>')
        const tool = testAppTool({ ws, name: 's' })
        expect(tool.detachable).toBe(true)
        expect(tool.summary({ actions: [{ click: '#go' }] })).toBe('click #go')
        const stopped = tool.call({ fresh: true, actions: [{ click: '#go' }] }, { signal: AbortSignal.abort(new Error('killed')) })
        await expect(stopped).rejects.toThrow('killed')
        await ws.close()
    })
})

describe('test_app captures', () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAEBgIAp/tpTQAAAABJRU5ErkJggg=='

    it('keeps original PNGs in the workspace and sends compact copies, splitting a recording after 12 frames', async () => {
        const ws = await (await Store.open(new Memory())).open('s')
        const actions = [
            { screenshot: true, path: 'shots/start.png' },
            { screenshot: '#stage', grid: 'recording', path: 'shots/steps.png' },
            { startRecording: '#stage', path: '/workspace/shots/flow.png' },
        ]
        const frames = Array.from({ length: 24 }, (_, i) => ({ data: png, label: i * 250 + 'ms' }))
        const tiles = []
        const out = await withCaptures(ws, { actions }, () => formatResults([
            { type: 'screenshot', data: png, format: 'png', save: 0 },
            { type: 'screenshot', data: png, grid: 'recording', save: 1 },
            { type: 'recording', frames, save: 2, truncated: true },
        ], {
            tile: async f => { tiles.push(f); return png },
            compact: async () => ({ format: 'webp', data: 'small' }),
        }))
        expect(out.isError, out.text).toBe(false)
        expect(tiles.map(t => t.length)).toEqual([1, 12, 12])
        expect(tiles.slice(1).flat()).toEqual(frames)
        expect(out.text).toContain('recording truncated at 24 frames')
        expect(out.text).toContain('grid recording 2: 12 frames (1 3000ms')
        expect(out.images.map(i => i.data)).toEqual(['small', 'small', 'small', 'small'])
        expect(out).not.toHaveProperty('captures')
        for (const name of ['start', 'steps', 'flow', 'flow-2']) {
            const path = '/workspace/shots/' + name + '.png'
            expect(out.text).toContain('saved ' + path)
            expect(Buffer.from(await ws.files.read(path)).toString('base64')).toBe(png)
        }
        await ws.close()
    })

    it('preserves the JPEG suffix for a second recording grid', async () => {
        const written = []
        const ws = { root: '/workspace', files: { write: async path => written.push(path) } }
        const actions = [{ startRecording: true, path: ' shots/flow.jpeg ' }]
        const out = await withCaptures(ws, { actions }, async () => ({
            text: 'seen', images: [], captures: [
                { index: 0, data: '/9j/AA==' },
                { index: 0, data: '/9j/AQ==', second: true },
            ],
        }))
        expect(out.isError, out.text).toBeFalsy()
        expect(written).toEqual(['/workspace/shots/flow.jpeg', '/workspace/shots/flow-2.jpeg'])
    })

    it('keeps other exports and model attachments when JPEG encoding fails', async () => {
        const actions = [{ screenshot: true, path: 'one.jpg' }, { screenshot: true, path: 'two.png' }]
        const results = actions.map((_, save) => ({ type: 'screenshot', format: 'png', data: png, save }))
        vi.stubGlobal('createImageBitmap', async () => { throw Error('decode failed') })
        try {
            const out = await resultOf(async () => results, null, () => actions)
            expect(out.isError).toBe(true)
            expect(out.text).toContain('JPEG export failed for one.jpg: decode failed')
            expect(out.images.map(i => i.data)).toEqual([png, png])
            expect(out.captures).toEqual([{ index: 1, data: png }])
        } finally {
            vi.unstubAllGlobals()
        }
    })

    it('refuses mismatched formats from a live preview and keeps the attached image', async () => {
        const ws = { root: '/workspace', files: { write: vi.fn() } }
        const actions = [{ screenshot: true, path: 'one.jpg' }, { screenshot: true, path: 'two.png' }]
        const images = [{ data: png, format: 'png' }]
        const out = await withCaptures(ws, { actions }, async () => ({
            text: 'seen', images, captures: [{ index: 0, data: png }, { index: 1, data: '/9j/AA==' }],
        }))
        expect(ws.files.write).not.toHaveBeenCalled()
        expect(out.isError).toBe(true)
        expect(out.text).toContain('one.jpg: expected a JPEG')
        expect(out.text).toContain('two.png: expected a PNG')
        expect(out.images).toEqual(images)
    })

    it('rejects invalid actions and paths before touching a live app', async () => {
        for (const actions of [
            [{ screenshot: true, path: '../outside.png' }],
            [{ screenshot: true, path: '../outside.jpg' }],
            [{ startRecording: true, path: 'movie.mp4' }],
            [{ startRecording: '#a', fps: 0 }],
            [{ startRecording: true }, { startRecording: true }],
            [{ endRecording: true }],
            [{ startRecording: true }, { reload: true }],
            [{ startRecording: true, path: 'x.png' }, { screenshot: true, path: 'x-2.png' }],
        ]) {
            const out = await withCaptures({ root: '/workspace' }, { actions, live: true }, () => { throw Error('ran') })
            expect(out.isError).toBe(true)
        }
    })

    it('only saves the requested action, ignoring filenames and extra pages supplied by a device', async () => {
        const written = []
        const ws = { root: '/workspace', files: { write: async path => written.push(path) } }
        const actions = [{ screenshot: true, path: 'ok.png' }, { screenshot: true }]
        const out = await withCaptures(ws, { actions }, async () => ({
            text: 'seen', images: [], captures: [
                { index: 0, path: '/workspace/wrong.png', data: png },
                { index: 0, second: true, data: png },
                { index: 1, data: png },
            ],
        }))
        expect(written).toEqual(['/workspace/ok.png'])
        expect(out.text).toContain('saved /workspace/ok.png')
    })

    it('reports a save failure without losing the attached image', async () => {
        const ws = { root: '/workspace', files: { write: async () => { throw Error('full') } } }
        const out = await withCaptures(ws, { actions: [{ screenshot: true, path: 'out.png' }] }, async () => ({
            text: 'seen', images: [{ data: png, format: 'png' }], captures: [{ index: 0, data: png }],
        }))
        expect(out.isError).toBe(true)
        expect(out.text).toContain("couldn't save /workspace/out.png: full")
        expect(out.images).toHaveLength(1)
    })
})
