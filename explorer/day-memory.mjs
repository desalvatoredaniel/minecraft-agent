// Compress outcomes, never prompts, into counts with references to real steps.
// Neither adviser has access to the journal text, names, actions or weights.
import { unfinished } from './inquiry.mjs'
export const sorter = 'qwen3:1.7b'
export const reviewer = 'qwen3:8b'
const controls = new Set(['walk', 'jump', 'turn', 'swim', 'mine', 'place', 'pickup', 'use', 'attack', 'craft'])
const positive = n => Number.isSafeInteger(n) && n > 0
const total = n => Number.isSafeInteger(n) && n >= 0
const validKey = key => typeof key === 'string' && key.length <= 600 &&
  controls.has(key.split(' ')[0]) && /^[a-z0-9 _·°,.[\]-]+$/.test(key)
const harm = r => r.result === 'death' || r.damage > 0 || r.beforeDamage > 0 || r.health < 0

// A completed morning study can include off-topic steps. Count only the
// measurements the study cited, never the text of its question or findings.
function retest(rows, first, end) {
  const q = end.study, result = end.conclusion
  const day = Number(/^Day ([1-9]\d*) review$/.exec(q?.source)?.[1])
  if (!positive(day) || day >= end.day || q.family !== 'repeat' || q.expect !== true || !positive(q.origin) || q.origin >= first ||
      !positive(q.start) || q.start < first || result.start !== q.start ||
      !['Consistent with prediction', 'Contradicted prediction'].includes(result.verdict) ||
      !Array.isArray(result.steps) || result.steps.length !== 2) return
  const [a, b] = result.steps
  if (![a, b].every(positive) || a < q.start || a >= b || b !== end.step) return
  const start = rows[a - first]
  if (start?.key !== end.key || !validKey(end.key) || start.interrupted || start.unmeasured || unfinished(start.result) || end.interrupted ||
      start.study?.start !== q.start || start.study?.origin !== q.origin || start.study?.source !== q.source ||
      typeof start.effect !== 'boolean' || typeof end.effect !== 'boolean') return
  return {day, origin: q.origin, key: end.key, steps: [a, b], effects: Number(start.effect) + Number(end.effect),
    matched: result.verdict === 'Consistent with prediction'}
}

export function measure(day, rows, previousStops = new Set()) {
  if (!positive(day) || !rows.length) throw Error('Empty day')
  const groups = new Map()
  const stopped = new Set()
  const unknown = step => stopped.has(step) || previousStops.has(step)
  const first = rows[0].step
  const summary = {day, first, last: first - 1, partial: !total(rows[0].tick) || rows[0].tick > 400,
    total: 0, interrupted: 0, deaths: 0, discoveries: 0, experiments: 0, surprises: 0, gains: [], retest: undefined}
  for (const r of rows) {
    if (r.day !== day || !positive(r.step) || r.step !== summary.last + 1) throw Error('Incomplete step sequence')
    summary.last = r.step
    summary.total++
    if (r.result === 'death') summary.deaths++
    if (r.interrupted || r.unmeasured || unfinished(r.result)) {
      stopped.add(r.step)
      summary.interrupted++
      continue
    }
    summary.discoveries += Array.isArray(r.first) ? r.first.length : 0
    // A finished pair may have been compared with a stopped original.
    // Keep the completed actions but drop the unsupported comparison.
    if (r.conclusion && r.conclusion.verdict !== 'Inconclusive' && !unknown(r.study?.origin) &&
        !(Array.isArray(r.conclusion.steps) && r.conclusion.steps.some(unknown))) {
      summary.experiments++
      if (r.conclusion.verdict === 'Contradicted prediction') summary.surprises++
      if (!summary.retest) summary.retest = retest(rows, first, r)
    }
    if (!validKey(r.key) || !r.key.startsWith(r.kind + ' ') || typeof r.effect !== 'boolean') continue
    // Keep rare measured gains visible even when more common trials
    // receive the advisers' attention. An inventory delta is not a cause.
    if (r.effect && r.decision?.effects === 0 && Array.isArray(r.changes)) {
      const gain = r.changes.find(x => typeof x === 'string' && /^\+[1-9]\d? [a-z][a-z0-9_]{0,63}$/.test(x))
      if (gain && !summary.gains.some(g => g.gain === gain)) {
        summary.gains.push({step: r.step, gain, key: r.key, goal: !!r.goal?.success})
        summary.gains.sort((a, b) => +b.goal - +a.goal || a.step - b.step)
        summary.gains.length = Math.min(2, summary.gains.length)
      }
    }
    const group = groups.get(r.key) ?? {key: r.key, attempts: 0, effects: 0, hurt: 0,
      first: r.step, last: r.step, surprises: 0, discoveries: 0}
    group.attempts++
    group.effects += Number(r.effect)
    group.hurt += Number(harm(r))
    group.last = r.step
    if (r.effect) group.hit = r.step
    else group.miss = r.step
    const predicted = r.decision?.prediction?.effect
    if (Number.isFinite(predicted) && Math.abs(predicted - Number(r.effect)) >= .65) group.surprises++
    group.discoveries += Number(!!(r.newGrid || r.first?.length))
    groups.set(r.key, group)
  }
  return {...summary, groups: [...groups.values()], ...(stopped.size ? {stopped: [...stopped]} : {})}
}

