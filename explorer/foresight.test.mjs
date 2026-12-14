import test from 'node:test'
import assert from 'node:assert/strict'
import { breakWorld, forecast, learnedSkills, observeWorld, recallSkill } from './foresight.mjs'

const at = (x, extra = {}) => ({pos: [x, 3, .5], blocks: [], health: 20, grounded: true, inventory: {}, ...extra})
const control = key => ({key, action: {kind: key.split(' ')[0]}})
const a = control('turn 45°'), b = control('walk · dry, open view')
function record(m, before, choice, after, extra = {}) {
  const entry = {step: ++m.steps, key: choice.key, effect: true, ...extra}
  observeWorld(m, before, choice, entry, after)
  return entry
}

test('from an empty model, forecasts track only earlier measured transitions, sensory context and relative geometry', () => {
  const m = {steps: 0}
  const option = (x, key = 'use s1') => ({key, action: {kind: 'use', target: {pos: [x, 2, 0], face: [0, 1, 0]}}})
  assert.equal(forecast(m, at(0), option(0)), undefined)
  assert.deepEqual(m, {steps: 0})
  const first = record(m, at(0), option(0), at(0, {inventory: {s2: 1}}), {first: ['s2']})
  const f = forecast(m, at(5), option(5))
  assert.deepEqual(f, {n: 1, measured: 1, effect: .667, gain: .667, discovery: .667,
    movement: .333, harm: .333, confidence: .2, evidence: [1]})
  observeWorld(m, at(0), option(0), first, at(0))
  assert.deepEqual(forecast(m, at(0), option(0)), f)
  assert.equal(forecast(m, at(0), option(1)), undefined)
  assert.equal(forecast(m, at(0), option(0, 'use s2')), undefined)
  assert.equal(forecast(m, at(0, {wet: true}), option(0)), undefined)
  assert.equal(forecast(m, at(0, {pitch: -90}), option(0)), undefined)
  record(m, at(0), option(0), at(1), {effect: false})
  assert.equal(forecast(m, at(0), option(0)).movement, .5)
  for (let i = 0; i < 12; i++) record(m, at(0), option(0), at(0), {effect: false})
  const later = forecast(m, at(0), option(0))
  assert.ok(later.effect < .1 && later.confidence > f.confidence)
  assert.deepEqual(later.evidence, Array.from({length: 12}, (_, i) => i + 3))
  assert.deepEqual(forecast(JSON.parse(JSON.stringify(m)), at(0), option(0)), later)
})

test('unknown effects remain unknown even when the agent observes harm', () => {
  const m = {steps: 0}
  record(m, at(0), a, null, {result: 'interrupted', interrupted: true})
  record(m, at(0), a, at(2), {result: 'Target no longer visible or in reach'})
  record(m, at(0), a, at(2), {unmeasured: true})
  assert.equal(forecast(m, at(0), a), undefined)
  record(m, at(0), a, null, {result: 'death', interrupted: true})
  record(m, at(0), a, at(2), {unmeasured: true, damage: 3})
  const danger = forecast(m, at(0), a)
  assert.equal(danger.measured, 0)
  assert.equal(danger.harm, .75)
  assert.equal(danger.movement, .5)
  assert.equal(danger.effect, .5)
  record(m, at(0, {inventory: {s2: 1}}), a, at(0), {first: ['s2']})
  const measured = forecast(m, at(0), a)
  assert.equal(measured.measured, 1)
  assert.equal(measured.discovery, .333)
  assert.equal(measured.effect, .667)
  assert.deepEqual(measured.evidence, [4, 5, 6])
})

