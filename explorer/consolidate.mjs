// One background worker per sunrise. The game never waits on model I/O.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { measure, remember, chooseEvidence, ask, dayName, dailyText, longText } from './day-memory.mjs'
import { atomic, digest, compactPage, readStep, restorePage, pageNumbers } from './journal-archive.mjs'
import { saveNote, saveIndex } from './notebook.mjs'

const home = path.resolve(import.meta.dirname, '..')
const vaultPath = root => path.join(root, 'Minecraft Field Notes/First Contact')
const cachePath = root => path.join(root, 'runs/explorer/sunrise')
const positive = n => Number.isSafeInteger(n) && n > 0
const revision = 4 // Exclude a stopped origin even when its later trials finished.

function checkpoint(root) {
  const fence = String.fromCharCode(96).repeat(3)
  const raw = fs.readFileSync(path.join(vaultPath(root), 'Memory.md'), 'utf8')
  const m = JSON.parse(raw.split('\n' + fence + 'json\n')[1]?.split('\n' + fence)[0])
  const today = m.calendar?.today
  if (!positive(today?.day) || !positive(today.first) || !positive(m.model?.start) ||
      today.last !== m.steps || today.first > today.last || m.recent.at(-1)?.day !== today.day) return
  return {today: today.day, first: today.first, start: m.model.start, pending: m.calendar.pending ?? [],
    last: m.calendar.recent.at(-1), step: m.steps}
}

export function recordedDay(file, day, previousStops = new Set()) {
  const rows = []
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"type":"end"')) continue
    const event = JSON.parse(line)
    if (event.type === 'end') rows.push(event.data)
  }
  return measure(day, rows, previousStops)
}

function readCache(file, day) {
  if (!fs.existsSync(file)) return
  try {
    const json = gunzipSync(fs.readFileSync(file), {maxOutputLength: 8 * 1024 * 1024})
    const {hash, data} = JSON.parse(json.toString('utf8'))
    if (hash === digest(JSON.stringify(data)) && data.summary.day === day) return data
  } catch { /* Rebuild damaged derived data from the original event log. */ }
}

function acquire(dir) {
  fs.mkdirSync(dir, {recursive: true, mode: 0o700})
  const file = path.join(dir, 'writing.lock')
  if (fs.existsSync(file)) {
    // A crashed writer leaves only a process ID. Never take a live lock.
    try {
      const pid = Number(fs.readFileSync(file, 'utf8'))
      if (!positive(pid)) return
      process.kill(pid, 0)
      return
    } catch (error) {
      if (error.code !== 'ESRCH') return
      fs.unlinkSync(file)
    }
  }
  try { fs.writeFileSync(file, String(process.pid), {flag: 'wx', mode: 0o600}) }
  catch (error) { if (error.code === 'EEXIST') return; throw error }
  return () => {
    if (fs.readFileSync(file, 'utf8') === String(process.pid)) fs.unlinkSync(file)
  }
}

