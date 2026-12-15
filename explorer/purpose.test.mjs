import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { choose, learn, newMemory } from './mind.mjs'
import { openVault } from './vault.mjs'
import { acceptComparison, ambition, comparisonEvidence, forecastValue, intentionInputs, recordPurpose, relevance } from './purpose.mjs'
import { hypothesisRequest, proposeHypothesis } from './hypotheses.mjs'
import { backgroundResearch } from './run.mjs'

const view = {day: 1, tick: 1000, pos: [.5, 1, .5], yaw: 0, wet: false, health: 20, grounded: true,
  blocks: [], inventory: {}, drops: []}
function initial() {
  const m = newMemory(42)
  for (let i = 0; i < 12; i++) {
    const c = choose(m, view)
    assert.equal(c.goal, undefined)
    learn(m, view, c, 'attempt', view)
  }
  return m
}

test('an ambition starts from a gap in experience and leaves at least every fourth safe choice open', () => {
  const m = initial()
  let count = 0, gap = 0, predictions = 0
  for (let i = 0; i < 40; i++) {
    const c = choose(m, view)
    assert.equal(c.goal.id, 'purpose/curiosity')
    if (c.decision.reserved) {
      count++
      gap = 0
      assert.equal(c.decision.forecast, undefined)
      assert.equal(c.goal.pursuit, 'explore')
    } else {
      assert.ok(++gap <= 3)
      if (c.decision.forecast) {
        predictions++
        assert.ok(c.decision.forecast.evidence.every(step => step <= m.steps))
      }
    }
    learn(m, view, c, 'attempt', view)
  }
  assert.ok(count >= 10 && predictions > 0)
  assert.equal(m.model.trained, 52)
  const hurt = choose(m, {...view, damage: 1})
  assert.ok(hurt.decision.safety)
  assert.equal(hurt.goal.pursuit, 'paused')
  assert.equal(hurt.decision.forecast, undefined)
})

test('intention changes the policy input and predicted value without inserting action labels or prose', () => {
  const goal = {drive: 'autonomy', question: 'secret', key: 'a', progress: 1, target: 3}
  const other = {...goal, drive: 'curiosity'}
  const inputs = intentionInputs({kind: 'search', goal})
  assert.deepEqual(inputs, ['aim=autonomy', 'stage=search', 'progress=1'])
  assert.notDeepEqual(inputs, intentionInputs({kind: 'search', goal: other}))
  const f = {movement: .8, discovery: .15, confidence: .75, harm: .2}
  assert.ok(forecastValue(goal, f) > 0 && forecastValue(other, f) < 0)
  assert.equal(forecastValue(goal, undefined), 0)
})

test('even morning studies release a quarter of eligible choices and ignore all adviser prose', () => {
  const m = initial()
  let free = 0, testing = 0
  for (let i = 0; i < 36; i++) {
    m.lab = {history: [], active: {family: 'survey', source: 'Day 1', limit: 8,
      scene: 'dry, open view', trials: [], start: m.steps + 1, offTopic: 0}}
    const c = choose(m, view)
    if (c.decision.reserved) {
      free++
      assert.equal(c.study, undefined)
      assert.equal(c.decision.testing, false)
    } else if (c.decision.testing) testing++
    learn(m, view, c, 'attempt', view)
  }
  assert.ok(free >= 9 && testing > 0)
  delete m.lab
  m.purpose.sinceFree = 0
  const copy = structuredClone(m)
  copy.purpose.active.question = 'A different description?'
  copy.purpose.active.why = 'An unrelated explanation.'
  const a = choose(m, view), b = choose(copy, view)
  assert.deepEqual(a.action, b.action)
  assert.deepEqual(a.inputs, b.inputs)
  assert.deepEqual(a.decision.prediction, b.decision.prediction)
})

function sample(m, key, effect, extra = {}) {
  const row = {day: 1, step: ++m.steps, key, effect, changes: [], ...extra}
  recordPurpose(m, view, {decision: {focus: 'balanced'}, goal: m.purpose?.active}, row, view)
  return row
}
function contrasting() {
  const m = newMemory(45)
  for (let i = 0; i < 6; i++) {
    sample(m, 'walk', true)
    sample(m, 'jump', false)
  }
  return m
}

test('the final handoff regenerates counts, steps and wording and activates the drive immediately', async () => {
  const m = contrasting()
  const h = await proposeHypothesis(m.purpose.evidence, undefined, null)
  for (const bad of [{scene: 'other'}, {metric: 'movement'}, {expect: !h.expect},
    {evidence: 'bad'}, {evidence: [5, 6, 5, 6]}, {evidence: [5, 6, 7, 50]}]) {
    assert.equal(acceptComparison(m, {...h, ...bad}), false)
  }
  const original = structuredClone(h)
  assert.equal(acceptComparison(m, {...h, source: 'invented', question: 'invented', baseline: [],
    prompt: 'invented', trials: [{step: 82}]}), true)
  h.evidence.splice(0)
  const stored = m.purpose.hypothesis
  assert.deepEqual(stored, {...original, start: 13, trials: []})
  assert.equal(m.purpose.drives.understanding, 1)
  sample(m, 'walk', true)
  const plan = ambition(m, view, 'balanced')
  assert.equal(plan.goal.drive, 'understanding')
  assert.equal(plan.goal.progress, 1)
})

