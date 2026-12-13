import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { newMemory, choose, learn, largeLayouts } from './mind.mjs'
import { sunrise, recordDay, reviewText, pastDays } from './review.mjs'
import { questions } from './science.mjs'
import { train, encode } from './brain.mjs'

const view = {blocks: [{name: 'symbol', distance: 1, pos: [0, 2, 0]}], inventory: {a: 9}, creatures: [],
  health: 20, wet: false, pos: [0, 2, 1], yaw: 0, drops: [], tick: 23980, day: 2}
function select(memory, kind) {
  for (let i = 0; i < 300; i++) {
    const c = choose(memory, view)
    if (c.action.kind === kind) return c
  }
  throw Error('No ' + kind)
}

test('the larger grid is discoverable only from a successful use observation with a reachable target', () => {
  const m = newMemory(19)
  const first = select(m, 'use')
  assert.equal(first.key, 'use symbol')
  learn(m, view, first, 'An interface opened', view)
  assert.equal(m.grids, undefined)
  assert.equal(questions(m, view).find(q => q.family === 'combine').side, 2)
  learn(m, view, first, 'Opened a 3×3 grid', view)
  assert.equal(m.grids.symbol.side, 3)
  assert.equal(questions(m, view).find(q => q.family === 'combine').side, 3)
  assert.ok(Array.from({length: 100}, () => choose(m, view)).some(c => c.action.grid?.length === 9))
  const gone = {...view, blocks: []}
  assert.ok(Array.from({length: 40}, () => choose(m, gone)).every(c => c.action.grid?.length !== 9))
})

test('nine-cell discovery samples diverse stock-limited arrangements including complete grids without recipes', () => {
  const layouts = [...largeLayouts({a: 2, b: 1, x: 9}, 37)]
  assert.ok(layouts.some(g => g.every(v => v === 'x')))
  assert.ok(layouts.some(g => new Set(g.filter(Boolean)).size === 3))
  assert.ok(layouts.every(g => g.length === 9 && g.filter(x => x === 'a').length <= 2 && g.filter(x => x === 'b').length <= 1))
  assert.equal(layouts.length, new Set(layouts.map(g => g.join())).size)
  assert.deepEqual(layouts, [...largeLayouts({a: 2, b: 1, x: 9}, 37)])
})

test('a day review rehearses real observations once, selects a feasible retry, and never counts practice as play', () => {
  const m = newMemory(26)
  const c = select(m, 'use')
  const row = learn(m, view, c, 'Opened a 3×3 grid', view)
  recordDay(m, row)
  recordDay(m, row)
  const weights = m.model.weights
  const next = {...view, tick: 1, day: 3}
  sunrise(m, next)
  assert.equal(m.calendar.recent.length, 1)
  const summary = m.calendar.recent[0]
  assert.equal(summary.total, 1)
  assert.equal(summary.practiced, 1)
  assert.equal(m.lab.active.origin, row.step)
  assert.equal(m.lab.active.source, 'Day 2 review')
  assert.match(reviewText(summary), /Opened a 3×3 grid/)
  assert.notEqual(m.model.weights, weights)
  assert.equal(m.model.trained, 1)
  const resumed = structuredClone(m)
  sunrise(resumed, next)
  assert.deepEqual(resumed, m)
})

test('a follow-up waits for recovery and cannot select a target that disappeared', () => {
  const m = newMemory(9)
  const row = learn(m, view, select(m, 'mine'), 'Target changed in view', view)
  recordDay(m, row)
  const next = {...view, day: 3}
  sunrise(m, {...next, damage: 1})
  sunrise(m, {...next, blocks: []})
  assert.equal(m.lab?.active, undefined)
  sunrise(m, next)
  assert.equal(m.lab.active.key, row.key)
})

