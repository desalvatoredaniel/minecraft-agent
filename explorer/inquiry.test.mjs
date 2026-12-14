import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { encode, predict, unpack } from './brain.mjs'
import { agreement, earlierRuns, applyRuns, openQuestion, observeRun, observeMotion, finishMotion,
  context, motionOpen, priorTrial, keepEvidence, settled, studyTrials } from './inquiry.mjs'
import { newMemory, choose, learn, canTest } from './mind.mjs'
import { questions, beginStudy } from './science.mjs'
import { previousGoals, purpose } from './goals.mjs'
import { layouts, layoutKey, opportunities } from './layouts.mjs'
import { recordDay, sunrise } from './review.mjs'
import { backgroundResearch } from './run.mjs'
import { measure } from './day-memory.mjs'
import { openVault } from './vault.mjs'
import { thoughtLine } from '../watch/hud.js'

const block = {name: 'z', pos: [0, 2, -1], distance: 1, face: [0, 0, 1]}
const empty = {day: 3, tick: 100, pos: [0, 2, 0], health: 20, yaw: 0, wet: false, blocks: [], drops: [], inventory: {}}
const view = {...empty, blocks: [block]}
const act = (kind, testing = false) => ({
  action: {kind, target: block}, key: kind + ' z', inputs: encode(kind, []), reason: 'trial',
  decision: {matching: testing, testing, prediction: {effect: .9, value: 0, gain: .5}},
  study: testing ? {family: 'surface'} : undefined
})

test('agreement parks the actual test including paraphrases and morning repeats, while free trials can reopen it', () => {
  const m = newMemory(1)
  const q = {family: 'repeat', key: 'use z', limit: 2, origin: 1, trials: []}
  for (let i = 0; i < agreement; i++) {
    const r = learn(m, view, act('use'), 'No visible response', view)
    recordDay(m, r)
  }
  assert.equal(settled(m, q.key), true)
  assert.equal(canTest(q, view, m), false)
  assert.ok(!questions(m, view).some(o => o.family === 'use' || o.key === q.key))
  sunrise(m, {...view, day: 4})
  assert.ok(!m.lab?.active)
  const free = Array.from({length: 200}, () => choose(m, view)).find(c => c.key === q.key)
  assert.ok(free && !free.decision.testing)
  m.lab = {history: [{family: 'use', object: 'z', question: 'A different wording?', finished: m.steps}]}
  learn(m, view, free, 'An interface opened', view)
  assert.equal(canTest(q, view, m), true)
  assert.ok(questions(m, view).some(o => o.family === 'use' || o.origin === m.steps))
  assert.equal(m.trials['use z'].run, 1)
})

test('being interrupted cannot either settle a question or supply new data for a stale one', () => {
  const m = newMemory(93)
  m.lab = {history: [], active: {family: 'surface', start: 1, object: 'z', question: 'Change?', trials: [], limit: 3}}
  const rows = []
  for (let i = 0; i < 9; i++) {
    const row = learn(m, view, act('mine', !i), 'Digging stopped', {...view, digStop: 'sound'})
    recordDay(m, row)
    rows.push(m.recent.at(-1))
  }
  assert.equal(rows[0].conclusion.verdict, 'Inconclusive')
  assert.deepEqual(rows[0].conclusion.steps, [])
  assert.equal(rows[0].stopCause, 'sound')
  assert.ok(rows.every(r => r.unmeasured))
  assert.equal(predict(unpack(m.model), act('mine').inputs).effect, .5)
  assert.equal(m.trials['mine z'].since.attempts, 9)
  assert.equal(studyTrials(m.trials)['mine z'].attempts, 0)
  assert.equal(m.calendar.today.candidates.length, 0)
  assert.equal(m.calendar.today.completed, 0)
  assert.equal(measure(3, rows).groups.length, 0)
  assert.equal(settled(m, 'mine z'), false)
  assert.ok(!questions(m, view).some(q => q.family === 'repeat'))
  m.steps += 32
  assert.ok(openQuestion(m, 'mine z'))
  m.lab.history[0].verdict = 'Measured'
  assert.ok(!openQuestion(m, 'mine z'))
  learn(m, view, act('mine'), 'Target changed in view', empty)
  assert.ok(openQuestion(m, 'mine z'))
  assert.equal(studyTrials(m.trials)['mine z'].effects, 1)
})

