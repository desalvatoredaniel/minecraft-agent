import { Vec3 } from 'vec3'
import { gridSize, tryGrid } from './craft.mjs'
import { visibleCreatures } from './perception.mjs'
import { validDirection, validMotion } from './controls.mjs'

const rad = Math.PI / 180
const range = 10
const halfWidth = 48
const elevations = [-70, -50, -35, -24, -14, 0, 15, 30]
// Prismarine's raycast reports the face struck as a numeric direction.
const normals = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]]
const rounded = n => Math.round(n * 100) / 100
const vector = ([x, y, z]) => new Vec3(x, y, z)
const coords = p => p.toArray().map(rounded)
const nearFirst = (a, b) => a.distance - b.distance
const contacts = new WeakMap()

// Mineflayer rounds rotations to mouse increments of 0.15 degrees. Snap
// the three stops so a vertical ray stays in its column even on a boundary.
function gaze(yaw, angle) {
  const degrees = angle / rad
  const pitch = Math.abs(degrees) < .1 ? 0 : Math.abs(degrees) > 89.9 ? Math.sign(degrees) * 90 : rounded(degrees)
  const vertical = Math.abs(pitch) === 90
  const s = vertical ? Math.sign(pitch) : Math.sin(pitch * rad)
  const c = vertical ? 0 : Math.cos(pitch * rad)
  const sin = Math.sin(yaw), cos = Math.cos(yaw)
  // Rotate the entire fan with the camera. Adding pitch to each ray's
  // elevation would fold the edges together at a pole.
  return {
    pitch,
    ray(offset, elevation) {
      if (vertical && !offset && !elevation) return new Vec3(0, s, 0)
      const h = Math.cos(elevation * rad), up = Math.sin(elevation * rad)
      const ahead = h * Math.cos(offset * rad), side = h * Math.sin(offset * rad)
      const forward = c * ahead - s * up
      return new Vec3(-sin * forward - cos * side, s * ahead + c * up, -cos * forward + sin * side)
    },
    includes(delta) {
      const forward = -sin * delta.x - cos * delta.z
      const side = -cos * delta.x + sin * delta.z
      const ahead = c * forward + s * delta.y
      const elevation = Math.atan2(c * delta.y - s * forward, Math.hypot(side, ahead)) / rad
      return Math.abs(Math.atan2(side, ahead)) <= halfWidth * rad &&
        elevation >= elevations[0] && elevation <= elevations.at(-1)
    }
  }
}

// Some visible attachments have no collision shape, so a collision ray
// alone cannot find them. Remember the last few confirmed hand contacts.
// Recheck gaze, reach, occlusion and identity before exposing any of them.
function attachments(bot, eyes, blocks, camera) {
  for (const {pos, face, name} of contacts.get(bot) ?? []) {
    if (blocks.has(pos.toString())) continue
    const point = pos.offset(.5, .5, .5).minus(face.scaled(.48))
    const delta = point.minus(eyes)
    const distance = delta.norm()
    if (!distance || distance > 4 || !camera.includes(delta)) continue
    const hit = bot.world.raycast(eyes, delta.normalize(), distance)
    if (hit && eyes.distanceTo(hit.intersect) < distance) continue
    const current = bot.blockAt(pos)
    if (current?.name !== name || current.shapes?.length !== 0) continue
    blocks.set(pos.toString(), {pos: pos.toArray(), name, face: face.toArray(), distance: rounded(distance)})
  }
}

// Sweep a narrow set of rays around the current heading, looking up and down.
// Only the first collision along each ray enters the observation.
function visibleBlocks(bot, eyes, camera) {
  const blocks = new Map()
  for (let offset = -halfWidth; offset <= halfWidth; offset += 12) {
    for (const elevation of elevations) {
      const ray = camera.ray(offset, elevation)
      const hit = bot.world.raycast(eyes, ray, range)
      if (!hit || !normals[hit.face]) continue
      const distance = eyes.distanceTo(hit.intersect)
      const key = hit.position.toString()
      if (distance > range || blocks.get(key)?.distance <= distance) continue
      blocks.set(key, {
        pos: hit.position.toArray(), name: hit.name,
        face: [...normals[hit.face]], distance: rounded(distance)
      })
    }
  }
  attachments(bot, eyes, blocks, camera)
  return [...blocks.values()].sort(nearFirst)
}

function visibleDrops(bot, eyes, camera) {
  const drops = []
  for (const entity of Object.values(bot.entities)) {
    if (entity === bot.entity || !entity.position || entity.isValid === false) continue
    const delta = entity.position.offset(0, 0.125, 0).minus(eyes)
    const distance = delta.norm()
    if (!distance || distance > range || !camera.includes(delta)) continue
    let item
    // Spawn and item metadata arrive in separate packets.
    try { item = entity.getDroppedItem() } catch { continue }
    if (!item) continue
    const hit = bot.world.raycast(eyes, delta.normalize(), distance)
    if (hit && eyes.distanceTo(hit.intersect) < distance) continue
    drops.push({ name: item.name, pos: coords(entity.position), distance: rounded(distance) })
  }
  return drops.sort(nearFirst)
}

