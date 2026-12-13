import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { episodeDir, episodeName } from './record.mjs'
import { plan, deliver, refreshQueue, settings, save, indexFilm } from './queue.mjs'

const when = Date.parse('2026-12-14T05:30:00Z')
const linked = {enabled: true, profile: 'demo', speechKey: 'mock', uploadKey: 'mock',
  accounts: {youtube: 'a', tiktok: 'b'}, visibility: 'private', madeForKids: false}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-queue-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  fs.mkdirSync(episodeDir(root), {recursive: true})
  let credit = 0, submissions = 0, checks = 0
  const services = {
    async profile() { checks++; return {accounts: linked.accounts, labels: []} },
    async speak() { credit++; return {mock: true} },
    mix(file, target) { fs.copyFileSync(file, target) },
    async schedule() { submissions++; return 'example' },
    async reconcile() { checks++; return /** @type {const} */ ('published') }
  }
  const add = (day, discoveries, ended = when - 7200000) => {
    fs.writeFileSync(path.join(episodeDir(root), episodeName(day) + '.mp4'), 'demo footage ' + day)
    indexFilm(root, {day, ended, trained: 10 + day, areas: 1, breakthroughs: 1, partial: false, recipes: 0, surprise: .5,
      discoveries: Array(discoveries).fill('x'), scenes: [{tag: 'First sighting', headline: 'headline', voice: 'voice'}]})
  }
  for (let n = 1; n <= 5; n++) add(n, n)
  add(6, 10, when)
  const run = (now = when) => refreshQueue(root, {now, services, dispatch: true})
  return {root, run, add, services, counts: () => [credit, submissions, checks]}
}

test('New York slates use the previous calendar date and the correct daylight saving offset', () => {
  for (const [now, yesterday, expected] of [
    ['2026-03-08T05:01:00Z', '2026-03-07', [13, 18, 23]],
    ['2026-11-01T04:01:00Z', '2026-10-31', [14, 19, 0]]
  ]) {
    const jobs = [2, 3, 4, 5].map(day => ({day, trained: 30, recipes: 0, breakthroughs: 0, surprise: 0,
      areas: 5, discoveries: day, date: yesterday, hash: 'fake'}))
    const slate = plan(jobs, Date.parse(String(now)))
    assert.deepEqual(slate.jobs.map(j => j.day), [5, 4, 3])
    assert.deepEqual(slate.jobs.map(j => new Date(j.scheduled).getUTCHours()), expected)
  }
})

test('a missing connection keeps every film local. Three prior-day winners freeze before using credits', async t => {
  const {root, run, add, counts} = fixture(t)
  const local = await run()
  assert.deepEqual(local.provisional.map(item => item.day), [6])
  assert.deepEqual(local.results, ['local only', 'local only', 'local only'])
  assert.deepEqual(counts(), [0, 0, 0])
  save(settings(root), linked)
  const result = await run()
  assert.deepEqual(result.results, ['scheduled', 'scheduled', 'scheduled'])
  assert.deepEqual(counts(), [3, 3, 1])
  add(8, 12)
  assert.deepEqual((await run()).results, result.results)
  assert.deepEqual(counts(), [3, 3, 2])
  assert.deepEqual((await run(Date.parse('2026-12-15T02:00:00Z'))).results, ['published', 'published', 'published'])
  assert.deepEqual(counts(), [3, 3, 6])
})

test('uncertain upload reconciles, cached speech is reused, and ambiguous speech requests cannot charge twice', async t => {
  const {root, services, counts} = fixture(t)
  const picks = JSON.parse(fs.readFileSync(path.join(root, 'runs/explorer/studio/films/Day 00002.json'), 'utf8'))
  const job = plan([picks], when).jobs[0]
  const lost = async () => { throw Error('timeout') }
  await assert.rejects(deliver(root, linked, job, when, {...services, schedule: lost}), /timeout/)
  assert.deepEqual(counts(), [1, 0, 0])
  assert.equal(await deliver(root, linked, job, when, services), 'published')
  assert.deepEqual(counts(), [1, 0, 1])
  const other = {...job, id: job.id + 'b'}
  await assert.rejects(deliver(root, linked, other, when, {...services, speak: lost}), /timeout/)
  assert.equal(await deliver(root, linked, other, when, services), 'speech uncertain')
  assert.deepEqual(counts(), [1, 0, 1])
})

test('failed profile verification, past slots and changed source files block external writes', async t => {
  const {root, services, run, counts} = fixture(t)
  save(settings(root), linked)
  const check = services.profile
  services.profile = async () => { throw Error('offline') }
  await run()
  assert.deepEqual(counts(), [0, 0, 0])
  services.profile = check
  for (const day of [3, 4, 5]) fs.writeFileSync(path.join(episodeDir(root), episodeName(day) + '.mp4'), 'changed')
  assert.ok((await run()).results.every(s => s === 'source video changed'))
  assert.ok((await run(Date.parse('2026-12-15T02:00:00Z'))).results.every(s => s.startsWith('slot passed')))
  assert.deepEqual(counts(), [0, 0, 2])
})

test('corrupt local settings never leak keys or start a provider call', async t => {
  const {root, run, counts} = fixture(t)
  fs.writeFileSync(settings(root), 'demo-secret-fragment')
  await assert.rejects(run(), error => {
    assert.ok(error instanceof Error)
    assert.match(error.message, /accounts.json/)
    assert.doesNotMatch(error.message, /demo-secret/)
    return true
  })
  assert.deepEqual(counts(), [0, 0, 0])
})

test('queue labels use singular counts when one outcome was recorded', async t => {
  const {root, run} = fixture(t)
  await run()
  const note = fs.readFileSync(path.join(episodeDir(root), 'Publishing queue.md'), 'utf8')
  assert.match(note, /1 new area · 1 breakthrough · 0 new layouts/)
})
