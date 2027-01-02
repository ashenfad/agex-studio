import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'

const root = 'https://tidelock.invalid/'
const assets = new Map([
  ['', 'index.html'],
  ['manual.html', 'manual.html'],
  ['play.js', 'play.js'],
  ['scene.js', 'scene.js'],
  ['three.js', 'node_modules/three/build/three.module.js'],
  ['round.js', 'node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js'],
])

// No listener, dev server, persistent profile or Studio session. Serve static
// assets inside just the player's private context, with no general file URLs.
export async function launch({ headless = false, record = () => {} } = {}) {
  const browser = await chromium.launch({ executablePath: chromium.executablePath(), chromiumSandbox: true, headless })
  try {
    const context = await browser.newContext({ viewport: { width: 1160, height: 800 } })
    await context.route('**/*', route => {
      const url = route.request().url()
      const path = url.startsWith(root) && assets.get(url.slice(root.length))
      return path ? route.fulfill({ path: fileURLToPath(new URL(path, import.meta.url)) }) : route.abort()
    })
    const page = await context.newPage()
    await page.exposeFunction('recordMove', record)
    page.on('pageerror', error => console.error(error))
    await page.goto(root)
    await page.waitForFunction(() => document.querySelector('canvas')?.width > 300, null, { polling: 100, timeout: 5000 })
    if (headless) {
      const time = new Date('2026-01-01T00:00:00Z')
      await page.clock.install({ time })
      await page.clock.pauseAt(new Date(time.getTime() + 1000))
    }
    return { browser, page }
  } catch (error) {
    await browser.close()
    throw error
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { browser, page } = await launch()
  page.on('close', () => browser.close())
}
