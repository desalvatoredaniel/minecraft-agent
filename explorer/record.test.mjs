import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { recorder, audience, captureDir } from './record.mjs'
import { story, shot } from './story.mjs'

test('a game sunrise seals the earlier day exactly once and does not split a single action', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-days-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const pending = []
  const capture = audience(recorder(root, day => pending.push(day)))
  const choice = {key: 'walk', action: {kind: 'walk'}}
  for (const [steps, day] of [[0, 5], [1, 6], [2, 6], [3, 7]]) {
    capture.publish({steps, model: {weights: 'never-save'}}, 'live', {day}, choice)
    capture.publish({steps: steps + 1}, 'live', {day: day + 1}, choice, {step: steps + 1, day})
  }
  capture.close()
  assert.deepEqual(pending, [5, 6])
  const log = fs.readFileSync(path.join(captureDir(root, 5), 'events.jsonl'), 'utf8')
  assert.doesNotMatch(log, /never-save/)
  assert.deepEqual(log.trim().split('\n').map(row => JSON.parse(row).type), ['begin', 'end'])
})

const frame = (t, type, data) => ({t, type, data})
test('a cut keeps the correct starting hotbar, air, food and subsequent damage, never a stale session', () => {
  const initial = {health: 19, air: 13, food: 16, selected: 2, slots: [null, null, {name: 'a', count: 4}]}
  const hit = {...initial, health: 15, air: 8}
  const log = [frame(0, 'reset', {}), frame(10, 'hud', {health: 2}), frame(100, 'reset', {version: 'current'}),
    frame(110, 'pose', {pos: [1, 2, 3]}), frame(130, 'column', {x: 0, z: 0, id: 'view'}),
    frame(140, 'hud', initial), frame(3200, 'begin', {step: 5}), frame(3300, 'hud', hit),
    frame(3900, 'end', {step: 5}), frame(6800, 'pose', {pos: [0, 2, 3]})]
  const cut = shot(log, 5)
  assert.deepEqual(cut.hud, initial)
  assert.deepEqual(cut.updates.filter(e => e.type === 'hud').map(e => e.data), [hit])
  assert.equal(shot(log.filter(e => e.data !== initial), 5).hud, undefined)
})
test('a cut reconstructs earlier terrain, including negative coordinates, unloads and reconnects', () => {
  const events = [
    frame(0, 'reset', {version: 'old'}), frame(10, 'column', {x: 0, z: 0, id: 'stale'}),
    frame(100, 'reset', {version: 'current'}), frame(120, 'pose', {pos: [-3, 65, 4]}),
    frame(130, 'column', {x: -16, z: 0, id: 'active'}), frame(140, 'column', {x: 0, z: 0, id: 'gone'}),
    frame(150, 'removeColumn', {x: 0, z: 0}),
    frame(200, 'block', {pos: [-1, 63, 0], stateId: 2}), frame(201, 'block', {pos: [-1, 63, 0], stateId: 0}),
    frame(3200, 'begin', {step: 5}), frame(3500, 'block', {pos: [-1, 63, 0], stateId: 4}),
    frame(4100, 'end', {step: 5}), frame(6500, 'pose', {pos: [-2, 65, 5]}),
    frame(8000, 'reset', {version: 'future'})
  ]
  const clip = shot(events, 5)
  assert.equal(clip.version, 'current')
  assert.deepEqual(clip.columns.map(c => c.id), ['active'])
  assert.equal(clip.blocks[0].stateId, 0)
  assert.deepEqual(clip.updates.map(r => r.type), ['begin', 'block', 'end'])
  assert.throws(() => shot(events, 10), /Incomplete/)
})

test('the episode includes verified repeat results, a disproved hypothesis and a script tied to real steps', () => {
  const events = []
  for (let step = 1; step <= 5; step++) {
    const grid = ['x', null, null, null]
    const pos = [step, 1, 0]
    const success = step === 2 || step === 4
    const row = {step, day: 2, tick: step * 200, key: 'craft [x ·] [· ·]', grid, kind: 'craft', first: [],
      effect: success, distance: 1, pos, changes: success ? ['-1 x', '+1 y'] : [],
      result: success ? 'crafted 1 y' : 'no output', decision: {trained: step + 1, effects: step > 2 ? 1 : 0}}
    if (step === 3) Object.assign(row, {
      study: {family: 'combine', start: 3},
      conclusion: {question: 'Will this work?', start: 3, findings: '0 in 1 trial.', verdict: 'Contradicted prediction'}
    })
    events.push(frame(step * 1500, 'begin', {step, pos}), frame(step * 1500 + 900, 'end', row))
  }
  const plan = story(events, 2)
  assert.ok(plan.partial)
  assert.equal(plan.trained, 5)
  assert.equal(plan.recipes, 1)
  assert.deepEqual(plan.scenes.find(s => s.tag === 'A second test').sources, [2, 4])
  assert.equal(plan.scenes.find(s => s.tag === 'My guess was wrong').detail, '0 in 1 trial.')
  assert.ok(plan.scenes.every(s => s.voice && s.sources.includes(s.step)))
  assert.throws(() => story(events, 3), /No completed steps/)
})