test('the checkpoint upgrade uses measured chronological events once, without touching weights or attempt counters', () => {
  const m = newMemory(19), key = 'mine z'
  m.steps = 12
  m.model.start = 3
  m.trials[key] = {attempts: 12, effects: 0, last: 12}
  const rows = Array.from({length: 15}, (_, i) => ({key, step: i + 1, effect: false, result: 'Digging attempted',
    interrupted: false, unmeasured: false}))
  rows[2].result = 'Digging stopped at time limit'
  rows[3].interrupted = true
  rows[4].unmeasured = true
  rows[5].effect = true
  rows[10].result = 'Target no longer visible or in reach'
  rows.splice(7, 0, rows[6])
  m.calendar = {pending: [{origin: 3}, {origin: 6}], today: {candidates: [{origin: 5}, {origin: 11}]}}
  const original = structuredClone(m.model)
  const data = earlierRuns(m, rows)
  applyRuns(m, data)
  assert.deepEqual(m.model, original)
  assert.deepEqual(m.calendar.pending, [{origin: 6}])
  assert.deepEqual(m.calendar.today.candidates, [])
  assert.equal(m.trials[key].attempts, 12)
  assert.deepEqual(m.trials[key].observed, {attempts: 6, effects: 1, last: 12})
  assert.equal(m.trials[key].run, -5)
  observeRun(m.trials[key], false, 13)
  applyRuns(m, data)
  assert.ok(settled(m, key))
  assert.equal(earlierRuns(m, rows), undefined)
  observeRun(m.trials[key], true, 14)
  assert.ok(openQuestion(m, key))
})

test('with no open question there is no adviser call, and changed travel evidence reopens the relevant test', async () => {
  const m = newMemory(3)
  const scene = context(empty)
  m.lab = {history: []}
  m.steps = 80
  for (const family of ['compare', 'survey']) {
    for (const finished of [1, 40]) finishMotion(m.lab, {family, scene, finished, verdict: 'Measured', trials: [{scene}]}, false)
  }
  const ctl = new AbortController()
  let calls = 0
  const research = backgroundResearch(async () => { calls++ })
  assert.deepEqual(questions(m, empty), [])
  assert.equal(research(m, empty, ctl.signal), false)
  await beginStudy(m, empty, ctl.signal, async () => { calls++; throw Error('Empty menu') })
  assert.equal(calls, 0)
  assert.ok(questions(m, view).some(q => q.family === 'compare'))
  assert.ok(questions(m, {...empty, wet: true}).some(q => q.family === 'survey'))
  for (const kind of ['walk', 'jump', 'walk', 'jump']) observeMotion(m, empty, {kind, distance: kind === 'walk' ? 0 : 2})
  assert.deepEqual(questions(m, empty).map(q => q.family), ['compare'])
  observeMotion(m, empty, {newRegion: true})
  assert.ok(questions(m, empty).some(q => q.family === 'survey'))
  m.lab.history.push({finished: 75})
  assert.equal(research(m, empty, ctl.signal), false)
  m.steps++
  assert.equal(research(m, empty, ctl.signal), true)
  assert.equal(calls, 1)
})

test('small reversals inside the observed movement threshold settle until a control actually moves farther', () => {
  const m = newMemory(8)
  const scene = context(empty)
  m.lab = {history: []}
  m.steps = 120
  const available = () => questions(m, empty).some(q => q.family === 'compare')
  // Recorded comparison ranges from Day 57. Swapping the winner among
  // tiny displacements should not keep reopening the comparison.
  const first = {family: 'compare', scene, finished: 1, verdict: 'Measured',
    trials: [.4, 0, 0, 0].map(distance => ({distance, scene}))}
  finishMotion(m.lab, first, false)
  const next = {...first, finished: 40, trials: [.4, 0, 0, .51].map(distance => ({distance, scene}))}
  finishMotion(m.lab, next, true)
  assert.deepEqual(next.trials.map(t => t.distance), [.4, 0, 0, .51])
  assert.equal(available(), false)
  const compare = (jump, extra = {}) => {
    for (const kind of ['walk', 'jump', 'walk', 'jump']) {
      observeMotion(m, empty, {kind, distance: kind === 'jump' ? jump : .4, ...extra})
    }
  }
  compare(.57)
  compare(0)
  for (const extra of [{unmeasured: true}, {interrupted: true}, {beforeDamage: 1}, {decision: {encounter: true}}]) compare(1.5, extra)
  assert.equal(available(), false)
  compare(.6)
  assert.equal(available(), true)
})

test('incomplete travel studies pause in the original scene without becoming evidence', () => {
  const m = newMemory(7)
  const scene = context(empty)
  m.lab = {history: [{family: 'survey', verdict: 'Inconclusive', finished: 100, scene}]}
  m.steps = 125
  const available = v => motionOpen(m, 'survey', context(v))
  assert.equal(available(empty), false)
  assert.equal(available({...empty, wet: true}), true)
  m.steps = 132
  assert.equal(available(empty), true)
  assert.equal(m.lab.motion, undefined)
})

