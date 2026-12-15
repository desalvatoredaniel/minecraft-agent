// Private, read-only views of measured relationships. Only a checked
// concept ID, numeric evidence or a fixed label can become a note.
import { quantity, stepLink } from './day-memory.mjs'

const rows = list => Array.isArray(list) ? list : []
const count = n => Number.isSafeInteger(n) && n >= 0
const positive = n => count(n) && n > 0
const preference = n => Number.isFinite(n) && Math.abs(n) <= 1
const signed = n => (n > 0 ? '+' : '') + n
const concept = id => '[[Mind/Concepts#' + id + '|' + id + ']]'
const span = (a, b) => a === b ? stepLink(a) : stepLink(a) + ' through ' + stepLink(b)
const sources = new Map([['qwen3:8b', 'Qwen3 8B helped select this project.'], ['local evidence', 'I used my own records to select this project.']])
const outcomes = new Set(['Reached', 'Interrupted', 'Inconclusive'])
export const projectLinks = '[[Mind/Identity|Identity]] · [[Mind/Concepts|Concepts]] · ' +
  '[[Mind/Imagination|Imagination]] · [[Mind/Long-term ambitions|Long-term ambitions]] · [[Mind/Active projects|Active projects]]'
const page = (title, lines) => ['# ' + title, '', '[[Mind]] · ' + projectLinks, '', ...lines, ''].join('\n')

function sample(c) {
  const uncertainty = c.samples < 3 ? 'Very little evidence.' : c.positive && c.negative ? 'I saw both signs.' :
    !c.positive && !c.negative ? 'No clear preference signal.' : 'I have evidence in only one direction.'
  return 'Preference ' + signed(c.preference) + ' · ' + quantity(c.samples, 'sample') + ' · ' +
    c.positive + ' positive · ' + c.negative + ' negative. ' + uncertainty + ' ' + span(c.first, c.last)
}

function conceptsPage(list) {
  const lines = ['Each label stands for a pattern I observed. Scores run from −1 to +1. ' +
    'I compare what followed a pattern with my recent average. My scores can change with experience.', '',
    'Positions are offsets from the center of a pattern. The middle number is height. I rotate matching shapes to face the same way.', '',
    '[[Mind/Beliefs|Beliefs]] · [[Mind/Spatial memory|Spatial memory]] · [[Mind/Map|Map]]', '']
  for (const c of list) {
    lines.push('## ' + c.id, '')
    if (typeof c.key === 'string' && /^g[0-4]{3}(?:[0-4]{3}){0,2}$/.test(c.key)) {
      const offsets = c.key.slice(1).match(/.../g).map(triple => '(' + [...triple].map(n => Number(n) - 2).join(', ') + ')')
      lines.push(quantity(offsets.length, 'relative surface position') + ' · ' + offsets.join(' · '), '')
    }
    lines.push(sample(c), '')
  }
  if (!list.length) lines.push('I have no patterns with recorded examples yet.')
  return page('Concepts', lines)
}

function identity(list, history) {
  const lines = ['[[Short-term memory]] · [[Long-term memory]] · [[Mind/Sunrises|Sunrises]]', '',
    '## What I have come to prefer', '']
  if (!list.length) lines.push('I need more observations before I can compare experiences.')
  else {
    const high = list[0], low = list.at(-1)
    lines.push('My highest current score is for ' + concept(high.id) + '. ' + sample(high))
    if (low.preference < high.preference) lines.push('', 'My lowest score is for ' + concept(low.id) + '. ' + sample(low))
    lines.push('', 'These preferences describe my experience so far. A frequent pattern can still have a low score.')
  }
  lines.push('', '## What I have pursued', '')
  const targets = new Set(history.map(g => g.target))
  const latest = history[0]
  if (latest) lines.push('My last ' + quantity(history.length, 'closed project') + ' covered ' +
    quantity(targets.size, 'target') + '. Successful projects · ' + history.filter(g => g.outcome === 'Reached').length +
    '. My latest attempt involved ' + concept(latest.target) + ' · ' + span(latest.start, latest.end))
  else lines.push('I have no closed projects to compare yet.')
  return page('Identity', lines)
}

function route(plan, current = false) {
  return plan.route.map((edge, i) => {
    const phase = !current ? '' : i === plan.index ? '**Current subgoal** · ' : i < plan.index ? 'Passed · ' : 'Later · '
    return (i + 1) + '. ' + phase + concept(edge.from) + ' → ' + concept(edge.to) + ' · ' +
      edge.successes + ' of ' + quantity(edge.attempts, 'attempt') +
      (edge.edit ? ' recreated this pattern' : ' reached this next pattern') + ' · ' +
      edge.harm + ' with harm · ' + stepLink(edge.step)
  })
}

function imagination(plans) {
  const lines = ['Could these earlier transitions fit together? Each count describes one link. ' +
    'Even if all the links have worked separately, the whole sequence might fail.', '',
    '[[Mind/Skills|Skills]] · [[Mind/Beliefs|Beliefs]]', '']
  for (const p of plans) lines.push('## Could I reach ' + p.target + '?', '', 'Preference ' + signed(p.preference) +
    ' · ' + quantity(p.observations, 'observation') + ' · ' + (p.priorAttempts ?
      'I reached this target in ' + p.priorSuccesses + ' of ' + quantity(p.priorAttempts, 'earlier project') + '.' :
      'I have no earlier project results for this target.'), '', ...route(p), '')
  if (!plans.length) lines.push('I have no complete chain of observations to consider yet.')
  return page('Imagination', lines)
}

