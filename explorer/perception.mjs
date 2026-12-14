// Keep the spectator's view of the world out of the policy. A sighting needs
// a clear ray from Pip's eyes. A sound supplies only a coarse direction.
import { familiar, hearing } from './hearing.mjs'

const rad = Math.PI / 180
const signed = degrees => Math.round(((degrees % 360) + 540) % 360 - 180)
const bearing = (x, z) => Math.atan2(-x, -z) / rad
const round = n => Math.round(n * 100) / 100
export const sightRange = 24
const halfView = 70

export function monster(entity) {
  return entity?.type === 'mob' && entity.kind === 'Hostile mobs' && entity.isValid !== false &&
    !entity.isInvisible && !(entity.metadata?.[0] & 0x20) && Number.isSafeInteger(entity.id) &&
    [entity.position?.x, entity.position?.y, entity.position?.z, entity.height].every(Number.isFinite) &&
    entity.height > 0 && entity.height < 32
}

// Aim for the torso, then sample the head, lower body and both sides. Do not
// return a hidden center as a target when only a different point is exposed.
export function visibleCreatures(bot, eyes) {
  const visible = []
  for (const entity of Object.values(bot.entities)) {
    if (entity === bot.entity || !monster(entity) || !/^[a-z][a-z0-9_]{0,63}$/.test(entity.name)) continue
    const {position, width, height} = entity
    const dx = position.x - eyes.x, dz = position.z - eyes.z
    const horizontal = Math.hypot(dx, dz)
    if (horizontal > sightRange) continue
    const side = Number.isFinite(width) && width > 0 && width < 16 && horizontal > .01 ? .38 * width / horizontal : 0
    const samples = [[.55, 0], [.9, 0], [.2, 0]]
    if (side) samples.push([.66, side], [.66, -side])
    for (const [fraction, shift] of samples) {
      const point = position.offset(dz * shift, height * fraction, -dx * shift)
      const delta = point.minus(eyes), distance = delta.norm()
      if (!distance || distance > sightRange) continue
      const offset = signed(bearing(delta.x, delta.z) - bot.entity.yaw / rad)
      if (Math.abs(offset) > halfView) continue
      const hit = bot.world.raycast(eyes, delta.normalize(), distance)
      if (hit && eyes.distanceTo(hit.intersect) < distance) continue
      visible.push({id: entity.id, name: entity.name, pos: point.toArray().map(round),
        distance: Math.ceil(distance * 100) / 100, offset})
      break
    }
  }
  return visible.sort((a, b) => a.distance - b.distance)
}

export function attention(contact, hurt = false) {
  if (!contact) return false
  if (contact.source === 'heard') return hurt || (!familiar(contact) && contact.age < 2 && Math.abs(contact.offset) > 30)
  if (contact.source === 'memory') return hurt || (contact.distance <= 12 && contact.age < 4)
  return hurt || contact.distance <= 10 || (contact.movement === 'closer' && contact.distance <= 14)
}

