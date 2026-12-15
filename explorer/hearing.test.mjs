import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { hearing, familiar } from './hearing.mjs'
import { attention, trackCreatures } from './perception.mjs'
import { trackVitals } from './survival.mjs'
import { newMemory, choose, learn } from './mind.mjs'
import { contactNotice } from '../watch/hud.js'

function observations() {
  let now = 0
  const model = hearing()
  const pos = new Vec3(0, 0, 0)
  const hear = (angle = 180) => ({source: 'heard', ...model.hear(now, pos, angle)})
  function seconds(n) {
    for (let i = 0; i < n; i++) model.scan(now += 1000, pos)
  }
  function practice(n = 4) {
    for (let i = 0; i < n; i++) {
      hear()
      seconds(10)
    }
  }
  return {model, pos, hear, seconds, practice, at: () => now}
}

test('a burst counts once and a new direction has no borrowed history', () => {
  const {hear, seconds, practice} = observations()
  for (let i = 0; i < 200; i++) assert.deepEqual(hear(), {source: 'heard'})
  seconds(9)
  assert.equal(hear().checks, undefined)
  seconds(1)
  assert.equal(hear().checks, 1)
  practice(2)
  assert.equal(familiar(hear()), false)
  seconds(10)
  assert.ok(familiar(hear(-180)))
  assert.equal(hear(135).checks, undefined)
  practice(16)
  assert.deepEqual(hear(), {source: 'heard', checks: 8, warnings: 0})
  assert.equal(familiar({source: 'heard', checks: 200, warnings: -1}), false)
  assert.equal(familiar({source: 'sight', checks: 8, warnings: 0}), false)
})

test('a warning raises the learned risk, a breathing interruption contributes no outcome', () => {
  const {model, practice, seconds, at, hear} = observations()
  practice(8)
  assert.ok(familiar(hear()))
  model.warning(at())
  assert.equal(familiar(hear()), false)
  seconds(6)
  assert.deepEqual(hear(), {source: 'heard', checks: 8, warnings: 1})
  assert.equal(familiar(hear()), false)
  practice(7)
  assert.equal(familiar(hear()), false)
  seconds(10)
  assert.ok(familiar(hear()))
  model.warning(at(), true)
  assert.equal(familiar(hear()), false)
  seconds(10)
  assert.deepEqual(hear(), {source: 'heard', checks: 8, warnings: 0})
})

test('quiet evidence cannot cross a missing scan interval, a move, or a long silence', () => {
  for (const reset of ['gap', 'move', 'expiry', 'clock', 'invalid']) {
    const {model, practice, seconds, pos, at, hear} = observations()
    practice()
    assert.ok(familiar(hear()))
    if (reset === 'gap') model.scan(at() + 12000, pos)
    if (reset === 'clock') model.scan(at() - 1, pos)
    if (reset === 'move') { pos.y += 4; seconds(1) }
    if (reset === 'expiry') seconds(60)
    if (reset === 'invalid') model.scan(at(), null)
    assert.deepEqual(hear(), {source: 'heard'}, reset)
  }
})

function session() {
  let t = 0, stopped = 0, radar
  const bot = Object.assign(new EventEmitter(), {
    health: 20, oxygenLevel: 20, entities: [], entity: {yaw: 0, position: new Vec3(0, 0, 0), eyeHeight: 1.62},
    world: {raycast: () => null}, registry: {entitiesByName: {shadow: {category: 'Hostile mobs'}}},
    targetDigBlock: null, stopDigging() { stopped++; this.targetDigBlock = null }
  })
  const vitals = trackVitals(bot, cause => radar.warning(cause))
  radar = trackCreatures(bot, vitals.wake, () => t)
  const noise = (x = 0, z = 5) => bot.emit('soundEffectHeard', 'entity.shadow.step', new Vec3(x, 0, z), 1)
  function ticks(n) {
    for (let i = 0; i < n; i++) { t += 100; bot.emit('physicsTick') }
  }
  function repeat() {
    for (let i = 0; i < 4; i++) { noise(); ticks(100) }
  }
  function sight() {
    bot.entities.push({id: 4, type: 'mob', kind: 'Hostile mobs', position: new Vec3(0, 0, -2), height: 1, name: 'shadow'})
    ticks(1)
  }
  function close() {
    radar.close()
    vitals.close()
    assert.deepEqual(bot.eventNames(), [])
  }
  return {bot, vitals, radar, noise, ticks, repeat, sight, close, stopped: () => stopped}
}

