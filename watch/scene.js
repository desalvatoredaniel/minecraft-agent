import * as T from './three.js'
import { makePip } from './pip.js'

const key = (x, z) => x + ',' + z
const base = n => Math.floor(n / 16) * 16
const ease = (before, after, amount) => before + Math.atan2(Math.sin(after - before), Math.cos(after - before)) * amount

// Use the pinned Prismarine viewer's meshing worker on the spectator's machine.
// One worker, a local atlas and only the columns immediately surrounding Pip.
function landscape(scene, ready, unavailable) {
  const blocks = fetch('/blocks.json').then(r => r.json())
  const atlas = new T.TextureLoader().load('/atlas.png', undefined, undefined, unavailable)
  atlas.magFilter = atlas.minFilter = T.NearestFilter
  atlas.flipY = false
  const material = new T.MeshLambertMaterial({map: atlas, vertexColors: true, transparent: true, alphaTest: .1})
  const tiles = new Map()
  const columns = new Set()
  let worker
  function remove(id) {
    const mesh = tiles.get(id)
    if (!mesh) return
    mesh.geometry.dispose()
    scene.remove(mesh)
    tiles.delete(id)
  }
  function reset({version}) {
    worker?.terminate()
    for (const id of tiles.keys()) remove(id)
    columns.clear()
    const current = worker = new Worker('/terrain-worker.js')
    current.onerror = unavailable
    current.postMessage({type: 'version', version})
    blocks.then(json => current.postMessage({type: 'blockStates', json})).catch(unavailable)
    current.onmessage = ({data}) => {
      if (current !== worker || data.type !== 'geometry') return
      remove(data.key)
      const g = data.geometry
      if (!g.positions.length || !columns.has(key(base(g.sx), base(g.sz)))) return
      const shape = new T.BufferGeometry()
      for (const [name, values, size] of [['position', g.positions, 3], ['normal', g.normals, 3],
        ['color', g.colors, 3], ['uv', g.uvs, 2]]) {
        shape.setAttribute(name, new T.BufferAttribute(values, size))
      }
      shape.setIndex(g.indices)
      const mesh = new T.Mesh(shape, material)
      mesh.position.set(g.sx, g.sy, g.sz)
      mesh.updateMatrixWorld()
      tiles.set(data.key, mesh)
      scene.add(mesh)
      ready(g)
    }
  }
  function dirty(x, y, z, value = true) {
    if (y >= 0 && y < 256) worker.postMessage({type: 'dirty', x, y, z, value})
  }
  function column({x, z, chunk}) {
    columns.add(key(x, z))
    worker.postMessage({type: 'chunk', x, z, chunk})
    for (let y = 0; y < 256; y += 16) {
      dirty(x, y, z)
      for (const [dx, dz] of [[0, 16], [0, -16], [16, 0], [-16, 0]]) {
        if (columns.has(key(x + dx, z + dz))) dirty(x + dx, y, z + dz)
      }
    }
  }
  function unload({x, z}) {
    columns.delete(key(x, z))
    worker.postMessage({type: 'unloadChunk', x, z})
    for (let y = 0; y < 256; y += 16) {
      dirty(x, y, z, false)
      remove([x, y, z].join(','))
    }
  }
  function block({pos: [x, y, z], stateId}) {
    if (!columns.has(key(base(x), base(z)))) return
    worker.postMessage({type: 'blockUpdate', pos: {x, y, z}, stateId})
    dirty(x, y, z)
    for (const n of [-1, 1]) {
      if (base(x + n) !== base(x)) dirty(x + n, y, z)
      if (base(z + n) !== base(z)) dirty(x, y, z + n)
      if (base(y + n) !== base(y)) dirty(x, y + n, z)
    }
  }
  return {reset, column, unload, block, tiles}
}

