import test from 'node:test'
import assert from 'node:assert/strict'
import { canTestProject, choose, learn, newMemory } from './mind.mjs'
import { backgroundResearch } from './run.mjs'
import { describeScene } from './spatial-memory.mjs'
import { breakProjects, imagine, matchesLink, projectGoal, proposeProjects, recordProject, startProject } from './projects.mjs'

const surface = (pos, name = 'a') => ({pos, name, face: [1, 0, 0], distance: 1})
const view = (...blocks) => ({blocks, pos: [.5, 1, .5], day: 1, tick: 1000, yaw: 0, wet: false,
  health: 20, grounded: true, inventory: {}, drops: []})
const base = surface([0, 1, 0])
const a = view(base, surface([1, 1, 0], 'b'))
const b = view(base, surface([1, 1, 1]))
const c = view(base, surface([2, 1, 0]))
const away = {...view(), pos: [25, 1, 0]}
const place = {key: 'place b against a', action: {kind: 'place', target: base, item: 'b'}}
const turn = degrees => ({action: {kind: 'turn', degrees}, key: 'turn ' + degrees + '°'})
const wait = turn(45)
function feed(m, before, after, choice, reward = 0, fields = {}) {
  const row = {day: before.day, step: ++m.steps, key: choice.key, effect: true, reward, result: 'observed',
    changes: [], goal: undefined, decision: {}, ...fields}
  recordProject(m, before, choice, row, after)
  assert.equal(row.reward, reward)
  return row
}

function learned() {
  const m = {...newMemory(12), projects: undefined, purpose: undefined, survival: undefined}
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) feed(m, a, a, wait, -.4)
    feed(m, a, b, turn(90), 0)
    for (let j = 0; j < 6; j++) feed(m, b, b, wait, .1)
    feed(m, b, c, turn(-90), 0)
    for (let j = 0; j < 6; j++) feed(m, c, c, wait, .6)
    feed(m, c, a, turn(180), 0)
  }
  return m
}

function begin(m) {
  const plans = proposeProjects(m, a)
  const i = plans.findIndex(p => p.route.length === 2)
  assert.ok(i >= 0)
  assert.equal(startProject(m, a, i, 'local evidence'), true)
  return plans[i]
}
function directed(m, view, choice) {
  const plan = projectGoal(m, view, 'balanced', false)
  return {...choice, goal: {...plan.goal, pursuit: 'pursue'}}
}

test('live project decisions exercise the proposed control while retaining unrestricted choices', () => {
  const m = learned()
  begin(m)
  m.purpose = {evidence: Array(12), sinceFree: 0}
  const link = projectGoal(m, a, 'balanced', false)
  const snapshot = structuredClone(m)
  assert.ok(canTestProject(m, a, link))
  assert.deepEqual(m, snapshot)
  let directed = 0, actual = 0, free = 0
  for (let i = 0; i < 120; i++) {
    const choice = choose(m, a)
    if (choice.decision.reserved) {
      free++
      m.purpose.sinceFree = 0
      assert.equal(choice.decision.projectAvailable, undefined)
      assert.equal(choice.decision.investigation, undefined)
      assert.equal(choice.goal.pursuit, 'explore')
    } else {
      m.purpose.sinceFree++
      directed++
      assert.equal(choice.decision.projectAvailable, true)
      const match = matchesLink(link, a, choice)
      assert.equal(choice.decision.investigation === 'project', match)
      if (match) actual++
    }
  }
  assert.ok(free >= 30 && directed >= 40)
  assert.ok(actual > directed / 3 && actual < directed)
})

test('only repeated differences in later outcomes can give a new geometry a goal', () => {
  const m = newMemory(3)
  assert.deepEqual(imagine(m, a), [])
  for (let i = 0; i < 60; i++) feed(m, i % 2 ? a : b, i % 2 ? b : a, turn(90), .3)
  assert.deepEqual(imagine(m, a), [])
  const n = learned()
  assert.ok(n.projects.concepts.some(c => c.preference < 0))
  const plans = proposeProjects(n, a)
  const compound = plans.find(p => p.route.length === 2)
  assert.ok(compound.preference > 0)
  assert.equal(compound.route[0].to, compound.route[1].from)
  assert.ok(compound.route.every(e => e.successes === 6 && e.attempts === 6))
  assert.ok(!plans.some(p => p.target === compound.target && p.route.length === 1))
  assert.equal(startProject(n, away, plans.indexOf(compound), 'qwen3:8b'), false)
  assert.equal(startProject(n, a, 9999, 'qwen3:8b'), false)
  assert.equal(n.projects.active, undefined)
})

