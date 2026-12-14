import { basicKey } from './controls.mjs'

// This only governs deliberate questions. Every control remains available
// to the learned policy, including one that can disprove a settled result.
export const agreement = 6
const recentGap = 32

// A signed count of consecutive measured effects or non-effects, capped at
// the threshold. Totals alone cannot distinguish a stopped trial.
function run(trial) {
  return Number.isInteger(trial?.run) ? trial.run : 0
}

// The working table keeps rich examples for 1,024 keys. When one leaves,
// retain only its measured counts and run, so forgetting the full example
// cannot immediately make a familiar experiment look new.
const pastLimit = 4096
const knownKey = key => typeof key === 'string' && key.length <= 600 &&
  /^(?:walk|jump|swim|turn|mine|use|place|pickup|craft|attack) [a-z0-9 _·°,.[\]-]+$/.test(key)

export function priorTrial(memory, key) {
  const current = memory?.trials?.[key]
  if (current) return current
  const row = memory?.pastTrials?.[key]
  if (!Array.isArray(row)) return
  const [last, attempts, effects, run, changedAt] = row
  return {last, attempts, effects, run, changedAt, harm: 0, since: {attempts, effects}, observed: {last, attempts, effects}}
}

export function logTrial(memory, key) {
  const trial = memory.trials[key] ??= priorTrial(memory, key) ?? {attempts: 0, effects: 0, harm: 0}
  if (memory.pastTrials) delete memory.pastTrials[key]
  return trial
}

export function keepEvidence(memory, key, trial) {
  if (!trial.observed?.attempts || !knownKey(key)) return
  const past = memory.pastTrials ??= {}
  const {last, attempts, effects} = trial.observed
  past[key] = [last, attempts, effects, run(trial), trial.changedAt ?? 0]
  const keys = Object.keys(past)
  if (keys.length > pastLimit) delete past[keys.reduce((a, b) => past[a][0] < past[b][0] ? a : b)]
}

export const settled = (memory, key) => Math.abs(run(priorTrial(memory, key))) >= agreement
export const unfinished = result => /^(?:Digging stopped|Layout stopped|Use stopped|skipped:|No room to empty|Could not |Item no longer|Grid no longer|Drop no longer|Target no longer|Creature out of reach)/.test(result)

// Bootstrap only from completed events for this checkpoint. Historical
// interruptions still cost time, but cannot establish a scientific result.
export function earlierRuns(memory, rows) {
  if (memory.inquiryEdition || !memory.model) return
  const counts = new Map(), invalid = new Set()
  let last = 0
  for (const row of rows) {
    if (!Number.isSafeInteger(row.step) || row.step <= last || row.step < memory.model.start || row.step > memory.steps) continue
    if (last && row.step !== last + 1) {
      for (const t of counts.values()) { delete t.run; delete t.changedAt }
    }
    last = row.step
    const stopped = row.interrupted || row.unmeasured || unfinished(row.result)
    if (stopped) invalid.add(row.step)
    if (!Object.hasOwn(memory.trials, row.key) && !knownKey(row.key)) continue
    const trial = counts.get(row.key) ?? {observed: {attempts: 0, effects: 0}}
    if (typeof row.effect === 'boolean' && !stopped) observeRun(trial, row.effect, row.step)
    if (stopped && !row.interrupted) trial.stoppedAt = row.step
    counts.set(row.key, trial)
  }
  return {counts, invalid}
}

export function applyRuns(memory, prior) {
  if (memory.inquiryEdition || !prior) return
  for (const [key, row] of prior.counts) {
    if (Object.hasOwn(memory.trials, key)) Object.assign(memory.trials[key], row)
    else keepEvidence(memory, key, row)
  }
  const calendar = memory.calendar
  if (calendar) {
    const valid = c => !prior.invalid.has(c.origin)
    calendar.pending = (calendar.pending ?? []).filter(valid)
    if (calendar.today) calendar.today.candidates = (calendar.today.candidates ?? []).filter(valid)
  }
  for (const q of [...memory.lab?.history ?? [], memory.lab?.active]) {
    if (q?.origin && prior.invalid.has(q.origin)) {
      if (!q.finished) { delete memory.lab.active; continue }
      q.verdict = 'Inconclusive'
      q.measurements = 'The original action stopped, so I cannot compare these results.'
    }
    if (q?.trials?.some(t => prior.invalid.has(t.step))) {
      q.trials = q.trials.filter(t => !prior.invalid.has(t.step))
      if (q.finished) {
        q.verdict = 'Inconclusive'
        q.measurements = 'An earlier action stopped. I kept ' + q.trials.length + ' completed measurements.'
      }
    }
  }
  memory.inquiryEdition = 1
}

