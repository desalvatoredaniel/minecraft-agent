import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { newMemory, choose, learn, canTest } from './mind.mjs'
import { purpose, previousGoals, observeGoalEvidence } from './goals.mjs'
import { recordDay, sunrise, reviewText } from './review.mjs'
import { openVault } from './vault.mjs'
import { snapshot } from './watch.mjs'

const base = {pos: [0, 1, 0], yaw: 0, day: 2, tick: 1000, health: 20, wet: false, inventory: {}, drops: [], blocks: []}
const seen = (name, distance = 2) => ({name, distance, pos: [0, 1, 1], face: [1, 0, 0]})
const scene = (inventory = {}, ...blocks) => ({...base, inventory, blocks: blocks.map(name => seen(name))})
function history(seed = 27, [a, b, c] = ['a', 'b', 'c']) {
  const m = newMemory(seed)
  m.steps = m.model.trained = 12
  const sample = (key, step, result, changes, grid = undefined) => {
    m.trials[key] = {attempts: 1, effects: 1, harm: 0, since: {attempts: 1, effects: 1}, last: step,
      example: {step, result, changes, grid}}
  }
  sample('craft [' + a + ' ·] [· ·]', 5, 'crafted 2 ' + b, ['-1 ' + a, '+2 ' + b], [a, null, null, null])
  sample('craft [' + b + ' ' + b + '] [· ·]', 6, 'crafted 1 ' + c, ['-2 ' + b, '+1 ' + c], [b, b, null, null])
  sample('place ' + c + ' against soil', 7, 'Placement observed', ['-1 ' + c])
  m.trials['place ' + c + ' against soil'].example.placed = c
  m.goals = previousGoals(m, [{step: 2, day: 1, kind: 'mine', key: 'mine surface', changes: [], nearby: [a], effect: true}])
  return m
}

test('an unverified older placement or a different surface cannot create a probe goal', () => {
  for (const label of [undefined, 'other', 'c']) {
    const m = history()
    m.trials['place c against soil'].example.placed = label
    const saved = JSON.parse(JSON.stringify(m))
    const plan = purpose(saved, scene({c: 1}, 'soil'), 'balanced', false, false)
    assert.equal(plan?.goal.type === 'probe', label === 'c')
  }
})
function purposeful(m, v) {
  for (let i = 0; i < 60; i++) {
    const choice = choose(m, v)
    if (choice.goal?.pursuit === 'pursue') return choice
  }
  throw Error('Expected a directed choice')
}

test('a fresh learner, a missing gain, old policy examples and incomplete actions cannot supply objectives', () => {
  const m = newMemory(5)
  assert.equal(choose(m, scene({c: 1}, 'surface')).goal, undefined)
  const prior = history()
  prior.model.start = 7
  assert.equal(choose(prior, scene({c: 1}, 'c')).goal, undefined)
  const failed = history()
  failed.goals.sources = []
  for (const trial of Object.values(failed.trials)) trial.example.changes = []
  assert.equal(choose(failed, scene({a: 2, b: 2, c: 2}, 'surface')).goal, undefined)
  const state = history().goals
  for (const step of [4, 5, 6]) observeGoalEvidence(state, {step, day: 2, interrupted: true, result: 'interrupted',
    kind: 'mine', key: 'mine hidden', nearby: ['hidden'], effect: true})
  assert.equal(state.sources.length, 1)
  assert.equal(state.losses.length, 0)
})

test('Pip invents and follows a multi-step goal based on experience alone, with stable behavior under renaming', () => {
  function run([a, b, c]) {
    let memory = history(45, [a, b, c])
    const observations = [
      [scene({}, 'surface'), 'mine', 'Target changed in view'],
      [{...scene(), drops: [seen(a)]}, 'pickup', 'Held movement controls'],
      [scene({[a]: 1}), 'craft', 'crafted 2 ' + b],
      [scene({[b]: 2}), 'craft', 'crafted 1 ' + c],
      [scene({[c]: 1}, 'soil'), 'place', 'Placement observed'],
      [scene({}, c), 'use', 'Opened a 3×3 grid']
    ]
    const trajectory = []
    for (let index = 0; index < observations.length; index++) {
      const [v, kind, message] = observations[index]
      const next = observations[index + 1]?.[0] || v
      const choice = purposeful(memory, v)
      assert.equal(choice.action.kind, kind)
      assert.equal(choice.goal.start, 13)
      assert.ok(choice.goal.question.includes(c.replaceAll('_', ' ')))
      assert.deepEqual(memory.goals.active.evidence, [6, 7])
      trajectory.push([kind, choice.goal.stage, choice.goal.evidence])
      const row = learn(memory, v, choice, message, next)
      recordDay(memory, row)
      assert.equal(snapshot(memory, 'Exploring', next, choice, row).current.goal.start, 13)
      memory = JSON.parse(JSON.stringify(memory))
    }
    assert.equal(memory.goals.active, undefined)
    assert.equal(memory.goals.finished, 1)
    assert.equal(memory.goals.history[0].directed, 6)
    assert.equal(memory.goals.stats.probe.success, 1)
    assert.equal(memory.model.trained, 18)
    assert.equal(memory.grids[c].side, 3)
    sunrise(memory, {...base, day: 3})
    assert.match(reviewText(memory.calendar.recent[0]), /I completed 1 goal/)
    return trajectory
  }
  assert.deepEqual(run(['a', 'b', 'c']), run(['violet', 'ripple', 'cube_1']))
})