// This state lasts only for one connection. No entity reference is retained.
// Remember an observed point for six seconds. Never read the current position
// of an unseen creature, even when the game client still knows its location.
export function trackCreatures(bot, wake = (cause = '') => void cause, now = Date.now) {
  // Match the audible signal by equality only. Each gets its own local
  // observations. No label or index leaves this connection.
  const signals = new Map()
  function warn(time, air = false) {
    for (const memory of signals.values()) memory.warning(time, air)
  }
  let seen, noise, sample, lastScan = -Infinity, lastSight = -Infinity, lastSound = -Infinity, deferred = 0
  const audible = Object.entries(bot.registry?.entitiesByName ?? {})
    .filter(([, entity]) => entity?.category === 'Hostile mobs').map(([name]) => 'entity_' + name + '_')
  function observe(list, time) {
    const first = list[0]
    if (!first) return
    warn(time)
    const same = seen?.id === first.id && seen.name === first.name && time - seen.at < 1200
    if (!same || !sample || time - sample.at >= 600) sample = same ? seen : {...first, at: time}
    const diff = first.distance - sample.distance
    const movement = Math.abs(diff) < .2 ? 'steady' : diff < 0 ? 'closer' : 'farther'
    const prior = seen
    seen = {...first, at: time, movement}
    noise = undefined
    const contact = {source: 'sight', count: list.length, offset: first.offset, age: 0,
      name: first.name, distance: first.distance, movement}
    if (attention(contact) && (!same || prior.distance > 10 && first.distance <= 10 ||
        prior.distance > 3 && first.distance <= 3 || bot.targetDigBlock) && time - lastSight > 200) {
      lastSight = time
      wake('sight')
    }
    return contact
  }
  function scan() {
    const time = now()
    if (time - lastScan < 100) return
    lastScan = time
    const {position, eyeHeight, yaw} = bot.entity ?? {}
    if (![position?.x, position?.y, position?.z, eyeHeight, yaw].every(Number.isFinite)) return
    const list = visibleCreatures(bot, position.offset(0, eyeHeight, 0))
    if (list.length) observe(list, time)
    else for (const memory of signals.values()) memory.scan(time, position)
  }
  function hear(name, point, volume) {
    const time = now()
    if (typeof name !== 'string' || !Number.isFinite(volume) || volume <= 0 || !point ||
        !bot.entity?.position || time - (seen?.at ?? -Infinity) < 300) return
    // Registry sounds use dots. Mineflayer normalizes named sounds to
    // underscores and may prefix an already namespaced sound a second time.
    const key = name.replace(/^(?:minecraft:)+/, '').replaceAll('.', '_')
    if (!audible.some(prefix => key.startsWith(prefix))) return
    const delta = point.minus(bot.entity.position)
    if (![delta.x, delta.y, delta.z].every(Number.isFinite) || delta.norm() > Math.min(sightRange, 16 * Math.max(1, volume))) return
    const direction = Math.round(bearing(delta.x, delta.z) / 45) * 45
    const sounds = signals.get(key) ?? hearing()
    signals.delete(key)
    signals.set(key, sounds)
    if (signals.size > 16) signals.delete(signals.keys().next().value)
    const evidence = sounds.hear(time, bot.entity.position, direction)
    const background = familiar({source: 'heard', ...evidence})
    // A quiet repeat must not displace a fresh, unfamiliar cue.
    if (!background || !noise || noise.background || time - noise.at >= 2000) noise = {direction, at: time, background, sounds}
    if (Math.abs(signed(direction - bot.entity.yaw / rad)) <= 30) return
    if (background) deferred++
    else if (time - lastSound > 1500) {
      lastSound = time
      wake('sound')
    }
  }
  bot.on('physicsTick', scan)
  bot.on('soundEffectHeard', hear)
  return {
    warning(cause) { warn(now(), cause === 'low air') },
    takeDeferred() {
      const count = deferred
      deferred = 0
      return count
    },
    read(list = []) {
      const time = now(), yaw = bot.entity.yaw / rad
      if (list.length) return observe(list, time)
      if (noise && time - noise.at < 2000 && (!seen || noise.at > seen.at)) {
        return {source: 'heard', offset: signed(noise.direction - yaw), age: Math.floor((time - noise.at) / 1000),
          ...noise.sounds.evidence(time, bot.entity.position, noise.direction)}
      }
      if (!seen || time - seen.at >= 6000) return
      const [x, , z] = seen.pos
      const offset = signed(bearing(x - bot.entity.position.x, z - bot.entity.position.z) - yaw)
      return {source: 'memory', name: seen.name, distance: seen.distance, offset, age: Math.floor((time - seen.at) / 1000)}
    },
    close() {
      seen = noise = sample = undefined
      signals.clear()
      bot.off('physicsTick', scan)
      bot.off('soundEffectHeard', hear)
    }
  }
}