export function sense(bot) {
  const { position, eyeHeight, yaw, pitch = 0, isInWater } = bot.entity
  // During a world transition the client can briefly have an invalid pose.
  // A ray with NaN coordinates has no finite stopping distance.
  if (![position?.x, position?.y, position?.z, eyeHeight, yaw, pitch].every(Number.isFinite)) {
    throw new Error('Waiting for a valid player position')
  }
  const eyes = position.offset(0, eyeHeight, 0)
  const camera = gaze(yaw, pitch)
  const encounters = visibleCreatures(bot, eyes)
  const inventory = {}
  for (const { name, count } of bot.inventory.items()) inventory[name] = (inventory[name] ?? 0) + count
  return {
    pos: coords(position), yaw: rounded((yaw / rad % 360 + 360) % 360) % 360, pitch: camera.pitch,
    health: bot.health, wet: Boolean(isInWater), inventory,
    ...(typeof bot.entity.onGround === 'boolean' ? {grounded: bot.entity.onGround} : {}),
    blocks: visibleBlocks(bot, eyes, camera), drops: visibleDrops(bot, eyes, camera),
    ...(encounters.length ? {creatures: encounters} : {})
  }
}

function press(bot, direction, jump) {
  if (direction !== 'still') bot.setControlState(direction, true)
  if (jump) bot.setControlState('jump', true)
}

async function move(bot, kind, ticks, direction = 'forward') {
  press(bot, direction, kind === 'jump' || kind === 'swim')
  await bot.waitForTicks(ticks)
  return 'Held movement controls'
}

// Measure only the rise while the inputs are held. Later changes (including
// a response to a click) belong to the settled observation. Count ticks in
// one wait so a burst of physics updates cannot extend the chosen duration.
async function hold(bot, action, {direction, jump, ticks}, interrupted) {
  if (interrupted()) return 'skipped: movement interrupted'
  const start = bot.entity.position.y
  let stopped = false
  const sample = () => {
    if (stopped) return
    if (jump) {
      const rise = bot.entity.position.y - start
      if (Number.isFinite(rise)) action.peak = Math.max(action.peak ?? 0, rounded(rise))
    }
    if (interrupted()) {
      stopped = true
      bot.clearControlStates()
    }
  }
  bot.on?.('physicsTick', sample)
  try {
    press(bot, direction, jump)
    await bot.waitForTicks(ticks)
    sample()
    if (stopped) return 'skipped: movement interrupted'
  } finally {
    bot.off?.('physicsTick', sample)
    bot.clearControlStates()
  }
}

async function emptyHand(bot) {
  if (bot.heldItem) {
    // Mineflayer's unequip can discard the held stack if all slots are full.
    if (bot.inventory.firstEmptyInventorySlot() == null) return 'No room to empty my hand'
    await bot.unequip('hand')
    if (bot.heldItem) return 'Could not empty my hand'
  }
}

function serverResponse() {
  /** @type {() => void} */
  let confirm
  const response = new Promise(resolve => { confirm = () => resolve(true) })
  return {confirm, async wait(ms) {
    let timer
    try {
      return await Promise.race([response, new Promise(resolve => {
        timer = setTimeout(() => resolve(false), ms)
      })])
    } finally { clearTimeout(timer) }
  }}
}

async function mine(bot, block, face, interrupted) {
  const skipped = await emptyHand(bot)
  if (skipped) return skipped
  if (interrupted()) return 'Digging stopped'
  // Mineflayer predicts an empty cell on its own dig timer. Count only a
  // server update for this exact target as evidence that it changed.
  const response = serverResponse()
  let changed = false
  const record = ({location, type, block: state, successful}) => {
    if (!block.position.equals(location) || !Number.isSafeInteger(type ?? state)) return
    changed = (type ?? state) !== block.stateId
    if (changed || successful === false) response.confirm()
  }
  const recover = () => { if (interrupted()) response.confirm() }
  bot._client.on('block_change', record)
  bot._client.on('acknowledge_player_digging', record)
  // A single ceiling for every surface. Allow slow actions to finish while
  // leaving room for cleanup before the connection's 16-second deadline.
  // Injury, low air and nearby movement can still interrupt at any time.
  let expired = false
  const timer = setTimeout(() => {
    expired = true
    response.confirm()
    bot.stopDigging()
  }, 12000)
  try {
    await bot.dig(block, false, face)
    await bot.waitForTicks(6)
    // The local prediction can finish well before the change packet.
    // Only wait on an unresolved surface, within the existing deadline.
    if (!changed && !expired && !interrupted()) {
      bot.on?.('physicsTick', recover)
      await response.wait(1800)
    }
    return changed ? 'Target changed in view' : 'Digging attempted'
  } catch (error) {
    if (/Digging aborted|dig time .*Infinity/.test(error.message)) {
      return expired ? 'Digging stopped at time limit' : 'Digging stopped'
    }
    throw error
  } finally {
    clearTimeout(timer)
    bot.off?.('physicsTick', recover)
    bot._client.off('block_change', record)
    bot._client.off('acknowledge_player_digging', record)
  }
}

