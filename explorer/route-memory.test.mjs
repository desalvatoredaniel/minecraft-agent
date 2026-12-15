import test from 'node:test'
import assert from 'node:assert/strict'
import { breakRoute, recordRoute, routeForecast } from './route-memory.mjs'

const view = (x = 0, y = 3, z = 0, yaw = 0) =>
  ({pos: [x, y, z], yaw, grounded: true, wet: false, health: 20, blocks: []})
const a = view(), b = view(1), c = view(2), d = view(3), e = view(4)
const walk = {key: 'walk · sample', action: {kind: 'walk'}}
const back = {key: 'walk back · sample', action: {kind: 'walk', direction: 'back'}}
const left = {key: 'walk left · sample', action: {kind: 'walk', direction: 'left'}}
const other = {key: 'turn up', action: {kind: 'turn', pitch: 90}}

function fixture() {
  const m = {steps: 0, routes: undefined, model: {start: 1, replay: [{value: .25}]}}
  function record(from, to, option = walk, expanded = false, extra = {}) {
    const row = {step: ++m.steps, decision: {}, effect: true, reward: .4, ...extra}
    recordRoute(m, from, option, row, to, expanded)
    assert.deepEqual(m.model.replay, [{value: .25}])
    assert.equal(row.reward, .4)
    return row
  }
  const score = (from, option = walk) => routeForecast(m, from, option)
  return {m, record, score}
}

test('a local transition has a bearing and a height. No reversed or neighboring paths are fabricated', () => {
  const {m, record, score} = fixture()
  assert.equal(score(a), undefined)
  const row = record(a, b, walk, true)
  recordRoute(m, a, walk, row, b, true)
  assert.equal(score(b, back), undefined)
  assert.equal(score(view(0, 4)), undefined)
  assert.equal(score(view(0, 3, 0, 90)), undefined)
  assert.equal(score(a, left), undefined)
  assert.deepEqual(score(view(0, 3, 0, -90), left), score(a))
  const result = score(a)
  assert.equal(result.attempts, 1)
  assert.equal(result.moved, 1)
  assert.equal(result.expansions, 1)
  assert.ok(result.score > 0 && result.score <= 1)
  assert.deepEqual(result.evidence, [1])
  assert.deepEqual(Object.keys(result).sort(), ['attempts','evidence','expansions','hops','moved','score'])
  assert.deepEqual(routeForecast(JSON.parse(JSON.stringify(m)), a, walk), result)
})

test('a rare observed destination up to four hops away outweighs repeating a familiar loop', () => {
  const {record, score} = fixture()
  for (let i = 0; i < 15; i++) {
    record(a, b)
    record(b, c)
    record(c, d)
    record(d, a, back)
    record(a, view(-1), left)
    record(view(-1), a, back)
  }
  const loop = score(a)
  assert.equal(loop.hops, 1)
  assert.ok(loop.score < 0)
  const receipt = record(d, e, walk, true)
  const path = score(a)
  assert.equal(path.hops, 4)
  assert.ok(path.score > 0 && path.score > score(a, left).score)
  assert.equal(path.expansions, 0)
  assert.ok(path.evidence.includes(receipt.step))
  assert.equal(path.evidence.length, 5)
  assert.deepEqual(path.evidence, [...new Set(path.evidence)].sort((x, y) => x - y))
  // A newly blocked link breaks the old projection.
  record(d, d, walk, false, {effect: false})
  assert.equal(score(a).hops, 1)
  for (let i = 0; i < 15; i++) record(a, a, back, false, {effect: false})
  assert.equal(score(a, back).attempts, 8)
  assert.equal(score(a, back).moved, 0)
  assert.ok(score(a, back).score < score(a).score && score(a, back).score >= -1)
})

test('a change followed by a measured departure can inform a later choice without inferring a direct movement', () => {
  const {record, score} = fixture()
  record(a, a, other)
  record(a, b, walk, true)
  const result = score(a, other)
  assert.equal(result.moved, 0)
  assert.equal(result.expansions, 0)
  assert.equal(result.hops, 2)
  assert.ok(result.score > 0)
  assert.deepEqual(result.evidence, [1, 2])
})

test('gaps and unsafe observations end an unfinished chain and cannot establish a movement', () => {
  for (const stop of ['break', 'step gap', 'pose gap', 'airborne', 'damage', 'danger', 'unmeasured', 'death']) {
    const {m, record, score} = fixture()
    record(a, a, other)
    if (stop === 'break') breakRoute(m)
    if (stop === 'step gap') m.steps++
    if (stop === 'pose gap') record(e, d, left)
    if (stop === 'airborne') record(a, {...b, grounded: false}, left)
    if (stop === 'damage') record(a, b, left, true, {damage: 1})
    if (stop === 'danger') record(a, b, left, true, {decision: {encounter: true}})
    if (stop === 'unmeasured') record(a, b, left, true, {unmeasured: true})
    if (stop === 'death') record(a, null, left, true, {result: 'death'})
    record(a, b, walk, true)
    assert.equal(score(a, other).hops, 1, stop)
    assert.equal(score(a, left), undefined, stop)
    assert.deepEqual(score(a, other).evidence, [1])
  }
})

test('only a confirmed local edit invalidates nearby links. Distinct touch positions stay independent', () => {
  const {record, score} = fixture()
  const touch = x => ({key: 'place sample', action: {kind: 'place', target: {pos: [x, 3, 0], face: [1, 0, 0]}}})
  record(a, b)
  record(view(10), view(11))
  record(a, a, touch(0), false, {effect: false, result: 'No visible response'})
  assert.ok(score(a))
  assert.equal(score(a, touch(1)), undefined)
  record(a, a, touch(0), false, {result: 'Placement observed'})
  assert.equal(score(a), undefined)
  assert.ok(score(view(10)))
  assert.equal(score(a, touch(0)).attempts, 1)
})

test('bounded evidence expires without copying any names, controls or positions into a forecast', () => {
  const {m, record, score} = fixture()
  record(a, b)
  for (let i = 0; i < 1200; i++) record(view(i + 10), view(i + 11))
  assert.equal(score(a), undefined)
  assert.ok(m.routes.rows.length <= 384)
  assert.ok(Buffer.byteLength(JSON.stringify(m.routes)) < 60000)
  assert.equal(m.routes.recent.length, 6)
  assert.ok(score(view(1209)))
  const snapshot = JSON.stringify(m.routes)
  const output = score(view(1209))
  assert.doesNotMatch(JSON.stringify(output), /walk|sample|pos|1209,3/)
  assert.equal(JSON.stringify(m.routes), snapshot)
})

test('a stale checkpoint or a fresh model cannot borrow a continuation from another training window', () => {
  const {m, record, score} = fixture()
  record(a, b)
  record(b, c)
  assert.equal(routeForecast({...m, steps: 1}, a, walk), undefined)
  m.model.start = 3
  assert.equal(score(a), undefined)
  record(a, b)
  assert.deepEqual(score(a).evidence, [3])
  assert.equal(score(b), undefined)
  assert.equal(score(view(NaN)), undefined)
})
