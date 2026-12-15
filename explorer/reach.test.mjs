import test from 'node:test'
import assert from 'node:assert/strict'
import { breakReach, rangeOptions, recordReach } from './reach.mjs'

const pose = (x, z) => ({pos: [x, 4, z], health: 20, grounded: true, wet: false})
const perimeter = [[0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [3, 2],
  [3, 3], [2, 3], [1, 3], [0, 3], [0, 2], [0, 1]]

function session() {
  const m = {steps: 0, reach: undefined, model: {start: 1, replay: [{value: .123}]}}
  let at = pose(0, 0)
  function step(after, action = {kind: 'walk'}, extra = {}) {
    const before = at
    const key = action.kind + (action.direction ? ' ' + action.direction : '') + ' · dry, open view'
    const row = {step: ++m.steps, day: 1, kind: action.kind, key, decision: {}, effect: true,
      result: 'Held movement controls', health: 0, damage: 0, reward: .314, ...extra}
    const choice = {key, action, decision: row.decision}
    recordReach(m, before, choice, row, after)
    assert.equal(row.reward, .314)
    at = after ?? pose(0, 0)
    return () => recordReach(m, before, choice, row, after)
  }
  function loop(n) {
    for (let i = 0; i < n; i++) {
      const [x, z] = perimeter[(m.steps + 1) % perimeter.length]
      step(pose(x, z))
    }
  }
  return {m, step, loop}
}

test('pacing around a four by four area is movement without expansion, even after a reload', () => {
  const {m, loop, step} = session()
  loop(47)
  assert.ok(!m.reach?.summary?.plateau)
  loop(93)
  const s = m.reach.summary
  assert.equal(s.through, 140)
  assert.equal(s.through - s.from + 1, 48)
  assert.equal(s.attempts, 48)
  assert.equal(s.moved, 48)
  assert.equal(s.expanded, 0)
  assert.equal(s.plateau, true)
  m.reach = JSON.parse(JSON.stringify(m.reach))
  const replay = step(pose(1, 4.6), {kind: 'use', motion: {direction: 'left', jump: false, ticks: 8}})
  assert.equal(m.reach.summary.expanded, 1)
  assert.equal(m.reach.summary.plateau, false)
  const saved = JSON.stringify(m.reach)
  replay()
  assert.equal(JSON.stringify(m.reach), saved)
  assert.deepEqual(m.model.replay, [{value: .123}])
})

test('stationary observations supply history but only movement attempts count towards a plateau', () => {
  const {m, step} = session()
  for (let i = 0; i < 48; i++) step(pose(0, 0), {kind: 'turn'})
  for (let i = 0; i < 23; i++) step(pose(0, 0), {kind: 'walk'}, {effect: false})
  assert.equal(m.reach.summary.attempts, 23)
  assert.equal(m.reach.summary.moved, 0)
  assert.equal(m.reach.summary.plateau, false)
  step(pose(.6, 0))
  assert.equal(m.reach.summary.moved, 1)
  assert.equal(m.reach.summary.plateau, true)
  step(pose(0, 1.5))
  assert.equal(m.reach.summary.expanded, 1)
  assert.equal(m.reach.summary.plateau, false)
})

test('skips, reactive actions, airborne endpoints and intentional hops cannot establish a plateau', () => {
  for (const sample of ['unmeasured', 'safety', 'encounter', 'airborne', 'hop']) {
    const {m, step} = session()
    for (let i = 0; i < 96; i++) {
      const after = {...pose(0, 0), grounded: sample !== 'airborne'}
      const action = sample === 'hop' ? {kind: 'jump', direction: 'still'} : {kind: 'walk'}
      step(after, action, {decision: {safety: sample === 'safety', encounter: sample === 'encounter'},
        unmeasured: sample === 'unmeasured', peak: 1.2, effect: false})
    }
    assert.equal(m.reach?.summary?.attempts ?? 0, 0, sample)
  }
})

test('damage, death or a connection gap ends the old reach comparison', () => {
  for (const cause of ['damage', 'beforeDamage', 'death', 'disconnect']) {
    const {m, loop, step} = session()
    loop(140)
    assert.ok(m.reach.summary.plateau)
    if (cause === 'disconnect') breakReach(m)
    else if (cause === 'death') step(null, {kind: 'walk'}, {interrupted: true, result: 'death'})
    else step(pose(1, 3), {kind: 'walk'}, {[cause]: 1})
    assert.equal(m.reach?.summary?.attempts ?? 0, 0, cause)
  }
})

test('reach uses a bounded history and never stores invalid positions', () => {
  const {m, loop, step} = session()
  loop(1500)
  assert.equal(m.reach.summary.attempts, 48)
  assert.ok(Buffer.byteLength(JSON.stringify(m.reach)) < 100000)
  step(pose(NaN, 1))
  JSON.stringify(m.reach, (_, value) => {
    if (typeof value === 'number') assert.ok(Number.isFinite(value))
    return value
  })
})

test('pacing long enough to evict every recent point does not turn a prior visit into an expansion', () => {
  const {m, loop, step} = session()
  step(pose(9, 0))
  loop(750)
  assert.equal(m.reach.points.length, 512)
  assert.deepEqual(m.reach.earlier['9,4,0'], [9, 4, 0])
  m.reach = JSON.parse(JSON.stringify(m.reach))
  step(pose(9, 0))
  assert.equal(m.reach.summary.expanded, 0)
  step(pose(11, 0))
  assert.equal(m.reach.summary.expanded, 1)
  for (let i = 0; i < 1600; i++) step(pose(20 + i, 0))
  assert.equal(Object.keys(m.reach.earlier).length, 1024)
})

test('a stationary sound check pauses a range test. A sighting or intervening travel breaks the link', () => {
  for (const cause of ['heard', 'sight', 'moved', 'safety']) {
    const {m, loop} = session()
    loop(108)
    const start = pose(0, 0)
    const turn = {action: {kind: 'turn'}, key: 'turn 90°', goal: {start: 109}}
    recordReach(m, start, turn, {step: 109, decision: {rangeTest: true}, effect: true}, start)
    const decision = {encounter: true, contact: {source: cause === 'sight' ? 'sight' : 'heard'}, safety: cause === 'safety'}
    recordReach(m, start, turn, {step: 110, decision, effect: true}, cause === 'moved' ? pose(1, 0) : start)
    assert.equal(m.reach.pending?.start, cause === 'heard' ? 109 : undefined)
    assert.equal(m.reach.summary.through, 108)
    assert.equal(m.reach.trials.length, 0)
  }
})

test('failed openings rotate locally and a successful or differently oriented opening remains testable', () => {
  const {m, loop} = session()
  loop(108)
  const a = {key: 'turn 90°', action: {kind: 'turn'}}
  const b = {key: 'turn 45°', action: {kind: 'turn'}}
  const at = {...pose(0, 0), yaw: 90}
  m.reach.trials.push({signature: a.key + '|-', facing: 2, from: at.pos, expanded: false})
  assert.deepEqual(rangeOptions(m, at, [[a, b]]), [[b]])
  assert.deepEqual(rangeOptions(m, {...at, yaw: 180}, [[a, b]]), [[a, b]])
  assert.deepEqual(rangeOptions(m, {...at, pos: [0, 9, 0]}, [[a, b]]), [[a, b]])
  m.reach.trials[0].expanded = true
  assert.deepEqual(rangeOptions(m, at, [[a, b]]), [[a, b]])
})

test('completed tests make room for a different opening without picking a direction or blocking the last option', () => {
  const {m, loop, step} = session()
  loop(140)
  const a = {key: 'walk · dry, open view', action: {kind: 'walk'}}
  const b = {key: 'turn 90°', action: {kind: 'turn'}}
  const slots = [[a], [b]]
  const at = pose(1, 3)
  const goal = {start: 141}
  recordReach(m, at, {...a, goal}, {step: 141, effect: false, decision: {rangeTest: true}}, at)
  assert.deepEqual(rangeOptions(m, at, slots), slots)
  for (let i = 142; i <= 146; i++) recordReach(m, at, {...a, goal}, {step: i, effect: false}, at)
  assert.equal(m.reach.trials[0].expanded, false)
  assert.deepEqual(rangeOptions(m, at, slots), [[b]])
  assert.deepEqual(rangeOptions(m, at, [[a]]), [[a]])
  assert.equal(slots.length, 2)
  recordReach(m, at, {...b, goal}, {step: 147, effect: true, decision: {rangeTest: true}}, at)
  assert.equal(m.reach.pending.start, 147)
  recordReach(m, at, {...b, goal}, {step: 148, unmeasured: true}, at)
  assert.equal(m.reach.pending, undefined)
  assert.equal(m.reach.trials.length, 1)
  m.steps = 148
  step(pose(4, 3))
  step(pose(5, 3))
  step(pose(4.9, 3))
  assert.equal(m.reach.summary.expanded, 1)
  assert.equal(m.reach.summary.plateau, false)
})
