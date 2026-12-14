import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { sense } from './body.mjs'
import { choose, newMemory, learn } from './mind.mjs'
import { attention, trackCreatures } from './perception.mjs'
import { contactNotice } from '../watch/hud.js'
import { newSafety } from './survival.mjs'

const view = extra => ({health: 20, pos: [0, 0, 0], yaw: 0, air: 20, inventory: {a: 2}, blocks: [], drops: [], ...extra})
function scene() {
  let time = 1000, wake = 0
  const mob = {type: 'mob', kind: 'Hostile mobs', id: 8, position: new Vec3(0, 0, -6), name: 'shadow', height: 2, width: .6}
  const bot = Object.assign(new EventEmitter(), {
    entity: {position: new Vec3(0, 0, 0), yaw: 0, eyeHeight: 1.62},
    inventory: {items: () => []}, entities: [mob], health: 20, world: {raycast: () => null},
    registry: {entitiesByName: {shadow: {category: 'Hostile mobs'}, bird: {category: 'Passive mobs'}}}
  })
  const radar = trackCreatures(bot, () => { wake++ }, () => time)
  return {bot, mob, radar, elapsed(ms) { time += ms }, wakes() { return wake }}
}

test('a moving creature can enter sight between decisions, leave it and move without updating a hidden location', () => {
  const {bot, mob, radar, elapsed, wakes} = scene()
  bot.emit('physicsTick')
  assert.equal(wakes(), 1)
  mob.position.z = -5
  elapsed(180)
  bot.emit('physicsTick')
  const current = radar.read(sense(bot).creatures)
  assert.equal(current.source, 'sight')
  assert.ok('movement' in current)
  assert.equal(current.movement, 'closer')
  assert.match(contactNotice(current), /shadow.*blocks ahead.*closer/)
  bot.entity.yaw = Math.PI
  mob.position.x = 9
  elapsed(1300)
  bot.emit('physicsTick')
  const memory = radar.read(sense(bot).creatures)
  assert.equal(memory.source, 'memory')
  assert.equal(Math.abs(memory.offset), 180)
  assert.equal(memory.distance, current.distance)
  assert.ok(attention(memory))
  assert.doesNotMatch(JSON.stringify(memory), /"id"|"pos"/)
  assert.match(contactNotice(memory), /Last seen.*1s ago/)
  elapsed(4700)
  assert.equal(radar.read(), undefined)
  radar.close()
  assert.deepEqual(bot.eventNames(), [])
})

test('sound conveys only a short-lived rough direction, never an identity, position or attack target', () => {
  const {bot, radar, elapsed, wakes} = scene()
  const noise = (name, dist, volume = 1) => bot.emit('soundEffectHeard', name, new Vec3(1.2, 0, dist), volume, 1)
  noise('entity.bird.ambient', 4)
  noise('entity.shadow.step', 30)
  noise('entity.shadow.step', 5, 0)
  noise('block.shadow.step', 4)
  assert.equal(radar.read(), undefined)
  noise('minecraft:entity.shadow.step', 6)
  const heard = radar.read()
  assert.deepEqual(heard, {source: 'heard', offset: -180, age: 0})
  assert.match(contactNotice(heard), /heard movement.*behind/)
  assert.equal(wakes(), 1)
  const m = newMemory(2)
  m.model.trained = 200
  const decisions = Array.from({length: 60}, () => choose(m, view({contact: heard})))
  assert.ok(decisions.every(c => c.decision.encounter && ['walk', 'jump', 'turn'].includes(c.action.kind)))
  assert.ok(decisions.some(c => c.action.degrees === 180 && c.decision.inspect && /sound/.test(c.reason)))
  assert.ok(!m.model.seen.includes('shadow'))
  bot.entity.yaw = Math.PI
  assert.equal(attention(radar.read()), false)
  elapsed(2000)
  assert.equal(radar.read(), undefined)
  noise('minecraft:minecraft:entity_shadow_ambient', -6)
  assert.equal(radar.read().source, 'heard')
  radar.close()
})

test('wide peripheral and partial sightings stop at solid cover and never admit invisible or invalid entities', () => {
  const {bot, mob, radar} = scene()
  mob.position.set(12, 0, -6)
  const side = sense(bot).creatures[0]
  assert.ok(side.distance > 10 && side.offset < -60)
  mob.position.set(0, 0, -25)
  assert.equal(sense(bot).creatures, undefined)
  mob.position.set(0, 0, 3)
  assert.equal(sense(bot).creatures, undefined)
  mob.position.set(0, 0, -5)
  mob.metadata = [32]
  assert.equal(sense(bot).creatures, undefined)
  mob.metadata = []
  bot.world.raycast = (eyes, dir) => dir.y > 0 ? null : {intersect: eyes}
  assert.equal(sense(bot).creatures[0].pos[1], 1.8)
  bot.world.raycast = eyes => ({intersect: eyes})
  assert.equal(sense(bot).creatures, undefined)
  radar.close()
})

test('a distant observation has a neural bearing, a close one interrupts ordinary tasks without forcing a fight', () => {
  const {bot, radar} = scene()
  const creatures = sense(bot).creatures
  const contact = radar.read(creatures)
  const m = newMemory(12)
  const here = view({creatures, contact})
  const choices = Array.from({length: 90}, () => choose(m, here))
  assert.ok(choices.every(c => c.decision.encounter && !c.study && /shadow/.test(c.reason)))
  assert.deepEqual(new Set(choices.map(c => c.action.kind)), new Set(['turn', 'walk', 'jump']))
  const direction = offset => choose(newMemory(12), {...here, contact: {...contact, offset}}).inputs
  assert.notDeepEqual(direction(55), direction(-55))
  const far = {...contact, distance: 18}
  assert.equal(attention(far), false)
  assert.equal(attention(far, true), true)
  assert.equal(attention({...far, movement: 'closer', distance: 12}), true)
  radar.close()
})

test('six actions without another hit cannot end recovery while the last sighting is still fresh', () => {
  const m = newMemory(12)
  m.survival = newSafety()
  m.survival.alert = {cause: 'hurt', stable: 5, since: 1}
  const contact = {source: 'memory', age: 1, name: 'shadow', offset: 135, distance: 5.5}
  const here = view({health: 2, contact})
  const choice = choose(m, here)
  const entry = learn(m, here, choice, 'moved', here)
  assert.equal(entry.recovered, undefined)
  assert.equal(m.survival.alert.stable, 0)
  assert.equal(choice.decision.safety.cause, 'hurt')
  assert.match(choice.reason, /Where did the shadow go/)
  const clear = view({health: 2})
  for (let i = 0; i < 6; i++) learn(m, clear, choose(m, clear), 'moved', clear)
  assert.equal(m.survival.alert, undefined)
  assert.equal(m.recent.at(-1).recovered, 6)
})
