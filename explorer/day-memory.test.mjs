import test from 'node:test'
import assert from 'node:assert/strict'
import { ask, candidates, chooseEvidence, dailyText, longText, measure, patterns, remember, reviewer, sorter } from './day-memory.mjs'
import { recallPattern } from './notebook.mjs'
import { beginStudy, researchRequest } from './science.mjs'
import { newMemory, learn, choose } from './mind.mjs'
import { awaitingReview, sunrise, reviewText, recordDay } from './review.mjs'

const signal = new AbortController().signal
const row = (day, step, kind = 'mine', effect = true) => ({day, step, tick: 10, kind, key: kind + ' hidden_name',
  effect, first: [], reason: 'secret journal prose', pos: [11, 22, 33], decision: {prediction: {effect: +!effect}}})
const today = () => measure(2, [row(2, 4), row(2, 5, 'mine', false), row(2, 6, 'use'), row(2, 7, 'pickup')])
const past = () => {
  const history = new Map()
  remember(history, measure(1, [row(1, 1, 'mine', false), row(1, 2, 'mine', false), row(1, 3, 'use')]))
  return history
}

test('the daily record separates inconclusive attempts and deaths from measured effects', () => {
  const s = measure(3, [{...row(3, 8), tick: 800, interrupted: true, result: 'death'},
    {...row(3, 9), interrupted: true}, {...row(3, 10), first: ['hidden_name'], damage: 2,
      conclusion: {verdict: 'Contradicted prediction'}}, {...row(3, 11), conclusion: {verdict: 'Inconclusive'}}])
  assert.equal(s.partial, true)
  assert.deepEqual([s.total, s.interrupted, s.deaths, s.discoveries, s.experiments, s.surprises], [4, 2, 1, 1, 1, 1])
  assert.deepEqual([s.groups[0].attempts, s.groups[0].effects, s.groups[0].hurt], [2, 2, 1])
  assert.throws(() => measure(3, [row(3, 6), row(3, 8)]), /Incomplete/)
  assert.throws(() => measure(3, [row(2, 4)]), /Incomplete/)
  assert.throws(() => measure(3, [row(3, 4), row(3, 4)]), /Incomplete/)
  assert.doesNotMatch(JSON.stringify(s), /secret journal prose|11,22,33/)
})

test('long-term memory requires distinct days, counts once and keeps contrary evidence', () => {
  const history = past()
  assert.deepEqual(patterns(history), [])
  const day = today()
  const note = dailyText(day, {keys: ['mine hidden_name'], sorted: false, reviewed: false}, history, false)
  assert.match(note, /1 of 2 attempts changed the target in view today.+0 of 2 attempts across 1 day /)
  assert.equal(note.match(/changed the target in view/g).length, 1)
  assert.match(note, /Step 4.+Step 5/)
  remember(history, day)
  remember(history, day)
  const pattern = history.get('mine hidden_name')
  assert.deepEqual([pattern.days, pattern.attempts, pattern.effects, pattern.hit, pattern.miss], [2, 4, 1, 4, 5])
  assert.equal(patterns(history).length, 2)
  assert.doesNotMatch(longText(history, [1, 2]), /pickup/)
  assert.match(longText(history, [1, 2]), /Step 4.+Step 5/)
  assert.ok(patterns(history, 1).length <= 1)
})

