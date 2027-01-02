import { makeScene } from './scene.js'

const canvas = document.querySelector('canvas')
const { hit, draw } = makeScene(canvas)
const step = Math.PI / 2
const start = { turn: -.37, slider: 0, aim: 0, open: 0, bump: 0 }
let state = start
let drag = null
let busy = false

// Only the fixture's private Playwright binding consumes events. No history in
// the page, URLs, storage or render tree. Stamp the first settled frame as
// evidence (for a rejected pull, the peak of the spring's excursion).
function report(action, phase) {
  window.recordMove({ ms: performance.now(), action, phase, ...state })
}
function move(action, patch, from = state) {
  if (busy) return
  busy = true
  state = { ...state, ...patch }
  report(action, 'commit')
  const begin = performance.now()
  const duration = action === 'open' ? 600 : 320
  function tick() {
    const t = Math.min(1, (performance.now() - begin) / duration)
    const frame = { ...state }
    for (const key in patch) {
      frame[key] = state[key] + (from[key] - state[key]) * (1 - t) ** 3
    }
    draw(frame)
    if (t < 1) return requestAnimationFrame(tick)
    report(action, 'visible')
    busy = false
    if (state.bump) move('spring', { bump: 0 })
  }
  requestAnimationFrame(tick)
}

function spin(direction) {
  if (!drag) move('rotate', { turn: state.turn + direction * step })
}
document.querySelector('#left').onclick = () => spin(-1)
document.querySelector('#right').onclick = () => spin(1)
document.querySelector('#reset').onclick = () => {
  if (!drag) move('reset', start)
}

canvas.onpointerdown = event => {
  if (busy || drag || event.button !== 0) return
  canvas.setPointerCapture(event.pointerId)
  drag = { id: event.pointerId, x: event.clientX, action: !state.open && hit(event), pose: { ...state } }
}
canvas.onpointermove = event => {
  if (!drag) {
    canvas.style.cursor = !state.open && hit(event) ? 'pointer' : 'grab'
    return
  }
  if (drag.id !== event.pointerId) return
  const dx = event.clientX - drag.x
  if (!drag.moved && Math.abs(dx) < 5) return
  drag.moved = true
  const delta = dx / Math.min(canvas.clientHeight, canvas.clientWidth) * 5.25
  if (drag.action === 'slider') {
    drag.pose.slider = Math.max(0, Math.min(1, state.slider + delta / 1.58))
  } else {
    drag.pose.turn = state.turn + delta
  }
  draw(drag.pose)
}
canvas.onlostpointercapture = canvas.onpointercancel = event => {
  if (drag?.id !== event.pointerId) return
  drag = null
  draw(state)
}
canvas.onpointerup = event => {
  if (drag?.id !== event.pointerId) return
  const { moved, action, pose } = drag
  drag = null
  if (moved && action !== 'slider') {
    const turns = Math.round((pose.turn - state.turn) / step)
    move('rotate', { turn: state.turn + turns * step }, pose)
  } else if (action === 'slider' || action === 'star') {
    const slider = moved ? Math.round(pose.slider) : action === 'star' ? 1 : 1 - state.slider
    move('slide', { slider }, pose)
  } else if (action === 'moon' || action === 'sun' || action === 'dial') {
    const aim = action === 'dial' ? (state.aim === 1 ? -1 : 1) : action === 'moon' ? -1 : 1
    move('dial', { aim })
  } else if (action === 'latch') {
    if (state.slider && state.aim === -1) move('open', { open: 1 })
    else move('blocked', { bump: 1 })
  }
}
draw(state)
report('start', 'visible')
