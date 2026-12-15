// The queue is driven by completed game days. The current New York date is
// provisional. Only the prior date can produce paid requests and uploads.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { episodeDir, episodeName } from './record.mjs'
import { profile, speak, mix, schedule, reconcile } from './providers.mjs'

export const studioDir = root => path.join(root, 'runs/explorer/studio')
export const settings = root => path.join(studioDir(root), 'accounts.json')
const calendar = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', day: '2-digit', month: '2-digit', year: 'numeric'})
const hour = new Intl.DateTimeFormat('en-GB', {timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23'})
const dayOf = timestamp => calendar.format(timestamp)
const sha = data => createHash('sha256').update(data).digest('hex')
function read(file) {
  // JSON parser errors can include part of a private token in their message.
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) }
  catch { throw Error('Could not read studio file ' + path.basename(file)) }
}
export function save(file, data) {
  const temp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', {mode: 0o600})
  fs.renameSync(temp, file)
}

export function indexFilm(root, book) {
  const dir = path.join(studioDir(root), 'films')
  fs.mkdirSync(dir, {recursive: true, mode: 0o700})
  const file = path.join(dir, episodeName(book.day) + '.json')
  if (fs.existsSync(file)) return
  const video = fs.readFileSync(path.join(episodeDir(root), episodeName(book.day) + '.mp4'))
  const {day, ended, recipes, breakthroughs, surprise, discoveries, areas, trained, partial, scenes} = book
  const hook = scenes.find(s => s.tag === 'First sighting' || s.tag === 'A working layout')?.headline ??
    scenes.find(s => s.tag.startsWith('What I learned'))?.detail ?? scenes[0].headline
  save(file, {day, date: dayOf(ended), hash: sha(video), trained, partial, recipes, breakthroughs,
    surprise, discoveries: discoveries.length, areas, hook, lines: scenes.map(s => s.voice)})
}

export function strongest(entries, date) {
  const score = e => (7 * Math.min(3, e.recipes) + 4 * Math.min(4, e.breakthroughs) +
    3 * Math.min(6, e.discoveries) + Math.min(6, Math.log2(1 + e.areas)) + 2 * e.surprise) *
    Math.min(1, e.trained / 15)
  return entries.filter(e => e.date === date && e.trained > 0)
    .map(e => ({...e, score: +score(e).toFixed(2)})).sort((a, b) => b.score - a.score || a.day - b.day)
    .slice(0, 3)
}

export function plan(entries, now) {
  const today = dayOf(now)
  const noon = Date.parse(today + 'T12:00:00Z')
  const yesterday = dayOf(noon - 86400000)
  // All three slots are after the local daylight-saving transition.
  const midnight = noon - Number(hour.format(noon)) * 3600000
  const picks = strongest(entries, yesterday)
  const slots = [9, 14, 19].map(h => new Date(midnight + h * 3600000).toISOString())
  return {today, yesterday, provisional: strongest(entries, today), jobs: picks.map((item, i) => ({
    ...item, scheduled: slots[i], id: 'pip-' + today + '-' + item.day + '-' + item.hash.slice(0, 16)
  }))}
}

function configured(config) {
  return config?.enabled === true && config.speechKey && config.uploadKey && config.profile &&
    config.accounts?.tiktok && config.accounts?.youtube && ['private', 'public'].includes(config.visibility) &&
    typeof config.madeForKids === 'boolean'
}

const providers = {profile, speak, mix, schedule, reconcile}
export async function deliver(root, config, job, now, services = providers) {
  if (!configured(config)) return 'awaiting connection'
  const dir = path.join(studioDir(root), job.id)
  fs.mkdirSync(dir, {recursive: true, mode: 0o700})
  const status = path.join(dir, 'delivery.json'), cache = path.join(dir, 'voice.json')
  const stamp = sha(JSON.stringify([config.profile, config.accounts, config.visibility, config.madeForKids]))
  let record = fs.existsSync(status) ? read(status) : {state: 'ready', stamp}
  if (record.stamp !== stamp) return 'account settings changed'
  if (['published', 'check both channels'].includes(record.state)) return record.state
  if (['scheduled', 'upload uncertain'].includes(record.state)) {
    if (record.remote && now < Date.parse(job.scheduled)) return 'scheduled'
    record.state = await services.reconcile(config, {...job, remote: record.remote})
    save(status, record)
    return record.state
  }
  if (Date.parse(job.scheduled) < now + 5 * 60000) return 'slot passed · local only'
  const source = path.join(episodeDir(root), episodeName(job.day) + '.mp4')
  if (sha(fs.readFileSync(source)) !== job.hash) return 'source video changed'
  if (!fs.existsSync(cache)) {
    // ElevenLabs has no guaranteed idempotent TTS key. Reserve the credit
    // before sending. An ambiguous outcome requires reconciliation.
    const claim = path.join(dir, 'speech-request')
    if (fs.existsSync(claim)) return 'speech uncertain'
    fs.writeFileSync(claim, job.id, {flag: 'wx'})
    const audio = await services.speak(job.lines, config.speechKey)
    save(cache, audio)
  }
  const voiced = path.join(dir, 'narrated.mp4')
  if (!fs.existsSync(voiced)) services.mix(source, voiced, job.lines, read(cache))
  const movie = fs.readFileSync(voiced)
  record = {stamp, state: 'upload uncertain'}
  // A second renderer cannot post this job or spend another voice credit.
  try { fs.writeFileSync(status, JSON.stringify(record), {flag: 'wx', mode: 0o600}) }
  catch (error) { if (error.code === 'EEXIST') return read(status).state; throw error }
  record.remote = await services.schedule(config, job, movie)
  record.state = 'scheduled'
  save(status, record)
  return record.state
}

