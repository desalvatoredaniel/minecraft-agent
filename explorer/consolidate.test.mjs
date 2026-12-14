import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { consolidate, restoreJournal } from './consolidate.mjs'
import { compactPage, readStep, restorePage } from './journal-archive.mjs'
import { dayName } from './day-memory.mjs'
import { notebook } from './notebook.mjs'
import { openVault } from './vault.mjs'
import { newMemory } from './mind.mjs'
import { sunrise } from './review.mjs'

const signal = new AbortController().signal
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-brief-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const vault = path.join(root, 'Minecraft Field Notes/First Contact')
  const runs = path.join(root, 'runs/explorer')
  const file = name => path.join(vault, name + '.md')
  const events = n => path.join(runs, 'recordings', dayName(n), 'events.jsonl')
  const journal = file('Journal/Journal 00001')
  const write = (p, text) => { fs.mkdirSync(path.dirname(p), {recursive: true}); fs.writeFileSync(p, text) }
  const text = n => fs.readFileSync(file(n), 'utf8')
  const rows = Array.from({length: 201}, (_, i) => ({step: i + 1, day: Math.floor(i / 100) + 1, tick: i % 100,
    key: i % 2 ? 'mine z' : 'use y', kind: i % 2 ? 'mine' : 'use',
    effect: i % 4 < 2, first: [], result: 'Test', reason: 'private details'}))
  const source = '# Journal 00001\n\n[[Thinking]] · [[Discoveries]]\n\n' +
    rows.slice(0, 100).map(r => '## Step ' + r.step + '\n\n2026-01-01 00:00:00 UTC · Day 1 · tick ' + r.tick +
      ' · **' + r.key + '**\n\nModel selection · trained\n\nCan I do this?\n\nI started at 0, 0, 0.\n\n' +
      'Afterward I was at 0, 0, 0.\n\nTest · horizontal travel 0 · health change 0.\n\nCarrying none.\n\n').join('')
  write(journal, source)
  for (const d of [1, 2, 3]) write(events(d), rows.filter(r => r.day === d)
    .map(data => JSON.stringify({type: 'end', data}) + '\n').join(''))
  const pending = [{origin: 200, key: 'mine z', control: 'mine', prior: false},
    {origin: 199, key: 'use y', control: 'use', prior: false}]
  const last = {day: 2, first: 101, last: 200, labels: [], stats: {}, gains: [], lessons: []}
  const m = {...newMemory(1), steps: 201, recent: [rows.at(-1)], calendar: {edition: 1, recent: [last], pending,
    today: {day: 3, first: 201, last: 201, lessons: [], gains: [], completed: 1, questions: 0, surprises: 0, deaths: 0}}}
  const fence = String.fromCharCode(96).repeat(3)
  write(file('Memory'), '# Memory\n' + fence + 'json\n' + JSON.stringify(m) + '\n' + fence)
  return {root, runs, vault, m, journal, source, file, events, write, text}
}