test('background comparisons need new measurements, can be contradicted, and never direct harm', async () => {
  const m = contrasting()
  const signal = new AbortController().signal
  const run = backgroundResearch(undefined, () => 100, () => true)
  assert.ok(run(m, view, signal))
  await new Promise(resolve => setImmediate(resolve))
  run(m, view, signal)
  const s = m.purpose, h = s.hypothesis
  assert.equal(h.source, 'local evidence')
  assert.deepEqual(h.trials, [])
  const goal = {drive: 'understanding'}
  assert.equal(relevance(m, view, goal, {key: h.a}), 'comparison')
  assert.equal(relevance({purpose: {hypothesis: {...h, metric: 'harm'}}}, view, goal, {key: h.a}), undefined)
  sample(m, h.a, true, {interrupted: true})
  sample(m, h.a, true, {unmeasured: true})
  sample(m, h.a, true, {decision: {safety: {}}})
  assert.deepEqual(h.trials, [])
  assert.equal(ambition(m, view, 'balanced').goal.drive, 'understanding')
  for (let i = 0; i < 3; i++) {
    sample(m, 'walk', false)
    sample(m, 'jump', true)
  }
  assert.equal(s.hypothesis, undefined)
  assert.equal(s.studies[0].verdict, 'Contradicted prediction')
  assert.equal(s.history[0].progress, 6)
  assert.ok(h.trials.every(t => t.step >= h.start))
  assert.equal(acceptComparison(m, {...h, expect: !h.expect}), false)
})

test('incomplete comparisons time out and unsupported guesses never become evidence', async () => {
  const m = contrasting()
  const h = await proposeHypothesis(m.purpose.evidence, undefined, null)
  assert.equal(acceptComparison(m, {...h, evidence: [1000]}), false)
  assert.equal(acceptComparison(m, h), true)
  for (let i = 0; i < 193; i++) sample(m, 'other', false)
  assert.equal(m.purpose.studies[0].verdict, 'Inconclusive')
  assert.equal(m.purpose.evidence.length, 128)
})

test('a fatal voluntary attempt is evidence of harm alone, both before and after a comparison opens', async () => {
  const m = contrasting()
  const die = () => learn(m, view, {action: {kind: 'walk'}, key: 'walk', inputs: [0, 1],
    decision: {focus: 'balanced'}}, 'death', null)
  const first = die()
  assert.ok('interrupted' in first && first.interrupted)
  const s = m.purpose
  assert.equal(s.evidence.length, 12)
  assert.equal(s.injuries.length, 1)
  const rows = comparisonEvidence(s)
  const {body} = hypothesisRequest(rows)
  const counts = JSON.parse(body.messages[1].content)
  assert.deepEqual(counts.map(c => c.counts), [{M5: 1}, {M5: 0}])
  const h = await proposeHypothesis(rows, undefined, null)
  assert.equal(h.metric, 'harm')
  assert.equal(h.expect, true)
  assert.equal(acceptComparison(m, h), true)
  sample(m, 'walk', false, {interrupted: true, result: 'interrupted'})
  assert.equal(s.hypothesis.trials.length, 0)
  const second = die()
  assert.deepEqual(s.hypothesis.trials, [{key: 'walk', value: true, step: second.step}])
  assert.equal(s.safe, 0)
  assert.equal(s.evidence.length, 12)
  const other = contrasting()
  const effect = await proposeHypothesis(other.purpose.evidence, undefined, null)
  assert.equal(acceptComparison(other, effect), true)
  sample(other, 'walk', false, {unmeasured: true, damage: 2})
  assert.equal(other.purpose.hypothesis.trials.length, 0)
})

test('a checkpoint reload preserves the learner and carries a project through sunrise exactly once', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-purpose-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const vault = openVault(root)
  const m = initial()
  const c = choose(m, view)
  learn(m, view, c, 'attempt', view)
  vault.record(m, view, c, view)
  const resumed = openVault(root).load()
  assert.equal(resumed.model.weights, m.model.weights)
  assert.deepEqual(resumed.purpose, m.purpose)
  assert.match(fs.readFileSync(path.join(root, 'Mind/Ambitions.md'), 'utf8'), /unfamiliar/)
  const next = {...view, day: 2}
  for (let i = 0; i < 2; i++) {
    const choice = choose(resumed, next)
    assert.equal(choice.goal.start, c.goal.start)
    learn(resumed, next, choice, 'attempt', next)
  }
  assert.equal(resumed.purpose.reflections.length, 1)
  assert.equal(resumed.purpose.reflections[0].continued, true)
})

