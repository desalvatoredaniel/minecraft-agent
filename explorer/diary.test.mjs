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
