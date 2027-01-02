import * as T from 'three'
import { RoundedBoxGeometry } from '/round.js'

const ink = 0x123642, sea = 0x21616a, ivory = 0xffedbf, brass = 0xf5b454
const orange = 0xff5220, mint = 0x72ffcc, red = 0xff3c18
const tau = 2 * Math.PI

function group(parent, x, y, z, turn = 0) {
  const part = new T.Group()
  part.position.set(x, y, z)
  part.rotation.y = turn
  parent.add(part)
  return part
}

function mesh(parent, x, y, z, geometry, color) {
  const material = new T.MeshStandardMaterial({ color, roughness: .55 })
  const part = new T.Mesh(geometry, material)
  part.position.set(x, y, z)
  part.castShadow = part.receiveShadow = true
  parent.add(part)
  return part
}

function block(parent, x, y, z, w, h, d, color, bevel = .05) {
  return mesh(parent, x, y, z, new RoundedBoxGeometry(w, h, d, 2, bevel), color)
}

function disk(parent, x, y, z, radius, depth, color) {
  const geometry = new T.CylinderGeometry(radius, radius, depth, 64)
  return mesh(parent, x, y, z, geometry.rotateX(Math.PI / 2), color)
}

function emblem(parent, x, y, z, kind) {
  const plate = disk(parent, x, y, z, .245, .055, kind === 'sun' ? ivory : ink)
  const path = new T.Shape()
  if (kind === 'moon') {
    path.absarc(0, 0, .17, Math.PI / 2, Math.PI * 1.85)
    path.quadraticCurveTo(-.08, -.06, 0, .17)
  } else {
    const count = kind === 'sun' ? 10 : 5
    for (let i = 0; i < 2 * count; i++) {
      const a = i * Math.PI / count
      const r = i % 2 ? .095 : .20
      path.lineTo(Math.sin(a) * r, Math.cos(a) * r)
    }
    path.closePath()
  }
  const mark = mesh(plate, 0, 0, .029, new T.ShapeGeometry(path), kind === 'sun' ? orange : ivory)
  mark.castShadow = false
  plate.action = kind
}

