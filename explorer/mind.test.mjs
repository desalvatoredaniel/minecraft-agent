import test from 'node:test'
import assert from 'node:assert/strict'
import { encode, freshModel, predict, train, unpack } from './brain.mjs'
import { choose, layouts, learn, newMemory } from './mind.mjs'

const view = (more = {}) => ({
  pos: [0, 3, 0], yaw: 0, wet: false, health: 20,
  blocks: [], drops: [], inventory: {}, ...more
})
const target = {name: 'a', pos: [1, 3, 0], face: [0, 1, 0], distance: 2}
const move = (n = 2) => view({pos: [0, 3, -n]})

// Exercise the real candidate generator without prescribing a trained choice.
function obtain(memory, before, kind) {
  for (let i = 0; i < 500; i++) {
    const choice = choose(memory, before)
    if (choice.action.kind === kind) return choice
  }
  throw Error('Expected an exploration sample for ' + kind)
}

test('a blank network gives every control the same prediction and knows no labels', () => {
  const memory = newMemory(22)
  assert.deepEqual(Object.keys(memory.trials), [])
  assert.deepEqual(Object.keys(memory.sightings), [])
  assert.deepEqual(memory.model.seen, [])
  const weights = unpack(memory.model)
  for (const kind of ['walk', 'jump', 'swim', 'turn', 'mine', 'place', 'pickup', 'craft']) {
    assert.deepEqual(predict(weights, encode(kind, ['abc', 'def'])), {value: 0, effect: .5, gain: .5})
  }
  assert.equal(choose(memory, view()).decision.prediction, null)
  assert.deepEqual([...layouts({})], [])
  const kinds = new Set()
  for (let i = 0; i < 100; i++) kinds.add(choose(memory, view({blocks: [{...target, distance: 5}]})).action.kind)
  assert.deepEqual(kinds, new Set(['walk', 'turn', 'jump']))
})

test('renaming every item leaves the features, training and choices identical', () => {
  function run(name) {
    const memory = newMemory(13)
    const sample = view({inventory: {[name]: 3}, blocks: [{...target, name}], drops: [{...target, name}]})
    const kinds = new Set()
    for (let i = 0; i < 120; i++) {
      const choice = choose(memory, sample)
      kinds.add(choice.action.kind)
      if (choice.action.grid) assert.ok(choice.action.grid.every(x => !x || x === name))
      learn(memory, sample, choice, 'no output', sample)
    }
    for (const k of ['walk', 'jump', 'turn', 'mine', 'place', 'pickup', 'craft']) assert.ok(kinds.has(k), k)
    return memory.model.weights
  }
  assert.ok(run('mystery') === run('oak_log'))
})

test('blind layouts include mixed, vertical, horizontal and square trials within stock', () => {
  const grids = [...layouts({a: 1, b: 4})].map(grid => grid.map(x => x ?? '-').join(''))
  assert.equal(grids.length, new Set(grids).size)
  for (const pattern of ['a---', 'ab--', 'b-b-', 'b--a', 'bbbb', 'bbba']) assert.ok(grids.includes(pattern))
  assert.ok(grids.every(g => g.split('a').length <= 2))
})

test('SGD learns opposite outcomes, applies delayed credit and bounds its replay memory', () => {
  const model = freshModel(1, 123)
  const move = encode('walk', ['test'])
  const hold = encode('jump', ['test'])
  train(model, move, {reward: 0, effect: true, gain: false})
  train(model, hold, {reward: 1, effect: false, gain: true})
  assert.equal(model.replay[0].value, .55)
  train(model, move, {reward: -1, effect: true, gain: false, terminal: true})
  assert.equal(model.replay[0].value, .55 - .55 ** 2)
  train(model, hold, {reward: 1, effect: false, gain: true})
  assert.equal(model.replay[2].value, -1, 'a death interrupts the return')
  for (let i = 0; i < 180; i++) {
    const good = i % 2
    train(model, good ? move : hold, {reward: good ? 1 : -1, effect: good, gain: !good})
  }
  const weights = unpack(model)
  assert.equal(model.replay.length, 128)
  assert.equal(model.trained, 184)
  assert.ok(predict(weights, move).effect > .9)
  assert.ok(predict(weights, hold).effect < .1)
  assert.ok(predict(weights, hold).gain > .9)
  assert.ok(predict(weights, move).value > predict(weights, hold).value)
})

