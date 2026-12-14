// Summarize observations at sunrise. These are measured associations and
// testable follow-ups. No game strategy, item descriptions or recipes enter.
import fs from 'node:fs'
import path from 'node:path'
import { rehearse } from './brain.mjs'
import { canTest } from './mind.mjs'
import { unfinished } from './inquiry.mjs'
import { warning } from './survival.mjs'
import { movementChange } from '../watch/hud.js'

const readable = s => s.replaceAll('_', ' ')
const verbs = ['walk', 'jump', 'turn', 'swim', 'mine', 'use', 'craft', 'place', 'pickup', 'attack', 'eat']
const blank = () => ({edition: 1, recent: [], pending: []})
const count = (n, word, many = word + 's') => n + ' ' + (n === 1 ? word : many)
const link = n => '[[Journal ' + String(Math.ceil(n / 100)).padStart(5, '0') + '#Step ' + n + '|step ' + n + ']]'
export const reviewFile = n => 'Day ' + String(n).padStart(5, '0')

// Four different examples per eighth of a day. A long night in one place
// cannot crowd out an earlier discovery. Retain only transitions Pip really
// trained on, after any delayed credit, before they leave short-term replay.
function remember(book, row, weight, model) {
  const phase = Math.min(7, Math.max(0, Math.floor((row.tick ?? 0) / 3000)))
  const outside = book.examples.filter(x => x.phase !== phase)
  const here = book.examples.filter(x => x.phase === phase)
  const key = (row.result === 'death' ? 'death' : row.damage ? 'hurt' : row.recovered ? 'recovered' : 'outcome') + '/' + row.key
  const prior = here.find(x => x.key === key)
  if (!prior || weight > prior.weight) {
    const match = {step: row.step, key, phase, weight}
    book.examples = [...outside, ...here.filter(x => x !== prior).concat(match)
      .sort((a, b) => b.weight - a.weight || a.step - b.step).slice(0, 4)]
  }
  if (!model?.replay.length) return
  const oldest = model.replay[0]
  const saved = book.examples.find(x => x.step === oldest.step)
  if (saved) saved.sample = oldest
}

function collect(calendar, row, model = undefined) {
  if (!Number.isSafeInteger(row.day) || row.day < 1 || !Number.isSafeInteger(row.step) || !verbs.includes(row.kind)) return
  const book = calendar.today ??= {day: row.day, first: row.step, firstTick: row.tick, total: 0, completed: 0,
    stats: {}, questions: 0, surprises: 0, deaths: 0, kills: 0, injuries: 0, damage: 0, recoveries: 0,
    labels: [], gains: [], lessons: [], candidates: [], examples: [], areas: 0}
  if (book.day !== row.day || book.last >= row.step) return
  book.last = row.step
  book.lastTick = row.tick
  book.total++
  book.deaths += Number(row.result === 'death')
  book.kills += row.kills?.length ?? 0
  book.recoveries += Number(!!row.recovered)
  book.areas += Number(!!row.newRegion)
  if (row.mobility && !row.interrupted && !row.unmeasured) {
    const m = book.mobility ??= {mobile: 0, limited: 0}
    const {step, span, moved, status, attempts} = row.mobility
    if (status === 'mobile' || status === 'limited') {
      m[status]++
      m.last = {step, span, moved, status, attempts}
    }
  }
  if (row.survived === book.day) book.survived = true
  const damage = (row.damage ?? Math.max(0, -(row.health ?? 0))) + (row.beforeDamage ?? 0)
  book.damage = +(book.damage + damage).toFixed(2)
  if (damage > 0) book.injuries++
  if (row.interrupted && row.result !== 'death') return
  if (row.decision?.safety) {
    const recovery = book.recovery ??= {}
    const attempts = recovery[row.kind] ??= {total: 0, hurt: 0, improved: 0}
    const hurt = row.damage > 0 || row.result === 'death'
    attempts.total++
    attempts.hurt += Number(hurt)
    attempts.improved += Number(!hurt && (row.airChange > 0 || row.health > 0))
  }
  const surprise = row.decision?.prediction ? Math.abs(Number(!!row.effect) - row.decision.prediction.effect) : 0
  const weight = row.result === 'death' ? 6 : damage ? 4 : row.newGrid || row.kills?.length ? 3 :
    row.recovered || row.first?.length || row.kind === 'craft' && row.effect ? 2 : surprise
  if (model) remember(book, row, weight, model)
  if (row.result === 'death') book.losses = [...(book.losses ?? []).slice(-5), {step: row.step, kind: row.kind}]
  if (row.interrupted || row.unmeasured || unfinished(row.result)) return
  book.completed++
  for (const label of row.first ?? []) if (!book.labels.includes(label)) book.labels.push(label)
  const stat = book.stats[row.kind] ??= {count: 0, effects: 0, harm: 0}
  stat.count++
  stat.effects += Number(!!row.effect)
  stat.harm += Number(damage > (row.beforeDamage ?? 0))
  const estimate = row.decision?.prediction?.effect
  if (Number.isFinite(estimate) && estimate >= 0 && estimate <= 1) {
    const forecast = stat.forecast ??= {total: 0, expected: 0, observed: 0}
    forecast.total++
    forecast.expected += estimate
    forecast.observed += Number(!!row.effect)
  }
  if (row.conclusion && row.conclusion.verdict !== 'Inconclusive') {
    book.questions++
    const surprise = row.conclusion.verdict === 'Contradicted prediction'
    book.surprises += +surprise
    const lesson = {step: row.step, surprise, question: row.conclusion.question, findings: row.conclusion.findings,
      family: row.study?.family}
    book.lessons = [...book.lessons, lesson].sort((a, b) => +b.surprise - +a.surprise || b.step - a.step)
      .filter((x, i, all) => !all.slice(0, i).some(y => (x.family && y.family === x.family) || y.question === x.question)).slice(0, 3)
  }
  if (row.effect && (row.kind === 'craft' || row.newGrid) && !book.gains.some(g => g.key === row.key)) {
    book.gains.push({step: row.step, key: row.key, result: row.result})
    book.gains = book.gains.slice(-8)
  }
  if (damage || row.decision?.safety || ['turn', 'attack'].includes(row.kind) || row.study?.family === 'repeat') return
  // Keep several feasible alternatives. A new area may no longer contain
  // yesterday's materials, and a study cannot summon them.
  const score = row.newGrid || row.kind === 'craft' && row.effect ? 2 : surprise + (row.first?.length ? .4 : 0)
  if (book.candidates.some(q => q.key === row.key && q.score >= score)) return
  book.candidates = book.candidates.filter(q => q.key !== row.key)
  book.candidates.push({score, origin: row.step, key: row.key, control: row.kind, prior: !!row.effect,
    grid: row.grid, estimate: Math.round(100 * (row.decision?.prediction?.effect ?? .5))})
  book.candidates.sort((a, b) => b.score - a.score)
  book.candidates = book.candidates.filter((q, index, all) =>
    all.slice(0, index).filter(other => other.control === q.control).length < 3).slice(0, 12)
}