export function makeScene(canvas) {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  renderer.setClearColor(0xe3ede9)
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = T.PCFSoftShadowMap
  const scene = new T.Scene()
  const camera = new T.OrthographicCamera()
  camera.position.set(0, 4.6, 12)
  camera.lookAt(0, 0, 0)
  const light = new T.DirectionalLight(0xfff2d9, 2.4)
  light.position.set(3, 8, 5)
  light.castShadow = true
  light.shadow.mapSize.set(1024, 1024)
  light.shadow.normalBias = .012
  scene.add(new T.HemisphereLight(0xffffff, 0xd1e9ff, 1.9), light)
  const floor = new T.Mesh(new T.PlaneGeometry(40, 40), new T.ShadowMaterial({ opacity: .14 }))
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = true
  scene.add(floor)

  const body = group(scene, 0, 0, 0)
  block(body, 0, -.24, 0, 3, 2.34, 3, ink, .18)
  block(body, 0, -1.30, 0, 3.035, .12, 3.035, brass)
  block(body, 0, .83, 0, 3.025, .10, 3.025, brass)
  const lid = group(body, 0, 1.16, 0)
  block(lid, 0, 0, 0, 3.07, .40, 3.07, sea, .13)
  const top = group(lid, 0, .20, 0)
  top.rotation.x = -Math.PI / 2
  for (const [r, color, z] of [[1.1, brass, 0], [1.05, ink, .02], [.82, ivory, .04], [.76, sea, .06]]) {
    disk(top, 0, 0, z, r, .04, color)
  }
  for (let i = 0; i < 32; i++) {
    const a = i * tau / 32
    block(top, Math.sin(a) * .93, Math.cos(a) * .93, .05,
      .03, i % 4 ? .07 : .17, .02, brass).rotation.z = -a
  }
  block(top, 0, 0, .09, .87, .87, .06, brass).rotation.z = tau / 8
  disk(top, 0, 0, .13, .30, .04, orange)
  for (const x of [-1.22, 1.22]) {
    for (const y of [-1.22, 1.22]) {
      disk(top, x, y, 0, .085, .05, brass)
      block(top, x, y, .025, .11, .02, .01, ink).rotation.z = .6
    }
  }
  block(lid, 0, -.22, 0, 2.7, .20, 2.7, brass, .09)
  disk(body, 0, .93, 0, .98, .04, mint).rotation.x = -Math.PI / 2
  const faces = [0, 1, 2, 3].map(i => {
    const side = group(body, 0, 0, 0, i * tau / 4)
    const panel = group(side, 0, 0, 1.5)
    block(panel, 0, -.21, 0, 2.78, 1.91, .08, ivory, .1)
    for (const x of [-1.23, 1.23]) {
      for (const y of [-1, .58]) disk(panel, x, y, .04, .055, .03, brass)
    }
    return panel
  })
  const [bolt, lock, ...vents] = faces
  for (const vent of vents) {
    for (let i = -3; i <= 3; i++) {
      block(vent, i * .28, -.2, .05, .14, 1.3 - .2 * Math.abs(i), .04, sea)
    }
  }

  // The orange grip rides over a mint strip exposed on its left.
  const track = block(bolt, -.25, -.33, .08, 2.04, .30, .12, ink)
  track.action = 'slider'
  const strip = block(track, 0, 0, .065, 1.6, .12, .02, mint)
  const grip = group(track, -.79, 0, .13)
  block(grip, 0, 0, 0, .52, .91, .2, ink)
  block(grip, 0, 0, .06, .48, .85, .23, orange)
  for (const x of [-.1, 0, .1]) block(grip, x, 0, .18, .04, .48, .035, ivory)
  for (let i = -4; i <= 4; i++) {
    block(bolt, i * .14, .31, .06, .045, .1 + .22 * Math.cos(i * .7) ** 2, .04, sea)
  }
  emblem(bolt, 1.08, -.33, .08, 'star')

  // The two symbols are separate pick targets. The rim also turns by touch.
  const dial = disk(lock, 0, .05, .10, .65, .16, ink)
  dial.action = 'dial'
  disk(dial, 0, 0, .085, .56, .05, brass)
  disk(dial, 0, 0, .13, .48, .10, sea)
  for (let i = 0; i < 24; i++) {
    const a = i * tau / 24
    disk(dial, .60 * Math.sin(a), .60 * Math.cos(a), .087, .018, .015, ivory)
  }
  const needle = group(dial, 0, 0, .20)
  block(needle, 0, -.22, 0, .15, .51, .07, orange)
  disk(needle, 0, 0, .025, .13, .10, ivory)
  emblem(lock, -.99, .05, .08, 'moon')
  emblem(lock, .99, .05, .08, 'sun')
  const catchPlate = block(lock, 0, -.88, .105, 1.88, .44, .13, ink)
  catchPlate.action = 'latch'
  const flags = []
  for (const x of [-.72, .72]) {
    const flag = block(catchPlate, x, 0, .07, .28, .30, .04, sea)
    flags.push(flag)
    for (const sign of [-1, 1]) {
      block(flag, sign * .06, 0, .022, .05, .26, .01, ink).rotation.z = -.4
    }
  }
  const latch = group(catchPlate, 0, 0, .14)
  block(latch, 0, 0, 0, 1.05, .34, .25, brass)
  block(latch, 0, .05, .12, .87, .08, .10, ivory)

  function render() { renderer.render(scene, camera) }
  new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = canvas
    if (!w || !h) return
    const unit = 5.25 / Math.min(w, h)
    camera.left = -(camera.right = w * unit / 2)
    camera.bottom = -(camera.top = h * unit / 2)
    camera.updateProjectionMatrix()
    renderer.setSize(w, h, false)
    render()
  }).observe(canvas)

  const ray = new T.Raycaster()
  function hit(event) {
    ray.setFromCamera({
      x: event.offsetX / canvas.clientWidth * 2 - 1,
      y: 1 - event.offsetY / canvas.clientHeight * 2,
    }, camera)
    let part = ray.intersectObject(body)[0]?.object
    while (part && !part.action) part = part.parent
    return part?.action
  }

  function draw({ turn, slider, aim, open, bump }) {
    body.rotation.y = turn
    body.position.y = -.38 * open
    floor.position.y = body.position.y - 1.41
    lid.position.y = 1.16 + open * .8
    grip.position.x = (slider - .5) * 1.58
    strip.scale.x = Math.max(.001, slider)
    strip.position.x = (slider - 1) * .80
    needle.rotation.z = aim * tau / 4
    latch.position.y = -.36 * open - .14 * bump
    for (const flag of flags) {
      flag.material.color.set(aim === 1 || bump ? red : aim === -1 && slider === 1 ? mint : sea)
      for (const stripe of flag.children) stripe.visible = aim === 1 || bump > 0
    }
    render()
  }
  return { draw, hit }
}