function list(rows) {
  if (!rows.length) return ['No completed episodes yet.', '']
  const count = (n, word) => n + ' ' + word + (n === 1 ? '' : 's')
  return rows.flatMap((film, i) => [
    '### ' + (i + 1) + '. [[' + episodeName(film.day) + ']]' + (film.partial ? ' · partial' : ''),
    '', film.hook, '', [count(film.discoveries, 'first sighting'), count(film.areas, 'new area'),
      count(film.breakthroughs, 'breakthrough'), count(film.recipes, 'new layout'), 'score ' + film.score].join(' · '),
    '', '**Narration**', '', film.lines.join(' '), ''
  ])
}

export async function refreshQueue(root, {now = Date.now(), dispatch = false, services = providers} = {}) {
  const dir = studioDir(root), catalog = path.join(dir, 'films')
  fs.mkdirSync(catalog, {recursive: true, mode: 0o700})
  const entries = fs.readdirSync(catalog).filter(name => /^Day \d+\.json$/.test(name)).map(name => read(path.join(catalog, name)))
  const {today, yesterday, provisional, jobs} = plan(entries, now)
  const config = fs.existsSync(settings(root)) ? read(settings(root)) : null
  const active = !!configured(config)
  const lines = ['# Pip’s publishing queue', '', '[[Learning]] · [[Discoveries]]', '',
    active ? 'TikTok and YouTube Shorts · ' + config.visibility :
      'Local only. Run `npm run connect` in the project to link ElevenLabs and Upload-Post.',
    '', 'Up to three picks per New York day. The next day’s posting times are 9 AM, 2 PM and 7 PM. Missed slots stay local.', '',
    '## ' + today + ' · current contenders', '', ...list(provisional),
    '## ' + yesterday + ' · prior day', '']
  // Freeze the slate before any paid action. A late film cannot replace a
  // scheduled one and turn three requests into four.
  const roster = path.join(dir, 'picks-' + today + '.json')
  if (dispatch && active && jobs.length && !fs.existsSync(roster)) {
    try { fs.writeFileSync(roster, JSON.stringify(jobs), {flag: 'wx', mode: 0o600}) }
    catch (error) { if (error.code !== 'EEXIST') throw error }
  }
  const selected = fs.existsSync(roster) ? read(roster) : jobs
  const results = []
  let available = active && dispatch
  if (available && selected.length) {
    try { await services.profile(config) }
    catch { available = false; lines.push('Account check failed. Check both channels before publishing.', '') }
  }
  for (const job of selected) {
    if (!/^pip-\d{4}-\d{2}-\d{2}-\d+-[a-f0-9]{16}$/.test(job.id)) throw Error('Invalid job id')
    const status = path.join(dir, job.id, 'delivery.json')
    let state = fs.existsSync(status) ? read(status).state : 'local only'
    if (available) {
      try { state = await deliver(root, config, job, now, services) }
      catch {
        state = fs.existsSync(status) ? read(status).state : 'check narration'
        available = false
      }
    }
    results.push(state)
    lines.push('- [[' + episodeName(job.day) + ']] · ' + state)
  }
  lines.push('', ...list(selected))
  fs.mkdirSync(episodeDir(root), {recursive: true})
  const file = path.join(episodeDir(root), 'Publishing queue.md')
  const tmp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, lines.join('\n'))
  fs.renameSync(tmp, file)
  return {provisional, results, active}
}