test('when the environment reverses, the same model learns a different control from outcomes alone', () => {
  const memory = newMemory(42)
  let at = 0
  for (const successful of ['jump', 'walk', 'jump']) {
    let decisions = 0, correct = 0
    for (let i = 0; i < 180; i++) {
      const before = move(at)
      const choice = choose(memory, before)
      if (choice.action.kind === successful) at += 2
      if (i >= 80 && !choice.decision.exploring) {
        decisions++
        correct += Number(choice.action.kind === successful)
        assert.ok(choice.decision.alternatives.every(other => other.value <= choice.decision.prediction.value))
      }
      learn(memory, before, choice, 'Held movement controls', move(at))
    }
    assert.ok(decisions > 50)
    assert.ok(correct / decisions > .9, successful + ' should be learned')
  }
})

test('gaze choices share the turn pool, skip the current stop and leave urgent bearings alone', () => {
  const memory = newMemory(117)
  const choices = state => {
    const turns = new Map()
    for (let i = 0; i < 250; i++) {
      const choice = choose(memory, view(state))
      if (choice.action.kind === 'turn') turns.set(choice.key, choice)
    }
    return turns
  }
  for (const pitch of [0, 90, -90, 25]) {
    const turns = choices({pitch})
    const marked = []
    for (const [key, angle] of [['turn up', 90], ['turn down', -90], ['turn level', 0]]) {
      if (pitch === angle) assert.ok(!turns.has(key))
      else {
        const choice = turns.get(key)
        assert.deepEqual(choice.action, {kind: 'turn', pitch: angle})
        assert.equal(choice.decision.score, 0)
        marked.push(choice.inputs.join())
      }
    }
    assert.equal(new Set(marked).size, marked.length)
    assert.ok(turns.has('turn 90°'))
  }
  for (const alert of [{damage: 1, bearing: 90}, {air: 5, bearing: 90}, {contact: {source: 'heard', offset: -90, age: 0}}]) {
    const turns = choices({...alert, pitch: 90})
    assert.ok(turns.size)
    for (const {action} of turns.values()) assert.ok(Number.isFinite(action.degrees))
  }
})

test('the same model reverses its gaze preference when discoveries move, with no direction bonus', () => {
  const memory = newMemory(194)
  // Independent trials begin level. A different anonymous surface is
  // visible in just one direction. Only the environment changes between runs.
  for (const pitch of [90, -90, 90]) {
    let picked = 0, found = 0
    for (let i = 0; i < 260; i++) {
      const before = view({pitch: 0})
      const choice = choose(memory, before)
      const match = choice.action.pitch === pitch
      if (i > 150 && !choice.decision.exploring) {
        picked++
        if (match) found++
      }
      const blocks = match ? [{name: 'anon' + memory.steps, pos: [0, pitch > 0 ? 6 : 2, 0], distance: 2}] : []
      const after = view({pitch: choice.action.pitch ?? 0, blocks})
      const row = learn(memory, before, choice, 'test', after)
      if (choice.action.kind === 'turn') assert.equal(row.effect, match)
    }
    assert.ok(picked > 20 && found / picked > .9)
  }
  assert.ok(memory.trials['turn up'].effects && memory.trials['turn down'].effects)
  assert.equal(memory.model.trained, 780)
})

