import { Vec3 } from 'vec3'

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

// Sweep a narrow set of rays around the current heading, looking up and down.
// Only the first collision along each ray enters the observation.
function visibleBlocks(bot, eyes) {
  const blocks = new Map()
  for (let offset = -halfWidth; offset <= halfWidth; offset += 12) {
    const yaw = bot.entity.yaw + offset * rad
    for (const elevation of elevations) {
      const pitch = elevation * rad
      const h = Math.cos(pitch)
      const ray = new Vec3(-Math.sin(yaw) * h, Math.sin(pitch), -Math.cos(yaw) * h)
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
  return [...blocks.values()].sort(nearFirst)
}

function visibleDrops(bot, eyes) {
  const drops = []
  for (const entity of Object.values(bot.entities)) {
    if (entity === bot.entity || !entity.position || entity.isValid === false) continue
    const delta = entity.position.offset(0, 0.125, 0).minus(eyes)
    const distance = delta.norm()
    if (!distance || distance > range) continue
    const angle = Math.atan2(-delta.x, -delta.z) - bot.entity.yaw
    const pitch = Math.asin(delta.y / distance) / rad
    if (Math.cos(angle) < Math.cos(halfWidth * rad) || pitch < elevations[0] || pitch > elevations.at(-1)) continue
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
  const { position, eyeHeight, yaw, isInWater } = bot.entity
  // During a world transition the client can briefly have an invalid pose.
  // A ray with NaN coordinates has no finite stopping distance.
  if (![position?.x, position?.y, position?.z, eyeHeight, yaw].every(Number.isFinite)) {
    throw new Error('Waiting for a valid player position')
  }
  const eyes = position.offset(0, eyeHeight, 0)
  const inventory = {}
  for (const { name, count } of bot.inventory.items()) inventory[name] = (inventory[name] ?? 0) + count
  return {
    pos: coords(position), yaw: rounded((yaw / rad % 360 + 360) % 360) % 360,
    health: bot.health, wet: Boolean(isInWater), inventory,
    blocks: visibleBlocks(bot, eyes), drops: visibleDrops(bot, eyes)
  }
}

async function move(bot, kind, ticks) {
  bot.setControlState('forward', true)
  if (kind === 'jump' || kind === 'swim') bot.setControlState('jump', true)
  await bot.waitForTicks(ticks)
  return 'Held movement controls'
}

async function mine(bot, block, face) {
  if (bot.heldItem) {
    // Mineflayer's unequip can discard the held stack if all slots are full.
    if (bot.inventory.firstEmptyInventorySlot() == null) return 'No room to empty my hand'
    await bot.unequip('hand')
    if (bot.heldItem) return 'Could not empty my hand'
  }
  // Mineflayer predicts an empty cell on its own dig timer. Count only a
  // server update for this exact target as evidence that it changed.
  let changed = false
  const record = ({ location, type, block: state }) => {
    if (block.position.equals(location)) changed = (type ?? state) !== block.stateId
  }
  bot._client.on('block_change', record)
  bot._client.on('acknowledge_player_digging', record)
  const timer = setTimeout(() => bot.stopDigging(), 7000)
  try {
    await bot.dig(block, false, face)
    await bot.waitForTicks(6)
    return changed ? 'Target changed in view' : 'Digging attempted'
  } catch (error) {
    if (/Digging aborted|dig time .*Infinity/.test(error.message)) return 'Digging stopped'
    throw error
  } finally {
    clearTimeout(timer)
    bot._client.off('block_change', record)
    bot._client.off('acknowledge_player_digging', record)
  }
}

async function place(bot, block, face, name) {
  const item = bot.inventory.items().find(stack => stack.name === name)
  if (!item) return 'Item no longer in inventory'
  await bot.equip(item, 'hand')
  if (bot.heldItem?.name !== name) return 'Could not hold that item'
  bot.setControlState('sneak', true)
  try {
    await bot.placeBlock(block, face)
    return 'Placement observed'
  } catch (error) {
    if (error.message.startsWith('Server refused to place')) return 'Placement refused'
    throw error
  }
}

async function attempt(bot, action) {
  const { kind, target, degrees } = action
  switch (kind) {
    case 'turn':
      if (!Number.isFinite(degrees) || Math.abs(degrees) > 180) return 'Invalid turn'
      await bot.look(bot.entity.yaw + degrees * rad, 0)
      return 'Turned'
    case 'walk': case 'jump': case 'swim':
      return move(bot, kind, kind === 'swim' ? 16 : 10)
    case 'pickup': {
      const drop = sense(bot).drops.find(d => d.name === target.name &&
        vector(d.pos).distanceTo(vector(target.pos)) < 1)
      if (!drop) return 'Drop no longer visible'
      const point = vector(drop.pos)
      await bot.lookAt(point)
      const delta = point.minus(bot.entity.position)
      return move(bot, kind, Math.min(14, Math.ceil(Math.hypot(delta.x, delta.z) * 4)))
    }
    case 'mine': case 'place': {
      const hit = sense(bot).blocks.find(b => b.name === target.name &&
        b.pos.join() === target.pos.join() && b.face.join() === target.face.join())
      if (!hit || hit.distance > 4) return 'Target no longer visible or in reach'
      const block = bot.blockAt(vector(hit.pos))
      const face = vector(hit.face)
      return kind === 'mine' ? mine(bot, block, face) : place(bot, block, face, action.item)
    }
    default: throw new Error('Unknown motor action')
  }
}

export async function perform(bot, action) {
  let result
  try {
    result = await attempt(bot, action)
  } finally {
    bot.clearControlStates()
  }
  // Let inertia and server updates settle before sampling the next observation.
  if (action.kind !== 'mine') await bot.waitForTicks(6)
  return result
}