function finish(calendar, memory = undefined) {
  const book = calendar.today
  if (!book) return
  const {examples, candidates, ...summary} = book
  summary.retrospective = !memory
  if (memory) {
    const chosen = examples.filter(x => x.sample?.step === x.step || memory.model.replay.some(r => r.step === x.step))
      .sort((a, b) => Number(b.phase != null) - Number(a.phase != null) || a.step - b.step).slice(0, 32)
    summary.practiceSteps = chosen.map(x => x.step).sort((a, b) => a - b)
    summary.practiced = rehearse(memory.model, summary.practiceSteps, chosen.flatMap(x => x.sample ? [x.sample] : []))
  } else summary.practiced = 0
  calendar.recent = [...calendar.recent.slice(-6), summary]
  calendar.pending = candidates
  delete calendar.today
  return summary
}

export function recordDay(memory, row) {
  if (!row.day) return
  const calendar = memory.calendar ??= blank()
  const latest = calendar.recent.at(-1)
  if (latest && !latest.retrospective && latest.last + 1 === row.step && latest.day < row.day) {
    row.review = {day: latest.day, practiced: latest.practiced, questions: latest.questions, surprises: latest.surprises}
  }
  const follow = latest?.followUp
  if (follow && !follow.finished && row.conclusion?.start === follow.start) {
    follow.finished = row.step
    follow.findings = row.conclusion.findings
    follow.verdict = row.conclusion.verdict
    follow.steps = row.conclusion.steps ?? []
  }
  collect(calendar, row, memory.model)
  const book = calendar.today
  if (!book || book.day !== row.day || !row.goal || book.lastGoalStep >= row.step) return
  book.lastGoalStep = row.step
  const aims = book.goals ??= {completed: 0, setAside: 0, directed: 0, free: 0, examples: []}
  aims.directed += Number(row.goal.pursuit === 'pursue')
  aims.free += Number(row.goal.pursuit === 'explore')
  if (row.goal.outcome) {
    if (row.goal.success) aims.completed++
    else aims.setAside++
    aims.examples = [...aims.examples.slice(-3), {question: row.goal.question, outcome: row.goal.outcome, step: row.step}]
    delete aims.active
  } else aims.active = row.goal.question
}

// Allow the background worker time to compare yesterday with older trials.
// Play, safety and training continue. Fall back after 40 actual choices.
export function awaitingReview(memory) {
  const latest = memory.calendar?.recent?.at(-1)
  return !!(latest && memory.dayMemory && memory.calendar.pending.length &&
    memory.dayMemory.day !== latest.day && memory.steps - latest.last < 40)
}