test('a spin loop near one spot loses novelty and encourages broad experiments', () => {
  const memory = newMemory(17)
  const v = view({wet: true, blocks: [target], inventory: {a: 9}})
  const turn = obtain(memory, v, 'turn')
  const next = {...v, blocks: [{...target, name: 'b'}]}
  const first = learn(memory, v, turn, 'Turned', next)
  for (let i = 0; i < 6; i++) learn(memory, v, turn, 'Turned', next)
  const repeat = memory.recent.at(-1)
  assert.ok(first.reward > 0)
  assert.ok(repeat.reward < 0)
  assert.ok(choose(memory, v).decision.near)
  const kinds = new Set()
  for (let i = 0; i < 100; i++) kinds.add(choose(memory, v).action.kind)
  for (const k of ['swim', 'turn', 'walk', 'jump', 'place', 'mine', 'craft']) assert.ok(kinds.has(k))
})

test('moving into a new region earns credit, health loss overrides progress and a disconnect never trains', () => {
  const memory = newMemory(14)
  const choice = obtain(memory, view(), 'walk')
  const success = learn(memory, view(), choice, 'moved', move())
  assert.equal(success.newRegion, true)
  assert.ok(success.reward > .5)
  assert.ok(success.reward < .9, 'distance alone should not dominate discovery')
  assert.equal(learn(memory, view(), choice, 'moved', {...move(5), health: 16}).reward, -2.25)
  assert.equal(memory.trials[choice.key].harm, 1)
  const before = memory.model.weights
  learn(memory, view(), choice, 'interrupted', null)
  assert.equal(memory.model.trained, 2)
  assert.equal(memory.model.weights, before)
  assert.equal(memory.model.replay.at(-1).terminal, true)
  assert.notEqual(choose(memory, view()).key, choice.key)
})

test('a successful craft contributes measured evidence to the next matching experiment', () => {
  const memory = newMemory(66)
  const start = view({inventory: {x: 1}})
  const attempt = obtain(memory, start, 'craft')
  assert.deepEqual(attempt.action.grid, ['x', null, null, null])
  learn(memory, start, attempt, 'crafted 1 y', view({inventory: {y: 1}}))
  const next = obtain(memory, start, 'craft')
  assert.match(next.reason, /step 1.*\+1 y/)
  assert.equal(next.decision.effects, 1)
  assert.ok(next.decision.prediction.gain > .5)
})

test('a pickup requires the matching item and an output requires evidence from crafting', () => {
  const memory = newMemory(41)
  const before = view({drops: [target]})
  const pickup = obtain(memory, before, 'pickup')
  assert.equal(pickup.action.kind, 'pickup')
  const other = view({inventory: {b: 1}})
  assert.equal(learn(memory, before, pickup, 'held', other).effect, false)
  assert.equal(learn(memory, before, pickup, 'held', view({inventory: {a: 1}})).effect, true)
  const grid = obtain(memory, other, 'craft')
  assert.equal(learn(memory, other, grid, 'no output', view({inventory: {b: 1, c: 1}})).effect, false)
  assert.equal(learn(memory, other, grid, 'crafted 2 a', other).effect, false)
  const result = learn(memory, other, grid, 'crafted 2 a', view({inventory: {a: 2}}))
  assert.deepEqual(result.changes, ['-1 b', '+2 a'])
  assert.equal(result.effect, true)
  assert.equal(memory.trials[grid.key].yields, 1)
})

test('a different inventory gain cannot confirm a claimed output', () => {
  const memory = newMemory(44)
  const start = view({inventory: {x: 1}})
  const craft = obtain(memory, start, 'craft')
  const entry = learn(memory, start, craft, 'crafted 1 y', view({inventory: {z: 2}}))
  assert.equal(entry.effect, false)
})

test('only newly visible drops near the changed target are recorded as nearby', () => {
  const memory = newMemory(44)
  const start = view({blocks: [target]})
  const attempt = obtain(memory, start, 'mine')
  const finish = view({drops: [{...target, name: 'b'}, {...target, name: 'c', pos: [6, 3, 0]}]})
  const entry = learn(memory, start, attempt, 'Target changed in view', finish)
  assert.deepEqual(entry.nearby, ['b'])
  assert.deepEqual(entry.changes, [])
  assert.deepEqual(memory.trials[attempt.key].goods, ['b'])
})
