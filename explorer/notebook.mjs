import fs from 'node:fs'
import path from 'node:path'
import { atomic, digest } from './journal-archive.mjs'
import { briefLink, patterns, stepLink, sorter, reviewer, readable, quantity, measured } from './day-memory.mjs'
import { movementChange } from '../watch/hud.js'

const marker = '<!-- Pip memory v1 '
const index = 'Memory index.json'
const positive = n => Number.isSafeInteger(n) && n > 0
const count = n => Number.isSafeInteger(n) && n >= 0

// Human notes and instructions are never parsed as facts. Refuse to
// replace a generated page if the operator has added an annotation.
export function saveNote(root, name, text) {
  const file = path.join(root, name + '.md')
  const next = marker + digest(text) + ' -->\n' + text
  let old
  if (fs.existsSync(file)) {
    if (!fs.lstatSync(file).isFile()) return false
    old = fs.readFileSync(file)
    const source = old.toString('utf8')
    if (source === next) return true
    const body = source.slice(source.indexOf('\n') + 1)
    if (source !== marker + digest(body) + ' -->\n' + body) return false
  }
  atomic(file, next, old)
  return true
}

export function saveIndex(root, summary, selection, history) {
  const recent = selection.keys.map(k => history.get(k)).filter(Boolean)
  const keys = new Set([...recent, ...patterns(history, 20)])
  const rows = [...keys].map(({key, days, attempts, effects, last}) => ({key, days, attempts, effects, last}))
  const data = {day: summary.day, last: summary.last, sorted: selection.sorted, reviewed: selection.reviewed,
    origin: selection.origin, key: selection.keys[0], rows}
  const body = JSON.stringify(data)
  const file = path.join(root, index)
  const next = JSON.stringify({format: 'pip-memory-1', digest: digest(body), data}) + '\n'
  let old
  if (fs.existsSync(file)) {
    if (!fs.lstatSync(file).isFile()) return false
    old = fs.readFileSync(file)
    if (old.toString('utf8') === next) return true
    let prior
    try { prior = JSON.parse(old.toString('utf8')) } catch { return false }
    if (prior?.format !== 'pip-memory-1' || !prior.data || digest(JSON.stringify(prior.data)) !== prior.digest) return false
  }
  atomic(file, next, old)
  return true
}

function loadIndex(file) {
  const stats = fs.lstatSync(file)
  if (!stats.isFile() || stats.size > 32768) return
  const {format, digest: hash, data} = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (format !== 'pip-memory-1' || !data || digest(JSON.stringify(data)) !== hash ||
      !positive(data.day) || !positive(data.last) || !Array.isArray(data.rows) || data.rows.length > 23 ||
      (data.origin != null && (!positive(data.origin) || data.origin > data.last))) return
  if (data.rows.some(r => typeof r?.key !== 'string' || r.key.length > 600 || !positive(r.days) ||
    r.days > data.day || !positive(r.attempts) || r.attempts > data.last || r.days > r.attempts ||
    !count(r.effects) || r.effects > r.attempts || !positive(r.last) || r.last > data.last)) return
  return data
}

