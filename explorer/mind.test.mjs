import test from 'node:test'
import assert from 'node:assert/strict'
import { choose, layouts, learn, newMemory } from './mind.mjs'

const view = (more = {}) => ({
  pos: [0, 3, 0], yaw: 0, wet: false, health: 20,
  blocks: [], drops: [], inventory: {}, ...more
})
const target = {name: 'a', pos: [1, 3, 0], face: [0, 1, 0], distance: 2}
const move = (n = 2) => view({pos: [0, 3, -n]})

test('empty learner uses symbols as equality keys and never offers unseen ingredients', () => {
  const memory = newMemory()
  assert.deepEqual(Object.keys(memory.trials), [])
  assert.deepEqual(Object.keys(memory.sightings), [])
  assert.deepEqual([...layouts({})], [])
  assert.equal(choose(memory, view(), 'craft').action.kind, 'walk')
  for (const name of ['mystery', 'stone', 'oak_log']) {
    const known = view({inventory: {[name]: 1}})
    assert.deepEqual(choose(memory, known, 'craft').action, {kind: 'craft', grid: [name, null, null, null]})
    const close = view({blocks: [{...target, name}]})
    assert.equal(choose(memory, close, 'interact').action.kind, 'mine')
    const far = view({blocks: [{...target, name, distance: 5}]})
    assert.notEqual(choose(memory, far, 'interact').action.kind, 'mine')
  }
})

test('blind layouts include mixed, vertical, horizontal and square trials within stock', () => {
  const grids = [...layouts({a: 1, b: 4})].map(grid => grid.map(x => x ?? '-').join(''))
  assert.equal(grids.length, new Set(grids).size)
  for (const pattern of ['a---', 'ab--', 'b-b-', 'b--a', 'bbbb', 'bbba']) assert.ok(grids.includes(pattern))
  assert.ok(grids.every(g => g.split('a').length <= 2))
})

test('same observation leads to a different choice after evidence, independent of recent actions', () => {
  const memory = newMemory()
  const initial = choose(memory, view())
  assert.equal(initial.action.kind, 'walk')
  for (let n = 0; n < 5; n++) learn(memory, view(), initial, 'Held movement controls', view())
  memory.recent = []
  memory.places = {}
  assert.equal(choose(memory, view()).action.kind, 'jump')
  assert.equal(choose(memory, view({wet: true})).action.kind, 'swim')
  assert.equal(memory.trials[initial.key].effects, 0)
  assert.equal(memory.trials[initial.key].attempts, 5)
})

test('failed travel explores other headings and recognizes negative turns across north', () => {
  const memory = newMemory()
  const v = view({yaw: 90})
  learn(memory, v, choose(memory, v), 'held', v)
  learn(memory, view(), choose(newMemory(), view()), 'held', view())
  assert.equal(choose(memory, view()).action.degrees, -90)
  memory.places['0,0,0'].directions = {6: 2}
  assert.equal(choose(memory, view()).action.degrees, 90)
})

test('health loss reduces preference even if movement succeeded', () => {
  const memory = newMemory()
  const choice = choose(memory, view())
  learn(memory, view(), choice, 'moved', {...move(), health: 16})
  memory.recent = []
  memory.places = {}
  const alternative = choose(memory, view())
  assert.equal(alternative.action.kind, 'jump')
  learn(memory, view(), alternative, 'moved', move())
  memory.recent = []
  memory.places = {}
  assert.equal(memory.trials[choice.key].effects, 1)
  assert.equal(memory.trials[choice.key].harm, 1)
  assert.equal(choose(memory, view()).action.kind, 'jump')
  memory.trials[choice.key].harm = 0
  assert.equal(choose(memory, view()).action.kind, 'walk')
})

test('a pickup requires the matching item and an output requires evidence from crafting', () => {
  const memory = newMemory()
  const before = view({drops: [target]})
  const pickup = choose(memory, before)
  assert.equal(pickup.action.kind, 'pickup')
  const other = view({inventory: {b: 1}})
  assert.equal(learn(memory, before, pickup, 'held', other).effect, false)
  assert.equal(learn(memory, before, pickup, 'held', view({inventory: {a: 1}})).effect, true)
  const grid = choose(newMemory(), other, 'craft')
  assert.equal(learn(memory, other, grid, 'no output', view({inventory: {b: 1, c: 1}})).effect, false)
  assert.equal(learn(memory, other, grid, 'crafted 2 a', other).effect, false)
  const result = learn(memory, other, grid, 'crafted 2 a', view({inventory: {a: 2}}))
  assert.deepEqual(result.changes, ['-1 b', '+2 a'])
  assert.equal(result.effect, true)
  assert.equal(memory.trials[grid.key].yields, 1)
})

test('repeated travel yields experiments even after many successful strides', () => {
  const memory = newMemory()
  const kinds = new Set()
  for (let n = 0; n < 50; n++) {
    const before = view({pos: [n, 3, 0], blocks: [target], inventory: {a: 3}})
    const choice = choose(memory, before)
    kinds.add(choice.action.kind)
    learn(memory, before, choice, 'no output', {...before, pos: [n + 2, 3, 0]})
  }
  for (const kind of ['walk', 'jump', 'mine', 'place', 'craft']) assert.ok(kinds.has(kind), kind)
})

test('reproduces an observed output when missing but tries a new arrangement when stocked', () => {
  const memory = newMemory()
  const start = view({inventory: {x: 4}})
  const known = choose(memory, start, 'craft')
  const withOutput = view({inventory: {x: 3, y: 1}})
  learn(memory, start, known, 'crafted 1 y', withOutput)
  memory.recent = []
  const repeat = choose(memory, start, 'craft')
  assert.deepEqual(repeat.action.grid, known.action.grid)
  assert.match(repeat.reason, /step 1.*\+1 y/)
  const next = choose(memory, withOutput, 'craft')
  assert.equal(next.action.kind, 'craft')
  assert.notDeepEqual(next.action.grid, known.action.grid)
})

test('a different inventory gain cannot confirm a claimed output', () => {
  const memory = newMemory()
  const start = view({inventory: {x: 1}})
  const craft = choose(memory, start, 'craft')
  const entry = learn(memory, start, craft, 'crafted 1 y', view({inventory: {z: 2}}))
  assert.equal(entry.effect, false)
})

test('only newly visible drops near the changed target are recorded as nearby', () => {
  const memory = newMemory()
  const start = view({blocks: [target]})
  const attempt = choose(memory, start, 'interact')
  const finish = view({drops: [{...target, name: 'b'}, {...target, name: 'c', pos: [6, 3, 0]}]})
  const entry = learn(memory, start, attempt, 'Target changed in view', finish)
  assert.deepEqual(entry.nearby, ['b'])
  assert.deepEqual(entry.changes, [])
  assert.deepEqual(memory.trials[attempt.key].goods, ['b'])
})

test('favors a turn toward an unvisited area using memory alone', () => {
  const memory = newMemory()
  const start = view({pos: [1, 3, 1]})
  for (const key of ['0,0,-1', '-1,0,0']) memory.places[key] = {directions: {}, last: 1}
  assert.equal(choose(memory, start).action.degrees, -90)
  assert.match(choose(memory, start).reason, /no record of visiting/)
  memory.places = {}
  assert.equal(choose(memory, start).action.kind, 'walk')
})
