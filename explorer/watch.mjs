// Read-only spectator feed. No requests or extra world data flow into choose().
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { WorldView } from 'prismarine-viewer/viewer/lib/worldView.js'
import { heard, material } from '../watch/sounds.js'
import { monster, sightRange } from './perception.mjs'

const require = createRequire(import.meta.url)
const assets = path.dirname(require.resolve('prismarine-viewer/public/worker.js'))
const client = path.resolve(import.meta.dirname, '../watch')
const version = '1.16.4' // Prismarine's last 1.16 renderer, also used for 1.16.5.
const tiles = path.join(assets, 'textures', version)
const files = new Map([
  ['/', path.join(client, 'index.html')],
  ['/cast', path.join(client, 'cast.html')],
  ['/cast.js', path.join(client, 'cast.js')],
  ['/watch.css', path.join(client, 'watch.css')],
  ['/watch.js', path.join(client, 'watch.js')],
  ['/sounds.js', path.join(client, 'sounds.js')],
  ['/audio.js', path.join(client, 'audio.js')],
  ['/hud.js', path.join(client, 'hud.js')],
  ['/scene.js', path.join(client, 'scene.js')],
  ['/pip.js', path.join(client, 'pip.js')],
  ['/pip.svg', path.join(client, 'pip.svg')],
  ['/three.js', require.resolve('three/build/three.module.js')],
  ['/terrain-worker.js', path.join(assets, 'worker.js')],
  ['/blocks.json', path.join(assets, 'blocksStates', version + '.json')],
  ['/atlas.png', path.join(assets, 'textures', version + '.png')]
])
const types = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml'}
const icons = new Map()
for (const {name, texture} of require(path.join(tiles, 'items_textures.json'))) {
  const match = /^(?:minecraft:)?(block|item)s?\/([a-z0-9_]+)$/.exec(texture)
  if (match) icons.set('/item/' + name + '.png', path.join(tiles, match[1] + 's', match[2] + '.png'))
}

// Send only terrain needed for viewing. Omit block entities (signs, containers)
// and lighting arrays. Prismarine's browser worker computes its own lighting.
function terrain({x, z, chunk}) {
  const {sections, biomes, sectionMask} = JSON.parse(chunk)
  return {x, z, chunk: JSON.stringify({
    sections, biomes, sectionMask, blockEntities: {}, skyLightSections: [], blockLightSections: [],
    skyLightMask: 0, blockLightMask: 0
  })}
}

// Never send full slot objects. They may contain private names, book text,
// container data or NBT. Slot zero here means the first hotbar position.
export function playerHud(bot) {
  const inventory = bot.inventory
  const start = bot.QUICK_BAR_START ?? inventory?.hotbarStart
  if (!Number.isInteger(start) || start < 0 || !inventory?.slots || inventory.slots.length < start + 9) return
  const meter = value => Number.isFinite(value) ? Math.min(20, Math.max(0, value)) : null
  const selected = bot.quickBarSlot
  const slots = Array.from({length: 9}, (_, i) => {
    const item = inventory.slots[start + i]
    if (!item || !/^[a-z0-9_]+$/.test(item.name) || !Number.isInteger(item.count) || item.count <= 0) return null
    return {name: item.name, count: item.count}
  })
  return {health: meter(bot.health), food: meter(bot.food), air: meter(bot.oxygenLevel), slots,
    selected: Number.isInteger(selected) && selected >= 0 && selected < 9 ? selected : null}
}

// Spectator markers carry only a short-lived entity index, pose and size.
// Never serialize player avatars, entity metadata, chat or custom names.
export function creatureMarkers(bot) {
  return Object.values(bot.entities ?? {}).filter(e => monster(e) && e.position.distanceTo(bot.entity.position) <= sightRange &&
    [e.width, e.height, e.yaw].every(Number.isFinite)).sort((a, b) =>
    a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position)).slice(0, 12).map(e =>
    ({id: e.id, pos: e.position.toArray(), yaw: e.yaw, width: e.width, height: e.height}))
}

export function follow(bot, send) {
  const world = new WorldView(bot.world, 3, bot.entity.position)
  const inventory = bot.inventory
  let priorHud
  function hud() {
    const data = playerHud(bot)
    if (!data) return
    const key = JSON.stringify(data)
    if (key === priorHud) return
    priorHud = key
    send('hud', data)
  }
  let lastPose = 0, hadCreatures = false
  const pose = () => {
    const {position, yaw, pitch, eyeHeight, isInWater, onGround} = bot.entity
    if (![position.x, position.y, position.z, yaw, pitch].every(Number.isFinite)) return
    const surface = onGround ? material(bot.blockAt?.(position.offset(0, -.1, 0), false)?.name) : undefined
    const creatures = creatureMarkers(bot)
    lastPose = Date.now()
    hadCreatures = creatures.length > 0
    send('pose', {pos: position.toArray(), yaw, pitch, eyeHeight, wet: !!isInWater, onGround, surface,
      ...(creatures.length ? {creatures} : {}),
      health: bot.health, ticks: bot.time.timeOfDay, day: bot.time.day})
    world.updatePosition(position).catch(lost)
  }
  // A monster moves even while Pip stands still. Refresh its position and
  // emit the empty set once it leaves, independent of camera/player motion.
  const activity = () => {
    if (Date.now() - lastPose >= 100 && (hadCreatures || creatureMarkers(bot).length)) pose()
  }
  const listen = (name, position, volume, pitch) => {
    const cue = heard(name, position, volume, pitch, bot.entity)
    if (cue) send('sound', cue)
  }
  const collect = player => {
    if (player === bot.entity) send('sound', {kind: 'pickup'})
  }
  const update = (_, block) => {
    if (block) send('block', {pos: block.position.toArray(), stateId: block.stateId})
  }
  const column = pos => { world.loadChunk(pos).catch(lost) }
  const lost = () => send('terrainError', {})
  world.on('loadChunk', data => send('column', terrain(data)))
  world.on('unloadChunk', pos => send('removeColumn', pos))
  bot.on('move', pose)
  bot.on('physicsTick', activity)
  bot.on('chunkColumnLoad', column)
  bot.on('blockUpdate', update)
  bot.on('health', pose)
  bot.on('health', hud)
  bot.on('breath', hud)
  bot.on('heldItemChanged', hud)
  inventory?.on('updateSlot', hud)
  bot.on('soundEffectHeard', listen)
  bot.on('playerCollect', collect)
  send('reset', {version})
  pose()
  hud()
  world.init(bot.entity.position).catch(lost)
  return () => {
    world.removeAllListeners()
    bot.off('move', pose)
    bot.off('physicsTick', activity)
    bot.off('chunkColumnLoad', column)
    bot.off('blockUpdate', update)
    bot.off('health', pose)
    bot.off('health', hud)
    bot.off('breath', hud)
    bot.off('heldItemChanged', hud)
    inventory?.off('updateSlot', hud)
    bot.off('soundEffectHeard', listen)
    bot.off('playerCollect', collect)
  }
}