function shortText(memory) {
  const book = memory.calendar.today
  const recall = memory.dayMemory
  const follow = memory.calendar.recent?.at(-1)?.followUp
  const lines = ['# Short-term memory', '', '[[Thinking]] · [[Long-term memory]] · [[Daily review]] · [[Goals]]', '',
    '## Day ' + book.day, '', 'Through ' + stepLink(book.last) + ' · ' + quantity(book.completed, 'completed attempt') + ' · ' +
    quantity(book.questions, 'experiment') + ' · ' + quantity(book.surprises, 'contradicted prediction') + ' · ' +
    quantity(book.deaths, 'death') + '.', '']
  const goal = memory.goals?.active
  if (goal) lines.push('**Current question** — ' + goal.question, '')
  if (book.mobility?.last) lines.push('**Movement** · At ' + stepLink(book.mobility.last.step) + ' · ' +
    movementChange(book.mobility.last) + ' See [[Learning]].', '')
  for (const lesson of book.lessons.slice(0, 3)) {
    if (lesson.step === follow?.finished) continue
    lines.push('- ' + lesson.question + ' ' + lesson.findings + ' ' + stepLink(lesson.step))
  }
  for (const gain of book.gains.slice(-2)) lines.push('- ' + gain.result + ' at ' + stepLink(gain.step))
  if (recall?.day && recall.day < book.day) {
    const selected = recall.rows.find(r => r.key === recall.key)
    lines.push('', '## From ' + briefLink(recall.day), '',
      'Sorted by ' + (recall.sorted ? sorter : 'local rules') + ' · reviewed by ' + (recall.reviewed ? reviewer : 'local rules') + '.')
    if (selected && !follow?.reviewed) lines.push('', (recall.origin ? '**Suggested check**' : '**Evidence to watch**') + ' · ' + readable(selected.key) +
      '. ' + measured(selected) + ' before today. ' + stepLink(selected.last) + '.')
  }
  if (follow?.key && follow.start >= book.first && follow.start <= book.last) {
    lines.push('', '**' + (follow.reviewed ? 'Morning test selected by Qwen3 8B' : 'My morning test') + '** · ' +
      readable(follow.key) + ' from ' + stepLink(follow.origin) + '. I started at ' + stepLink(follow.start) + '.')
    const prior = recall?.rows?.find(r => r.key === follow.key)
    if (prior && (follow.reviewed || recall.key !== follow.key)) lines.push('', measured(prior) + ' before today.')
    if (follow.finished) lines.push('', follow.verdict + ' · ' + follow.findings + ' ' + stepLink(follow.finished) + '.')
  }
  lines.push('', '## Recent actions', '')
  for (const r of memory.recent.filter(r => r.day === book.day).slice(-3).reverse()) {
    lines.push('- ' + stepLink(r.step) + ' · ' + r.key + ' · ' + r.result)
  }
  return lines.join('\n') + '\n'
}

// The active index contains at most 23 measured associations. It stays
// outside the trained checkpoint and can always be regenerated from play.
export function notebook(root) {
  let cached, previous, checked = -Infinity
  return {
    read(memory) {
      const day = memory.calendar?.recent?.at(-1)
      if (!day) return {}
      if (memory.steps - checked >= 3 || (cached && cached.day !== day.day)) {
        checked = memory.steps
        try { cached = loadIndex(path.join(root, index)) } catch { cached = undefined }
        if (cached?.day !== day.day || cached?.last !== day.last) cached = undefined
      }
      if (!cached || cached.last >= memory.steps || cached.day !== day.day || cached.last !== day.last) return {}
      return cached
    },
    write(memory) {
      const today = memory.calendar?.today
      if (!today || !positive(today.last)) return
      const follow = memory.calendar.recent?.at(-1)?.followUp
      const key = [today.day, Math.floor(today.last / 12), today.questions, today.deaths, memory.dayMemory?.day,
        memory.goals?.active?.start, today.gains.length, follow?.start, follow?.finished].join('/')
      if (key === previous) return
      previous = key
      try { saveNote(root, 'Short-term memory', shortText(memory)) }
      catch { console.warn('Short-term note unavailable. The action checkpoint is intact.') }
    }
  }
}

// Match just the proposed test to the index. Never send its key, names,
// positions, prose, layout or step numbers to either daily model.
export function recallPattern(index, q) {
  if (!index?.rows?.length) return
  const match = r => {
    if (q.family === 'surface') return r.key === 'mine ' + q.object
    if (q.family === 'use') return r.key === 'use ' + q.object
    if (q.family === 'collect') return r.key === 'pickup ' + q.object
    if (q.family === 'attach') return r.key === 'place ' + q.item + ' against ' + q.object
    if (q.family === 'repeat') return r.key === q.key
    return false
  }
  const pattern = index.rows.find(r => r.days >= 2 && match(r))
  if (!pattern) return
  const {days, attempts, effects, last} = pattern
  return {days, attempts, effects, last}
}
