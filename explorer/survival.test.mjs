import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { assess, trackVitals, newSafety, recallSafety, warning, noteSafety } from './survival.mjs'
import { newMemory, learn, choose } from './mind.mjs'
import { beginStudy } from './science.mjs'
import { train, encode, breakSequence } from './brain.mjs'

const view = (more = {}) => ({pos: [1, 3, 2], yaw: 0, wet: false, air: 20, health: 20,
  blocks: [{pos: [2, 3, 2], name: 'x', distance: 1}], inventory: {x: 2}, drops: [], ...more})

test('recovery compares like encounters and can learn either response from observed results', () => {
  const contact = {source: 'sight', distance: 2, offset: 0}
  const sight = view({contact})
  const noise = view({contact: {source: 'heard', age: 1, offset: 90}})
  const memory = view({contact: {source: 'memory', age: 1, distance: 1, offset: 90}})
  const ordinary = view()
  for (const best of ['jump', 'walk']) {
    const other = best === 'jump' ? 'walk' : 'jump'
    const m = newMemory(44)
    const result = (v, kind, hurt) => noteSafety(m, v, {...v, damage: hurt ? 1 : 0, health: hurt ? 19 : 20},
      {kind, step: ++m.steps, decision: {safety: {cause: 'hurt'}}})
    const assessHere = (v, kind) => assess(m, v, {kind}, 'hurt')
    for (let i = 0; i < 100; i++) result(ordinary, other, false)
    assert.equal(assessHere(sight, other).tries, 0)
    for (let i = 0; i < 4; i++) {
      result(sight, best, false)
      result(sight, other, true)
      result(noise, other, false)
      result(noise, best, true)
    }
    assert.equal(assessHere(sight, other).tries, 4)
    assert.equal(assessHere(ordinary, other).tries, 100)
    assert.ok(assessHere(sight, best).risk < assessHere(sight, other).risk)
    assert.ok(assessHere(memory, other).risk < assessHere(memory, best).risk)
    assert.equal(assessHere(view({contact: {...contact, distance: 4}}), best).risk, assessHere(noise, best).risk)
  }
})

test('server hits wake the agent, cancel a long dig and survive immediate healing', async () => {
  let cancelled = 0
  const bot = Object.assign(new EventEmitter(), {health: 20, oxygenLevel: 20, targetDigBlock: {},
    stopDigging() { this.targetDigBlock = null; cancelled++ }})
  const meter = trackVitals(bot)
  const waiting = meter.rest(30000)
  for (const health of [18, 19, 17, 20]) { bot.health = health; bot.emit('health') }
  await waiting
  assert.equal(cancelled, 1)
  assert.deepEqual(meter.read(true), {damage: 4, hits: 2, air: 20, digStop: 'injury'})
  assert.deepEqual(meter.read(), {damage: 0, hits: 0, air: 20})
  bot.targetDigBlock = {}
  bot.oxygenLevel = 16
  bot.emit('breath')
  assert.equal(cancelled, 1)
  bot.oxygenLevel = 12
  bot.emit('breath')
  assert.equal(cancelled, 2)
  assert.equal(meter.read(true).digStop, 'low air')
  for (const cause of ['sight', 'sound']) {
    bot.targetDigBlock = {}
    meter.wake(cause)
    assert.equal(meter.read(true).digStop, cause)
    assert.equal(meter.read().digStop, undefined)
  }
  bot.oxygenLevel = -1
  assert.equal(meter.read().air, 0)
  meter.close()
  assert.equal(bot.listenerCount('health') + bot.listenerCount('breath'), 0)
})

test('damage that healed still overrides discovery, closes the study and interrupts craft focus', async () => {
  const m = newMemory(82), before = view()
  await beginStudy(m, before, new AbortController().signal, async list => ({
    index: list.findIndex(q => q.family === 'combine'), question: 'What happens?', expect: true, reflection: ''
  }))
  const choice = choose(m, before)
  assert.ok(choice.study)
  const hit = learn(m, before, choice, 'no output', view({damage: 4, hits: 2, pos: [8, 3, 2]}))
  assert.equal(hit.health, 0)
  assert.equal(hit.reward, -2.25)
  assert.equal(m.survival.hits, 2)
  assert.equal(m.lab.history[0].verdict, 'Inconclusive')
  assert.equal(m.lab.history[0].trials.length, 0)
  assert.equal(m.lab.active, undefined)
  for (let i = 1; i <= 3; i++) {
    const next = choose(m, before, 'craft')
    assert.ok(['walk', 'jump', 'turn'].includes(next.action.kind))
    assert.equal(next.decision.safety.cause, 'hurt')
    assert.match(next.reason, /got hurt/)
    const r = learn(m, before, next, 'moved', before)
    assert.equal(r.recovered, i < 3 ? undefined : 3)
  }
  assert.equal(warning(m, before), undefined)
  assert.ok(Array.from({length: 15}, () => choose(m, before, 'craft')).some(c => c.action.kind === 'craft'))
})