test('out of layouts means no invented project or empty study until a new option is available', () => {
  function learner() {
    const m = newMemory(13)
    m.steps = 50
    m.model.trained = 50
    m.goals = previousGoals(m, [{step: 7, day: 2, kind: 'mine', key: 'mine x', effect: true, changes: ['+1 z']}])
    return m
  }
  const v = {...view, inventory: {z: 1}}
  const mark = m => {
    for (const grid of layouts(v.inventory)) m.trials[layoutKey(grid)] = {since: {attempts: 1, effects: 0}}
  }
  const m = learner()
  assert.equal(opportunities(m, v.inventory, 2).get('z'), 1)
  const first = questions(m, v).find(q => q.family === 'combine')
  assert.equal(first.limit, 1)
  assert.equal(purpose(m, v, 'balanced', false, false).kind, 'mix')
  mark(m)
  assert.equal(canTest(first, v, m), false)
  assert.equal(questions(m, v).some(q => q.family === 'combine'), false)
  const c = choose(m, v)
  assert.equal(c.goal.stage, 'exhausted')
  assert.equal(c.goal.pursuit, 'explore')
  learn(m, v, c, 'no output', v)
  assert.equal(m.goals.active, undefined)
  assert.equal(m.goals.history[0].success, false)
  assert.equal(m.goals.history[0].exhausted, true)
  const u = learner()
  mark(u)
  assert.equal(purpose(u, v, 'balanced', false, false), undefined)
  u.steps += 10
  assert.equal(purpose(u, {...v, inventory: {z: 2}}, 'balanced', false, false).kind, 'mix')
  assert.ok(opportunities(u, {z: 1, x: 1}, 2).has('z'))
  u.grids = {z: {side: 3}}
  assert.equal(questions(u, v).find(q => q.family === 'combine').side, 3)
})

test('a settled key and a tested layout survive eviction from the working table and a later result reopens the key', () => {
  const m = newMemory(38)
  const key = 'use z'
  const layout = layoutKey(['x', null, null, null])
  m.steps = 1025
  m.trials[key] = {last: 1, run: -6, observed: {last: 1, attempts: 6, effects: 0}}
  for (let i = 1; i < 1024; i++) m.trials['use z' + i] = {last: i + 1}
  applyRuns(m, earlierRuns(m, [{key: layout, kind: 'craft', step: 20, effect: false, result: 'no output'}]))
  learn(m, view, act('mine'), 'Target changed in view', empty)
  assert.equal(Object.keys(m.trials).length, 1024)
  assert.equal(m.trials[key], undefined)
  assert.equal(settled(m, key), true)
  const reloaded = JSON.parse(JSON.stringify(m))
  assert.equal(opportunities(reloaded, {x: 1}, 2).size, 0)
  assert.equal(studyTrials(reloaded.trials, reloaded.pastTrials)[key].attempts, 6)
  learn(reloaded, view, act('use'), 'An interface opened', view)
  assert.equal(priorTrial(reloaded, key).observed.attempts, 7)
  assert.equal(reloaded.pastTrials[key], undefined)
  assert.ok(openQuestion(reloaded, key))
  const past = {}
  for (let i = 1; i <= 4096; i++) past['use m' + i] = [i, 1, 0, -1, 0]
  keepEvidence({pastTrials: past}, 'use m4097', {observed: {attempts: 1, effects: 0, last: 4097}})
  assert.equal(Object.keys(past).length, 4096)
  assert.equal(past['use m1'], undefined)
})

test('a stopped layout is still available, a tested one cannot consume another discovery slot', () => {
  const m = newMemory(54), v = {...empty, inventory: {x: 1}}
  const grid = ['x', null, null, null], key = layoutKey(grid)
  const c = {key, reason: 'trial', inputs: encode('craft', []), action: {kind: 'craft', grid}, decision: {}}
  learn(m, v, c, 'Layout stopped to recover', v)
  assert.ok(opportunities(m, v.inventory, 2).has('x'))
  learn(m, v, c, 'no output', v)
  assert.equal(opportunities(m, v.inventory, 2).size, 0)
})

test('the vault links the last completed result, preserves the hold on reload and shows ordinary actions as free', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-inquiry-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const vault = openVault(root), m = vault.load()
  m.lab = {history: []}
  const c = act('mine')
  for (let i = 0; i <= agreement; i++) {
    learn(m, view, c, i < agreement ? 'Digging attempted' : 'Digging stopped', view)
    vault.record(m, view, c, view)
  }
  const reload = openVault(root).load()
  assert.ok(settled(reload, 'mine z'))
  const notes = name => fs.readFileSync(path.join(root, name + '.md'), 'utf8')
  assert.match(notes('Questions'), /Set aside for now[\s\S]*mine z · no effect · .*#Step 6/)
  vault.show(reload, 'Exploring', view, choose(reload, view))
  assert.match(notes('Thinking'), /## Free exploration/)
  assert.match(notes('Learning'), /Digging stopped/)
})

test('the broadcast shows a whole recorded observation and preserves genuine questions', () => {
  const reason = 'I walked at least 0.6 blocks on 2 of 7 earlier tries. I’m sampling an action.'
  assert.equal(thoughtLine({reason}), reason.split('. I')[0] + '.')
  assert.equal(thoughtLine({reason, study: {question: 'Any difference?'}}), 'Any difference?')
  assert.equal(thoughtLine({reason, goal: {pursuit: 'pursue', question: 'Can I repeat it?'}}), 'Can I repeat it?')
  const heard = choose(newMemory(17), {...empty, contact: {source: 'heard', age: 0, offset: -93}})
  assert.match(thoughtLine(heard), /sound about 90° to my right\./)
})