test('a first effect that completed a goal survives compression with the observed gain and step', () => {
  const records = ['a', 'b', 'c', 'd'].map((name, i) => ({...row(2, i + 1, 'craft'), key: 'craft [' + name + ' ·] [· ·]',
    changes: ['-1 ' + name, '+1 output_' + name], goal: {success: i >= 2}, decision: {effects: i === 3 ? 1 : 0}}))
  const summary = measure(2, records)
  assert.deepEqual(summary.gains.map(r => r.step), [3, 1])
  const text = dailyText(summary, {keys: ['craft [b ·] [· ·]']}, new Map(), false)
  assert.match(text, /output c · goal reached.+#Step 3/)
  assert.doesNotMatch(text, /output d/)
})

test('a brief links the actual retest, excluding off-topic steps, invalid citations and interrupted trials', () => {
  const study = {family: 'repeat', source: 'Day 1 review', origin: 1, start: 4, expect: true}
  const conclusion = {start: 4, steps: [4, 6], verdict: 'Contradicted prediction', findings: 'secret prose'}
  const measureCheck = (changes = {}) => measure(2, [{...row(2, 4), study}, row(2, 5, 'use'),
    {...row(2, 6), study, conclusion, ...changes}])
  const check = measureCheck()
  assert.deepEqual(check.retest, {day: 1, origin: 1, key: 'mine hidden_name', steps: [4, 6], effects: 2, matched: false})
  const note = dailyText(check, {keys: ['use hidden_name']}, past(), false)
  assert.match(note, /Step 1\|step 1.+2 of 2 attempts changed the target.+Step 4.+Step 6.+Neither matched/)
  assert.doesNotMatch(note, /secret prose/)
  for (const invalid of [{interrupted: true}, {conclusion: {...conclusion, steps: [4, 4]}},
    {conclusion: {...conclusion, steps: [5, 6]}}, {conclusion: {...conclusion, verdict: 'Inconclusive'}},
    {study: {...study, origin: 6}}, {study: {...study, source: 'Local sampler'}}]) {
    assert.equal(measureCheck(invalid).retest, undefined)
  }
})

test('a stopped step inside a later conclusion never creates a surprise or a queued follow-up', () => {
  const summary = measure(1, [{...row(1, 1, 'mine', false), result: 'Digging stopped'}, row(1, 2),
    {...row(1, 3), conclusion: {verdict: 'Contradicted prediction', steps: [1, 2, 3]}}])
  assert.deepEqual(summary.stopped, [1])
  assert.equal(summary.experiments, 0)
  assert.equal(summary.surprises, 0)
  assert.equal(summary.groups[0].attempts, 2)
  const options = candidates(summary, new Map(), [{key: summary.groups[0].key, origin: 1}])
  assert.ok(options.every(o => !o.origin))
})

test('a movement brief explains the same threshold the learner actually measured', () => {
  const m = newMemory(8)
  const view = {day: 1, tick: 10, blocks: [], drops: [], pos: [0, 3, 0], inventory: {}, wet: false, yaw: 0, health: 20}
  const moves = [0.37, 0.6].map(distance => {
    for (let i = 0; i < 100; i++) {
      const c = choose(m, view)
      if (c.action.kind === 'jump') return learn(m, view, c, 'Held movement controls', {...view, pos: [distance, 3, 0]})
    }
    throw Error('No jump sampled')
  })
  assert.deepEqual(moves.map(r => r.effect), [false, true])
  const note = dailyText(measure(1, moves), {keys: [moves[0].key]}, new Map(), false)
  assert.match(note, /1 of 2 attempts covered at least 0.6 blocks horizontally today/)
})

test('the reviewer chooses from tests within reach at dawn while the evidence sorter still sees other observations', async () => {
  const m = {...newMemory(7), steps: 5, dayMemory: {}, lab: undefined, calendar: undefined}
  const rows = [row(2, 4, 'mine'), {...row(2, 5, 'use'), key: 'use absent'}]
  for (const r of rows) recordDay(m, r)
  const view = {day: 3, blocks: [{name: 'hidden_name', distance: 1, pos: [0, 2, 1]}], inventory: {},
    health: 20, wet: false, drops: [], pos: [0, 2, 0]}
  sunrise(m, view)
  assert.equal(m.lab, undefined)
  const answer = await chooseEvidence(measure(2, rows), past(), m.calendar.pending, signal, async (model, options) => {
    if (model === sorter) {
      assert.deepEqual(options.map(o => o.key).sort(), ['mine hidden_name', 'use absent'])
      return [...options].reverse()
    }
    assert.deepEqual(options.map(o => o.key), ['mine hidden_name'])
    return options
  })
  assert.equal(answer.origin, 4)
  Object.assign(m.dayMemory, {day: 2, last: 5, origin: answer.origin, reviewed: answer.reviewed, key: answer.keys[0]})
  sunrise(m, {...view, blocks: [{name: 'absent', distance: 1, pos: [0, 2, 1]}]})
  assert.equal(m.calendar.recent.at(-1).followUp.origin, 5)
  assert.equal(m.calendar.recent.at(-1).followUp.reviewed, undefined)
})

test('both advisers receive only anonymous counts and can reference offered IDs only', async () => {
  const history = past(), summary = today()
  const offered = candidates(summary, history)
  const calls = []
  const consult = (model, options, signal) => ask(model, options, signal, async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat')
    assert.equal(init.redirect, 'error')
    const b = JSON.parse(init.body)
    assert.equal(b.model, model)
    assert.equal(b.stream, false)
    assert.equal(b.think, false)
    assert.doesNotMatch(init.body, /hidden_name|secret|minecraft|Step |11,22,33|mine |pickup|\.md/)
    const menu = JSON.parse(b.messages.at(-1).content)
    assert.equal(menu.length, 3)
    assert.equal(menu.some(r => r.earlier?.days), model === reviewer)
    const answer = model === sorter ? {first: 'C', second: 'B', third: 'A'} : {follow: 'B'}
    calls.push(model)
    return Response.json({message: {content: JSON.stringify(answer)}})
  })
  const result = await chooseEvidence(summary, history, [], signal, consult)
  assert.deepEqual(calls, [sorter, reviewer])
  assert.deepEqual(result.keys, [offered[1].key, offered[2].key, offered[0].key])
  assert.ok(result.sorted && result.reviewed)
  assert.equal(result.origin, undefined)
})