test('death reaches eight prior actions but never crosses an interrupted connection', () => {
  const m = newMemory(1), x = encode('turn', [])
  const sample = () => train(m.model, x, {reward: 0, effect: true, gain: false})
  for (let i = 0; i < 10; i++) sample()
  const dead = learn(m, view(), choose(m, view()), 'death', null, {damage: 2, hits: 1, air: 0})
  assert.equal(dead.reward, -5)
  assert.equal(m.model.replay[1].value, 0)
  assert.ok(m.model.replay[2].value < 0)
  assert.equal(m.survival.deaths, 1)
  assert.equal(m.survival.damage, 2)
  const next = choose(m, view())
  assert.equal(next.decision.safety.cause, 'death')
  assert.match(next.reason, /I died/)
  sample()
  assert.equal(m.model.replay[10].value, -5)
  breakSequence(m.model)
  sample()
  learn(m, view(), next, 'moved', view({health: 19}))
  assert.equal(m.model.replay[11].value, 0)
  assert.ok(m.model.replay[12].value < 0)
})

test('a loss during a wait does not punish the movement that followed it', () => {
  const m = newMemory(1)
  const before = view({damage: 3, hits: 1, health: 17})
  const row = learn(m, before, choose(m, before), 'moved', view({health: 18}))
  assert.equal(row.beforeDamage, 3)
  assert.equal(row.damage, 0)
  assert.equal(row.reward, 1)
  assert.equal(m.survival.hits, 1)
  assert.equal(m.survival.history[0].kind, 'waiting')
})

test('a push can motivate looking at an unseen direction for one action, without disclosing attackers through walls', () => {
  const bot = Object.assign(new EventEmitter(), {entity: {id: 7}, health: 20, _client: new EventEmitter()})
  const meter = trackVitals(bot)
  const velocity = entityId => bot._client.emit('entity_velocity', {entityId, velocity: {x: 0, z: -10}})
  velocity(4)
  assert.equal(meter.read().bearing, undefined)
  velocity(7)
  assert.equal(meter.read().bearing, undefined)
  bot.health = 18
  bot.emit('health')
  const hit = meter.read(true)
  assert.equal(hit.bearing, 180)
  assert.equal(meter.read().bearing, undefined)
  const m = newMemory(13)
  const first = choose(m, view())
  const choice = {...first, key: 'walk', action: {kind: 'walk'}}
  learn(m, view(), choice, 'moved', view({...hit, health: 18}))
  const inspect = Array.from({length: 10}, () => choose(m, view({health: 18}))).find(c => !c.decision.exploring)
  assert.equal(inspect.action.degrees, 180)
  assert.equal(inspect.decision.safety.inspect, true)
  assert.match(inspect.reason, /push/)
  learn(m, view({health: 18}), inspect, 'Turned', view({health: 18, yaw: 180}))
  assert.equal(m.survival.alert.bearing, undefined)
  meter.close()
  assert.equal(bot._client.listenerCount('entity_velocity'), 0)
})

test('being wet alone never forces a survival goal and there is no built-in air-restoring action', () => {
  const v = view({wet: true, air: 10})
  for (const winner of ['walk', 'jump', 'swim']) {
    const m = newMemory(313)
    assert.equal(warning(m, view({wet: true})), undefined)
    assert.equal(warning(m, view({wet: true, air: null})), undefined)
    assert.equal(warning(m, v), 'air')
    assert.equal(assess(m, v, {kind: winner}, 'air').help, 0)
    for (let i = 0; i < 75; i++) {
      const c = choose(m, v)
      const improved = c.action.kind === winner
      learn(m, v, c, 'moved', {...v, pos: [1, 3, 0], air: improved ? 15 : 6})
    }
    const picks = Array.from({length: 100}, () => choose(m, v)).filter(c => !c.decision.exploring)
    assert.ok(picks.length > 70)
    assert.ok(picks.every(c => c.action.kind === winner))
    assert.ok(picks[0].decision.safety.relief > 0)
  }
})

test('low health triggers caution but a stable low reading never traps the agent forever', () => {
  const m = newMemory(3), low = view({health: 4})
  for (let i = 0; i < 6; i++) {
    const next = choose(m, low)
    assert.equal(next.decision.safety.cause, 'health')
    learn(m, low, next, 'moved', low)
  }
  assert.equal(warning(m, low), undefined)
  assert.equal(warning(m, view({health: 3})), 'health')
})

test('historic hits are measured once from pose updates, including gaps and a reset', () => {
  const state = newSafety()
  const pose = health => ({type: 'pose', data: view({health, wet: true})})
  const sample = (type, step) => ({type, data: {step, kind: 'mine', pos: [1, 2, 3]}})
  recallSafety(state, [pose(20), sample('begin', 3), pose(17), sample('end', 3), sample('begin', 4),
    pose(15), pose(18), sample('end', 4), pose(16), {type: 'reset'}, pose(2),
    sample('begin', 5), pose(0), {type: 'end', data: {...sample('end', 5).data, interrupted: true, result: 'death'}}], 4, 5)
  assert.deepEqual([state.deaths, state.hits, state.damage], [1, 3, 6])
  assert.equal(state.outcomes['1/normal/mine'].count, 2)
  assert.equal(state.alert, undefined)
})
