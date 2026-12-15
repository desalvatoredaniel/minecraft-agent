import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { nightClock, trackAdventure, awardSurvival } from './adventure.mjs'
import { newMemory, choose, learn } from './mind.mjs'
import { newSafety } from './survival.mjs'
import { encode, train } from './brain.mjs'

const sample = (time, age = time) => ({time, age, doDaylightCycle: true})
const night = (clock, start, end) => {
  for (let t = start; t <= end; t += 20) clock.time(sample(t))
}
test('only connected nightfall through dawn counts once, including off-boundary clock updates', () => {
  const clock = nightClock()
  night(clock, 12983, 23999)
  assert.equal(clock.read().nightStarted, 1)
  assert.equal(clock.read().survived, undefined)
  clock.time(sample(24003))
  assert.equal(clock.read(true).survived, 1)
  assert.equal(clock.read().survived, undefined)
  assert.equal(clock.read().nightStarted, undefined)
  night(clock, 37000, 48000)
  assert.equal(clock.read().survived, 2)
})

test('a mid-night join, death, a skipped interval and a changed clock never count as a full night', () => {
  for (const stop of ['joined', 'died', 'skipped', 'clock', 'frozen']) {
    let clock = nightClock()
    if (stop !== 'joined') night(clock, 12800, 20000)
    if (stop === 'died') clock = nightClock()
    if (stop === 'clock') clock.time(sample(20020, 20001))
    if (stop === 'frozen') clock.time({...sample(20020), doDaylightCycle: false})
    night(clock, stop === 'skipped' ? 21000 : 20040, 24000)
    assert.equal(clock.read().survived, undefined, stop)
  }
})

test('server statistics are cumulative, exclude friendly types, and ignore empty or older replies', () => {
  const writes = []
  const client = Object.assign(new EventEmitter(), {write: (...v) => writes.push(v)})
  const bot = Object.assign(new EventEmitter(), {_client: client, time: sample(10), registry: {entities: {
    1: {name: 'a', category: 'Passive mobs'}, 2: {name: 'b', category: 'Hostile mobs'}}}})
  const stats = trackAdventure(bot)
  assert.equal(stats.read().counters, undefined)
  const packet = (value, categoryId = 6) => client.emit('statistics', {entries: [1, 2].map(statisticId => ({categoryId, statisticId, value}))})
  packet(4)
  packet(8, 7)
  packet(2)
  client.emit('statistics', {entries: []})
  assert.deepEqual(stats.read().counters, {b: 4})
  bot.time = sample(300)
  bot.emit('time')
  assert.equal(writes.length, 1)
  bot.time = sample(330)
  bot.emit('time')
  assert.deepEqual(writes.at(-1), ['client_command', {actionId: 1}])
  stats.close()
  assert.equal(client.listenerCount('statistics'), 0)
  assert.equal(bot.listenerCount('time'), 0)
})

test('kill credit waits for a changed counter and belongs to the encounter, never the next action or a falling creature alone', () => {
  const m = newMemory(3)
  m.survival = newSafety()
  const base = {counters: {b: 3}}
  const entry = {step: 1, kind: 'attack', key: 'attack b', result: 'Creature fell after contact', effect: true}
  train(m.model, encode('attack', []), {step: 1, reward: .2, effect: true, gain: false})
  awardSurvival(m, base, entry, base)
  assert.equal(m.survival.kills, undefined)
  const later = {step: 2, kind: 'walk', kills: undefined}
  train(m.model, encode('walk', []), {step: 2, reward: 0, effect: true, gain: false})
  const newScore = {counters: {b: 4}}
  awardSurvival(m, base, later, newScore)
  awardSurvival(m, base, later, newScore)
  assert.deepEqual(later.kills, [{name: 'b', step: 1, bonus: 2}])
  assert.equal(m.survival.kills, 1)
  assert.deepEqual(m.model.replay.map(r => r.value), [2.2, 0])
})

test('an entire night rewards only safe examples from that night and a loaded checkpoint cannot pay twice', () => {
  const m = newMemory(5)
  m.survival = newSafety()
  for (const [n, value] of [1, 2, 2, 2].entries()) train(m.model, encode('walk', []),
    {step: n + 1, night: value, harm: n === 2, reward: 0, effect: true, gain: false})
  const dawn = {step: 5, kind: 'turn'}
  awardSurvival(m, {}, dawn, {survived: 2})
  const next = structuredClone(m)
  awardSurvival(next, {}, {step: 6}, {survived: 2})
  assert.deepEqual(next.model.replay.map(r => r.value), [0, 1.5, 0, 1.5])
  assert.equal(next.survival.nights, 1)
})

test('visible close encounters allow escape and bare-hand attacks while studying or recovering', () => {
  const m = newMemory(111)
  const v = {pos: [1, 3, 2], health: 12, damage: 1, yaw: 0, inventory: {x: 3}, drops: [], blocks: [],
    creatures: [{name: 'a', pos: [1, 4, 1], distance: 1.3, id: 15}]}
  const picks = Array.from({length: 90}, () => choose(m, v))
  const verbs = new Set(picks.map(c => c.action.kind))
  assert.deepEqual(verbs, new Set(['walk', 'jump', 'attack']))
  const attempt = picks.find(c => c.action.kind === 'attack')
  const row = learn(m, v, attempt, 'Creature fell after contact', {...v, damage: 0, creatures: [], counters: {}})
  assert.equal(row.effect, true)
  assert.equal(m.survival.kills, undefined)
})
