import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { newTimeline, historyReader, exportFeed, videoFromLink, videoId } from './timeline.mjs'
import { manifest, settings } from './sync.mjs'

const base = {step: 2, day: 1, tick: 40, kind: 'walk', first: ['a'], inventory: {private: true},
  pos: [100, 50, 40], decision: {private: 'private'}, reason: 'private', target: [99], health: 0}
test('vertical turns show only the measured direction on the public timeline', () => {
  for (const [key, label] of [['turn up', 'Looking straight up'], ['turn down', 'Looking straight down'],
    ['turn level', 'Looking level'], ['turn up private', 'Looking around'], ['turn 45°', 'Looking around']]) {
    const t = newTimeline()
    t.append(100, {...base, kind: 'turn', key, effect: false, decision: {exploring: true}})
    const {current, thought} = t.summary()
    assert.equal(current.action, label)
    assert.ok(thought.findings.startsWith(label))
    assert.doesNotMatch(JSON.stringify(t.summary()), /private/)
  }
})

test('an unpaired or stalled free choice suppresses the time share without losing the choice counts', () => {
  for (const elapsed of [undefined, 0, -1, 30001, Infinity]) {
    const t = newTimeline()
    t.append(10000, {...base, kind: 'mine', decision: {exploring: true, uncertain: true, effort: {}}}, 7800)
    t.append(20000, {...base, step: 3, decision: {exploring: false}}, elapsed)
    t.append(21000, {...base, step: 4, day: 2})
    const report = t.days.get(1).find(e => e.mining)
    assert.equal(report.mining.choices, 2)
    assert.equal(report.timing, undefined)
    assert.doesNotMatch(report.detail, /%/)
  }
})

test('a free choice shows its actual selection method and measured record without copying private reasoning', () => {
  const t = newTimeline()
  const ask = (step, decision) => {
    t.append(step, {...base, step, kind: 'mine', decision: {...decision, private: 'private'}})
    return t.summary().thought
  }
  const picked = ask(101, {exploring: false, priorEdit: 95, attempts: 14, effects: 4})
  assert.equal(picked.topic, 'Model pick')
  assert.match(picked.question, /reverse my change from step 95/)
  assert.match(picked.findings, /4 of 14 earlier tries/)
  const trial = ask(102, {exploring: true, priorEdit: 1, attempts: 1, effects: 2})
  assert.equal(trial.topic, 'Random trial')
  assert.doesNotMatch(trial.question, /reverse/)
  assert.doesNotMatch(trial.findings, /earlier/)
  const weighted = ask(103, {exploring: true, uncertain: true, attempts: 0, effects: 0})
  assert.equal(weighted.topic, 'Testing uncertainty')
  assert.match(weighted.findings, /No earlier trials/)
  assert.doesNotMatch(JSON.stringify([picked, trial, weighted]), /private|inventory|reason/)
})

test('free observations use completed evidence and a stopped experiment cannot become a public finding', () => {
  const t = newTimeline()
  const decision = {exploring: false, attempts: 13, effects: 4, observed: {attempts: 5, effects: 4}}
  t.append(21, {...base, step: 21, effect: true, decision})
  assert.match(t.summary().thought.question, /walked at least 0.6/)
  assert.doesNotMatch(t.summary().thought.question, /\?/)
  assert.match(t.summary().thought.findings, /4 of 5 earlier tries/)
  t.append(22, {...base, step: 22, kind: 'jump', distance: .38, effect: false,
    decision: {...decision, mobility: {last: 21, span: 1.47, attempts: 6, pos: [99, 55, 11]}}})
  assert.match(t.summary().thought.question, /0.38 blocks horizontally/)
  assert.match(t.summary().thought.findings, /previous six moves spanned 1.47 blocks/)
  assert.doesNotMatch(JSON.stringify(t.summary().thought), /pos|99,55/)
  t.append(23, {...base, step: 23, kind: 'mine', decision: {...decision, matching: true}, unmeasured: true,
    result: 'Digging stopped', stopCause: 'private', study: {family: 'surface', question: 'Did it work?', count: 1, limit: 2},
    conclusion: {verdict: 'Measured', findings: 'The target changed on 0 of 2 attempts.'}})
  assert.equal(t.summary().counts.experiments, 0)
  assert.equal(t.summary().thought.topic, 'Interrupted')
  assert.doesNotMatch(JSON.stringify(t.summary().thought), /private|0 of 2|13/)
})