export async function consolidate(root, signal, consult = ask, archive = true) {
  const vault = vaultPath(root)
  const cache = cachePath(root)
  const recording = path.join(root, 'runs/explorer/recordings')
  const result = {days: 0, built: 0, latest: 0, sorted: false, reviewed: false, pages: 0,
    original: 0, compact: 0, skipped: 0, busy: false}
  const state = checkpoint(root)
  if (!state) return result
  if (!fs.existsSync(recording)) return {...result, skipped: state.last ? 1 : 0}
  const release = acquire(cache)
  if (!release) return {...result, busy: true}
  try {
    const days = fs.readdirSync(recording).map(s => Number(/^Day (\d+)$/.exec(s)?.[1]))
      .filter(n => positive(n) && n < state.today).sort((a, b) => a - b)
    const history = new Map()
    const previousStops = new Set()
    let exclusions = ''
    const recent = [], briefs = [], receipts = []
    let latest, through = 0
    // A bad recording must not replace a good comparison with a partial
    // one, or cache a model choice based on an incomplete history.
    const gap = () => ({...result, skipped: result.skipped + 1})
    if (days.at(-1) !== state.last?.day) return gap()
    for (const day of days) {
      signal.throwIfAborted()
      const name = dayName(day)
      const file = path.join(recording, name, 'events.jsonl')
      const saved = path.join(cache, name + '.json.gz')
      if (!fs.existsSync(file)) return gap()
      const expected = through ? through + 1 : state.start
      const newest = day === state.last?.day
      const fits = s => s.first === expected && s.last < state.first &&
        (!newest || s.last === state.last.last && s.last + 1 === state.first)
      const info = fs.statSync(file)
      const stamp = [info.size, info.mtimeMs, state.start, exclusions].join('/')
      let record = readCache(saved, day)
      if (record?.stamp !== stamp || record.revision !== revision) {
        let summary
        try { summary = recordedDay(file, day, previousStops) }
        catch { return gap() }
        if (!fits(summary)) return gap()
        // A corrected comparison changes the prose, not the completed
        // trials. Preserve the original adviser choice when its measured
        // groups still agree and its proposed origin remains valid.
        if (record && !summary.stopped?.includes(record.selection.origin) &&
            record.summary.first === summary.first && record.summary.last === summary.last &&
            JSON.stringify(summary.groups) === JSON.stringify(record.summary.groups)) {
          record = {...record, revision, stamp, summary}
        } else {
          const pending = newest ? state.pending : []
          const selection = await chooseEvidence(summary, history, pending, signal, newest ? consult : null)
          record = {revision, stamp, summary, selection, retrospective: !newest || state.step - state.first > 150}
          result.built++
        }
        signal.throwIfAborted()
        const still = fs.statSync(file)
        if (still.size !== info.size || still.mtimeMs !== info.mtimeMs) throw Error('Recording changed during review')
        receipts.push({saved, bytes: gzipSync(JSON.stringify({hash: digest(JSON.stringify(record)), data: record}))})
      }
      const {summary, selection, retrospective} = record
      if (!fits(summary)) return gap()
      if (summary.stopped?.length) {
        for (const step of summary.stopped) previousStops.add(step)
        exclusions = digest(exclusions + '/' + summary.stopped.join(','))
      }
      briefs.push({name, text: dailyText(summary, selection, history, retrospective)})
      remember(history, summary)
      recent.push(day)
      latest = record
      through = summary.last
      result.days++
      result.latest = day
    }
    if (!latest) return state.last ? gap() : result
    if (through + 1 !== state.first || state.last?.day !== latest.summary.day || state.last.last !== through) return gap()
    const current = checkpoint(root)
    if (!current || current.first !== state.first || current.today !== state.today || current.step < state.step) return result
    for (const {saved, bytes} of receipts) atomic(saved, bytes)
    for (const {name, text} of briefs) {
      signal.throwIfAborted()
      if (!saveNote(vault, path.join('Briefs', name), text)) result.skipped++
    }
    if (!saveNote(vault, 'Long-term memory', longText(history, recent))) result.skipped++
    if (!saveIndex(vault, latest.summary, latest.selection, history)) result.skipped++
    result.sorted = latest.selection.sorted
    result.reviewed = latest.selection.reviewed
    // Never rewrite an active or mixed page, a legacy page, an unrecorded
    // stretch, or a partial journal. Archive only after committing the notes.
    if (archive && !result.skipped && !fs.existsSync(path.join(cache, 'keep-full-pages'))) {
      for (const page of pageNumbers(root)) {
        signal.throwIfAborted()
        if ((page - 1) * 100 + 1 < state.start || page * 100 >= state.first) continue
        const change = compactPage(root, page, state.today)
        if (change) {
          result.pages++
          result.original += change.original
          result.compact += change.compact
        }
      }
    }
    return result
  } finally { release() }
}

export function restoreJournal(root) {
  const dir = cachePath(root)
  const release = acquire(dir)
  if (!release) throw Error('A review is still running')
  try {
    atomic(path.join(dir, 'keep-full-pages'), 'Keep original journal pages.\n')
    let count = 0
    for (const page of pageNumbers(root)) if (restorePage(root, page)) count++
    return count
  } finally { release() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort())
  process.once('SIGTERM', () => stop.abort())
  const [mode, value] = process.argv.slice(2)
  if (mode === '--step') process.stdout.write(readStep(home, Number(value)))
  else if (mode === '--restore') console.log('Restored pages', restoreJournal(home))
  else if (mode === '--sunrise' || mode === '--notes-only') {
    const result = await consolidate(home, stop.signal, ask, mode === '--sunrise')
    console.log('Daily memory', result)
    if (result.skipped || result.busy) process.exitCode = 1
  } else throw Error('Use --sunrise, --notes-only, --step NUMBER or --restore.')
}