// Use the exact same choice, observation and evidence that went into the
// journal, including a before-action update for long digs and a final result.
export function snapshot(memory, status, view, choice, entry) {
  const previous = memory.lab?.history?.at(-1)
  const study = choice?.study
  const measured = entry && !entry.interrupted && !entry.unmeasured && !entry.damage && !memory.survival?.alert && choice?.decision?.matching
  const current = choice && {
    step: entry?.step ?? memory.steps + 1, kind: choice.action.kind, key: choice.key,
    reason: choice.reason, target: choice.action.target?.pos, grid: choice.action.grid,
    goal: entry?.goal ?? choice.goal,
    decision: choice.decision, study: study && measured ? {...study, count: study.count + 1} : study,
    result: entry ?? null
  }
  return {
    status, current, contact: current && !entry?.interrupted ? view?.contact : undefined,
    steps: memory.steps, trained: memory.model?.trained, start: memory.model?.start,
    conclusion: previous ? {question: previous.question, verdict: previous.verdict, findings: previous.measurements} :
      memory.recent.findLast(r => r.conclusion)?.conclusion,
    recent: memory.recent, position: view?.pos, inventory: view?.inventory,
    inSight: view && [...new Set([...view.blocks, ...view.drops, ...(view.creatures ?? [])].map(x => x.name))],
    sightings: Object.keys(memory.sightings).length,
    trail: Object.keys(memory.places).map(key => key.split(',').map(Number))
  }
}

function serveFile(response, file, fallback) {
  const stream = fs.createReadStream(file)
  stream.once('error', () => {
    if (fallback) return serveFile(response, path.join(client, 'pip.svg'), false)
    response.writeHead(404).end()
  })
  stream.once('open', () => {
    response.writeHead(200, {
      'Content-Type': types[path.extname(file)],
      'Cache-Control': file.startsWith(client) ? 'no-store' : 'private, max-age=86400'
    })
    stream.pipe(response)
  })
  response.on('close', () => stream.destroy())
}

export async function startWatch(port = 3078) {
  const streams = new Set()
  let bot, origin
  let state = {status: 'Connecting', recent: [], trail: [], steps: 0}
  const server = http.createServer((req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    // The pinned terrain worker compiles JSON schemas at startup. Allow this
    // only in that isolated worker, with network access and imports disabled.
    res.setHeader('Content-Security-Policy', req.url === '/terrain-worker.js'
      ? "default-src 'none'; script-src 'unsafe-eval'; frame-ancestors 'none'"
      : "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" +
        (req.url === '/cast' ? "; connect-src 'self' ws://127.0.0.1:*" : ''))
    const navigation = req.url === '/' && req.headers['sec-fetch-mode'] === 'navigate'
    if ('http://' + req.headers.host !== origin || (!navigation && (
      (req.headers.origin && req.headers.origin !== origin) ||
      req.headers['sec-fetch-site'] === 'cross-site'))) return res.writeHead(403).end()
    if (req.method !== 'GET') return res.writeHead(405).end()
    const file = files.get(req.url) || icons.get(req.url)
    if (file) return serveFile(res, file, icons.has(req.url))
    if (req.url !== '/events') return res.writeHead(404).end()
    if (streams.size >= 6) return res.writeHead(503).end()

    res.writeHead(200, {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store'})
    res.write('retry: 1200\n\n')
    function send(event, value) {
      if (res.destroyed || res.writableEnded) return
      // A stalled tab must never cause an unbounded queue in the game process.
      if (res.writableLength > 4 * 1024 * 1024) return res.destroy()
      res.write('event: ' + event + '\ndata: ' + JSON.stringify(value) + '\n\n')
    }
    let detach
    const stream = {
      res, send,
      sync() {
        detach?.()
        detach = bot ? follow(bot, send) : undefined
      }
    }
    const ping = setInterval(() => send('heartbeat', {}), 5000)
    res.on('close', () => {
      clearInterval(ping)
      streams.delete(stream)
      detach?.()
    })
    streams.add(stream)
    send('state', state)
    stream.sync()
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Missing watch server address')
  origin = 'http://127.0.0.1:' + address.port
  return {
    origin,
    attach(player) {
      bot = player
      for (const stream of streams) stream.sync()
    },
    publish(memory, status, view, choice = null, entry = null) {
      state = snapshot(memory, status, view, choice, entry)
      for (const stream of streams) stream.send('state', state)
    },
    close() {
      for (const stream of streams) stream.res.end()
      server.close()
      server.closeAllConnections()
    }
  }
}
