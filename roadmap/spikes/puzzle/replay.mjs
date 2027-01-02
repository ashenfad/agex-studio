import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launch } from './launch.mjs'

// Coordinates on the real 1160 × 800 player page. The slider and case use
// pointer drags. While the simulated lookup is pending [3000, 6000), turn
// the box to the dial. Set the sun, try the catch, recover, lift the lid.
const gestures = new Map([
  [1000, [188, 476, 334]],
  [4000, [380, 265, 237]],
  [6500, [417, 470]],
  [8000, [304, 555]],
  [10000, [202, 440]],
  [11500, [304, 555]],
])

async function input(mouse, [x, y, end]) {
  if (!end) return mouse.click(x, y)
  await mouse.move(x, y)
  await mouse.down()
  await mouse.move(end, y, { steps: 6 })
  await mouse.up()
}

async function canvasBytes(page) {
  const base64 = await page.locator('canvas').evaluate(canvas => canvas.toDataURL().split(',')[1])
  return Buffer.from(base64, 'base64')
}

// Stress the context boundary with the *same* apparent origin. This guide
// has only a dummy button. Its context can't resolve the player's routes.
async function checkIsolation(browser, player) {
  const secret = randomUUID()
  await player.evaluate(value => localStorage.setItem('canary', value), secret)
  const guide = await browser.newPage()
  const url = player.url()
  await guide.route('**/*', route => route.request().url() === url
    ? route.fulfill({ contentType: 'text/html', body: '<button onclick="this.textContent=1">Turn</button>' })
    : route.abort())
  await guide.goto(url)
  const probe = await guide.evaluate(async () => ({
    secret: localStorage.getItem('canary'),
    bridge: 'recordMove' in window,
    source: await fetch('/play.js').then(() => true, () => false),
    opener: !!window.opener,
  }))
  assert.deepEqual(probe, { secret: null, bridge: false, source: false, opener: false })
  const before = await canvasBytes(player)
  await guide.locator('button').click()
  assert.equal(await guide.locator('button').textContent(), '1')
  await player.clock.runFor(500)
  assert.deepEqual(await canvasBytes(player), before)
  await guide.close()
}

const directory = process.argv[2]
const events = []
const { page, browser } = await launch({ headless: true, record: event => events.push(event) })
try {
  await checkIsolation(browser, page)
  if (directory) {
    await mkdir(directory)
    await mkdir(join(directory, 'frames'))
  }
  const origin = await page.evaluate(() => performance.now())
  assert.deepEqual(events.map(e => e.action), ['start'])
  events[0].ms = origin
  let previous
  const changes = []
  for (let ms = 0; ms <= 12500; ms += 250) {
    if (ms) await page.clock.runFor(250)
    if (gestures.has(ms)) await input(page.mouse, gestures.get(ms))
    const image = await canvasBytes(page)
    if (previous && !previous.equals(image)) changes.push(ms)
    previous = image
    if (directory) await writeFile(join(directory, 'frames', ms + '.png'), image)
  }
  for (const event of events) event.ms -= origin
  const visible = events.filter(e => e.phase === 'visible')
  assert.deepEqual(visible.map(e => e.action),
    ['start', 'slide', 'rotate', 'dial', 'blocked', 'spring', 'dial', 'open'])
  const [, slide, rotate, wrong, blocked, , recovered, solved] = visible
  assert.equal(slide.slider, 1)
  assert.equal(rotate.turn, slide.turn - Math.PI / 2)
  assert.ok(rotate.ms > 3000 && rotate.ms < 6000)
  assert.equal(wrong.aim, 1)
  assert.equal(blocked.open, 0)
  assert.equal(blocked.bump, 1)
  assert.equal(recovered.aim, -1)
  assert.equal(solved.open, 1)
  for (const [i, commit] of events.filter(e => e.phase === 'commit').entries()) {
    const cue = visible[i + 1]
    assert.equal(commit.action, cue.action)
    assert.ok(cue.ms > commit.ms && cue.ms <= 12500)
    assert.ok(changes.some(t => commit.ms <= t && t <= cue.ms + 250), cue.action)
  }
  if (directory) await writeFile(join(directory, 'truth.json'), JSON.stringify(events, null, 2))
  console.log('Isolation, moves, visible cues and recovery passed.')
} finally {
  await browser.close()
}