// Only called at action boundaries. The next checkpoint commits review,
// learned weights and the first new-day action together.
export function sunrise(memory, view, focus = 'balanced') {
  if (!view?.day || !memory.model) return
  const calendar = memory.calendar ??= blank()
  const book = calendar.today
  if (book && book.day < view.day) {
    if (view.survived === book.day) book.survived = true
    finish(calendar, memory)
    // Only offer the reviewer trials whose inputs were present at dawn.
    // Keep the other candidates for later if the scene changes again.
    if (memory.dayMemory) {
      for (const row of calendar.pending) row.available = canTest({...row, family: 'repeat'}, view, memory)
    }
  }
  const review = calendar.recent.at(-1)
  if (!review || !calendar.pending.length || memory.lab?.active || warning(memory, view) ||
      focus !== 'balanced' || memory.steps - review.last > 150 || awaitingReview(memory)) return
  const advice = memory.dayMemory
  const suggested = advice?.day === review.day && advice.reviewed && advice.last === review.last &&
    calendar.pending.find(r => r.origin === advice.origin && r.key === advice.key)
  const ordered = suggested ? [suggested, ...calendar.pending.filter(r => r !== suggested)] : calendar.pending
  for (const row of ordered) {
    const q = {...row, family: 'repeat', source: 'Day ' + review.day + ' review', start: memory.steps + 1,
      limit: 2, trials: [], offTopic: 0, expect: true, prediction: 'I observe the same result again',
      test: 'Repeat ' + readable(row.key) + ' from step ' + row.origin,
      question: 'Can I repeat what I saw on day ' + review.day + ' when I tried to ' + readable(row.key.split(' · ')[0].split(' [')[0]) + '?'}
    if (!canTest(q, view, memory)) continue
    const lab = memory.lab ??= {history: []}
    lab.active = q
    review.followUp = {question: q.question, origin: q.origin, start: q.start, prior: q.prior, key: q.key}
    if (row === suggested) review.followUp.reviewed = true
    calendar.pending = []
    return
  }
}

export function *recordedSteps(root, memory, day = undefined, days = 8) {
  const dir = path.join(root, 'runs/explorer/recordings')
  if (!fs.existsSync(dir)) return
  for (const name of fs.readdirSync(dir).filter(n => /^Day \d+$/.test(n)).sort().slice(-days)) {
    if (day && name !== reviewFile(day)) continue
    const file = path.join(dir, name, 'events.jsonl')
    if (!fs.existsSync(file)) continue
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.includes('"type":"end"')) continue
      let event
      try { event = JSON.parse(line) } catch { continue }
      const row = event.data
      if (event.type !== 'end' || !Number.isSafeInteger(row?.step) || row.step < memory.model.start ||
          row.step > memory.steps || reviewFile(row.day) !== name) continue
      yield row
    }
  }
}

export function pastDays(root, memory) {
  if (memory.calendar?.edition || !memory.model?.trained) return
  const calendar = blank()
  // A notebook opened mid-day may predate the full-day sampler. Rebuild
  // its running statistics only from a complete matching run of steps. The
  // recording can restore counts, never missing model inputs or rewards.
  const old = memory.calendar?.today
  if (old) calendar.recent = structuredClone(memory.calendar.recent)
  const keep = new Set(memory.model.replay.map(r => r.step))
  for (const row of recordedSteps(root, memory, old?.day)) {
    if (old) {
      recordDay({calendar, model: keep.has(row.step) ? memory.model : undefined}, row)
      continue
    }
    if (calendar.today?.day < row.day) finish(calendar)
    collect(calendar, row)
  }
  if (!calendar.today) return
  if (old && (calendar.today?.first !== old.first || calendar.today.last !== old.last ||
      calendar.today.total !== old.total || old.total !== old.last - old.first + 1)) return
  calendar.pending = old ? memory.calendar.pending : []
  if (old?.survived) calendar.today.survived = true
  return calendar
}