// Original, neutral silhouettes show nearby monsters at measured positions
// and dimensions. Reuse meshes across encounters and reconnects.
function monsterMarkers(scene) {
  const pool = [], cube = new T.BoxGeometry()
  const paint = [0x382f45, 0x665272, 0x2e2536, 0xffbe69].map(color => new T.MeshLambertMaterial({color}))
  paint[1].emissive.setHex(0x241b2e)
  paint[3].emissive.setHex(0xeb8b35)
  function make() {
    const root = new T.Group()
    function block(material, x, y, z, w, h, d) {
      const part = new T.Mesh(cube, paint[material])
      part.position.set(x, y, z)
      part.scale.set(w, h, d)
      root.add(part)
      return part
    }
    block(0, 0, .47, 0, .86, .59, .72)
    block(1, 0, .78, -.03, 1, .32, .94)
    block(2, 0, .77, -.52, .89, .17, .06)
    for (const side of [-1, 1]) {
      block(3, side * .24, .77, -.56, .14, .06, .06)
      block(0, side * .38, .95, 0, .21, .1, .36)
      block(2, side * .23, .11, .01, .32, .22, .44)
    }
    scene.add(root)
    return {root, to: new T.Vector3(), id: undefined, yaw: 0}
  }
  return {
    update(rows = []) {
      for (const p of pool) p.root.visible = false
      rows.forEach((row, i) => {
        const p = pool[i] ??= make()
        p.root.visible = true
        p.to.fromArray(row.pos)
        p.root.scale.set(row.width, row.height, row.width)
        if (row.id !== p.id) p.root.position.copy(p.to)
        p.id = row.id
        p.yaw = row.yaw
      })
    },
    frame(blend) {
      for (const p of pool) if (p.root.visible) {
        p.root.position.lerp(p.to, blend)
        p.root.rotation.y = ease(p.root.rotation.y, p.yaw, blend)
      }
    }
  }
}