test('a usable opening survives a stronger unavailable one and the vote needs a fresh match', () => {
  const m = learned()
  for (let j = 0; j < 2; j++) feed(m, a, b, turn(-45))
  const possible = plan => {
    assert.equal(plan.pattern, describeScene(b)[0])
    return matchesLink(plan, a, turn(-45))
  }
  assert.ok(imagine(m, a).every(p => p.route[0].control.startsWith(turn(90).key)))
  const plans = proposeProjects(m, a, possible)
  const i = plans.findIndex(p => p.route.length === 2)
  assert.ok(i >= 0)
  assert.ok(plans.every(p => p.route[0].control.startsWith(turn(-45).key)))
  assert.equal(startProject(m, a, i, 'qwen3:8b', plan => matchesLink(plan, a, turn(90))), false)
  assert.equal(startProject(m, {...a, air: 5}, i, 'qwen3:8b', possible), false)
  assert.equal(startProject(m, {...a, contact: {source: 'sight', distance: 3}}, i, 'qwen3:8b', possible), false)
  assert.equal(m.projects.active, undefined)
  assert.ok(startProject(m, a, i, 'local evidence', possible))
  assert.equal(projectGoal(m, a, 'balanced', true).link, undefined)
  assert.deepEqual(proposeProjects(learned(), a, () => false), [])
})

test('only unavailable directed opportunities count toward setting a project aside', () => {
  const m = learned()
  begin(m)
  const missing = {...directed(m, a, wait), decision: {projectAvailable: false}}
  for (let i = 0; i < 7; i++) feed(m, a, a, missing)
  feed(m, a, a, missing, 0, {unmeasured: true})
  feed(m, a, a, {...missing, goal: {...missing.goal, pursuit: 'explore'}})
  feed(m, a, a, {...missing, goal: {...missing.goal, pursuit: 'paused'}})
  assert.equal(m.projects.active.unavailable, 7)
  assert.equal(m.projects.active.attempts, 0)
  const last = feed(m, a, a, missing)
  assert.equal(m.projects.active, undefined)
  const closed = m.projects.history.at(-1)
  assert.equal(closed.outcome, 'Inconclusive')
  assert.equal(closed.unavailable, 8)
  assert.equal(closed.misses, 0)
  assert.equal(closed.attempts, 0)
  assert.match(last.goal.outcome, /eight checks/)
  assert.equal(m.projects.credit.length, 0)
  assert.deepEqual(proposeProjects(m, a), [])
})

test('an opportunity resets the wait but only verified actions count across stages and saved states', () => {
  const m = learned()
  begin(m)
  delete m.projects.active.attempts
  delete m.projects.active.unavailable
  const missing = {...directed(m, a, turn(90)), decision: {projectAvailable: false}}
  feed(m, a, b, missing)
  assert.equal(m.projects.active.unavailable, 1)
  feed(m, a, b, {...missing, decision: {projectAvailable: true}})
  assert.equal(m.projects.active.unavailable, 0)
  assert.equal(m.projects.active.index, 0)
  const decision = {projectAvailable: true, investigation: 'project'}
  const attempt = {...missing, decision}
  feed(m, a, b, attempt, 0, {unmeasured: true})
  feed(m, a, b, {...directed(m, a, wait), decision})
  feed(m, a, a, attempt)
  assert.equal(m.projects.active.attempts, 1)
  assert.equal(m.projects.active.misses, 1)
  feed(m, a, b, attempt)
  assert.equal(m.projects.active.attempts, 2)
  assert.equal(m.projects.active.index, 1)
  assert.equal(m.projects.active.misses, 0)
  feed(m, b, c, {...directed(m, b, turn(-90)), decision})
  assert.equal(m.projects.history.at(-1).attempts, 3)
  assert.equal(m.projects.history.at(-1).outcome, 'Reached')
})

test('each subgoal needs a directed, measured action and a new observation, even across a save and dawn', () => {
  const m = learned(), plan = begin(m)
  const aim = projectGoal(m, a, 'balanced', false)
  assert.equal(matchesLink(aim, a, turn(90)), true)
  assert.equal(matchesLink(aim, a, turn(180)), false)
  feed(m, a, b, turn(90))
  feed(m, a, b, directed(m, a, turn(180)))
  feed(m, a, b, directed(m, a, turn(90)), 0, {unmeasured: true})
  assert.equal(m.projects.active.index, 0)
  const row = feed(m, a, b, directed(m, a, turn(90)))
  assert.equal(m.projects.active.index, 1)
  const copy = JSON.parse(JSON.stringify(m))
  breakProjects(copy, true)
  assert.equal(projectGoal(copy, a, 'balanced', false).link, undefined)
  const morning = {...b, day: 2}
  const end = feed(copy, morning, c, directed(copy, morning, turn(-90)))
  assert.equal(copy.projects.active, undefined)
  assert.equal(copy.projects.history.at(-1).outcome, 'Reached')
  assert.equal(copy.projects.history.at(-1).target, plan.target)
  assert.equal(copy.projects.credit.length, 0)
  for (let j = 0; j < 6; j++) feed(copy, c, c, wait, .7)
  assert.deepEqual(copy.projects.credit.at(-1).steps, [row.step, end.step])
  assert.ok(copy.projects.credit.at(-1).value > 0)
  assert.equal(JSON.parse(copy.projects.credit.at(-1).route).length, 2)
  assert.ok(!imagine(copy, a).some(p => p.target === plan.target))
})