test('only later recorded play closes a day, selection is cached, existing step links and checkpoint survive', async t => {
  const f = fixture(t)
  const prior = f.text('Memory')
  const calls = []
  const consult = async (model, options) => {
    calls.push(model)
    return model.endsWith('8b') ? [options.find(o => o.origin === 199)] : options
  }
  const done = await consolidate(f.root, signal, consult)
  assert.deepEqual(calls, ['qwen3:1.7b', 'qwen3:8b'])
  assert.deepEqual([done.days, done.built, done.latest, done.pages, done.skipped], [2, 2, 2, 1, 0])
  assert.ok(done.compact < done.original / 3)
  assert.equal(fs.existsSync(f.file('Briefs/Day 00003')), false)
  assert.match(f.text('Briefs/Day 00001'), /Reconstructed/)
  assert.match(f.text('Briefs/Day 00002'), /Reviewed at sunrise/)
  assert.match(f.text('Long-term memory'), /100 attempts had an effect across 2 days/)
  const compact = fs.readFileSync(f.journal, 'utf8')
  assert.equal(compact.match(/^## Step /gm).length, 100)
  assert.match(readStep(f.root, 37), /Step 37[\s\S]*Can I do this/)
  const again = await consolidate(f.root, signal, consult)
  assert.equal(again.built, 0)
  assert.equal(again.pages, 0)
  assert.equal(calls.length, 2)
  const vault = openVault(f.vault, undefined, true)
  const memory = vault.load()
  assert.equal(memory.dayMemory.origin, 199)
  assert.equal(JSON.stringify(memory).includes('dayMemory'), false)
  assert.equal(f.text('Memory'), prior)
  const view = {day: 3, tick: 2, pos: [0, 1, 1], yaw: 0, inventory: {}, health: 20, wet: false, drops: [], blocks: [
    {name: 'y', pos: [0, 1, 0], distance: 1}, {name: 'z', pos: [1, 1, 0], distance: 1}]}
  sunrise(memory, view)
  assert.equal(memory.lab.active.origin, 199)
  assert.equal(memory.calendar.recent[0].followUp.reviewed, true)
  notebook(f.vault).write(memory)
  assert.match(f.text('Short-term memory'), /Day 3[\s\S]*Day 2[\s\S]*qwen3:8b/)
  assert.equal(restoreJournal(f.root), 1)
  assert.equal(fs.readFileSync(f.journal, 'utf8'), f.source)
  assert.equal(restoreJournal(f.root), 0)
  assert.equal((await consolidate(f.root, signal, consult)).pages, 0)
})

test('unrecorded, edited or unfinished pages stay intact and machine prompts never parse annotations', async t => {
  const f = fixture(t)
  assert.equal(compactPage(f.root, 1, 1), undefined)
  for (const edit of [f.source + 'My personal note\n', f.source.replace('## Step 2\n', ''), f.source.replace('Step 3', 'Step 8')]) {
    f.write(f.journal, edit)
    assert.equal(compactPage(f.root, 1, 3), undefined)
    assert.equal(fs.readFileSync(f.journal, 'utf8'), edit)
  }
  f.write(f.journal, f.source)
  f.write(f.file('Long-term memory'), 'personal')
  const result = await consolidate(f.root, signal, null)
  assert.equal(result.skipped, 1)
  assert.equal(result.pages, 0)
  assert.equal(f.text('Long-term memory'), 'personal')
  const active = path.join(f.vault, 'Memory index.json')
  const obj = JSON.parse(fs.readFileSync(active, 'utf8'))
  obj.data.rows[0].effects = 999999
  f.write(active, JSON.stringify(obj))
  assert.deepEqual(notebook(f.vault).read(f.m), {})
  f.write(f.file('Short-term memory'), 'annotation')
  notebook(f.vault).write(f.m)
  assert.equal(f.text('Short-term memory'), 'annotation')
})

test('a torn recording or missing day never licenses compression', async t => {
  for (const mode of ['missing', 'gap', 'torn']) {
    const f = fixture(t)
    const file = f.events(1)
    if (mode === 'missing') fs.unlinkSync(file)
    if (mode === 'gap') f.write(file, fs.readFileSync(file, 'utf8').split('\n').slice(3).join('\n'))
    if (mode === 'torn') fs.appendFileSync(file, '{"type":"end"')
    assert.equal((await consolidate(f.root, signal, null)).pages, 0)
    assert.equal(fs.readFileSync(f.journal, 'utf8'), f.source)
  }
})

test('short-term memory separates the suggested check from a different trial and refreshes immediately on its result', async t => {
  const f = fixture(t)
  await consolidate(f.root, signal, async (model, options) => model.endsWith('8b') ? [options.find(o => o.origin === 199)] : options)
  const notes = notebook(f.vault)
  const memory = openVault(f.vault, undefined, true).load()
  notes.write(memory)
  assert.match(f.text('Short-term memory'), /Suggested check.+use y/)
  assert.doesNotMatch(f.text('Short-term memory'), /My morning test/)
  memory.calendar.recent[0].followUp = {start: 201, key: 'mine z', origin: 200}
  notes.write(memory)
  assert.match(f.text('Short-term memory'), /My morning test.+mine z.+Step 200.+Step 201/)
  Object.assign(memory.calendar.recent[0].followUp, {finished: 202, verdict: 'Contradicted prediction',
    findings: '0 of 2 replications matched the earlier observation.'})
  memory.calendar.today.last = 202
  notes.write(memory)
  assert.match(f.text('Short-term memory'), /Contradicted prediction.+0 of 2.+Step 202/)
  assert.doesNotMatch(f.text('Short-term memory'), /Testing the model/)
})

test('a concurrent worker yields and a cancelled review can safely retry', async t => {
  const f = fixture(t)
  const stop = new AbortController()
  let release = () => {}
  const wait = new Promise(resolve => { release = () => resolve(undefined) })
  const job = consolidate(f.root, stop.signal, async (_, options) => { await wait; return options })
  const concurrent = await consolidate(f.root, signal, null)
  assert.ok(concurrent.busy)
  stop.abort()
  release()
  await assert.rejects(job, /abort/i)
  assert.equal(fs.readFileSync(f.journal, 'utf8'), f.source)
  const result = await consolidate(f.root, signal, null)
  assert.equal(result.sorted, false)
  assert.equal(result.reviewed, false)
  assert.equal(result.pages, 1)
  assert.match(f.text('Briefs/Day 00002'), /local rules/)
})

test('restore rejects edited summaries and corrupted backup bytes, never clobbering either copy', t => {
  const f = fixture(t)
  compactPage(f.root, 1, 2)
  const summary = fs.readFileSync(f.journal, 'utf8')
  fs.appendFileSync(f.journal, 'annotation')
  assert.throws(() => restorePage(f.root, 1), /Edited/)
  assert.ok(fs.readFileSync(f.journal, 'utf8').endsWith('annotation'))
  f.write(f.journal, summary)
  const archive = path.join(f.runs, 'journal-archive')
  const copy = path.join(archive, fs.readdirSync(archive)[0])
  f.write(copy, 'bad')
  assert.throws(() => restorePage(f.root, 1))
  assert.equal(fs.readFileSync(f.journal, 'utf8'), summary)
  f.write(f.journal, f.source)
  assert.throws(() => compactPage(f.root, 1, 2))
  assert.equal(fs.readFileSync(f.journal, 'utf8'), f.source)
})