test('morning rehearsal spans the day, keeps delayed returns, and survives a checkpoint without adding observations', () => {
  let memory = newMemory(6)
  for (let step = 1; step <= 320; step++) {
    const death = step === 1
    const row = {step, tick: (step - 1) * 75, day: 4, key: 'mine symbol' + step, kind: 'mine', effect: !death,
      interrupted: death, result: death ? 'death' : 'Target changed in view',
      decision: {prediction: {effect: .35}}, damage: death ? 3 : 0}
    memory.steps++
    train(memory.model, encode('mine', ['object' + step]), {step, terminal: death, harm: death, reward: death ? -5 : .2,
      effect: row.effect, gain: false})
    recordDay(memory, row)
    if (step === 137) memory = JSON.parse(JSON.stringify(memory))
    assert.ok(memory.calendar.today.examples.length <= 32)
  }
  assert.equal(memory.model.replay.some(r => r.step === 1), false)
  const early = memory.calendar.today.examples.find(r => r.step === 2)
  assert.ok(early.sample.value > .2, 'retain the discounted return, not only the immediate reward')
  const old = structuredClone(memory.model)
  sunrise(memory, {...view, day: 5})
  const summary = memory.calendar.recent.at(-1)
  assert.equal(summary.practiced, 32)
  assert.ok(summary.practiceSteps.includes(1))
  assert.equal(new Set(summary.practiceSteps.map(step => Math.floor((step - 1) / 40))).size, 8)
  assert.deepEqual(memory.model.replay, old.replay)
  assert.equal(memory.model.trained, 320)
  assert.notEqual(memory.model.weights, old.weights)
  assert.match(reviewText(summary), /35%.+319 attempts/)
  assert.doesNotMatch(reviewText(summary), /1 deaths/)
  const once = JSON.stringify(memory)
  sunrise(memory, {...view, day: 5})
  assert.equal(JSON.stringify(memory), once)
})

test('a retest closes the earlier review with the measured result and an interrupted test is inconclusive', () => {
  for (const hurt of [false, true]) {
    const m = newMemory(26)
    const row = learn(m, view, select(m, 'use'), 'Opened a 3×3 grid', view)
    recordDay(m, row)
    const next = {...view, day: 3, tick: 1}
    sunrise(m, next)
    for (let i = 0; i < 2 && m.lab.active; i++) {
      const attempt = select(m, 'use')
      const result = learn(m, next, attempt, 'No visible response', {...next, damage: hurt ? 2 : 0})
      recordDay(m, result)
      if (!i) assert.deepEqual(result.review, {day: 2, questions: 0, surprises: 0, practiced: 1})
      else assert.equal(result.review, undefined)
    }
    const {followUp} = m.calendar.recent[0]
    assert.equal(followUp.finished, m.steps)
    assert.equal(followUp.verdict, hurt ? 'Inconclusive' : 'Contradicted prediction')
    assert.match(reviewText(m.calendar.recent[0]), hurt ? /stopped the study/ : /0 of 2 replications/)
    assert.equal(m.calendar.today.questions, Number(!hurt))
  }
})

test('the review distinguishes injuries before a response from harm during it, and avoids duplicate lessons', () => {
  const m = newMemory(3)
  for (const step of [1, 2, 3]) {
    recordDay(m, {day: 1, step, kind: 'walk', key: 'walk', decision: {safety: {cause: 'hurt'}},
      damage: step === 3 ? 1 : 0, beforeDamage: 2, airChange: step === 1 ? 3 : 0,
      conclusion: {verdict: 'Contradicted prediction', question: 'Which way?', findings: 'Measured.'}})
  }
  sunrise(m, {...view, day: 2})
  const book = m.calendar.recent[0]
  assert.equal(book.damage, 7)
  assert.equal(book.stats.walk.harm, 1)
  assert.equal(book.lessons.length, 1)
  assert.equal(book.questions, 3)
  assert.equal(book.practiced, 0)
  assert.match(reviewText(book), /relief on 1 of 3 tries/)
})

test('a running review upgrades only on matching recorder evidence and never re-trains or rewrites the old weights', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-calendar-'))
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}))
  const base = path.join(dir, 'runs/explorer/recordings/Day 00002')
  fs.mkdirSync(base, {recursive: true})
  const m = newMemory(3)
  const steps = []
  for (const i of [1, 2, 3]) {
    const choice = choose(m, view)
    const row = learn(m, view, choice, 'Measured', {...view, damage: i === 1 ? 1 : 0})
    recordDay(m, row)
    steps.push(JSON.stringify({type: 'end', data: row}) + '\n')
  }
  delete m.calendar.edition
  delete m.calendar.today.recovery
  const previous = structuredClone(m)
  const file = path.join(base, 'events.jsonl')
  fs.writeFileSync(file, steps[0] + steps[2])
  assert.equal(pastDays(dir, m), undefined)
  fs.writeFileSync(file, steps.join('') + '{"type":"end"')
  const revised = pastDays(dir, m)
  assert.equal(revised.today.total, 3)
  assert.ok(revised.today.recovery)
  assert.deepEqual(m, previous)
  assert.equal(pastDays(dir, {...m, calendar: revised}), undefined)
})