test('free decisions, manual focus and danger take priority and alarms cannot establish a successful path', () => {
  const m = learned()
  begin(m)
  m.purpose = {evidence: Array(12), sinceFree: 3}
  const open = choose(m, a)
  assert.ok(open.decision.reserved)
  assert.equal(open.goal.pursuit, 'explore')
  assert.equal(open.decision.investigation, undefined)
  assert.equal(choose(m, a, 'travel').goal, undefined)
  const danger = choose(m, {...a, damage: 1})
  assert.equal(danger.goal.pursuit, 'paused')
  assert.ok(danger.decision.safety)
  feed(m, a, b, directed(m, a, turn(90)), -1, {damage: 1})
  assert.equal(m.projects.history.at(-1).outcome, 'Interrupted')
  assert.equal(m.projects.history.at(-1).index, 0)
  assert.equal(m.projects.history.at(-1).attempts, 0)
  assert.equal(m.projects.anchors.length, 0)
})

test('the background adviser votes on a snapshot. Moved, late or unsafe votes are dropped', async () => {
  for (const mode of ['current', 'moved', 'expired', 'alarm']) {
    const m = learned()
    let now = 0
    const research = backgroundResearch(undefined, () => now, () => false, undefined, async plans => {
      const index = plans.findIndex(p => p.route.length === 2)
      plans[index].route[0].control = 'fake'
      return {index, source: 'qwen3:8b'}
    })
    const signal = new AbortController().signal
    assert.ok(research(m, a, signal))
    await Promise.resolve()
    if (mode === 'expired') now += 30000
    if (mode === 'alarm') m.survival = {lastAlarm: m.steps + 1}
    research(m, mode === 'moved' ? away : a, signal)
    if (mode === 'current') {
      assert.equal(m.projects.active.source, 'qwen3:8b')
      assert.notEqual(m.projects.active.route[0].control, 'fake')
    } else assert.equal(m.projects.active, undefined)
  }
})

function changed() {
  const m = {...newMemory(2), projects: undefined, spatial: undefined}
  feed(m, view(base), a, place, .1, {result: 'Placement observed'})
  assert.equal(m.projects.anchors.length, 1)
  feed(m, a, away, wait)
  for (let j = 0; j < 1000; j++) {
    const step = j < 450 ? {...away, blocks: [surface([30 + j, 0, 0])]} : away
    feed(m, step, step, wait)
  }
  assert.equal(m.spatial.cells['1,1,0'], undefined)
  return m
}

test('a confirmed change can matter 1,000 choices later only after seeing the same site again', () => {
  const m = changed()
  const other = view(surface([9, 1, 0]), surface([10, 1, 0], 'b'))
  for (let j = 0; j < 8; j++) feed(m, other, other, wait, .8)
  assert.equal(m.projects.credit.length, 0)
  const conflict = structuredClone(m)
  feed(conflict, away, view(base, surface([1, 1, 0], 'different')), wait)
  assert.equal(conflict.projects.anchors.length, 0)
  breakProjects(m, true)
  feed(m, away, a, wait)
  for (let j = 0; j < 12; j++) feed(m, a, a, wait, -.6)
  assert.equal(m.projects.credit.length, 1)
  const [entry] = m.projects.credit
  assert.deepEqual(entry.steps, [1])
  assert.ok(entry.end > 1000 && entry.value < 0)
  assert.equal(m.model.trained, 0)
})

function editProject(extra = false) {
  const m = {...newMemory(45), projects: undefined, purpose: undefined}
  const before = view(base, surface([0, 1, -2]))
  const after = extra ? view(...before.blocks, a.blocks[1]) : a
  for (let i = 0; i < 6; i++) {
    feed(m, before, after, place, 0, {result: 'Placement observed'})
    for (let j = 0; j < 6; j++) feed(m, after, after, wait, .95)
    feed(m, after, before, {key: 'mine b', action: {kind: 'mine', target: a.blocks[1]}}, 0,
      {result: 'Target changed in view'})
    for (let j = 0; j < 6; j++) feed(m, before, before, wait, -.9)
  }
  const plans = proposeProjects(m, before)
  const i = plans.findIndex(p => p.route[0].edit &&
    (!extra || m.projects.concepts.find(c => c.id === p.target).key.length === 7))
  assert.ok(i >= 0)
  assert.ok(startProject(m, before, i, 'local evidence'))
  return {m, before}
}