// Called before the trial totals are incremented, and only on observations
// with a measured outcome. A single contrary result reopens the question.
export function observeRun(trial, effect, step) {
  const measured = trial.observed ??= {attempts: 0, effects: 0}
  if (step <= measured.last) return
  measured.last = step
  measured.attempts++
  measured.effects += +effect
  const previous = run(trial)
  const sign = effect ? 1 : -1
  if (previous * sign <= -agreement) trial.changedAt = step
  trial.run = sign * Math.min(agreement, Math.max(0, previous * sign) + 1)
  if (Math.abs(trial.run) === agreement) delete trial.changedAt
}

export function keyOf(q) {
  switch (q.family) {
    case 'surface': return 'mine ' + q.object
    case 'use': return 'use ' + q.object
    case 'attach': return 'place ' + q.item + ' against ' + q.object
    case 'collect': return 'pickup ' + q.object
    case 'repeat': return q.key
  }
}

// Wording, a different step number, and a fresh adviser cannot turn the
// same experiment into a new one. A changed observation can.
export function openQuestion(memory, key) {
  if (settled(memory, key)) return false
  const last = memory.lab?.history?.findLast(q => keyOf(q) === key && q.finished)
  if (!last) return true
  const trial = priorTrial(memory, key)
  return trial?.changedAt > last.finished ||
    (memory.steps - last.finished >= recentGap && (last.verdict === 'Inconclusive' || trial?.observed?.last > last.finished))
}

// Raw attempts are still useful for time and safety. Only give an adviser
// counts supported by completed observations, including on the upgrade day.
export function studyTrials(trials, pastTrials = undefined) {
  const rows = Object.fromEntries(Object.entries(trials).map(([key, t]) => [key, t.observed ?
    {...t, ...t.observed, since: t.observed, last: t.observed.last} : t]))
  for (const key of Object.keys(pastTrials ?? {})) rows[key] ??= priorTrial({pastTrials}, key)
  return rows
}

// Use the same coarse environmental distinction as the action model.
export function context(view) {
  const near = view.blocks.some(b => b.distance < 2 && b.pos?.[1] >= Math.floor(view.pos?.[1]))
  return (view.wet ? 'wet' : 'dry') + (near ? ', close surface' : ', open view')
}

const motionKey = (family, scene) => family + '/' + scene
export function motionOpen(memory, family, scene) {
  const memo = memory.lab?.motion?.[motionKey(family, scene)]
  if (memo?.agree >= 2 || memory.steps - memo?.step < recentGap) return false
  const attempt = memory.lab?.history?.findLast(q => q.family === family && q.scene === scene)
  return attempt?.verdict !== 'Inconclusive' || memory.steps - attempt.finished >= recentGap
}

// Keep the raw averages and the original verdict in the journal. For
// deciding whether to repeat the test, a tiny change of winner is not new
// evidence when neither control ever met the existing movement threshold.
const comparison = (distances, result) => distances.length && distances.every(d => d < .6) ? 'short' : result

// A comparison measures distance. A survey measures discoveries. Neither
// can be judged from the much coarser effect flag for a single movement.
export function finishMotion(lab, q, result) {
  if (!q.scene || !['survey', 'compare'].includes(q.family) || q.verdict === 'Inconclusive' ||
      typeof result !== 'boolean' || q.trials.some(t => t.scene !== q.scene)) return
  const motion = lab.motion ??= {}
  const key = motionKey(q.family, q.scene)
  const old = motion[key]
  if (q.family === 'survey' && result) { delete motion[key]; return }
  if (q.family === 'compare') result = comparison(q.trials.map(t => t.distance), result)
  motion[key] = {step: q.finished, result, agree: old?.result === result ? 2 : 1}
}

// At most four scenes per family and two free measurements per control.
// Compare the same two controls under the same conditions as the study.
export function observeMotion(memory, view, row) {
  const motion = memory.lab?.motion
  if (!motion) return
  if (row.newRegion || row.first?.length) {
    for (const key of Object.keys(motion)) if (key.startsWith('survey/')) delete motion[key]
  }
  if (row.decision?.safety || row.decision?.encounter || row.decision?.testing || row.damage ||
      row.beforeDamage || row.interrupted || row.unmeasured ||
      !Number.isFinite(row.distance)) return
  const key = motionKey('compare', context(view))
  const memo = motion[key]
  if (!memo || memo.agree < 2) return
  const [a, b] = view.wet ? ['jump', 'swim'] : ['walk', 'jump']
  if (basicKey(row.key) !== row.key) return
  if (row.kind !== a && row.kind !== b) return
  const pairs = memo.pairs ??= {[a]: [], [b]: []}
  pairs[row.kind] = [...pairs[row.kind].slice(-1), row.distance]
  if (pairs[a].length < 2 || pairs[b].length < 2) return
  const mean = k => +((pairs[k][0] + pairs[k][1]) / 2).toFixed(2)
  if (comparison([...pairs[a], ...pairs[b]], mean(b) > mean(a)) !== memo.result) delete motion[key]
  else delete memo.pairs
}
