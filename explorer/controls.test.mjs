import test from 'node:test'
import assert from 'node:assert/strict'
import { canTest, choose, learn, newMemory } from './mind.mjs'
import { motionKey, motions, validMotion, variants } from './controls.mjs'
import { matches } from './science.mjs'
import { observeMotion } from './inquiry.mjs'
import { spatialInputs } from './mobility.mjs'

const target = {name: 'a', pos: [0, 0, 0], face: [0, 1, 0], distance: 1.62}
const view = {pos: [.5, 1, .5], yaw: 0, pitch: -90, wet: false, grounded: true, health: 20,
  inventory: {b: 2}, blocks: [target], drops: []}

test('plain controls, relative moves and timed clicks share exploration without hidden target selection', () => {
  const m = newMemory(184)
  const sampled = new Map()
  for (let i = 0; i < 2500; i++) {
    const c = choose(m, view)
    assert.equal(c.decision.score, 0)
    if (c.action.motion) {
      assert.ok(validMotion(c.action.motion))
      assert.equal(c.action.target, target)
      assert.ok(['use', 'place'].includes(c.action.kind))
    }
    sampled.set(c.key, c)
  }
  for (const key of ['walk · dry, open view', 'jump · dry, open view', 'use a', 'place b against a']) {
    const choices = variants(key)
    for (const k of choices) assert.ok(sampled.has(k), k)
    assert.equal(new Set(choices.map(k => sampled.get(k).inputs.join())).size, choices.length)
  }
  for (const k of ['walk left', 'walk right', 'walk back', 'jump still']) {
    const c = sampled.get(k + ' · dry, open view')
    assert.ok(!matches({family: 'compare', wet: false, controls: ['walk', 'jump']}, c.action, c.key, view))
  }
  for (const motion of motions) {
    const key = motionKey('place b against a', motion)
    const c = sampled.get(key)
    assert.ok(!matches({family: 'attach', object: 'a', item: 'b'}, c.action, key, view))
    const q = {family: 'repeat', key, trials: []}
    assert.ok(canTest(q, view, m))
    assert.ok(!canTest(q, {...view, blocks: []}, m))
    assert.ok(!canTest(q, {...view, inventory: {}}, m))
  }
})

test('in-place jumps record rise without fabricating a travel failure or changing forward comparisons', () => {
  const m = newMemory(7)
  const key = 'jump still · dry, open view'
  let c
  for (let i = 0; i < 300 && c?.key !== key; i++) c = choose(m, {...view, inventory: {}, blocks: []})
  assert.equal(c.key, key)
  c.action.peak = 1.25
  for (let i = 0; i < 6; i++) {
    const row = learn(m, view, c, 'Held movement controls', view)
    assert.equal('peak' in row && row.peak, 1.25)
    assert.equal(row.effect, false)
  }
  assert.equal(spatialInputs(m, view).recent, undefined)
  assert.deepEqual(Object.values(m.places)[0].directions, {})
  const memo = {agree: 2}
  m.lab = {motion: {'compare/dry, open view': memo}}
  observeMotion(m, view, {kind: 'jump', key, distance: 0})
  assert.deepEqual(memo, {agree: 2})
})

test('varying only click timing earns no reset of novelty and stale clicks provide no effect evidence', () => {
  const m = newMemory(41)
  const choices = new Map()
  for (let i = 0; i < 2000 && choices.size < 3; i++) {
    const c = choose(m, view)
    if (c.action.kind === 'use' && c.action.motion?.direction === 'still') choices.set(c.action.motion.ticks, c)
  }
  assert.equal(choices.size, 3)
  const [a, b, c] = [...choices.values()]
  const initial = learn(m, view, a, 'State changed after use', view)
  const again = learn(m, view, b, 'State changed after use', view)
  assert.ok(initial.reward > again.reward + .17)
  const stopped = learn(m, view, c, 'Target no longer visible or in reach', view)
  assert.ok('unmeasured' in stopped && stopped.unmeasured)
  assert.equal(m.trials[c.key].observed.attempts, 0)
  assert.equal(m.trials[a.key].observed.attempts, 1)
  assert.equal(m.trials[b.key].observed.attempts, 1)
  assert.equal(m.trials['use a'], undefined)
  const restored = JSON.parse(JSON.stringify(m))
  assert.deepEqual(choose(restored, view), choose(m, view))
})

test('the same learner revises the timing it prefers when only the observed outcomes change', () => {
  // Synthetic observations in a throwaway notebook. Each independent
  // trial starts with the same view and no information about the delay.
  const state = {...view, inventory: {}}
  const m = newMemory(135)
  for (const delay of [8, 2, 5]) {
    let decisions = 0, matches = 0
    for (let i = 0; i < 450; i++) {
      const c = choose(m, state)
      const changed = c.action.motion?.ticks === delay
      if (i >= 300 && !c.decision.exploring) {
        decisions++
        matches += Number(changed)
      }
      const after = changed ? {...state, blocks: [{...target, name: 'n' + m.steps}]} : state
      learn(m, state, c, changed ? 'State changed after use' : 'No visible response', after)
    }
    assert.ok(decisions >= 30 && matches / decisions > .9)
  }
  assert.equal(m.model.trained, 1350)
})

test('injury, low air and fresh creature encounters keep their previous response choices', () => {
  const m = newMemory(332)
  for (const extra of [{damage: 1}, {air: 3}, {contact: {source: 'heard', offset: 90, age: 0}}]) {
    for (let i = 0; i < 25; i++) {
      const choice = choose(m, {...view, ...extra})
      assert.ok(choice.decision.safety || choice.decision.encounter)
      assert.equal(choice.action.motion, undefined)
      assert.equal(choice.action.direction, undefined)
    }
  }
})