// A day, not a single repeat, is the unit of recurrence. Preserve a
// counterexample as readily as an effect. Never add an old day twice.
export function remember(history, summary) {
  for (const row of summary.groups) {
    const old = history.get(row.key)
    if (old && old.day >= summary.day) continue
    const combined = {key: row.key, first: old?.first ?? row.first, since: old?.since ?? summary.day,
      day: summary.day, last: row.last, days: (old?.days ?? 0) + 1, hit: row.hit ?? old?.hit, miss: row.miss ?? old?.miss,
      attempts: (old?.attempts ?? 0) + row.attempts, effects: (old?.effects ?? 0) + row.effects,
      hurt: (old?.hurt ?? 0) + row.hurt, surprises: (old?.surprises ?? 0) + row.surprises,
      discoveries: (old?.discoveries ?? 0) + row.discoveries}
    history.set(row.key, combined)
  }
}

const mixed = r => r.effects > 0 && r.effects < r.attempts
const priority = r => 3 * Number(!!r.discoveries) + 2 * Number(mixed(r)) +
  2 * Number(!!r.surprises) + Number(!!r.hurt) + 1 / Math.sqrt(r.attempts)
const verb = key => key.split(' ')[0]
function varied(rows, limit) {
  const selected = []
  const kinds = new Set()
  for (const r of rows) {
    const kind = verb(r.key)
    if (!kinds.has(kind)) { selected.push(r); kinds.add(kind) }
    if (selected.length === limit) break
  }
  for (const r of rows) if (selected.length < limit && !selected.includes(r)) selected.push(r)
  return selected
}

export function patterns(history, limit = 12) {
  const recurring = [...history.values()].filter(r => r.days >= 2)
  recurring.sort((a, b) => priority(b) - priority(a) || b.last - a.last)
  return varied(recurring, limit)
}

// Include the exact feasible candidates already prepared by the daily
// review. A selection can only reorder these candidates, never add one.
export function candidates(summary, history, pending = []) {
  const offers = new Map(pending.filter(p => p.available !== false && positive(p.origin) && !summary.stopped?.includes(p.origin) && p.origin >= summary.first &&
    p.origin <= summary.last && validKey(p.key)).map(p => [p.key, p.origin]))
  const rows = summary.groups.map(r => ({...r, prior: history.get(r.key), origin: offers.get(r.key)}))
  const score = r => priority(r) + Number(!!r.prior &&
    (r.effects > 0) !== (r.prior.effects > 0)) * 2
  rows.sort((a, b) => score(b) - score(a) || b.last - a.last)
  const ready = rows.filter(r => r.origin)
  const others = varied(rows.filter(r => !r.origin), Math.max(0, 12 - ready.length))
  return [...ready, ...others].slice(0, 12).map((r, i) => ({...r, id: String.fromCharCode(65 + i)}))
}