test('malformed replies, invented IDs and duplicate IDs fall back, cancellation stays cancelled', async () => {
  for (const output of ['bad', '{"follow":"Z"}', '{"first":"A","second":"A","third":"A"}',
    '{"first":"A","second":"B","third":"C","text":"new claims"}']) {
    const invalid = (model, options, signal) => ask(model, options, signal, async () => Response.json({message: {content: output}}))
    const selection = await chooseEvidence(today(), past(), [], signal, invalid)
    assert.equal(selection.sorted, false)
    assert.equal(selection.reviewed, false)
    assert.equal(new Set(selection.keys).size, 3)
  }
  const offline = async () => { throw Error('offline') }
  await assert.rejects(chooseEvidence(today(), past(), [], AbortSignal.abort(), offline), /abort/i)
  const fallback = await chooseEvidence(today(), past(), [], signal, offline)
  assert.deepEqual(fallback.keys, candidates(today(), past()).map(r => r.key))
})

test('a sunrise selection only ranks a pending observed trial and yields to live feasibility and safety', () => {
  const view = {day: 3, tick: 0, blocks: [{name: 'hidden_name', distance: 1, pos: [0, 2, 0]}],
    inventory: {}, health: 20, wet: false, drops: [], pos: [0, 2, 1], yaw: 0}
  const first = {origin: 4, control: 'mine', key: 'mine hidden_name', prior: true}
  const second = {origin: 6, control: 'use', key: 'use hidden_name', prior: true}
  const current = {day: 2, last: 7, origin: 6, reviewed: true, key: second.key}
  const m = () => ({...newMemory(49), lab: undefined, steps: 10, calendar: {pending: [first, second], recent: [{day: 2, last: 7}]},
    dayMemory: {...current}})
  const state = m()
  sunrise(state, {...view, damage: 2})
  assert.equal(state.lab, undefined)
  sunrise(state, {...view, blocks: []})
  assert.equal(state.lab, undefined)
  sunrise(state, view)
  assert.equal(state.lab.active.origin, 6)
  assert.equal(state.calendar.recent[0].followUp.reviewed, true)
  assert.equal(state.model.trained, 0)
  assert.match(reviewText({...today(), stats: {}, labels: [], gains: [], lessons: [], ...state.calendar.recent[0]}), /Qwen3 8B selected/)
  for (const override of [{origin: 5}, {key: 'place fake against target'}, {reviewed: false}, {last: 999}]) {
    const untrusted = m()
    Object.assign(untrusted.dayMemory, override)
    sunrise(untrusted, view)
    assert.equal(untrusted.lab.active.origin, 4)
  }
  const delayed = m()
  delayed.dayMemory.day = 1
  sunrise(delayed, view)
  assert.equal(awaitingReview(delayed), true)
  assert.equal(delayed.lab, undefined)
  delayed.steps = 47
  sunrise(delayed, view)
  assert.equal(delayed.lab.active.origin, 4)
})

test('matching prior days inform the next study with bounded counts and no private context', async () => {
  const history = past()
  remember(history, today())
  const info = {rows: [...history.values()]}
  assert.equal(recallPattern(info, {family: 'collect', item: 'hidden_name'}), undefined)
  const memory = {...newMemory(3), lab: undefined, dayMemory: info, steps: 7}
  const view = {blocks: [{name: 'hidden_name', pos: [1, 1, 1], distance: 1}], inventory: {}, drops: []}
  const sent = []
  await beginStudy(memory, view, signal, async options => {
    const index = options.findIndex(o => o.family === 'surface')
    sent.push({body: researchRequest(options, null).body, index})
    return {index, question: '', expect: false, reflection: ''}
  })
  assert.equal(sent.length, 1)
  const {body, index} = sent[0]
  assert.doesNotMatch(JSON.stringify(body), /hidden_name|secret|Step 4/)
  assert.deepEqual(JSON.parse(body.messages[1].content).menu[index].acrossDays, {days: 2, trials: 4, effects: 1})
  assert.deepEqual(memory.lab.active.pattern, {days: 2, attempts: 4, effects: 1, last: 5})
})
