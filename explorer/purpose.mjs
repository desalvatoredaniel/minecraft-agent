// Drives are design choices. All examples, control identities, contrasts
// and thresholds for an individual project come from Pip's own attempts.
import { context } from './inquiry.mjs'
import { verifiedComparison } from './hypotheses.mjs'
import { recordReach } from './reach.mjs'

const scene = v => context(v) + (v.pitch === 90 ? '/up' : v.pitch === -90 ? '/down' : '/level')
const round = n => +n.toFixed(3)
const measured = row => !row.interrupted && !row.unmeasured && typeof row.effect === 'boolean'
const harm = row => row.damage > 0 || row.health < 0 || row.result === 'death'
const stepList = rows => rows.map(r => r.step)
const distance = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]))
const blank = () => ({evidence: [], history: [], reflections: [], studies: [], drives: {}, sinceFree: 0, through: 0})
const perSide = 3
const support = 12

// Summarize voluntary observations. A cue, lag or an unfinished attempt
// is never a data point for a comparison. Do count actual injuries separately.
function observation(before, row, after) {
  if (!after || !measured(row) || row.beforeDamage || row.decision?.safety || row.decision?.encounter) return
  const settled = v => v.wet || v.grounded !== false
  const known = new Set([...before.blocks, ...before.drops, ...before.creatures ?? []].map(r => r.name))
  for (const key of Object.keys(before.inventory)) known.add(key)
  return {step: row.step, key: row.key, scene: scene(before), effect: row.effect,
    gain: row.changes.some(c => c.startsWith('+')), harm: harm(row),
    discovery: !!(row.newRegion || row.newGrid || row.first?.some(k => !known.has(k))),
    movement: !!(settled(before) && settled(after) && distance(before.pos, after.pos) >= .6)}
}

function practice(rows) {
  const groups = new Map()
  for (const row of rows) {
    if (row.harm) continue
    const prior = groups.get(row.key) ?? []
    groups.set(row.key, [...prior.slice(-5), row])
  }
  return [...groups.values()].filter(set => set.length >= 3 && set.some(r => r.effect) && set.some(r => !r.effect))
    .sort((a, b) => b.at(-1).step - a.at(-1).step)
}

function drives(s) {
  const rows = s.evidence.slice(-48)
  if (!rows.length) return
  const rate = key => rows.filter(r => r[key]).length / rows.length
  const mixed = practice(rows)
  s.drives = {
    curiosity: round(1 / (1 + 8 * rate('discovery'))),
    competence: round(mixed.length / (mixed.length + 1)),
    autonomy: round(1 - rate('movement')),
    survival: round(Math.min(1, 6 * rate('harm') + (s.through - s.lastHurt < 48 ? .45 : 0))),
    understanding: s.hypothesis ? 1 : round(mixed.length / (mixed.length + 3))
  }
}

// These are testable intentions, never instructions for reaching a result.
// No known route or currently visible resource is required to start a search.
function propose(s, view, step, range) {
  const rows = s.evidence.slice(-48)
  const options = []
  function offer(drive, question, why, evidence, target, extra = {}) {
    if (!evidence.length) return
    const recent = s.history.slice(-3).filter(g => g.drive === drive).length
    const priority = s.drives[drive] * .45 ** recent
    if (priority <= 0) return
    options.push({priority, goal: {id: 'purpose/' + drive, drive, question, why, evidence,
      start: step, day: view.day, progress: 0, target, decisions: 0, lastProgress: step, ...extra}})
  }
  const found = rows.filter(r => r.discovery).length
  offer('curiosity', 'Can I find something unfamiliar or reach somewhere new?',
    'I saw something new on ' + found + ' of my last ' + rows.length + ' measured attempts.',
    stepList([rows[0], rows.at(-1)]), 1)
  const still = rows.filter(r => !r.movement)
  if (range?.plateau && !s.history.some(g => g.range && step - g.end < 96)) {
    offer('autonomy', 'Can I reach beyond the places I keep revisiting?',
      'I moved on ' + range.moved + ' of ' + range.attempts + ' travel attempts without extending my range.',
      [range.from, range.through], 1, {range: true, tries: 0})
  } else if (!range && still.length) offer('autonomy', 'Can I reach three separate places from here?',
    'I stayed near my starting point on ' + still.length + ' of ' + rows.length + ' attempts.',
    stepList(still.slice(-3)), 3, {points: [view.pos.slice()]})
  const set = practice(rows).find(group => !s.history.slice(-3).some(g => g.key === group[0].key))
  if (set) offer('competence', 'Can I repeat the effect I saw at step ' + set.findLast(r => r.effect).step + ' twice?',
    'The same control has given me different results.', stepList(set), 2, {key: set[0].key, tries: 0})
  if (s.lastHurt && step - s.lastHurt <= 48) {
    const span = Math.min(120, Math.max(8, (s.safeBeforeHit ?? 0) + 1))
    offer('survival', 'Can I go ' + span + ' measured steps without getting hurt?',
      'I was hurt at step ' + s.lastHurt + '.', [s.lastHurt], span)
  }
  const h = s.hypothesis
  if (h) offer('understanding', h.question, 'I have a difference to check against fresh observations.',
    h.evidence, 2 * perSide, {comparison: h.start, progress: h.trials.length})
  return options.sort((a, b) => b.priority - a.priority || Number(!!b.goal.range) - Number(!!a.goal.range) ||
    Number(b.goal.drive === 'understanding') - Number(a.goal.drive === 'understanding'))[0]?.goal
}