function visibleTarget(bot, target) {
  const hit = sense(bot).blocks.find(b => b.name === target.name &&
    b.pos.join() === target.pos.join() && b.face.join() === target.face.join())
  if (!hit || hit.distance > 4) return
  const block = bot.blockAt(vector(hit.pos))
  if (block?.name === target.name) return block
}

// The hand is already prepared. Count physics ticks from the first
// movement input, then release it before waiting for any server response.
// Never substitute another target if the chosen face went out of sight.
async function timedAim(bot, action, block, interrupted) {
  const {motion, target, kind} = action
  const skipped = await hold(bot, action, motion, interrupted)
  if (skipped) return skipped
  if (bot.currentWindow || bot.inventory.selectedItem) throw Error('Unexpected open inventory')
  const current = visibleTarget(bot, target)
  if (!current || current.stateId !== block.stateId) return 'Target no longer visible or in reach'
  if (kind === 'place' ? bot.heldItem?.name !== action.item : bot.heldItem) return 'skipped: hand changed'
  // Match Mineflayer's own aim point without a second, yaw-dependent
  // delay between the sampled tick and the click.
  const center = block.position.offset(.5, .5, .5)
  await bot.lookAt(kind === 'place' ? center.plus(vector(target.face).scaled(.5)) : center, true)
  if (interrupted()) return 'skipped: movement interrupted'
}

async function place(bot, block, face, action, interrupted) {
  delete action.placed
  const name = action.item
  const item = bot.inventory.items().find(stack => stack.name === name)
  if (!item) return 'Item no longer in inventory'
  await bot.equip(item, 'hand')
  if (bot.heldItem?.name !== name) return 'Could not hold that item'
  if (action.motion) {
    const skipped = await timedAim(bot, action, block, interrupted)
    if (skipped) return skipped
  }
  bot.setControlState('sneak', true)
  const placed = (old, next) => {
    if (!next?.position.equals(block.position.plus(face)) || old?.name === next.name) return
    action.placed = {pos: next.position.toArray(), name: next.name}
    if (next.shapes?.length !== 0) return
    const recent = (contacts.get(bot) ?? []).filter(x => !x.pos.equals(next.position))
    contacts.set(bot, [{pos: next.position.clone(), face: face.clone(), name: next.name}, ...recent.slice(0, 7)])
  }
  bot.on?.('blockPlaced', placed)
  try {
    await bot.placeBlock(block, face)
    // The client's event confirms a change at the touched face. The
    // resulting surface can have a different identity from the held item.
    if (!action.placed?.name) throw Error('Placement response unconfirmed')
    return action.placed.name === name ? 'Placement observed' : 'Surface changed to ' + action.placed.name
  } catch (error) {
    if (error.message.startsWith('Server refused to place')) return 'Placement refused'
    throw error
  } finally { bot.off?.('blockPlaced', placed) }
}

// Empty-hand use is a single right click. Observe a server state change or
// loaded window. Do not click a slot in an unknown interface or read its title.
async function use(bot, block, face, action, interrupted) {
  const grid = action.kind === 'craft' ? action.grid : null
  if (bot.currentWindow || bot.inventory.selectedItem) throw Error('Unexpected open inventory')
  const skipped = await emptyHand(bot)
  if (skipped) return skipped
  if (interrupted()) return 'Use stopped to recover'
  if (action.motion) {
    const stopped = await timedAim(bot, action, block, interrupted)
    if (stopped) return stopped
  }
  let opened = bot.currentWindow
  // On this server a right click returns block changes even for an inert
  // surface. A menu can arrive before its slots. Local physics ticks alone
  // are not evidence that the server processed this click.
  const response = serverResponse()
  const observe = menu => { opened = menu; response.confirm() }
  const acknowledge = ({location}) => {
    if (!bot.currentWindow && block.position.equals(location)) response.confirm()
  }
  bot.on('windowOpen', observe)
  try {
    await bot.activateBlock(block, face)
    bot._client.on('block_change', acknowledge)
    await bot.waitForTicks(6)
    // An uncertain click must be interrupted, never retried or learned
    // as a failure. The outer action deadline also bounds this wait.
    if (!await response.wait(4000)) throw Error('Use response unconfirmed')
    if (bot.currentWindow && bot.currentWindow !== opened) throw Error('Window contents unconfirmed')
    if (!opened || opened !== bot.currentWindow) {
      if (grid) return 'Grid no longer available'
      const after = bot.blockAt(block.position)
      return after && after.stateId !== block.stateId ? 'State changed after use' : 'No visible response'
    }
    if (gridSize(opened) !== 3) return grid ? 'Grid no longer available' : 'An interface opened'
    if (!grid) return 'Opened a 3×3 grid'
    return await tryGrid(bot, grid, opened, interrupted)
  } finally {
    bot._client.off('block_change', acknowledge)
    bot.off('windowOpen', observe)
    if (opened && bot.currentWindow === opened && !opened.selectedItem) await bot.closeWindow(opened)
  }
}

