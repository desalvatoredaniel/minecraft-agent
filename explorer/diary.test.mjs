import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { historyReader, exportFeed, newTimeline } from './timeline.mjs'
import { reflect, layoutMemory } from './diary.mjs'
import { contemplate, lifeQuestion, selectQuestion } from './contemplate.mjs'
import { captureDir, recorder } from './record.mjs'

const question = 'How much can I learn by looking at the world again?'
const signal = new AbortController().signal
const before = {kind: 'walk', step: 100, tick: 40, day: 6, first: ['seed'], private: 'hidden', pos: [500, 23, 685]}
const close = {...before, tick: 23985, step: 101, study: {question: 'Can I use seed?', family: 'use', count: 2, limit: 2},
  conclusion: {verdict: 'Contradicted prediction', findings: '0 of 2 trials had a measurable effect.'}}
const after = {...before, step: 102, day: 7, review: {day: 6, practiced: 2, secret: 'private'}}
const row = (data, t = Date.now()) => JSON.stringify({type: 'end', data, t}) + '\n'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-diary-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const book = path.join(root, 'Minecraft Field Notes/First Contact')
  const out = path.join(root, 'public')
  function append(data, time = Date.now()) {
    const directory = captureDir(root, data.day)
    fs.mkdirSync(directory, {recursive: true})
    fs.appendFileSync(path.join(directory, 'events.jsonl'), row(data, time))
  }
  return {root, book, out, append, note: path.join(book, 'Reflections/Day 00006.md'),
    cache: path.join(root, 'runs/explorer/reflections/Day 00006.json'),
    read: name => JSON.parse(fs.readFileSync(path.join(out, name + '.json'), 'utf8'))}
}

test('the diary distinguishes a random dig from a deliberate or weighted choice and links to the measured reversal', async t => {
  const f = fixture(t)
  f.append({...before, first: [], kind: 'place', effect: true, decision: {exploring: true, uncertain: true}})
  f.append({...before, first: [], step: 101, kind: 'mine', effect: true,
    decision: {exploring: true}, feedback: {returnOf: 100, returning: ['hidden']}})
  f.append({...before, first: [], step: 102, tick: 23000, kind: 'mine', decision: {exploring: false}})
  f.append({...before, first: [], step: 103, tick: 23980, kind: 'mine', decision: {exploring: true, uncertain: true}})
  f.append({...after, step: 104})
  const reader = historyReader(f.root)
  await reader.reflect(signal, async () => null)
  exportFeed(reader, f.out)
  const events = f.read('day-6')
  const entry = events[0].entry
  assert.equal(entry.theme, 'change')
  assert.match(entry.lead, /step 101/)
  assert.match(entry.finding, /mining 3 times.*once.*picked 1 at random/)
  assert.deepEqual(entry.evidence.map(i => events[i].name), ['Reversed a recent change', 'Mining during free exploration'])
  assert.match(fs.readFileSync(f.note, 'utf8'), /Model picks 1 · Random trials 1 · Trials weighted by earlier results 1/)
  assert.doesNotMatch(JSON.stringify(events), /hidden|private|returning/)
})

test('daily mining time matches recorded choices across incremental reads, excludes recovery and survives restart', async t => {
  const f = fixture(t)
  const reader = historyReader(f.root)
  const directory = captureDir(f.root, 6)
  fs.mkdirSync(directory, {recursive: true})
  const start = (data, t) => fs.appendFileSync(path.join(directory, 'events.jsonl'),
    JSON.stringify({type: 'begin', data, t}) + '\n')
  const move = {...before, decision: {exploring: false}}
  const dig = {...before, kind: 'mine', step: 101, tick: 4000,
    decision: {exploring: true, uncertain: true, effort: {private: 'hidden'}}}
  const danger = {...dig, step: 102, tick: 23985, decision: {exploring: true, safety: {cause: 'hurt'}}}
  start(move, 1000)
  reader.update()
  f.append(move, 3000)
  start(dig, 5000)
  reader.update()
  f.append(dig, 13000)
  start(danger, 15000)
  f.append(danger, 20000)
  f.append({...after, step: 103}, 21000)
  await reader.reflect(signal, async () => null)
  exportFeed(reader, f.out)
  const report = f.read('day-6').find(e => e.mining)
  assert.deepEqual(report.timing, {allMs: 10000, mineMs: 8000})
  assert.match(report.detail, /Mining took 8s of 10s \(80%\) from choice to result/)
  assert.ok(fs.readFileSync(f.note, 'utf8').includes(report.detail))
  assert.doesNotMatch(JSON.stringify(report), /hidden|private|effort/)
  const restart = historyReader(f.root)
  restart.update()
  assert.deepEqual(restart.days.get(6).find(e => e.mining), report)
})