function reflect(s, view) {
  const today = s.today
  if (today && view.day > today.day) {
    const goal = s.active ?? s.history.findLast(g => g.end >= today.first)
    const record = {...today, step: s.through, question: goal?.question, drive: goal?.drive,
      progress: goal?.progress, target: goal?.target, continued: !!s.active}
    s.reflections = [...s.reflections.slice(-13), record]
    delete s.today
  }
}

export function ambition(memory, view, focus, paused, legacy) {
  const s = memory.purpose
  if (!s || !Number.isSafeInteger(view.day)) return
  reflect(s, view)
  if (legacy || focus !== 'balanced') return
  if (!s.active && !paused && s.evidence.length >= support && memory.steps >= (s.restUntil ?? 0)) {
    if (memory.reach?.summary?.plateau) s.drives.autonomy = 1
    s.active = propose(s, view, memory.steps + 1, memory.reach?.summary)
  }
  const g = s.active
  if (!g) return
  const trial = memory.reach?.pending
  const note = paused ? 'I paused this question to respond to my surroundings' :
    g.range && trial ? 'Since step ' + trial.start + ', I have checked ' + trial.attempts + ' of 6 travel attempts' :
    g.range ? 'I can try a different action and check where I reach over six travel attempts' :
    g.drive === 'understanding' ? 'I need new observations from both actions in similar conditions' :
    g.drive === 'competence' ? 'I am watching for another chance to try the same action' :
    g.drive === 'curiosity' ? 'I am looking for something I have not observed here' :
    g.drive === 'autonomy' ? 'I am checking how far apart the places I reach are' :
    'I am tracking consecutive steps without an injury'
  return {intrinsic: true, kind: paused ? 'paused' : 'search', goal: g, step: g.evidence.at(-1), note}
}

// An interrupted action cannot supply an effect, but a confirmed injury
// is still evidence for an observational comparison of harm. Keep these
// rows out of practice, discovery rates and the initial sample threshold.
export function comparisonEvidence(s) {
  if (!s.injuries?.length) return s.evidence
  return [...s.evidence, ...s.injuries].sort((a, b) => a.step - b.step).slice(-128)
}

// Only model-independent measurements can open or close a question. The
// proposing observations never count as trial results. Harm is observational.
export function acceptComparison(memory, proposal) {
  const s = memory.purpose
  if (!proposal || !s || s.hypothesis) return false
  const verified = verifiedComparison(comparisonEvidence(s), proposal)
  if (!verified) return false
  s.hypothesis = {...verified, start: memory.steps + 1, trials: []}
  drives(s)
  return true
}

function testComparison(s, obs, step) {
  const h = s.hypothesis
  if (!h || step < h.start) return
  const side = key => h.trials.filter(r => r.key === key)
  if (obs && typeof obs[h.metric] === 'boolean' && h.scene === obs.scene &&
      [h.a, h.b].includes(obs.key) && side(obs.key).length < perSide) {
    h.trials.push({key: obs.key, value: obs[h.metric], step})
  }
  if (h.trials.length < 2 * perSide && step - h.start < 192) return
  const hits = key => side(key).filter(r => r.value).length
  const gap = hits(h.a) - hits(h.b)
  h.end = step
  h.verdict = h.trials.length < 2 * perSide || !gap ? 'Inconclusive' :
    (gap > 0) === h.expect ? 'Consistent with prediction' : 'Contradicted prediction'
  s.studies = [...s.studies.slice(-11), h]
  delete s.hypothesis
  return h
}

// A goal describes an outcome. The policy gets no natural language or
// object names. Progress and context are known before the candidate acts.
export function intentionInputs(plan) {
  const goal = plan?.goal
  if (!goal) return []
  const labels = ['aim=' + (goal.range ? 'range' : goal.drive ?? goal.type), 'stage=' + plan.kind]
  if (goal.target) labels.push('progress=' + Math.floor(3 * goal.progress / goal.target))
  return labels
}

export function relevance(memory, view, goal, option) {
  const h = memory.purpose?.hypothesis
  if (goal.range || goal.drive === 'survival') return
  if (goal.drive === 'competence') return goal.key === option.key ? 'practice' : undefined
  if (!h || h.metric === 'harm' || h.scene !== scene(view) || ![h.a, h.b].includes(option.key)) return
  const n = h.trials.filter(t => t.key === option.key).length
  if (n < perSide && 2 * n <= h.trials.length) return 'comparison'
}