// Earlier checkpoints did not count directed tests. Keep those entries
// readable without assigning a zero to an unknown number of attempts.
function tests(p, through) {
  let elapsed = through - p.start + 1
  const parts = []
  if (count(p.attempts) && p.attempts >= p.index && p.attempts <= elapsed) {
    parts.push(quantity(p.attempts, 'measured test'))
    elapsed -= p.attempts
  }
  if (count(p.unavailable) && p.unavailable <= elapsed && p.unavailable <= 8 &&
      (p.unavailable < 8 || p.outcome === 'Inconclusive') && !(p.outcome === 'Reached' && p.unavailable)) {
    parts.push(quantity(p.unavailable, 'consecutive project decision') + ' without a usable action')
  }
  return parts.length ? ' · ' + parts.join(' · ') : ''
}

function activeProject(p, through) {
  if (!p) return page('Active projects', ['I have no active project. See [[Mind/Ambitions|other questions]].'])
  return page('Active projects', ['## My aim', '', (p.route.at(-1).edit ? 'Recreate ' : 'Reach ') + concept(p.target) + ' · Preference when chosen ' +
    signed(p.preference) + '. ' + sources.get(p.source) + ' Day ' + p.day + ' · ' + stepLink(p.start), '',
  '## My next question', '', 'Can I reach ' + concept(p.route[p.index].to) + ' from ' + concept(p.route[p.index].from) +
    '? I have passed ' + p.index + ' of ' + quantity(p.route.length, 'stage') + tests(p, through) + '.', '', ...route(p, true), '',
  'I check each result against what actually happens. [[Mind/Spatial memory|Spatial memory]] · [[Mind/Skills|Skills]]'])
}

function ambitions(active, history, credits) {
  const lines = [active ? 'I am working toward ' + concept(active.target) + '. See [[Mind/Active projects|my current subgoal]].' :
    'I have no active target.', '', '## Earlier projects', '']
  for (const p of history) lines.push('- Day ' + p.day + ' · ' + concept(p.target) + ' · ' + p.outcome + ' · ' +
    span(p.start, p.end) + tests(p, p.end))
  if (!history.length) lines.push('No earlier projects recorded.')
  lines.push('', '## Earlier choices I revisited', '', 'I compare later outcomes with my average at the time. ' +
    'These associations help me weigh future plans. They do not change rewards or establish cause.', '')
  for (const c of credits) lines.push('- ' + concept(c.target) + ' · Observed difference ' + signed(c.value) +
    ' · ' + span(c.start, c.end) + ' · Choices ' + c.steps.map(stepLink).join(', '))
  if (!credits.length) lines.push('No later outcomes have been linked to earlier choices yet.')
  return page('Long-term ambitions', lines)
}

function evidence(memory) {
  const state = memory.projects ?? {}
  const valid = step => positive(step) && step >= (memory.model?.start ?? 1) && step <= memory.steps
  const known = new Map()
  for (const c of rows(state.concepts)) {
    if (typeof c?.id !== 'string' || !/^C[1-9]\d{0,8}$/.test(c.id) || !valid(c.first) || !valid(c.last) ||
        c.first > c.last || !preference(c.preference) || !positive(c.samples) || !count(c.positive) ||
        !count(c.negative) || c.positive + c.negative > c.samples) continue
    known.set(c.id, c)
  }
  const supported = p => known.has(p?.target) && preference(p.preference) && positive(p.observations) &&
    count(p.priorAttempts) && count(p.priorSuccesses) && p.priorSuccesses <= p.priorAttempts &&
    rows(p.route).length > 0 && p.route.length <= 4 && p.route.at(-1)?.to === p.target &&
    p.route.every((e, i) => known.has(e?.from) && known.has(e.to) && (!i || p.route[i - 1].to === e.from) &&
      typeof e.control === 'string' && e.control.trim().length && valid(e.step) && positive(e.attempts) && e.attempts >= 2 &&
      positive(e.successes) && e.successes <= e.attempts && count(e.harm) && e.harm <= e.attempts)
  const project = p => supported(p) && valid(p.start) && positive(p.day) && count(p.index) &&
    p.index <= p.route.length && sources.has(p.source)
  const a = state.active
  const active = project(a) && a.index < a.route.length && !a.end ? a : undefined
  return {state, valid, known, supported, project, active}
}

export function projectSummary(memory) {
  if (!memory.projects?.active) return
  const {active: p} = evidence(memory)
  if (!p) return
  const edge = p.route[p.index]
  return 'I am working toward ' + concept(p.target) + '. [[Mind/Active projects|Stage ' + (p.index + 1) + ' of ' +
    p.route.length + ']] · Can I ' + (edge.edit ? 'recreate ' : 'reach ') + concept(edge.to) + ' from ' +
    concept(edge.from) + ' again? See ' + stepLink(edge.step) + '.'
}

export function projectPages(memory) {
  const {state, valid, known, supported, project, active} = evidence(memory)
  const list = [...known.values()].sort((a, b) => b.preference - a.preference || b.last - a.last)
  const plans = rows(state.plans).filter(supported).slice(0, 6)
  const history = rows(state.history).filter(p => project(p) && valid(p.end) && p.end >= p.start &&
    outcomes.has(p.outcome)).slice(-12).reverse()
  const credits = rows(state.credit).filter(c => known.has(c?.target) && valid(c.start) && valid(c.end) &&
    c.start <= c.end && preference(c.value) && rows(c.steps).length > 0 &&
    c.steps.every(n => valid(n) && c.start <= n && n <= c.end)).slice(-6).reverse()
  return {
    'Mind/Identity.md': identity(list, history),
    'Mind/Concepts.md': conceptsPage(list),
    'Mind/Imagination.md': imagination(plans),
    'Mind/Long-term ambitions.md': ambitions(active, history, credits),
    'Mind/Active projects.md': activeProject(active, memory.steps)
  }
}