test('goals persist across days and death, yield to safety and user focus, and leave real unrestricted exploration', () => {
  const m = history()
  const view = scene({c: 1}, 'soil')
  const decision = purposeful(m, view)
  const goal = structuredClone(m.goals.active)
  assert.equal(choose(m, view, 'travel').goal, undefined)
  assert.deepEqual(m.goals.active, goal)
  const picks = Array.from({length: 600}, () => choose(m, view))
  const free = picks.filter(c => c.goal.pursuit === 'explore')
  assert.ok(free.length > 105 && free.length < 195)
  assert.ok(free.some(c => c.action.kind !== 'place'))
  const warning = choose(m, {...view, damage: 2})
  assert.equal(warning.goal.pursuit, 'paused')
  assert.ok(warning.decision.safety)
  const loss = learn(m, view, decision, 'death', null)
  recordDay(m, loss)
  assert.equal(m.goals.finished, 0)
  const after = {...base, day: 3}
  sunrise(m, after)
  assert.match(reviewText(m.calendar.recent[0]), /still working/)
  assert.equal(choose(m, after).goal.pursuit, 'paused')
  delete m.survival.alert
  const seek = choose(m, after)
  assert.equal(seek.goal.stage, 'search')
  assert.equal(seek.goal.start, goal.start)
  const resume = purposeful(m, {...scene({b: 2}), day: 3})
  assert.equal(resume.goal.start, goal.start)
  assert.equal(resume.action.kind, 'craft')
})

test('the notebook keeps decisions and evidence for an unfinished goal after a real file reload', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-aim-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const m = history()
  const vault = openVault(root)
  const v = scene({c: 1}, 'soil')
  const next = scene({}, 'c')
  const start = purposeful(m, v)
  learn(m, v, start, 'Placement observed', next)
  vault.record(m, v, start, next)
  const resumed = openVault(root).load()
  assert.equal(resumed.goals.active.start, 13)
  assert.match(fs.readFileSync(path.join(root, 'Goals.md'), 'utf8'), /step 6.+step 7/)
  for (let i = 0; i < 2; i++) {
    const check = purposeful(resumed, next)
    const row = learn(resumed, next, check, 'No visible response', next)
    vault.record(resumed, next, check, next)
    assert.equal(row.effect, false)
    assert.equal(resumed.goals.finished, i)
  }
  assert.match(fs.readFileSync(path.join(root, 'Goals.md'), 'utf8'), /no response in two measured trials/)
  assert.equal(choose(resumed, next).goal, undefined)
})

test('a safer stretch emerges only from observed deaths in that phase and never awards a full night', () => {
  const m = newMemory(8)
  m.steps = m.model.trained = 100
  m.goals = previousGoals(m, [88, 92].map(step => ({day: 1, step, kind: 'turn', tick: 16000, interrupted: true, result: 'death'})))
  assert.equal(purpose(m, base, 'balanced', false, false), undefined)
  delete m.goals.restUntil
  const night = {...base, tick: 18000}
  const plan = purpose(m, night, 'balanced', false, false)
  assert.equal(plan.goal.target, 5)
  for (let i = 0; i < 5; i++) learn(m, night, choose(m, night), 'Turned', night)
  assert.equal(m.goals.history[0].success, true)
  assert.equal(m.survival.nights, undefined)
  assert.equal(m.model.trained, 105)
})

test('a first goal can arise from a loose material before any successful layout', () => {
  const m = newMemory(9)
  m.steps = m.model.trained = 1
  m.goals = previousGoals(m, [{step: 1, day: 1, kind: 'mine', key: 'mine surface', effect: true,
    nearby: ['blue'], changes: []}])
  const c = purposeful(m, scene({blue: 2}))
  assert.deepEqual(m.goals.active.evidence, [1])
  assert.equal(c.action.kind, 'craft')
  assert.ok(c.action.grid.includes('blue'))
  assert.deepEqual(m.trials, {})
})

test('a remembered nine-cell layout is reproducible exactly when materials and a discovered grid are present', () => {
  const m = history()
  const repeat = {family: 'repeat', key: 'craft [a b c] [a c a] [c · b]', grid: ['a', 'b', 'c', 'a', 'c', 'a', 'c', null, 'b']}
  const v = scene({a: 3, b: 2, c: 3}, 'container')
  assert.equal(canTest(repeat, v, m), false)
  m.grids = {container: {side: 3, first: 9}}
  assert.equal(canTest(repeat, v, m), true)
  assert.equal(canTest(repeat, {...v, inventory: {a: 3, b: 1, c: 3}}, m), false)
  assert.equal(canTest(repeat, {...v, blocks: [seen('container', 6)]}, m), false)
})