test('a learned cue stays audible, leaves the full action set available and is recorded as evidence', () => {
  const {bot, vitals, radar, noise, repeat, close, stopped} = session()
  bot.targetDigBlock = {}
  noise()
  assert.equal(vitals.read(true).digStop, 'sound')
  repeat()
  bot.targetDigBlock = {}
  noise()
  const contact = radar.read()
  assert.deepEqual(contact, {source: 'heard', offset: -180, age: 0, checks: 4, warnings: 0})
  assert.equal(stopped(), 1)
  assert.equal(attention(contact), false)
  assert.equal(attention(contact, true), true)
  assert.equal(vitals.read().digStop, undefined)
  assert.match(contactNotice(contact), /behind.*0 warnings in 4 checks/)
  const m = newMemory(11)
  const view = {yaw: 0, contact, health: 20, air: 20, pos: [0, 0, 0], drops: [], inventory: {a: 2},
    blocks: [{name: 'x', pos: [1, 0, 0], distance: 1, face: [-1, 0, 0]}]}
  const choices = Array.from({length: 120}, () => choose(m, view))
  assert.ok(choices.every(c => !c.decision.encounter && !c.decision.inspect))
  const kinds = new Set(choices.map(c => c.action.kind))
  for (const kind of ['mine', 'use', 'place', 'turn', 'walk', 'jump', 'craft']) assert.ok(kinds.has(kind))
  const choice = choices.find(c => c.action.kind === 'mine')
  assert.match(choice.reason, /last 4 checks/)
  assert.doesNotMatch(JSON.stringify(contact), /shadow|position|distance|name|direction|id/)
  const entry = learn(m, view, choice, 'Target changed in view', {...view, deferredSounds: radar.takeDeferred()})
  assert.ok('deferredSounds' in entry)
  assert.equal(entry.deferredSounds, 1)
  assert.equal(radar.takeDeferred(), 0)
  noise(5, 0)
  noise()
  assert.equal(vitals.read(true).digStop, 'sound')
  assert.ok(attention(radar.read()), 'a familiar repeat cannot mask a different sound')
  close()
})

test('a new signal from the same direction has no borrowed checks or identity', () => {
  const {bot, vitals, radar, noise, repeat, close} = session()
  repeat()
  bot.emit('soundEffectHeard', 'minecraft:minecraft:entity_shadow_step', new Vec3(0, 0, 5), 1)
  assert.ok(familiar(radar.read()), 'normalized forms of the same sound agree')
  bot.targetDigBlock = {}
  bot.emit('soundEffectHeard', 'entity.shadow.ambient', new Vec3(0, 0, 5), 1)
  assert.equal(vitals.read(true).digStop, 'sound')
  noise()
  assert.deepEqual(radar.read(), {source: 'heard', offset: -180, age: 0})
  assert.ok(attention(radar.read()))
  close()
})

test('injury, low air and direct sight still interrupt immediately after a familiar sound', () => {
  for (const cause of ['injury', 'low air', 'sight']) {
    const {bot, radar, vitals, noise, repeat, sight, stopped, close} = session()
    repeat()
    bot.targetDigBlock = {}
    noise()
    assert.equal(stopped(), 0)
    if (cause === 'injury') { bot.health = 18; bot.emit('health') }
    if (cause === 'low air') { bot.oxygenLevel = 12; bot.emit('breath') }
    if (cause === 'sight') sight()
    assert.equal(stopped(), 1)
    assert.equal(vitals.read().digStop, cause)
    assert.equal(familiar(radar.read()), false)
    close()
  }
})

test('a sound cannot rate-limit an immediate sighting and familiarity never crosses a reconnect', () => {
  const one = session()
  one.repeat()
  one.noise()
  assert.ok(familiar(one.radar.read()))
  one.close()
  const two = session()
  two.noise()
  assert.ok(attention(two.radar.read()))
  two.bot.targetDigBlock = {}
  two.sight()
  assert.equal(two.vitals.read().digStop, 'sight')
  two.close()
})