test('equal control keys and a coincident result cannot overcome a failed projection', () => {
  const {m, before} = editProject(true)
  const target = {...base, face: [0, 0, -1]}
  const current = view(target, before.blocks[1])
  const attempted = {...place, action: {...place.action, target}}
  const plan = projectGoal(m, current, 'balanced', false)
  assert.equal(matchesLink(plan, current, attempted), false)
  // A newly revealed point on the opposite side happens to complete a
  // rotated copy of the pattern, though the original projection could not.
  const after = view(target, surface([-2, 1, 0]), surface([0, 1, -1], 'b'))
  assert.ok(describeScene(after).includes(plan.pattern))
  const decision = {projectAvailable: true, investigation: 'project'}
  feed(m, current, after, {...directed(m, current, attempted), decision}, 0, {result: 'Placement observed'})
  assert.equal(m.projects.active.attempts, 0)
  assert.equal(m.projects.active.index, 0)
})

test('the learned control alone cannot count a coincident view as a confirmed edit', () => {
  const {m, before} = editProject()
  for (let j = 0; j < 4; j++) feed(m, before, a, directed(m, before, place), 0, {result: 'No visible response'})
  assert.equal(m.projects.history.at(-1).outcome, 'Inconclusive')
  assert.equal(m.projects.history.at(-1).index, 0)
})

test('an observed change can be projected onto a live face without adding an imaginary observation', () => {
  const {m, before} = editProject()
  const plan = projectGoal(m, before, 'balanced', false)
  assert.ok(plan.link.adjacent)
  const snapshot = structuredClone(m)
  assert.ok(matchesLink(plan, before, place))
  assert.equal(matchesLink(plan, a, place), false)
  const pattern = describeScene(view(...a.blocks, surface([1, 2, 0]))).find(key => key.length === 7)
  assert.equal(matchesLink({...plan, pattern}, before, place), false)
  assert.deepEqual(m, snapshot)
  const row = feed(m, before, a, directed(m, before, place), 0, {result: 'Placement observed'})
  assert.equal(m.projects.history.at(-1).outcome, 'Reached')
  assert.equal(m.projects.anchors.at(-1).step, row.step)
})

test('a project requires a current control, a reachable target and the right inventory at decision time', () => {
  const {m, before} = editProject()
  const plan = projectGoal(m, before, 'balanced', false)
  const present = {...before, inventory: {b: 1}}
  assert.equal(canTestProject(m, present, plan), true)
  assert.equal(canTestProject(m, before, plan), false)
  assert.equal(canTestProject(m, {...present, air: 1}, plan), false)
  assert.equal(canTestProject(m, {...present, damage: 1}, plan), false)
  assert.equal(canTestProject(m, {...present, blocks: present.blocks.map(x => ({...x, distance: 5}))}, plan), false)
  m.purpose = {evidence: Array(12), sinceFree: 0}
  const missed = Array.from({length: 12}, () => choose(m, before)).find(c => !c.decision.reserved)
  assert.equal(missed.decision.projectAvailable, false)
  assert.equal(missed.decision.investigation, undefined)
  assert.match(missed.goal.note, /cannot test/)
})

test('project preferences have no effect on rewards for the same measured action', () => {
  const {m, before} = editProject()
  const other = structuredClone(m)
  delete other.projects
  const current = {...before, inventory: {b: 1}}
  const input = {decision: {focus: 'balanced'}, reason: 'test', inputs: [0, 1], ...place}
  const plain = learn(other, current, input, 'Placement observed', a)
  const actual = learn(m, current, directed(m, current, input), 'Placement observed', a)
  assert.equal(actual.reward, plain.reward)
  assert.deepEqual(m.model, other.model)
})

test('the checkpoint updates once per step through learn and retains the scratch model', () => {
  const m = {...newMemory(4), projects: undefined, spatial: undefined}
  const choice = choose(m, a)
  const row = learn(m, a, choice, 'attempt', b)
  assert.equal(m.projects.through, 1)
  assert.equal(m.model.trained, 1)
  const copy = structuredClone(m)
  recordProject(m, a, choice, row, c)
  assert.deepEqual(m, copy)
  learn(m, b, choose(m, b), 'death', null)
  assert.equal(m.projects.through, 2)
  assert.equal(m.projects.visits.length, 0)
  assert.equal(m.projects.anchors.length, 0)
})