export function createScene(canvas, ready, unavailable, replay = false) {
  const renderer = new T.WebGLRenderer({canvas, antialias: true, powerPreference: 'low-power', preserveDrawingBuffer: replay})
  renderer.setPixelRatio(replay ? 1 : Math.min(window.devicePixelRatio, 1.6))
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera(62, 1, .045, 80)
  const resize = () => {
    const {clientWidth: w, clientHeight: h} = canvas
    if (!w || !h) return
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }
  new ResizeObserver(resize).observe(canvas)
  resize()
  canvas.addEventListener('webglcontextlost', unavailable)
  const sun = new T.DirectionalLight(0xffedd0, .6)
  sun.position.set(-.5, .95, .4)
  const ambient = new T.HemisphereLight(0xf4f8ff, 0xf5e6cc, .78)
  const sky = new T.Color(0x99d2fa)
  const dusk = new T.Color(0x536784)
  const background = scene.background = new T.Color()
  scene.fog = new T.Fog(0x99d2fa, 17, 33)
  const pip = makePip()
  const monsters = monsterMarkers(scene)
  const focus = new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(1.012, 1.012, 1.012)),
    new T.LineBasicMaterial({color: 0xffea85}))
  focus.visible = false
  scene.add(ambient, sun, pip.root, focus)
  const destination = new T.Vector3()
  const center = new T.Vector3()
  const offset = new T.Vector3()
  const ray = new T.Raycaster()
  let pose, action, angle = 0, pitch = 0, mode = 'follow'
  let orbit = 0, tilt = .44, zoom = 4.5, dragging = false, last = 0
  let auto = true, elevation = tilt, reach = zoom, checked = 0, sight
  const world = landscape(scene, section => {
    if (pose && Math.abs(section.sx - destination.x) <= 8 && Math.abs(section.sz - destination.z) <= 8 &&
        Math.abs(section.sy - destination.y) <= 18) ready()
  }, unavailable)

  function move(next) {
    monsters.update(next.creatures)
    destination.fromArray(next.pos)
    if (!pose || destination.distanceToSquared(pip.root.position) > 100) {
      pip.root.position.copy(destination)
      angle = next.yaw
      pitch = next.pitch
      orbit = angle + (replay ? 2.65 : .6)
      checked = 0
    }
    pose = next
    const daylight = T.MathUtils.clamp(.55 + 1.5 * Math.sin(next.ticks / 24000 * Math.PI * 2), 0, 1)
    background.copy(dusk).lerp(sky, daylight)
    scene.fog.color.copy(background)
    sun.intensity = .24 + .35 * daylight
  }
  function experiment(decision) {
    const contact = decision?.decision?.contact
    sight = pose && contact?.source === 'sight' ? pose.yaw + contact.offset * Math.PI / 180 : undefined
    action = decision?.result ? null : decision?.kind
    focus.visible = !!decision?.target && ['mine', 'place', 'craft', 'use'].includes(action)
    if (focus.visible) focus.position.fromArray(decision.target).addScalar(.5)
  }
  function perspective(name) {
    mode = name
    orbit = angle + .6
    tilt = .44
    zoom = 4.5
    auto = true
    checked = 0
  }
  canvas.addEventListener('pointerdown', event => {
    if (mode !== 'follow') return
    canvas.setPointerCapture(event.pointerId)
    dragging = true
  })
  canvas.addEventListener('lostpointercapture', () => { dragging = false })
  canvas.addEventListener('pointermove', event => {
    if (!dragging) return
    auto = false
    orbit -= event.movementX * .008
    tilt = T.MathUtils.clamp(tilt + event.movementY * .008, -.12, 1.32)
  })
  canvas.addEventListener('dblclick', () => perspective(mode))
  canvas.addEventListener('wheel', event => {
    if (mode !== 'follow') return
    event.preventDefault()
    zoom = T.MathUtils.clamp(zoom + .008 * event.deltaY, 2, 11)
  }, {passive: false})

  // Stay at a stable world-space angle when Pip spins. In narrow places,
  // find a clear line along a passage or over a bank instead of showing a wall.
  function follow(now, dt) {
    center.copy(pip.root.position)
    center.y += 1.16
    const nearby = [...world.tiles.values()].filter(mesh =>
      Math.abs(mesh.position.x - center.x) <= zoom + 8 &&
      Math.abs(mesh.position.y - center.y) <= zoom + 8 &&
      Math.abs(mesh.position.z - center.z) <= zoom + 8)
    function clearance(yaw, slope) {
      offset.setFromSphericalCoords(1, Math.PI / 2 - slope, yaw)
      ray.set(center, offset)
      ray.far = zoom + .2
      const [wall] = ray.intersectObjects(nearby)
      return wall ? Math.max(0, wall.distance - .2) : zoom
    }
    if (!auto) elevation = tilt
    else if (Number.isFinite(sight)) {
      // Keep the line from Pip to the observation in frame when space
      // permits. Never override a manually orbited or first-person camera.
      const yaw = ease(orbit, sight + .24, 1 - Math.exp(-dt * 4))
      if (clearance(yaw, tilt) >= Math.min(2.6, zoom)) orbit = yaw
    }
    let length = clearance(orbit, elevation)
    if (auto && now - checked > 260) {
      checked = now
      const ideal = clearance(orbit, tilt)
      if (ideal >= Math.min(3.2, zoom)) {
        elevation = tilt
        length = ideal
      } else if (length < Math.min(2.6, zoom) || elevation !== tilt) {
        let best = length - Math.abs(elevation - tilt)
        for (const slope of [tilt, .11, .91, 1.32]) {
          for (let i = 0; i < 8; i++) {
            const yaw = i * Math.PI / 4
            const clear = clearance(yaw, slope)
            const score = clear - Math.abs(slope - tilt) - .15
            if (score <= best) continue
            best = score
            orbit = yaw
            elevation = slope
            length = clear
          }
        }
      }
    }
    reach = Math.min(length, reach + dt * 6)
    if (reach < 1.35) return false
    offset.setFromSphericalCoords(reach, Math.PI / 2 - elevation, orbit)
    camera.position.copy(center).add(offset)
    camera.lookAt(center)
    return true
  }

  function frame(now) {
    if (!replay) requestAnimationFrame(frame)
    if (!pose || canvas.hidden || now - last < 15) return
    const dt = Math.min((now - last) / 1000, .1)
    last = now
    const blend = 1 - Math.exp(-dt * 20)
    monsters.frame(blend)
    const distance = destination.distanceTo(pip.root.position) * blend
    pip.root.position.lerp(destination, blend)
    angle = ease(angle, pose.yaw, 1 - Math.exp(-dt * 11))
    pitch = ease(pitch, pose.pitch, 1 - Math.exp(-dt * 12))
    pip.root.rotation.y = angle
    pip.animate(pose, distance, now / 1000, action)
    const third = mode === 'follow' && follow(now, dt)
    pip.root.visible = third
    if (!third) {
      camera.position.copy(pip.root.position)
      camera.position.y += pose.eyeHeight || 1.62
      camera.rotation.set(pitch, angle, 0, 'YXZ')
    }
    if (replay) {
      camera.fov = (third ? 70 : 82) - Math.min(6, now / 900)
      camera.updateProjectionMatrix()
    }
    renderer.render(scene, camera)
  }
  if (!replay) requestAnimationFrame(frame)
  return {
    reset(data) { pose = null; sight = undefined; last = 0; checked = 0; reach = zoom; world.reset(data) },
    pose: move, column: world.column, block: world.block, unload: world.unload,
    experiment, perspective, frame
  }
}