test('a stalled range becomes an experiment, preserves free choices and requires previously unreached space', () => {
  const m = newMemory(27)
  let at = view
  const point = x => ({...view, pos: [x, 1, .5]})
  const move = (x, goal = undefined, rangeTest = false) => {
    const next = point(x), key = 'walk · dry, open view'
    const row = {step: ++m.steps, day: 1, kind: 'walk', key, effect: true, changes: [], reward: .125,
      decision: {focus: 'balanced', rangeTest}}
    recordPurpose(m, at, {key, action: {kind: 'walk'}, goal, decision: row.decision}, row, next)
    assert.equal(row.reward, .125)
    at = next
  }
  for (let i = 0; i < 96; i++) move(i % 4)
  assert.equal(m.reach.summary.plateau, true)
  const first = choose(m, at)
  assert.equal(first.decision.reserved, true)
  assert.ok(!first.decision.rangeTest)
  assert.match(first.goal.question, /beyond/)
  assert.equal(m.purpose.active.range, true)
  m.purpose.sinceFree = 0
  const choice = Array.from({length: 12}, () => choose(m, at)).find(c => c.decision.rangeTest)
  assert.ok(choice)
  assert.equal(choice.goal.pursuit, 'pursue')
  assert.ok(!choose(m, {...at, damage: 1}).decision.rangeTest)
  assert.ok(!choose(m, at, 'travel').decision.rangeTest)
  for (let i = 0; i < 6; i++) move(i % 4, choice.goal, i === 0)
  assert.equal(m.purpose.active.progress, 0)
  assert.equal(m.reach.trials[0].expanded, false)
  assert.equal(m.reach.trials[0].attempts, 6)
  move(2, choice.goal, true)
  move(3, choice.goal)
  move(4, choice.goal)
  assert.equal(m.purpose.active.progress, 0)
  move(5, choice.goal)
  assert.equal(m.reach.trials[1].expanded, true)
  assert.equal(m.purpose.history.at(-1).success, true)
  assert.equal(m.purpose.active, undefined)
})

test('range evidence leaves the observed reward and saved training return unchanged for an identical action', () => {
  const m = initial()
  const choice = choose(m, view)
  const prior = structuredClone(m)
  delete prior.reach
  const after = {...view, pos: [2.5, 1, .5]}
  const observed = learn(m, view, choice, 'attempt', after)
  const baseline = learn(prior, view, choice, 'attempt', after)
  assert.equal(observed.reward, baseline.reward)
  assert.deepEqual(m.model, prior.model)
})

test('learned route estimates affect competing directed choices, never a reserved draw or the training reward', () => {
  const m = {...newMemory(71), reach: undefined, routes: undefined, purpose: undefined}
  const end = {...view, pos: [2.5, 1, .5]}
  function observe(before, after, direction) {
    const key = direction === 'forward' ? 'walk · dry, open view' : 'walk back · dry, open view'
    const row = {step: ++m.steps, day: 1, kind: 'walk', key, effect: before !== after, changes: [],
      reward: .125, decision: {focus: 'balanced'}}
    recordPurpose(m, before, {key, action: {kind: 'walk', direction}, decision: row.decision}, row, after)
    assert.equal(row.reward, .125)
  }
  for (let i = 0; i < 96; i++) observe(view, view, 'back')
  observe(view, end, 'forward')
  observe(end, view, 'back')
  for (let i = 0; i < 50; i++) observe(view, view, 'back')
  assert.ok(m.reach.summary.plateau)
  m.purpose.sinceFree = 3
  assert.equal(choose(m, view).decision.route, undefined)
  m.purpose.sinceFree = 0
  // With equal predicted values and a working estimate for a departure,
  // the remembered opening can win over an observed dead end.
  m.model.trained = 40
  const trials = Array.from({length: 48}, () => choose(m, view))
  const guided = trials.filter(c => c.decision.rangeTest && !c.decision.exploring)
  assert.ok(guided.length > 0)
  for (const c of guided) {
    assert.equal(c.key, 'walk · dry, open view')
    assert.ok(c.decision.route.score > 0)
    assert.deepEqual(c.decision.route.evidence, [97])
  }
  const example = guided[0]
  const copy = structuredClone(m)
  delete copy.routes
  const observed = learn(m, view, example, 'Held movement controls', end)
  const ordinary = learn(copy, view, example, 'Held movement controls', end)
  assert.equal(m.reach.forecast.step, observed.step)
  assert.equal(observed.reward, ordinary.reward)
  assert.deepEqual(m.model, copy.model)
})