export function forecastValue(goal, f) {
  if (!f || goal.range) return 0
  const outcome = {autonomy: 'movement', curiosity: 'discovery', competence: 'effect'}[goal.drive]
  const benefit = outcome ? f[outcome] - .5 : 0
  const risk = Math.max(0, f.harm - .5) * (goal.drive === 'survival' ? 2 : 1)
  const skill = f.skill
  const match = skill && (!outcome || skill.outcome === outcome) && goal.drive !== 'survival'
  const reuse = match ? (skill.phase === 'continue' ? .12 : .06) * skill.successes / skill.attempts : 0
  return round(.24 * f.confidence * (benefit - risk) + reuse)
}

function advance(s, g, obs, row, after, closed, reach) {
  g.decisions++
  const prior = g.progress
  if (g.drive === 'understanding') {
    const h = closed ?? s.hypothesis
    if (h?.start === g.comparison) g.progress = h.trials.length
    if (closed?.start === g.comparison) return closed.verdict
  }
  if (g.drive === 'survival') {
    if (harm(row) || row.interrupted || row.beforeDamage) g.progress = 0
    else if (measured(row)) g.progress++
  }
  if (g.drive === 'autonomy' && row.interrupted) { g.progress = 0; g.points = [] }
  if (obs && !obs.harm) {
    if (g.drive === 'curiosity' && obs.discovery) g.progress++
    if (g.drive === 'competence' && g.key === obs.key) {
      g.tries++
      if (obs.effect) g.progress++
    }
    if (g.range) {
      if (row.rangeTrial) g.tries++
      if (reach?.expanded) g.progress++
    } else if (g.drive === 'autonomy' && obs.movement && g.points.every(p => distance(p, after.pos) >= 1.5)) {
      g.points.push(after.pos.slice())
      g.progress++
    }
  }
  if (prior < g.progress) g.lastProgress = row.step
  if (g.progress >= g.target) return 'Reached'
  if (g.tries >= 6 || g.decisions >= 400 || row.step - g.lastProgress >= 160 || row.day - g.day >= 2) return 'Inconclusive'
}

export function recordPurpose(memory, before, choice, row, after) {
  if (!Number.isSafeInteger(row.day) || row.day < 1) return
  const s = memory.purpose ??= blank()
  if (row.step <= s.through) return
  const reach = recordReach(memory, before, choice, row, after)
  reflect(s, before)
  s.through = row.step
  const today = s.today ??= {day: row.day, first: row.step, observations: 0, discoveries: 0, harmed: 0}
  if (harm(row) || row.beforeDamage) {
    today.harmed++
    s.lastHurt = row.step
    s.safeBeforeHit = s.safe ?? 0
    s.safe = 0
  } else if (measured(row)) s.safe = (s.safe ?? 0) + 1
  if (row.interrupted) s.safe = 0
  if (choice.decision?.focus === 'balanced' && !choice.decision?.encounter && !choice.decision?.safety) {
    s.sinceFree = choice.decision.reserved ? 0 : s.sinceFree + 1
  }
  const obs = observation(before, row, after)
  if (obs) {
    today.observations++
    if (obs.discovery) today.discoveries++
    s.evidence = [...s.evidence.slice(-127), obs]
  }
  const injury = !obs && harm(row) && !row.beforeDamage && !row.decision?.safety && !row.decision?.encounter ?
    {step: row.step, key: row.key, scene: scene(before), harmOnly: true, harm: true} : undefined
  if (injury) s.injuries = [...(s.injuries ?? []).slice(-127), injury]
  const closed = testComparison(s, obs ?? injury, row.step)
  drives(s)
  if (memory.reach?.summary?.plateau) s.drives.autonomy = 1
  const g = s.active
  if (!g) return
  const selected = g.start === choice.goal?.start
  if (!selected) {
    if (g.drive === 'survival' && (row.beforeDamage || harm(row) || row.interrupted)) g.progress = 0
    if (g.drive === 'autonomy' && row.interrupted) { g.progress = 0; g.points = [] }
    if (!closed || g.comparison !== closed.start) return
  }
  row.goal = selected ? {...choice.goal} : {id: g.id, start: g.start, question: g.question, pursuit: 'paused',
    stage: 'paused', note: 'Comparison reviewed from observations', target: g.target}
  const result = advance(s, g, obs, row, after, closed, reach)
  row.goal.progress = g.progress
  if (!result) return
  const success = result !== 'Inconclusive'
  const outcome = result === 'Reached' ? 'I measured the result I was looking for.' :
    result === 'Inconclusive' ? 'I set this aside without enough evidence.' :
      'I finished the comparison. ' + result + '.'
  Object.assign(row.goal, {outcome, success})
  s.history = [...s.history.slice(-11), {...g, end: row.step, success, outcome}]
  s.restUntil = row.step + 8
  delete s.active
}
