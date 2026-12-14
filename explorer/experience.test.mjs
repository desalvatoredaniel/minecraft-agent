import test from 'node:test'
import assert from 'node:assert/strict'
import { newMemory, choose, learn } from './mind.mjs'
import { encode } from './brain.mjs'
import { previousChange } from './experience.mjs'

const floor = {name: 'base', pos: [1, 1, 0], face: [0, 1, 0], distance: 2}
const block = {name: 'sample', pos: [1, 2, 0], face: [0, 1, 0], distance: 2}
const carried = {blocks: [floor], inventory: {sample: 1}, drops: [], pos: [0, 2, 0], health: 20, yaw: 0}
const placed = {...carried, blocks: [block], inventory: {}}
const place = {kind: 'place', target: floor, item: block.name}
const mine = {kind: 'mine', target: block}
function attempt(action, elapsedMs = 500) {
  const {kind} = action
  return {action, elapsedMs, key: kind === 'place' ? 'place sample against base' : kind + ' sample',
    decision: {}, inputs: encode(kind, []), reason: 'trial'}
}
const put = m => learn(m, carried, attempt(place), 'Placement observed', placed)
const take = m => learn(m, placed, attempt(mine), 'Target changed in view', carried)

test('a first experiment can pay off, a familiar reversible loop stops paying for the same change and gain', () => {
  const m = newMemory(4)
  choose(m, carried) // register the starting view before the first edit
  const initial = put(m)
  assert.ok(initial.reward > 0)
  assert.equal(previousChange(m, mine), 1)
  const copy = structuredClone(m)
  const repeat = take(m)
  assert.equal(repeat.feedback.returnOf, 1)
  assert.deepEqual(repeat.feedback.returning, ['sample'])
  assert.equal(repeat.effect, true)
  assert.equal(m.model.replay.at(-1).gain, 1)
  delete copy.experience
  const withoutHistory = take(copy)
  assert.equal(+(withoutHistory.reward - repeat.reward).toFixed(3), .45)
  assert.equal(put(m).feedback.returnOf, repeat.step)
  for (let i = 0; i < 32; i++) { take(m); put(m) }
  assert.ok(take(m).reward < 0)
  assert.ok(put(m).reward < 0)
  assert.equal(m.experience.edits.length, 1)
  assert.equal(m.experience.held.length, 1)
})

test('a remembered edit stays explorable, generalizes to arbitrary labels and never blocks a new discovery', () => {
  const m = newMemory(71)
  put(m)
  const picks = Array.from({length: 200}, () => choose(m, placed))
  const sample = picks.find(c => c.action.kind === 'mine')
  assert.ok(sample)
  assert.equal(sample.decision.priorEdit, 1)
  assert.match(sample.reason, /reverse my change from step 1/)
  const novel = {...carried, blocks: [...carried.blocks, {...block, name: 'unexpected', pos: [2, 2, 0]}]}
  const result = learn(m, placed, sample, 'Target changed in view', novel)
  assert.ok('first' in result && result.first.includes('unexpected'))
  assert.ok(result.reward > .4)
  assert.equal(previousChange(m, {...place, target: {...floor, pos: [2, 1, 0]}}), undefined)
  assert.equal(previousChange(m, {...place, item: 'other'}), undefined)
  assert.equal(previousChange(m, place), 2)
  const restored = JSON.parse(JSON.stringify(m))
  assert.equal(previousChange(restored, place), 2)
  restored.steps += 64
  assert.equal(previousChange(restored, place), undefined)
})

test('prediction and feedback agree at the last remembered step and on expiry', () => {
  for (const age of [64, 65]) {
    const m = newMemory(94)
    put(m)
    m.steps += age - 1
    const anticipated = previousChange(m, mine)
    assert.equal(anticipated, age === 64 ? 1 : undefined)
    const outcome = take(m)
    assert.equal(outcome.feedback?.returnOf, anticipated)
    assert.deepEqual(outcome.feedback?.returning ?? [], age === 64 ? ['sample'] : [])
  }
})

test('no edit is inferred from a refusal, an unseen destination or a mismatched label', () => {
  for (const [result, after] of [['Placement refused', carried], ['Placement observed', {...placed, blocks: []}],
    ['Placement observed', {...placed, blocks: [{...block, name: 'other'}]}]]) {
    const m = newMemory(5)
    learn(m, carried, attempt(place), result, after)
    assert.equal(previousChange(m, mine), undefined)
  }
  const m = newMemory(5)
  const observed = {...place, placed: {pos: block.pos, name: block.name}}
  learn(m, carried, attempt(observed), 'Placement observed', {...placed, blocks: []})
  assert.equal(previousChange(m, mine), 1)
  const failed = learn(m, placed, attempt(mine), 'Digging stopped', placed)
  assert.equal(failed.feedback, undefined)
  assert.equal(previousChange(m, mine), 1)
  learn(m, placed, attempt({kind: 'turn'}), 'Turned', {...placed, blocks: [{...block, name: 'different'}]})
  assert.equal(previousChange(m, mine), undefined)
})

test('returning inventory stays familiar even if collection is delayed or the item changed hands another way', () => {
  const m = newMemory(24)
  put(m)
  const loose = {...placed, blocks: [floor], drops: [block]}
  const released = learn(m, placed, attempt(mine), 'Target changed in view', loose)
  assert.equal(released.feedback.returnOf, 1)
  const next = learn(m, loose, attempt({kind: 'pickup', target: block}), 'collected', carried)
  assert.deepEqual(next.feedback.returning, ['sample'])
  assert.equal(next.feedback.returnOf, undefined)
})

test('elapsed effort is measured for all actions, bounded, and never dilutes harm or invents a cost for missing time', () => {
  for (const kind of ['mine', 'use', 'craft', 'walk']) {
    const sample = (ms, health = 20) => learn(newMemory(7), placed, attempt({kind, target: block}, ms),
      'no result', {...placed, health})
    const fast = sample(200), slow = sample(7000)
    assert.equal(+(fast.reward - slow.reward).toFixed(3), .18)
    assert.equal(slow.feedback.cost, .18)
    assert.equal(sample(99999).reward, slow.reward)
    assert.equal(sample(5000, 18).reward, sample(200, 18).reward)
    assert.equal(sample(5000, 18).feedback?.cost, undefined)
    assert.equal(sample(NaN).reward, fast.reward)
  }
})