const counts = r => ({tries: r.attempts, effects: r.effects, hurt: r.hurt})
export function reviewRequest(model, options) {
  const sort = model === sorter
  if (!sort && model !== reviewer) throw Error('Unknown local adviser')
  const ids = options.map(r => r.id)
  const properties = sort ? Object.fromEntries(['first', 'second', 'third'].slice(0, Math.min(3, ids.length))
    .map(k => [k, {type: 'string', enum: ids}])) : {follow: {type: 'string', enum: ids}}
  const system = sort ?
    'Sort anonymous observations for a short daily memory. Choose DISTINCT IDs. Favor surprising, varied or conflicting evidence over repeated routine outcomes. Return only the requested IDs.' :
    'Review the short memory against earlier days. Select one ID worth checking again. Prefer a useful uncertainty, an apparent change, or an exception. Small samples are uncertain. Return only the requested ID.'
  const evidence = options.map(r => ({id: r.id, today: counts(r), surprises: r.surprises,
    discoveries: r.discoveries, ...(!sort && r.prior ? {earlier: {...counts(r.prior), days: r.prior.days}} : {})}))
  return {model, stream: false, think: false, keep_alive: sort ? 0 : '5m',
    format: {type: 'object', properties, required: Object.keys(properties), additionalProperties: false},
    messages: [{role: 'system', content: system}, {role: 'user', content: JSON.stringify(evidence)}],
    options: {num_predict: 48, num_ctx: 2048, temperature: 0}}
}

export async function ask(model, options, signal, request = fetch) {
  const body = reviewRequest(model, options)
  const response = await request('http://127.0.0.1:11434/api/chat', {
    method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])})
  if (!response.ok) throw Error('Local model unavailable')
  const answer = JSON.parse((await response.json()).message.content)
  const keys = body.format.required
  if (!answer || typeof answer !== 'object' || Object.keys(answer).length !== keys.length) throw Error('Unexpected fields')
  const picked = keys.map(k => options.find(r => r.id === answer[k]))
  if (picked.some(r => !r) || new Set(picked).size !== picked.length) throw Error('Invalid selection')
  return picked
}

export async function chooseEvidence(summary, history, pending, signal, consult = ask) {
  const options = candidates(summary, history, pending)
  let selected = options.slice(0, 3), sorted = false, reviewed = false
  if (options.length > 1 && consult) {
    try { selected = await consult(sorter, options, signal); sorted = true }
    catch { signal.throwIfAborted() }
  }
  let pool = [...new Set([...selected, ...options])].filter(r => r.origin).slice(0, 3)
  if (!pool.length) pool = selected
  let choice = pool[0]
  if (pool.length && consult) {
    try { [choice] = await consult(reviewer, pool, signal); reviewed = true }
    catch { signal.throwIfAborted() }
  }
  signal.throwIfAborted()
  const ordered = choice ? [choice, ...selected.filter(r => r !== choice)].slice(0, 3) : []
  return {sorted, reviewed, keys: ordered.map(r => r.key), origin: choice?.origin}
}

export const dayName = day => 'Day ' + String(day).padStart(5, '0')
export const stepLink = step => '[[Journal ' + String(Math.ceil(step / 100)).padStart(5, '0') +
  '#Step ' + step + '|step ' + step + ']]'
export const briefLink = day => '[[Briefs/' + dayName(day) + '|Day ' + day + ']]'
export const readable = key => key.replaceAll('_', ' ').replaceAll('[', '(').replaceAll(']', ')')
export const quantity = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's')
// These labels describe the measured effect in learn(). They belong in
// the human-facing notes only. Older placement records can include other
// changes at the point of contact, so use the broader description there.
const outcomes = {
  walk: 'covered at least 0.6 blocks horizontally', jump: 'covered at least 0.6 blocks horizontally',
  swim: 'covered at least 0.6 blocks horizontally or rose more than 0.4 blocks',
  turn: 'brought a different kind of surface into view', mine: 'changed the target in view',
  use: 'produced a visible response', place: 'registered a response where I tried to place the item',
  pickup: 'increased my count of the same item', craft: 'produced an item', attack: 'registered a hit'
}
export const measured = r => r.effects + ' of ' + quantity(r.attempts, 'attempt') + ' ' +
  (outcomes[verb(r.key)] ?? 'had an effect')
