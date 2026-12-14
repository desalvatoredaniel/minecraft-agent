import test from 'node:test'
import assert from 'node:assert/strict'
import { describeScene, patternAt, recordScene, spatialNote } from './spatial-memory.mjs'

const view = (...blocks) => ({blocks})
const base = {pos: [0, 2, 1], name: 'a', face: [0, 1, 0]}
const next = {pos: [0, 3, 1], name: 'b'}

test('anonymous fragments retain relative height and layout across rotations and translations', () => {
  const points = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [2, 1, 0]]
  const a = view(...points.map(pos => ({pos, name: 'alpha'})))
  const b = view(...points.map(([x, y, z]) => ({pos: [-z + 5, y - 8, x + 6], name: 'beta'})).reverse())
  const keys = describeScene(a)
  assert.deepEqual(keys, describeScene(b))
  assert.ok(keys.length <= 6 && keys.some(k => k.length === 10))
  assert.ok(keys.every(k => /^g[0-4]{3,9}$/.test(k)))
  assert.deepEqual(describeScene(view(base, base, {pos: [NaN, 0, 1]})), [])
  assert.notDeepEqual(describeScene(view(base, next)), describeScene(view(base, {pos: [1, 2, 1]})))
  assert.notDeepEqual(describeScene(view(base, next, {pos: [0, 4, 1]})),
    describeScene(view(base, next, {pos: [1, 3, 1]})))
})

test('each member can anchor a visible rotated occurrence, even with closer distractors', () => {
  const points = [[0, 0, 0], [2, 0, 0], [0, 2, 0], [0, 0, -2]]
  for (const n of [2, 3, 4]) {
    const original = points.slice(0, n)
    const key = describeScene(view(...original.map(pos => ({pos})))).find(k => k.length === 1 + (n - 1) * 3)
    const rotated = original.map(([x, y, z]) => [9 + z, y - 5, 3 - x])
    const blocks = rotated.map(pos => ({pos}))
    const current = view(...blocks, {pos: [10, -5, 3]}, {pos: [90, 90, 90]})
    for (const pos of rotated) {
      assert.deepEqual(patternAt(current, key, pos).sort(), rotated.slice().sort())
      assert.equal(patternAt(view(...blocks.slice(1)), key, pos), undefined)
    }
    assert.equal(patternAt(current, key, [90, 90, 90]), undefined)
  }
})

test('hidden, duplicated and invalid pattern members do not supply evidence', () => {
  const scene = view(base, next, next)
  const key = describeScene(scene)[0]
  assert.equal(patternAt(scene, key, [0, 4, 1]), undefined)
  for (const bad of ['g222', 'g232232', 'g444', 'g232more', undefined]) {
    assert.equal(patternAt(scene, bad, base.pos), undefined)
  }
})

test('missing rays do not erase sightings. Reloads and duplicate steps preserve change history', () => {
  const m = {spatial: undefined}
  recordScene(m, view(base), {}, {step: 1}, view())
  m.spatial = JSON.parse(JSON.stringify(m.spatial))
  recordScene(m, view(), {}, {step: 2}, null)
  assert.deepEqual(m.spatial.cells['0,2,1'], {name: 'a', first: 1, last: 1})
  recordScene(m, view(), {}, {step: 3}, view({...base, name: 'b'}))
  recordScene(m, view(base), {}, {step: 3}, view())
  assert.deepEqual(m.spatial.revisions, [{step: 3, pos: base.pos, from: 'a', to: 'b', source: 'sight'}])
  assert.match(spatialNote(m), /Journal 00001#Step 3/)
})

test('confirmed hand changes remember only the observed replacement at the correct face', () => {
  const m = {spatial: undefined}
  const action = {kind: 'place', item: 'c', target: base, placed: next}
  recordScene(m, view(base), {action}, {step: 1, result: 'Surface changed to b', effect: false}, view())
  assert.equal(m.spatial.cells['0,3,1'].name, 'b')
  assert.equal(m.spatial.revisions[0].source, 'place')
  const dig = {action: {kind: 'mine', target: next}}
  const row = {result: 'Target changed in view', effect: true}
  recordScene(m, view(next), dig, {...row, step: 2, unmeasured: true}, view())
  assert.equal(m.spatial.cells['0,3,1'].name, 'b')
  recordScene(m, view(next), dig, {...row, step: 3}, view())
  assert.equal(m.spatial.cells['0,3,1'].name, null)
  assert.equal(m.spatial.revisions.length, 2)
  assert.match(spatialNote(m), /unknown · confirmed mine/)
  recordScene(m, view(base), {action: {...action, placed: base}}, {step: 4, result: 'Placement observed'}, view())
  assert.equal(m.spatial.revisions.length, 2)
})

test('both position and revision histories are bounded and notes exclude untrusted text', () => {
  const m = {spatial: undefined}
  for (let step = 1; step <= 600; step++) {
    const pos = [step, 0, 0]
    recordScene(m, view({pos, name: 'a'}), {}, {step}, view({pos, name: 'b'}))
  }
  assert.equal(Object.keys(m.spatial.cells).length, 384)
  assert.equal(m.spatial.revisions.length, 64)
  m.spatial.revisions.at(-1).to = '[[malformed]]'
  assert.doesNotMatch(spatialNote(m), /malformed/)
})