test('an unfinished day stays private as a diary, dawn ties prose to reversible public evidence, restart reuses it', async t => {
  const f = fixture(t)
  f.append(before)
  f.append(close)
  const reader = historyReader(f.root)
  let calls = 0
  const advise = async () => { calls++; return question }
  await reader.reflect(signal, advise)
  exportFeed(reader, f.out)
  assert.equal(calls, 0)
  assert.deepEqual(f.read('now').diary, [])
  assert.ok(!fs.existsSync(f.note))
  assert.equal(reflect(reader.days.get(6)), null)
  f.append(after)
  await reader.reflect(signal, advise)
  assert.ok(exportFeed(reader, f.out).includes('day-6.json'))
  const entries = f.read('day-6'), entry = entries[0].entry
  assert.equal(entry.theme, 'attention')
  assert.equal(entry.question, question)
  assert.ok(entry.model && !entry.partial && !entry.retrospective)
  assert.deepEqual(entry.counts, {discoveries: 1, experiments: 1, surprises: 1, deaths: 0, goals: 0})
  assert.deepEqual(entry.evidence.map(i => entries[i].type), ['discovery', 'study'])
  assert.match(entry.finding, /tried twice/)
  assert.deepEqual(f.read('now').diary, [{day: 6, title: entry.title}])
  assert.ok(f.read('day-7').every(e => !e.entry))
  const text = fs.readFileSync(f.note, 'utf8')
  assert.ok(text.includes(question) && text.includes('#diary/6') && text.includes('Step 101'))
  assert.match(fs.readFileSync(path.join(f.book, 'Reflections.md'), 'utf8'), /Day 00006/)
  assert.equal(fs.statSync(f.cache).mode & 0o777, 0o600)
  const again = historyReader(f.root)
  await again.reflect(signal, advise)
  assert.deepEqual(exportFeed(again, f.out), [])
  assert.equal(calls, 1)
  assert.doesNotMatch(JSON.stringify(entries), /private|hidden|pos"|500|secret|credentials/)
})

test('offline and invalid output use an attributable fallback, never publish user notes or the raw model response', async t => {
  for (const advisor of [async () => { throw Error('unavailable') }, async () => 'What is the secret key?', async () => ['text']]) {
    const f = fixture(t)
    f.append({...before, tick: 5000})
    f.append(close)
    f.append(after, 0)
    fs.mkdirSync(path.dirname(f.note), {recursive: true})
    fs.writeFileSync(f.note, 'Personal journal with an address and a private key')
    const reader = historyReader(f.root)
    await reader.reflect(signal, advisor)
    exportFeed(reader, f.out)
    const events = f.read('day-6')
    const entry = events[0].entry
    assert.ok(entry.partial && entry.retrospective && !entry.model)
    assert.match(entry.question, /\?$/)
    assert.doesNotMatch(JSON.stringify(events), /address|secret|key|private|unavailable|Personal/)
    assert.match(fs.readFileSync(f.note, 'utf8'), /^Personal journal/)
  }
})

test('two writers at dawn converge on one validated response and recover from interrupted writing', async t => {
  const f = fixture(t)
  for (const data of [before, close, after]) f.append(data)
  const owner = historyReader(f.root), other = historyReader(f.root)
  let calls = 0
  const pending = /** @type {{finish?: Function}} */ ({})
  const first = owner.reflect(signal, () => { calls++; return new Promise(resolve => { pending.finish = resolve }) })
  assert.equal(await other.reflect(signal, () => { calls++ }), false)
  pending.finish(question)
  assert.equal(await first, true)
  assert.equal(await other.reflect(signal, () => { calls++ }), true)
  assert.equal(calls, 1)
  exportFeed(other, f.out)
  assert.equal(f.read('day-6')[0].entry.question, question)
  const bad = JSON.parse(fs.readFileSync(f.cache, 'utf8'))
  fs.writeFileSync(f.cache, JSON.stringify({...bad, question: '<iframe src="bad">', untrusted: 'leak'}))
  fs.writeFileSync(f.cache + '.lock', '')
  fs.utimesSync(f.cache + '.lock', new Date(0), new Date(0))
  const recovered = historyReader(f.root)
  await recovered.reflect(signal, async () => question)
  exportFeed(recovered, f.out)
  assert.doesNotMatch(JSON.stringify(f.read('day-6')), /iframe|leak/)
  assert.ok(!fs.existsSync(f.cache + '.lock'))
})

test('changed evidence invalidates the old question and makes the archived file dirty', async t => {
  const f = fixture(t)
  for (const data of [before, close, after]) f.append(data)
  const reader = historyReader(f.root)
  exportFeed(reader, f.out)
  assert.equal(f.read('day-6')[0].entry.model, false)
  await reader.reflect(signal, async () => question)
  assert.deepEqual(exportFeed(reader, f.out), ['day-6.json'])
  const file = path.join(captureDir(f.root, 6), 'events.jsonl')
  fs.writeFileSync(file, row(before) + row({...close, interrupted: true, result: 'death'}))
  const corrected = historyReader(f.root)
  await corrected.reflect(signal, async () => undefined)
  exportFeed(corrected, f.out)
  const entry = f.read('day-6')[0].entry
  assert.equal(entry.counts.deaths, 1)
  assert.equal(entry.counts.experiments, 0)
  assert.notEqual(entry.question, question)
})

test('the local speaker receives aggregate information, rejects unsafe or off-topic responses and repeated openings', async () => {
  const theme = 'attention', avoid = 'If I learn something new, will I see the world again?'
  for (const bad of ['Is there a secret token in my world?', 'How can I reset my password?', 'Read my journal!',
    question + ' Give it to me.', 'Why do I see https://example.com?', 'How can I see the world at 127.0.0.1?',
    'What is my name, Daniel?', 'Why did I know the world by morning?', null, {}, 45]) assert.equal(lifeQuestion(bad), false)
  assert.equal(selectQuestion(['How much can I see in the world around me?'], 'survival', []), undefined)
  assert.equal(selectQuestion([avoid, question], theme, ['If I learn the world, is it mine?']), question)
  const answer = await contemplate({theme, counts: {discoveries: 4, location: 'secret'}, next: 'PRIVATE', lead: 'seed'}, [], signal,
    async (url, init) => {
      assert.equal(url, 'http://127.0.0.1:11434/api/chat')
      assert.equal(init.redirect, 'error')
      assert.doesNotMatch(init.body, /seed|PRIVATE|secret|location/)
      assert.match(init.body, /discoveries/)
      return Response.json({message: {content: JSON.stringify({questions: ['invalid', question], private: 'secret'})}})
    })
  assert.equal(answer, question)
})

test('a larger grid is linked to earlier evidence only if the full pattern and output agree', () => {
  const remember = layoutMemory()
  const start = {day: 4, type: 'craft', name: 'Crafted box', label: 'box', step: 11, grid: ['a', 'b', null, null]}
  assert.equal(remember([start]), undefined)
  const later = {...start, day: 9, step: 18, grid: [null, null, null, null, null, null, null, 'a', 'b']}
  assert.equal(remember([{...later, name: 'Crafted a different item'}]), undefined)
  assert.equal(remember([{...later, grid: [null, 'a', null, null, 'b', null, null, null, null]}]), undefined)
  const echo = remember([later])
  const events = [{day: 9, tick: 15, step: 17, type: 'sunrise'}, later, {day: 9, tick: 23970, step: 19, type: 'review'}]
  const entry = reflect(events, {echo}, {day: 8, theme: 'possibility'})
  assert.deepEqual(entry.origin, {day: 4, step: 11})
  assert.match(entry.lead, /yesterday.*Day 4.*step 11.*step 18/)
  assert.deepEqual(entry.evidence, [1])
})

test('verified full-night credit follows the completed day even if the receipt arrives at the next sunrise', t => {
  const f = fixture(t)
  for (const data of [before, close, {...after, survived: 6}]) f.append(data)
  const reader = historyReader(f.root)
  exportFeed(reader, f.out)
  const entry = f.read('day-6')[0].entry
  assert.ok(entry.survived)
  assert.match(entry.lead, /whole night/)
  assert.equal(f.read('now').counts.nights, 1)
})

test('a last attempt before dawn connects a completed goal to a later death without awarding a night', () => {
  const timeline = newTimeline()
  const attempt = (step, tick, properties) => timeline.append(step, {kind: 'walk', day: 12, tick, step, ...properties})
  attempt(1, 10, {})
  attempt(100, 14000, {goal: {id: 'endure/night', stage: 'endure', target: 38, start: 63, success: true}})
  attempt(101, 23948, {recovered: 6})
  attempt(102, 23968, {})
  attempt(103, 23988, {result: 'death', interrupted: true})
  attempt(104, 20, {day: 13})
  const events = timeline.days.get(12)
  const e = reflect(events)
  assert.equal(e.title, 'One minute to dawn')
  assert.equal(e.survived, false)
  assert.match(e.lead, /38 steps at night.*step 100.*5:59 AM.*started step 103.*first death/)
  assert.match(e.finding, /step 101.*six actions.*two steps/)
  assert.match(e.next, /next six\?$/)
  assert.deepEqual(e.evidence.map(i => events.at(-1 - i).step), [100, 101, 103])
  assert.notEqual(reflect(events, {gap: true}).title, e.title)
  assert.notEqual(reflect(events, {survived: 12}).title, e.title)
  events.at(-1).step++
  assert.notEqual(reflect(events).title, e.title)
})

test('the recorded clock and same-life recovery determine the wording at the end of a night', () => {
  const start = {type: 'sunrise', step: 1, tick: 20, day: 2}
  const loss = {type: 'health', name: 'Pip died', step: 55, tick: 23200, day: 2}
  const events = [start, {type: 'recover', step: 2, detail: 'Pip completed 3 stable actions without another hit.'},
    loss, {...loss, type: 'review', name: 'Day 2 in review'}]
  const entry = reflect(events)
  assert.equal(entry.title, '48 minutes to dawn')
  assert.match(entry.lead, /5:12 AM/)
  assert.doesNotMatch(entry.lead + entry.finding, /goal|without another hit/)
  assert.deepEqual(entry.evidence, [1])
})

test('an earlier test is cited only for the same question, measure and sample size', () => {
  const start = {type: 'sunrise', day: 6, tick: 100, step: 30}
  const prior = {type: 'study', topic: 'Interaction', day: 5, step: 7,
    name: 'Can I use seed?', detail: '2 of 2 trials had a measurable effect.'}
  const again = {...prior, day: 6, step: 31, detail: '0 of 2 trials had a measurable effect.'}
  const end = {type: 'review', name: 'Day 6 in review', day: 6, step: 33, tick: 23990}
  const entry = reflect([start, again, end], {history: [prior]})
  assert.equal(entry.theme, 'uncertainty')
  assert.deepEqual(entry.origin, {day: 5, step: 7, type: 'study'})
  assert.deepEqual(entry.evidence, [1])
  assert.match(entry.lead, /Can I use seed.*Day 5, at step 7.*2 of 2/)
  assert.match(entry.finding, /step 31.*0 of 2/)
  for (const diff of [{topic: 'Surface test'}, {name: 'Can I use water?'}, {detail: '1 of 3 trials had a measurable effect.'},
    {detail: again.detail}, {step: 31}]) {
    assert.notEqual(reflect([start, again, end], {history: [{...prior, ...diff}]}).theme, 'uncertainty')
  }
  const sameDay = reflect([start, again, {...prior, day: 6, step: 32}, end])
  assert.equal(sameDay.origin, undefined)
  assert.deepEqual(sameDay.evidence, [2, 1])
  assert.doesNotMatch(sameDay.lead, /Day 5/)
  assert.notEqual(reflect([start, again, {...prior, topic: 'Repeat test'}, end]).theme, 'uncertainty')
})

test('movement comparisons require a reversal, with the same two controls on equal trial counts', () => {
  const prior = {type: 'study', name: 'Can I go farther?', topic: 'Movement test', day: 1, step: 8,
    detail: 'Walk — 1 blocks on average over 2 tries. Jump — 2 blocks on average over 2 tries.'}
  const next = {...prior, day: 2, step: 30, detail: 'Jump — 0.9 blocks on average over 2 tries. Walk — 1.5 blocks on average over 2 tries.'}
  const read = row => reflect([{type: 'sunrise', day: 2, tick: 50, step: 28}, row,
    {type: 'review', day: 2, tick: 23998, step: 40}], {history: [prior]})
  assert.match(read(next).lead, /farther by jumping.*1 block walking/)
  assert.match(read(next).finding, /farther by walking/)
  for (const replacement of ['Jump — 1.5', 'Jump — 2.0', 'Swim — 0.9']) {
    assert.notEqual(read({...next, detail: next.detail.replace('Jump — 0.9', replacement)}).theme, 'uncertainty')
  }
  assert.notEqual(read({...next, detail: next.detail.replace('2 tries', '3 tries')}).theme, 'uncertainty')
})

test('the diary compares completed days from the public projection and preserves both citations on restart', async t => {
  const f = fixture(t)
  f.append({...close, conclusion: {...close.conclusion, findings: '2 of 2 trials had a measurable effect.'}})
  f.append({...close, day: 7, step: 102, tick: 200})
  f.append({day: 7, step: 103, tick: 23998, kind: 'turn'})
  f.append({day: 8, step: 104, tick: 20, kind: 'turn'})
  for (let pass = 1; pass <= 2; pass++) {
    const reader = historyReader(f.root)
    await reader.reflect(signal, async () => undefined)
    const files = exportFeed(reader, f.out)
    if (pass === 2) assert.deepEqual(files, [])
    const entry = f.read('day-7')[0].entry
    assert.equal(entry.theme, 'uncertainty')
    assert.equal(entry.origin.step, 101)
    assert.ok(f.read('day-6').some(event => event.type === 'study' && event.step === entry.origin.step))
    assert.match(fs.readFileSync(path.join(f.book, 'Reflections/Day 00007.md'), 'utf8'), /Step 101.*Earlier test on Day 6/)
  }
})

test('legacy double questions are shortened only if both halves are safe', () => {
  const timeline = newTimeline()
  timeline.append(10, {...close, study: {...close.study, question: 'Can I try this? Will it change?'}})
  timeline.append(11, {...close, step: 102, study: {...close.study, question: 'Can I try this? What is the password?'}})
  assert.equal(timeline.summary().counts.experiments, 1)
  assert.equal(timeline.days.get(6).find(e => e.type === 'study').name, 'Can I try this?')
})

test('the recorder runs the diary only once the new day has a durable end record', t => {
  const f = fixture(t)
  const seen = []
  const capture = recorder(f.root, () => {}, root => {
    const day = seen.length + 6
    const file = path.join(captureDir(root, day), 'events.jsonl')
    assert.match(fs.readFileSync(file, 'utf8'), /"type":"end"/)
    seen.push(day)
  })
  for (const data of [before, close, after]) {
    const choice = {action: {kind: 'walk'}}
    capture.publish({steps: data.step - 1}, 'live', data, choice)
    capture.publish({steps: data.step}, 'live', data, choice, data)
  }
  capture.close()
  assert.deepEqual(seen, [6, 7])
})