const examples = r => [r.hit && 'Effect at ' + stepLink(r.hit), r.miss && 'No effect at ' + stepLink(r.miss)].filter(Boolean).join('. ')

export function dailyText(summary, selection, history, retrospective) {
  const rows = selection.keys.map(k => summary.groups.find(r => r.key === k)).filter(Boolean)
  const lines = ['# Day ' + summary.day + ' · Memory review', '', '[[Short-term memory]] · [[Long-term memory]] · [[Thinking]]', '',
    (retrospective ? 'Reconstructed from recorded play' : 'Reviewed at sunrise') + (summary.partial ? ' · Partial day' : '') + '.',
    '', quantity(summary.total, 'attempt') + ' · ' + summary.interrupted + ' interrupted · ' + quantity(summary.deaths, 'death') + ' · ' +
    quantity(summary.experiments, 'completed experiment') + ' · ' + quantity(summary.surprises, 'contradicted prediction') + '.', '']
  const check = summary.retest
  if (check) lines.push('## What happened when I checked again', '',
    'I repeated **' + readable(check.key) + '** from ' + stepLink(check.origin) + ' on ' + briefLink(check.day) +
    '. ' + measured({...check, attempts: 2}) + ' (' + check.steps.map(stepLink).join(' and ') + '). ' +
    (check.matched ? 'At least one matched the earlier observation.' : 'Neither matched the earlier observation.'), '')
  if (summary.gains.length) {
    lines.push('## First effects with an inventory gain', '')
    for (const g of summary.gains) lines.push('- **' + readable(g.key) + '** · ' + readable(g.gain) +
      (g.goal ? ' · goal reached' : '') + ' · ' + stepLink(g.step))
    lines.push('')
  }
  lines.push('## Short-term findings', '')
  for (const r of rows) {
    const prior = history.get(r.key)
    lines.push('- **' + readable(r.key) + '** — ' + measured(r) + ' today. ' +
      (prior ? 'Earlier, ' + prior.effects + ' of ' + quantity(prior.attempts, 'attempt') + ' across ' + quantity(prior.days, 'day') +
        ' through ' + stepLink(prior.last) + '. ' : 'First recorded day for this test. ') + examples(r) + '.')
  }
  if (!rows.length) lines.push('No completed trials to compare.')
  if (rows.length && selection.origin) lines.push('', '## To check next', '',
    'If I try **' + readable(rows[0].key) + '** again, will the result hold? Based on ' + stepLink(selection.origin) + '.')
  else if (rows.length) lines.push('', '## To watch for', '',
    'Keep **' + readable(rows[0].key) + '** in mind if the evidence changes. No trial is queued from this comparison.')
  lines.push('', 'Evidence selected by ' + (selection.sorted ? sorter : 'local rules') +
    (selection.origin ? '. Follow-up selected by ' : '. Reviewed by ') + (selection.reviewed ? reviewer : 'local rules') + '.',
    'The counts come from play. A result after an action can be coincidental.', '')
  return lines.join('\n')
}

export function longText(history, recent) {
  const list = patterns(history)
  const lines = ['# Long-term memory', '', '[[Short-term memory]] · [[Thinking]] · [[Discoveries]]', '',
    'I keep patterns observed on at least two different days. Each count covers recorded attempts with the same action label. ' +
    'Conditions can change. I keep counterexamples too.', '', '## Recurring evidence', '']
  for (const r of list) lines.push('- **' + readable(r.key) + '** — ' + measured(r) + ' across ' + r.days +
    ' days. First seen on Day ' + r.since + ' at ' + stepLink(r.first) + '. ' + examples(r) + '.' +
    (r.hurt ? ' I recorded harm on ' + r.hurt + ' of these attempts.' : ''))
  if (!list.length) lines.push('I need another day of observations.')
  lines.push('', '## Recent sunrise reviews', '', ...recent.slice(-7).reverse().map(d => '- ' + briefLink(d)), '')
  return lines.join('\n')
}