test('only the measured span of a mobility transition is public, with no raw trace, credits or actor data', () => {
  const t = newTimeline()
  const movement = {moved: 1, attempts: 6, status: 'limited', span: 1.75, from: 4, last: 17, step: 17,
    credits: [{step: 11, delta: -.17}], evidence: [4, 5, 7, 12, 15, 17], note: 'private'}
  t.append(17, {...base, step: 17, mobility: movement})
  t.append(18, {...base, step: 18, mobility: {...movement, last: 18, step: 18, span: -1}})
  t.append(19, {...base, step: 19, mobility: {...movement, last: 19, step: 19, moved: 5}})
  const events = t.days.get(1).filter(e => e.type === 'explore')
  assert.equal(events.length, 1)
  assert.match(events[0].name, /movement narrowed/)
  assert.match(events[0].detail, /1 of 6 tries.*1.75 blocks apart/)
  assert.doesNotMatch(JSON.stringify(events), /credit|private|delta|evidence|pos":|100,50/)
})

test('only free decisions count in a daily breakdown, including a day with no mining', () => {
  const t = newTimeline()
  let step = 100
  const act = (day, d, more = {}) => t.append(++step, {...base, step, day, kind: 'mine',
    decision: {exploring: true, ...d}, ...more})
  act(1, {})
  act(2, {uncertain: true}, {kind: 'walk'})
  act(2, {exploring: false})
  act(2, {}, {goal: {pursuit: 'explore'}})
  act(2, {uncertain: true}, {effect: true, feedback: {returnOf: 104}})
  act(2, {encounter: true})
  act(2, {safety: {cause: 'health'}})
  act(2, {testing: true})
  act(2, {}, {interrupted: true})
  act(2, {}, {study: {family: 'surface'}})
  act(2, {}, {goal: {pursuit: 'pursue'}})
  act(3, {uncertain: true}, {kind: 'jump'})
  act(4, {})
  assert.equal(t.days.get(1).some(e => e.mining), false)
  assert.deepEqual(t.days.get(2).at(-2).mining, {choices: 4, model: 1, random: 1, weighted: 1, reversals: 1, latest: 105})
  assert.match(t.days.get(3).at(-2).detail, /mine 0 times/)
  assert.equal(t.days.get(4).some(e => e.mining), false)
})

test('a reversal links a past step without publishing the location or private inventory', () => {
  const t = newTimeline()
  for (const [step, returnOf] of [[100, 20], [101, 102], [102, 101]]) {
    t.append(step, {...base, step, kind: 'mine', effect: true, feedback: {returnOf, returning: ['private']}})
  }
  const reversals = t.days.get(1).filter(e => e.name === 'Reversed a recent change')
  assert.equal(reversals.length, 1)
  assert.match(reversals[0].detail, /step 101/)
  assert.doesNotMatch(JSON.stringify(reversals), /private|pos"|target/)
})
test('public sightings are spaced out, hearing never identifies a creature and old positions stay private', () => {
  const t = newTimeline()
  const contact = {source: 'sight', name: 'shadow', distance: 5.51, offset: -63, age: 1, id: 9083, pos: [9912], notes: 'private'}
  function update(step, fields) {
    t.append(step, {...base, step, decision: {encounter: true, contact: {...contact, ...fields}}})
    return t.summary().thought
  }
  assert.match(update(2, {}).findings, /shadow.*right.*5.5 blocks/)
  update(3, {})
  assert.equal(update(4, {source: 'memory'}).topic, 'Last seen')
  assert.doesNotMatch(JSON.stringify(update(5, {source: 'heard'})), /shadow|distance|9083|9912/)
  assert.equal(update(6, {name: '<script>'}), null)
  assert.equal(update(7, {distance: 30}), null)
  update(18, {})
  assert.equal(t.days.get(1).filter(e => e.type === 'monster').length, 2)
  assert.doesNotMatch(JSON.stringify(t.days.get(1)), /script|private|9083|9912/)
})
test('the public timeline projects allowlisted data and rejects malformed events, repeat steps and unsafe text', () => {
  const t = newTimeline()
  for (const bad of [null, {}, {...base, kind: '__proto__'}, {...base, day: 0}, {...base, step: -2},
    {...base, kind: 'snoop'}, {...base, tick: 24000}]) t.append(1, bad)
  t.append(2, base)
  t.append(3, {...base, first: ['duplicate']})
  t.append(4, {...base, step: 3, study: {family: 'use', question: 'Is this my secret token?', count: 0, limit: 2},
    first: ['<script>', 'private!', '../notes'], changes: ['+1 ../file']})
  assert.equal(t.summary().thought, null)
  t.append(5, {...base, step: 4, study: {family: 'bogus', question: {}}})
  assert.equal(t.days.size, 1)
  const output = t.summary([{label: 'early', step: 1}], 'bad url')
  assert.deepEqual(output.discoveries.map(d => d.label), ['a', 'early'])
  assert.equal(output.current.step, 4)
  assert.equal(output.video, null)
  assert.doesNotMatch(JSON.stringify([output, ...t.days.values()]), /duplicate|private|secret|inventory|target|pos|notes|script/)
})

test('discoveries, one-time layouts, completed studies, lookbacks, damage and confirmed survival have evidence', () => {
  const t = newTimeline()
  const study = {family: 'surface', question: 'Can I change a?', start: 3, count: 2, limit: 3}
  t.append(2, {...base, changes: ['+1 ball'], damage: 4, air: 3})
  t.append(3, {...base, step: 3, study, recovered: 3, conclusion: {findings: 'The target changed on 2 of 3 attempts.', verdict: 'Measured'}})
  for (const step of [4, 5]) t.append(step, {...base, kind: 'craft', step, effect: true, grid: Array(9).fill('a'), result: 'crafted 1 b'})
  t.append(6, {...base, step: 6, day: 2, survived: 1, kills: [{name: 'c', step: 5, private: 'private'}]})
  const output = t.summary()
  assert.deepEqual(output.counts, {discoveries: 1, layouts: 1, experiments: 1, regions: 0, nights: 1, kills: 1})
  assert.equal(t.days.get(1).at(-1).type, 'review')
  assert.deepEqual(t.days.get(2).map(row => row.type), ['sunrise', 'night', 'monster'])
  assert.equal(t.days.get(1).find(row => row.type === 'craft').grid.length, 9)
  assert.equal(t.days.get(1).filter(row => row.type === 'health').length, 2)
  assert.doesNotMatch(JSON.stringify([...t.days.values()]), /private/)
})

test('only a public YouTube video ID is embeddable', () => {
  const id = 'aBC_123-xYz'
  assert.equal(videoFromLink('https://www.youtube.com/live/' + id + '?si=token'), id)
  assert.equal(videoFromLink('https://youtu.be/' + id), id)
  assert.equal(videoFromLink('https://www.youtube.com/watch?v=' + id), id)
  for (const bad of ['https://www.youtube.com.evil/watch?v=' + id, 'javascript:alert(1)', '../' + id, null,
    'https://www.youtube.com/@someone', 'rtmps://youtube.com/' + id, 'https://evil@youtube.com/live/' + id]) {
    assert.equal(videoFromLink(bad), null)
    assert.equal(videoId(bad), null)
  }
})

test('public goals reconstruct the question from a known type and omit private fields and invalid subjects', () => {
  const t = newTimeline()
  const goal = {id: 'probe/box', start: 2, stage: 'mine', pursuit: 'pursue', note: 'private', question: 'private'}
  t.append(2, {...base, goal})
  assert.deepEqual(t.summary().goal, {question: 'What happens if I use box?', detail: 'Looking for a material', start: 2})
  t.append(3, {...base, step: 3, goal: {...goal, success: true, outcome: 'private'}})
  assert.equal(t.summary().goal, null)
  assert.deepEqual(t.days.get(1).filter(e => e.type === 'goal').map(e => e.topic), ['New goal', 'Goal reached'])
  t.append(4, {...base, step: 4, goal: {...goal, id: 'probe/../../private'}})
  assert.equal(t.summary().goal, null)
  assert.doesNotMatch(JSON.stringify([...t.days.values()]), /private/)
})

test('the next sunrise publishes only bounded review counts from actual practice', () => {
  for (const practiced of [32, -1, 1000, 'private']) {
    const t = newTimeline()
    t.append(2, base)
    t.append(3, {...base, day: 2, step: 3, review: {day: 1, practiced, internal: 'private'}})
    const review = t.days.get(1).at(-1)
    assert.equal(review.detail.includes('rehearsed 32 saved outcomes'), practiced === 32)
    assert.doesNotMatch(JSON.stringify(review), /private|1000|-1/)
  }
})

test('incremental feed ignores torn writes, catches up after dawn and never exports raw recorder rows', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-site-'))
  t.after(() => fs.rmSync(root, {force: true, recursive: true}))
  const out = path.join(root, 'public')
  const recorder = day => path.join(root, 'runs/explorer/recordings/Day 0000' + day, 'events.jsonl')
  for (const day of [1, 2]) fs.mkdirSync(path.dirname(recorder(day)), {recursive: true})
  const reader = historyReader(root)
  const line = data => JSON.stringify({t: 2, type: 'end', data})
  fs.writeFileSync(recorder(1), line(base) + '\n' + line({...base, step: 3, first: ['b']}))
  assert.deepEqual(exportFeed(reader, out), ['day-1.json', 'discoveries.json', 'now.json'])
  assert.deepEqual(exportFeed(reader, out), [])
  fs.appendFileSync(recorder(1), '\n')
  fs.writeFileSync(recorder(2), line({...base, step: 4, day: 2}) + '\n')
  const changed = exportFeed(reader, out)
  assert.ok(changed.includes('day-1.json') && changed.includes('day-2.json'))
  assert.deepEqual(exportFeed(reader, out), [])
  const rows = JSON.parse(fs.readFileSync(path.join(out, 'day-1.json'), 'utf8'))
  assert.equal(rows[0].type, 'review')
  assert.equal(rows[1].label, 'b')
  assert.doesNotMatch(JSON.stringify(rows), /private/)
})

test('the one-way uploader stages only projected JSON, sends the summary last and never accepts commands', () => {
  const batch = manifest(['now.json', 'day-5.json', 'discoveries.json'])
  assert.match(batch, /rename \.next-now.json now.json\n$/)
  for (const file of ['../now.json', '.env', 'day-5.json\nbye', 'events.jsonl', 'now.json ']) assert.throws(() => manifest([file]))
  assert.throws(() => settings({enabled: false}))
  assert.throws(() => settings({enabled: true, host: '-oAnything', user: 'x'}))
})