test('goals change with the observed ingredients, permit untried outputs, and cannot invent missing input items', () => {
  const m = history()
  delete m.trials['place c against soil']
  delete m.trials['craft [b b] [· ·]']
  const before = scene({b: 1, other: 1})
  const c = purposeful(m, before)
  assert.equal(m.goals.active.type, 'invent')
  assert.ok(c.action.grid.includes('b'))
  assert.equal(m.trials[c.key], undefined)
  const first = learn(m, before, c, 'no output', before)
  assert.equal(first.effect, false)
  assert.equal(m.goals.active.progress, 1)
  const again = purposeful(m, before)
  assert.notEqual(again.key, c.key)
  learn(m, before, again, 'crafted 1 unseen', scene({unseen: 1}))
  assert.equal(m.goals.finished, 1)
  assert.match(m.goals.history[0].outcome, /unseen/)
  const missing = history()
  assert.equal(purpose(missing, base, 'balanced', false, false), undefined)
})

test('a goal can combine two observed outcomes, while dropped items and unverified crafts do not count as holding both', () => {
  const m = history()
  m.goals.history = ['probe/c', 'repeat/c', 'invent/b', 'invent/c'].map(id => ({id, end: 9}))
  const view = scene({b: 3})
  const action = purposeful(m, view)
  assert.equal(m.goals.active.type, 'pair')
  learn(m, view, action, 'no output', {...view, drops: [seen('c')]})
  assert.equal(m.goals.finished, 0)
  const choice = purposeful(m, view)
  learn(m, view, choice, 'crafted 1 c', scene({b: 1, c: 1}))
  assert.equal(m.goals.finished, 1)
})

test('Pip stops pressing a failing control and eventually sets an unreachable objective aside', () => {
  const m = history()
  const v = scene({c: 1}, 'soil')
  for (let count = 0; count < 3; count++) {
    const action = purposeful(m, v)
    assert.equal(action.action.kind, 'place')
    learn(m, v, action, 'No confirmation', v)
  }
  assert.ok(Array.from({length: 40}, () => choose(m, v)).every(c => c.goal.pursuit !== 'pursue'))
  const elapsed = {...base, day: 4}
  learn(m, elapsed, choose(m, elapsed), 'Held movement controls', elapsed)
  assert.equal(m.goals.history[0].success, false)
  assert.equal(m.goals.active, undefined)
  assert.equal(m.goals.stats.probe.total, 1)
})

test('incidental drops do not outrank reliable multi-step evidence, and the wrong item counts as a miss', () => {
  const m = history()
  m.goals.sources.push({object: 'soil', item: 'c', count: 1, step: 8})
  m.trials['mine soil'] = {attempts: 100, effects: 100, harm: 0, since: {attempts: 100, effects: 100}}
  const choice = purposeful(m, scene({}, 'soil', 'surface'))
  assert.equal(choice.key, 'mine surface')
  assert.equal(choice.goal.wanted, 'a')
  const v = scene({}, 'soil')
  for (let i = 0; i < 2; i++) {
    const c = purposeful(m, v)
    assert.equal(c.goal.wanted, 'c')
    const result = learn(m, v, c, 'Target changed in view', scene({wrong: 1}, 'soil'))
    assert.equal(result.effect, true)
  }
  assert.equal(m.goals.sources.find(s => s.item === 'c').misses, 2)
  assert.equal(choose(m, v).goal.stage, 'search')
  // Discovering a matching gain while exploring makes the lead testable again.
  observeGoalEvidence(m.goals, {day: 2, step: m.steps + 1, key: 'mine soil', kind: 'mine',
    effect: true, nearby: ['c'], changes: []})
  assert.equal(purpose(m, v, 'balanced', false, false).kind, 'mine')
})

test('Pip can transfer an actual success across observed grids and uses feedback to try different positions', () => {
  const m = history()
  const v = scene({a: 1}, 'window')
  delete m.trials['craft [b b] [· ·]']
  delete m.trials['place c against soil']
  m.goals.sources = []
  m.goals.history = [{id: 'repeat/b', end: 9}, {id: 'invent/b', end: 10}]
  assert.equal(purpose(m, v, 'balanced', false, false), undefined)
  m.grids = {window: {side: 3, first: 12}}
  delete m.goals.restUntil
  const first = purposeful(m, v)
  assert.deepEqual(m.goals.active.evidence, [5, 12])
  assert.equal(first.goal.stage, 'transfer')
  assert.deepEqual(first.action.grid, ['a', null, null, null, null, null, null, null, null])
  learn(m, v, first, 'no output', v)
  assert.equal(m.goals.finished, 0)
  assert.equal(choose(m, scene({a: 1})).goal.stage, 'search')
  assert.equal(choose(m, scene({}, 'window')).goal.stage, 'search')
  const other = purposeful(m, v)
  assert.notDeepEqual(other.action.grid, first.action.grid)
  assert.equal(other.action.grid.filter(Boolean).length, 1)
  learn(m, v, other, 'crafted 2 b', scene({b: 2}, 'window'))
  assert.equal(m.goals.finished, 1)
  assert.match(m.goals.history.at(-1).outcome, /made b on the larger grid/)
})