export function reviewText(book) {
  const action = row => readable(row.key)
  const lines = ['# Day ' + book.day + ' review', '', '[[Daily review]] · [[Thinking]] · [[Survival]] · [[Questions]]', '',
    (book.retrospective ? 'Retrospective from saved play. ' : '') +
      (book.firstTick > 100 || book.lastTick < 23800 ? 'Partial recording. ' : '') +
      link(book.first) + ' through ' + link(book.last) + ' · ' + count(book.total, 'attempt') + '.', '',
    '## What I found', '',
    'I reached ' + count(book.areas, 'new area') + ' and finished ' + count(book.questions, 'experiment') + '. ' +
      count(book.surprises, 'result') + ' contradicted my prediction.', '']
  if (book.labels.length) lines.push('First sightings — ' + book.labels.map(readable).join(', ') + '.', '')
  if (book.mobility?.last) {
    const m = book.mobility
    lines.push('My range of movement narrowed ' + count(m.limited, 'time') + ' and widened ' + count(m.mobile, 'time') +
      '. Most recent change at ' + link(m.last.step) + '. ' + movementChange(m.last) + ' See [[Learning]].', '')
  }
  for (const gain of book.gains) lines.push('- At ' + link(gain.step) + ' I tried ' + action(gain) + '. I observed “' + readable(gain.result) + '”.')
  const goals = book.goals
  if (goals) {
    lines.push('', '## My goals', '', 'I completed ' + count(goals.completed, 'goal') + ' and put ' + goals.setAside + ' aside. ' +
      'I made ' + count(goals.directed, 'directed choice') + ' and ' + count(goals.free, 'free choice') + ' while pursuing goals.', '')
    for (const g of goals.examples) lines.push('- **' + g.question + '** ' + g.outcome + ' See ' + link(g.step) + '.')
    if (goals.active) lines.push('', 'I am still working on this [[Goals|goal]]. **' + goals.active + '**')
  }
  const lessons = new Map(book.lessons.map(l => [l.question, l]))
  for (const lesson of lessons.values()) lines.push('', '**' + lesson.question + '**', '',
    lesson.findings + (lesson.surprise ? ' That went against my prediction.' : '') + ' See ' + link(lesson.step) + '.')
  const predictions = Object.entries(book.stats).filter(([, s]) => s.forecast?.total >= 5)
    .map(([kind, {forecast: f}]) => ({kind, ...f, gap: Math.abs(f.expected - f.observed) / f.total}))
    .sort((a, b) => b.gap - a.gap)
  const miss = predictions[0]
  if (miss) lines.push('', '## Checking my predictions', '',
    'Across ' + miss.total + ' attempts at **' + miss.kind + '** my average predicted chance of an effect was ' +
    Math.round(100 * miss.expected / miss.total) + '%. I saw an effect on ' + count(miss.observed, 'attempt') + ' (' +
    Math.round(100 * miss.observed / miss.total) + '%). That was my largest gap among actions with at least five predictions.')
  lines.push('', '## Staying alive', '',
    'I recorded ' + book.damage + ' damage across ' + count(book.injuries, 'attempt') + ', ' +
    count(book.recoveries, 'recovery', 'recoveries') + ', ' + count(book.deaths, 'death') +
    ' and ' + count(book.kills, 'confirmed monster kill') + '.', '',
    book.survived ? 'I stayed alive from nightfall through dawn.' : 'I have no verified full night for this day.')
  for (const loss of book.losses ?? []) lines.push('', 'I died during **' + loss.kind + '** at ' + link(loss.step) + '.')
  if (book.recovery) {
    lines.push('', 'When I was trying to recover, I counted relief if my air or health rose without a new hit.', '')
    for (const [kind, r] of Object.entries(book.recovery)) {
      lines.push('- **' + kind + '** · relief on ' + r.improved + ' of ' + count(r.total, 'try', 'tries') +
        '. I took damage or died on ' + r.hurt + '.')
    }
  }
  lines.push('', '## Actions and evidence', '', 'Effects are observed changes. A hit during an action does not prove what caused it.', '',
    '| Action | Effects / tries | Attempts with damage |', '| --- | ---: | ---: |')
  for (const [kind, row] of Object.entries(book.stats)) lines.push('| ' + kind + ' | ' + row.effects + ' / ' + row.count + ' | ' + row.harm + ' |')
  lines.push('', '## What I will try next', '')
  if (book.practiced) {
    lines.push('I rehearsed ' + count(book.practiced, 'saved outcome') + ' without counting practice as new experience.', '')
    if (book.practiceSteps?.length === book.practiced) lines.push('> [!example]- Show the evidence I rehearsed',
      '> ' + book.practiceSteps.map(link).join(' · '), '')
  }
  const follow = book.followUp
  if (follow) {
    if (follow.reviewed) lines.push('Qwen3 8B selected this follow-up from my recorded trials at sunrise.', '')
    lines.push('**' + follow.question + '**', '',
      'Earlier evidence at ' + link(follow.origin) + '. I began testing again at ' + link(follow.start) + '.')
    if (follow.key) lines.push('', 'When I tried **' + readable(follow.key) + '** at ' + link(follow.origin) + ', I ' +
      (follow.prior ? 'observed an effect.' : 'saw no effect.'))
    if (follow.finished) lines.push('', '**' + follow.verdict + '** · ' + follow.findings + ' See ' + link(follow.finished) + '.')
  } else if (book.retrospective) lines.push('This review was reconstructed after the day ended. I did not replay these events as new experience.')
  else lines.push('I can retry a surprising result when its conditions are present and I am safe.')
  return lines.join('\n') + '\n'
}