async function attempt(bot, action, interrupted) {
  const { kind, target, degrees } = action
  switch (kind) {
    case 'attack': {
      const seen = () => sense(bot).creatures?.find(e => e.id === target.id && e.name === target.name && e.distance <= 3)
      if (!seen()) return 'Creature out of reach'
      const skipped = await emptyHand(bot)
      if (skipped) return skipped
      const creature = bot.entities[target.id]
      const current = seen()
      if (!creature || !current) return 'Creature out of reach'
      await bot.lookAt(vector(current.pos))
      if (!seen() || bot.entities[target.id] !== creature || bot.heldItem) return 'Creature out of reach'
      let hurt = false, dead = false
      const hit = e => { if (e === creature) hurt = true }
      const fell = e => { if (e === creature) dead = true }
      bot.on('entityHurt', hit)
      bot.on('entityDead', fell)
      try {
        bot.attack(creature)
        await bot.waitForTicks(10)
        return dead && hurt ? 'Creature fell after contact' : hurt ? 'Creature took a hit' : 'No hit observed'
      } finally {
        bot.off('entityHurt', hit)
        bot.off('entityDead', fell)
      }
    }
    case 'turn':
      if (action.pitch !== undefined) {
        if (degrees !== undefined || ![-90, 0, 90].includes(action.pitch)) return 'Invalid turn'
        await bot.look(bot.entity.yaw, action.pitch * rad, true)
        return action.pitch > 0 ? 'Looked straight up' : action.pitch < 0 ? 'Looked straight down' : 'Looked level'
      }
      if (!Number.isFinite(degrees) || Math.abs(degrees) > 180) return 'Invalid turn'
      await bot.look(bot.entity.yaw + degrees * rad, 0)
      return 'Turned'
    case 'walk': case 'jump': case 'swim':
      if (action.direction === 'still') {
        const stopped = await hold(bot, action, {direction: 'still', jump: true, ticks: 10}, interrupted)
        return stopped ?? 'Held movement controls'
      }
      return move(bot, kind, kind === 'swim' ? 16 : 10, action.direction)
    case 'pickup': {
      const drop = sense(bot).drops.find(d => d.name === target.name &&
        vector(d.pos).distanceTo(vector(target.pos)) < 1)
      if (!drop) return 'Drop no longer visible'
      const point = vector(drop.pos)
      await bot.lookAt(point)
      const delta = point.minus(bot.entity.position)
      return move(bot, kind, Math.min(14, Math.ceil(Math.hypot(delta.x, delta.z) * 4)))
    }
    case 'use': case 'craft': case 'mine': case 'place': {
      const block = visibleTarget(bot, target)
      if (!block) return 'Target no longer visible or in reach'
      const face = vector(target.face)
      if (kind === 'mine') return mine(bot, block, face, interrupted)
      if (kind === 'place') return place(bot, block, face, action, interrupted)
      return use(bot, block, face, action, interrupted)
    }
    default: throw new Error('Unknown motor action')
  }
}

export async function perform(bot, action, interrupted = () => false) {
  let result
  try {
    delete action.peak
    if (action.direction !== undefined && (!['walk', 'jump'].includes(action.kind) ||
        !validDirection(action.kind, action.direction))) return 'skipped: invalid direction'
    if (action.motion !== undefined && (!['use', 'place'].includes(action.kind) ||
        !validMotion(action.motion))) return 'skipped: invalid movement'
    if (action.kind === 'craft' && !action.target) return await tryGrid(bot, action.grid, null, interrupted)
    if (bot.currentWindow) throw Error('Unexpected open interface')
    result = await attempt(bot, action, interrupted)
  } finally {
    bot.clearControlStates()
  }
  // Let inertia and server updates settle before sampling the next observation.
  if (!['mine', 'use', 'craft'].includes(action.kind) && !interrupted()) await bot.waitForTicks(6)
  return result
}