test('diary narration names the actual finding and evidence skips off-topic actions in older and newer recordings', () => {
  const events = []
  for (let step = 1; step <= 4; step++) {
    const pos = [1, 1, 2]
    const row = {day: 3, step, kind: step === 3 ? 'swim' : 'craft', grid: ['ink', null, null, null], pos,
      key: step === 3 ? 'swim' : 'craft [ink ·] [· ·]', effect: false, first: [], changes: [], distance: 0,
      result: 'no output', study: {start: 1, family: 'combine', test: 'Try layouts using ink', count: Math.min(step - 1, 2)}}
    if (step === 4) row.conclusion = {start: 1, verdict: 'Contradicted prediction',
      question: 'Will ink yield anything?', findings: '0 of 3 layouts produced an item.'}
    events.push(frame(step * 1000, 'begin', {step, pos}), frame(step * 1000 + 300, 'end', row))
  }
  const study = () => story(events, 3).scenes.find(s => s.tag === 'My guess was wrong')
  assert.deepEqual(study().sources, [1, 2, 4])
  assert.equal(study().voice, 'None of my 3 ink layouts worked.')
  events.at(-1).data.conclusion.steps = [1, 2, 4]
  for (const r of events.filter(r => r.type === 'end')) delete r.data.study.count
  assert.deepEqual(study().sources, [1, 2, 4])
})

test('episodes show the chosen goal and only count measured outcomes toward the closing tally', () => {
  const events = []
  const question = 'Can I hold both x and y?'
  for (const step of [1, 2, 3, 4]) {
    const pos = [step, 2, 3]
    const goal = {start: 1, question, pursuit: step === 2 ? 'explore' : 'pursue', note: 'Looking for y'}
    if (step === 3) Object.assign(goal, {success: true, outcome: 'I observed both items together in my inventory.'})
    const row = {day: 3, step, kind: 'walk', pos, key: 'walk', effect: true, first: [], changes: [], distance: 1,
      result: 'Held movement controls', goal: step <= 3 ? goal : undefined}
    events.push(frame(step * 1000, 'begin', {step, pos}), frame(step * 1000 + 300, 'end', row))
  }
  const book = story(events, 3)
  assert.equal(book.scenes[0].headline, question)
  assert.deepEqual(book.scenes.find(s => s.tag === 'My goal').sources, [1, 3])
  assert.equal(book.scenes.at(-1).headline, 'I reached 1 goal.')
})

test('a film cites six measured moves and cannot call a stopped dig a failed experiment', () => {
  const events = []
  for (let step = 1; step <= 8; step++) {
    const pos = [step, 3, 1]
    const kind = step === 2 ? 'mine' : 'walk'
    const row = {step, day: 1, tick: step * 100, kind, key: kind + ' z', first: [], changes: [], pos,
      result: step === 2 ? 'Digging stopped' : 'Held movement controls', effect: step !== 2, distance: 1}
    if (step === 7) row.mobility = {step, from: 1, last: step, status: 'mobile', moved: 6,
      attempts: 6, span: 7, evidence: [1, 3, 4, 5, 6, 7]}
    events.push(frame(step * 1000, 'begin', {step, pos}), frame(step * 1000 + 500, 'end', row))
  }
  const film = story(events, 1)
  const shot = film.scenes.find(s => s.tag === 'Getting around')
  assert.deepEqual(shot.sources, [1, 3, 4, 5, 6, 7])
  assert.match(shot.voice, /spanned 7 blocks/)
  assert.ok(!film.scenes.some(s => s.tag === 'A failed experiment'))
  events.find(e => e.data.mobility).data.mobility.evidence[1] = 2
  assert.ok(!story(events, 1).scenes.some(s => s.tag === 'Getting around'))
})