test('independent repeated pairs become reusable with references, then retire on contradictory results', () => {
  const m = {steps: 0}
  function attempt(move) {
    breakWorld(m)
    record(m, at(0), a, at(0))
    record(m, at(0), b, at(move ? 1 : 0), {effect: move})
  }
  attempt(true)
  attempt(true)
  assert.deepEqual(learnedSkills(m), [])
  attempt(true)
  const skill = {keys: [a.key, b.key], steps: [5, 6], attempts: 3, successes: 3,
    outcome: 'movement', evidence: [2, 4, 6]}
  assert.deepEqual(learnedSkills(m), [skill])
  assert.deepEqual(forecast(m, at(1), a).skill, {...skill, phase: 'start'})
  assert.equal(recallSkill(m, at(1), b), undefined)
  record(m, at(1), a, at(1))
  const restored = JSON.parse(JSON.stringify(m))
  assert.deepEqual(recallSkill(restored, at(1), b), {...skill, phase: 'continue'})
  assert.equal(recallSkill(restored, at(1, {damage: 1}), b), undefined)
  assert.equal(recallSkill(restored, at(4), b), undefined)
  assert.equal(recallSkill(restored, at(1, {wet: true}), b), undefined)
  breakWorld(restored)
  assert.equal(recallSkill(restored, at(1), b), undefined)
  record(m, at(1), b, at(1), {effect: false})
  assert.deepEqual(learnedSkills(m), [])
  attempt(false)
  attempt(true)
  assert.deepEqual(learnedSkills(m), [])
  assert.equal(forecast(m, at(0), b).n, 6)
})

test('a break, injury, unstable landing, reversal or repeated oscillation cannot establish a skill', () => {
  for (const stop of ['injury', 'gap', 'reconnect', 'interrupted', 'death', 'skipped', 'safety',
    'encounter', 'same', 'undo', 'airborne', 'reversal', 'teleport', 'spin']) {
    const m = {steps: 0}
    for (let i = 0; i < 5; i++) {
      breakWorld(m)
      const broken = stop === 'interrupted' || stop === 'death'
      record(m, at(stop === 'reversal' ? 1 : 0), stop === 'same' ? b : a, broken ? null : at(0),
        {result: stop, interrupted: broken, damage: stop === 'injury' ? 1 : 0, unmeasured: stop === 'skipped',
          decision: {safety: stop === 'safety', encounter: stop === 'encounter'}})
      if (stop === 'gap') m.steps++
      if (stop === 'reconnect') breakWorld(m)
      record(m, at(stop === 'teleport' ? -5 : 0), stop === 'spin' ? control('turn -45°') : b,
        at(stop === 'spin' ? 0 : 1, {grounded: stop !== 'airborne'}), stop === 'undo' ? {feedback: {returnOf: 1}} : {})
    }
    assert.deepEqual(learnedSkills(m), [], stop)
  }
})

test('a supported sequence survives one-off actions, while the derived index never becomes evidence', () => {
  const m = {steps: 0}
  for (let i = 0; i < 3; i++) {
    record(m, at(0), a, at(0))
    record(m, at(0), b, at(0, {inventory: {sample: 1}}))
    breakWorld(m)
  }
  const first = forecast(m, at(0), a)
  assert.equal(first.skill.outcome, 'gain')
  first.skill.keys[0] = 'invented'
  first.evidence.splice(0)
  assert.deepEqual(forecast(m, at(0), a).skill.keys, [a.key, b.key])
  assert.deepEqual(forecast(m, at(0), a).evidence, [1, 3, 5])
  for (let i = 0; i < 100; i++) record(m, at(0), control('use x' + i), at(0))
  assert.equal(recallSkill(m, at(0), a).outcome, 'gain')
  assert.deepEqual(forecast(m, at(0), a), forecast(JSON.parse(JSON.stringify(m)), at(0), a))
})

test('many different samples keep checkpoint costs bounded and never copy prose into prediction inputs', () => {
  const m = {steps: 0}
  for (let i = 0; i < 2000; i++) {
    const c = control('use ' + String(i % 128).padStart(120, 'a'))
    record(m, at(0), c, at(1), {reason: 'private', result: 'secret'})
  }
  const saved = JSON.stringify(m.foresight)
  assert.doesNotMatch(saved, /private|secret/)
  assert.ok(Buffer.byteLength(saved) < 100000)
  assert.ok(Object.keys(m.foresight.table).length <= 128 && Object.keys(m.foresight.pairs).length <= 64)
  assert.equal(forecast(m, at(0), control('unrecognized|injection')), undefined)
})
