// Local language advice can select a finite, observable experiment. It never
// sets a control, writes memory, supplies facts, or decides whether a test worked.
import { recallPattern } from './notebook.mjs'
import { opportunities } from './layouts.mjs'
import { basicKey } from './controls.mjs'
import { context, finishMotion, keyOf, motionOpen, openQuestion, priorTrial, unfinished } from './inquiry.mjs'

const model = 'qwen3:8b'
const endpoint = 'http://127.0.0.1:11434/api/chat'
const movement = ['walk', 'jump', 'swim']
const unique = values => [...new Set(values)]
const count = (memory, key) => {
  const row = priorTrial(memory, key)
  return row?.observed?.attempts ?? row?.since?.attempts ?? 0
}
const avg = rows => +(rows.reduce((s, row) => s + row.distance, 0) / rows.length).toFixed(2)
const readable = label => label.replaceAll('_', ' ')

export function matches(goal, action, key, view) {
  if (!goal) return false
  const {kind, target, item, grid} = action
  if (action.motion && goal.family !== 'repeat') return false
  if (goal.family === 'compare' && action.direction) return false
  if (goal.family === 'compare') return view.wet === goal.wet && goal.controls.includes(kind)
  if (goal.family === 'combine') return kind === 'craft' && grid?.includes(goal.item) && (!goal.side || grid.length === goal.side ** 2)
  if (goal.family === 'use') return kind === 'use' && target?.name === goal.object
  if (goal.family === 'surface') return kind === 'mine' && target?.name === goal.object
  if (goal.family === 'attach') return kind === 'place' && item === goal.item && target?.name === goal.object
  if (goal.family === 'collect') return kind === 'pickup' && target?.name === goal.object
  if (goal.family === 'repeat') return goal.key === key
  return goal.family === 'survey' && (movement.includes(kind) || kind === 'turn')
}

// Everything offered here is possible with the present senses and inventory.
// Expose one candidate of each kind so a large inventory cannot crowd out travel.
export function questions(memory, view) {
  const surfaces = unique(view.blocks.filter(b => b.distance <= 4).map(b => b.name))
  const items = Object.keys(view.inventory)
  const loose = unique(view.drops.map(d => d.name))
  const recent = memory.recent.filter(r => r.step >= (memory.model?.start ?? Infinity) &&
    !r.interrupted && !r.unmeasured && !unfinished(r.result))
  const history = memory.lab?.history || []
  const recentTopics = history.slice(-2).map(q => q.family)
  const choices = []
  const order = (all, trials) => all.sort((a, b) => trials(a) - trials(b))[0]
  const open = key => openQuestion(memory, key)
  const attempts = name => history.filter(q => q.item === name).length
  if (items.length) {
    const large = surfaces.some(label => memory.grids?.[label]?.side === 3)
    for (const side of large ? [3, 2] : [2]) {
      const left = opportunities(memory, view.inventory, side)
      const item = order(items.filter(name => left.has(name)), attempts)
      if (!item) continue
      choices.push({family: 'combine', item, limit: left.get(item), side})
      break
    }
  }
  if (surfaces.length) {
    for (const [family, prefix, limit] of [['surface', 'mine ', 3], ['use', 'use ', 2]]) {
      const object = order(surfaces.filter(s => open(prefix + s)), name => count(memory, prefix + name))
      if (object) choices.push({family, object, limit})
    }
    if (items.length) {
      const key = p => 'place ' + p.item + ' against ' + p.object
      const pairs = surfaces.flatMap(object => items.map(item => ({object, item})))
      const pair = order(pairs.filter(p => open(key(p))), p => count(memory, key(p)))
      if (pair) choices.push({family: 'attach', ...pair, limit: 3})
    }
  }
  const object = loose.find(name => open('pickup ' + name))
  if (object) choices.push({family: 'collect', object, limit: 1})
  const scene = context(view)
  if (motionOpen(memory, 'compare', scene)) choices.push({family: 'compare', scene, wet: view.wet,
    controls: view.wet ? ['jump', 'swim'] : ['walk', 'jump'], limit: 4})
  if (motionOpen(memory, 'survey', scene)) choices.push({family: 'survey', scene, limit: 8})

  // An earlier prediction failed. Offer a replication only if its inputs are
  // still available. A surprising result never becomes an asserted fact.
  for (const row of [...recent].reverse()) {
    const p = row.decision?.prediction?.effect
    const changed = memory.trials[row.key]?.changedAt === row.step
    if (p == null || !open(row.key) || (!changed && Math.abs(p - Number(row.effect)) < .65) || row.study?.family === 'repeat') continue
    if (history.some(q => q.origin === row.step)) continue
    const key = row.key
    const available = (['mine', 'use'].includes(row.kind) && surfaces.some(s => basicKey(key) === row.kind + ' ' + s)) ||
      (row.kind === 'pickup' && loose.some(s => key === 'pickup ' + s)) ||
      (row.kind === 'place' && surfaces.some(s => items.some(i => basicKey(key) === 'place ' + i + ' against ' + s))) ||
      (row.kind === 'craft' && (row.grid?.length === 4 || (row.grid?.length === 9 && surfaces.some(s => memory.grids?.[s]?.side === 3))) &&
        row.grid.every(s => !s || view.inventory[s] >= row.grid.filter(x => x === s).length)) ||
      (movement.includes(row.kind) && key.includes(view.wet ? '· wet,' : '· dry,'))
    if (!available) continue
    choices.push({family: 'repeat', key, control: row.kind, origin: row.step, grid: row.grid, prior: !!row.effect,
      estimate: Math.round(p * 100), limit: 2})
    break
  }
  const available = choices.filter(q => !recentTopics.includes(q.family) ||
    memory.trials[keyOf(q)]?.changedAt > (history.at(-1)?.finished ?? 0))
  return available.length ? available : choices
}

function describe(q, label) {
  const item = q.item && label(q.item), object = q.object && label(q.object)
  switch (q.family) {
    case 'combine': return ['Try layouts using ' + item + (q.side === 3 ? ' on the larger grid' : ''), 'At least one layout yields an item', 'Can I get anything new by rearranging ' + item + '?']
    case 'use': return ['Interact directly with ' + object + ' with an empty hand', 'The object responds at least once', 'Does anything happen when I use ' + object + '?']
    case 'surface': return ['Work on the surface of ' + object, 'The surface changes at least once', 'Can I change the surface of ' + object + '?']
    case 'attach': return ['Try attaching ' + item + ' to ' + object, 'An attachment is visible at least once', 'Will ' + item + ' stay on ' + object + '?']
    case 'collect': return ['Approach loose ' + object, 'I gain the matching item', 'Can I collect ' + object + ' by getting closer?']
    case 'compare': {
      const [a, b] = q.wet ? ['jump', 'swim'] : ['walk', 'jump']
      return ['Compare ' + a + ' with ' + b + (q.wet ? ' when wet' : ' when dry'),
        'I go farther on average with ' + b + ' than ' + a, 'Which carries me farther here, ' + a + ' or ' + b + '?']
    }
    case 'repeat': return ['Repeat an unexpected trial. Expected effect ' + (Number.isFinite(q.estimate) ? q.estimate : '?') + '%, observed effect ' + (q.prior ? 'yes' : 'no'),
      'I observe the same result again', 'Can I reproduce the surprise from step ' + q.origin + '?']
    default: return ['Explore unfamiliar ground', 'I reach a new area or see a new object', 'What changes as I move beyond familiar ground?']
  }
}

export function researchRequest(options, previous) {
  const symbols = []
  const symbol = name => {
    if (!symbols.includes(name)) symbols.push(name)
    return 'S' + (symbols.indexOf(name) + 1)
  }
  const menu = options.map((q, i) => {
    const [test, prediction] = describe(q, symbol)
    return {id: String.fromCharCode(65 + i), test, prediction}
  })
  for (const [i, {pattern}] of options.entries()) {
    if (pattern && [pattern.days, pattern.attempts, pattern.effects].every(n => Number.isSafeInteger(n) && n >= 0) &&
        pattern.effects <= pattern.attempts) {
      menu[i].acrossDays = {days: pattern.days, trials: pattern.attempts, effects: pattern.effects}
    }
  }
  // A study can predate the stricter adviser. Rebuild the evidence from
  // observations without forwarding its wording or any earlier reflection.
  const observations = previous?.trials?.slice(-8).map(t => ({
    control: movement.includes(t.kind) ? t.kind : undefined, effect: t.effect === true,
    distance: Number.isFinite(t.distance) ? t.distance : undefined, discovery: !!(t.newRegion || t.first)
  }))
  const prior = previous ? {test: describe(previous, symbol)[0], observations} : null
  const format = {type: 'object', additionalProperties: false, properties: {
    topic: {type: 'string', enum: menu.map(x => x.id)},
    expect: {type: 'string', enum: ['yes', 'no']}
  }, required: ['topic', 'expect']}
  const system = [
    'Choose one offered experiment using only these anonymous observations. The object IDs have no other meaning.',
    'Prioritize a surprising observation worth repeating or a different test from the previous study.',
    'Use observed past action effects to make your guess. Counts pool individual attempts, not whole studies. Layouts are row-major with null gaps. Missing evidence is unknown. Recheck mixed results or explore gaps.',
    'Across-days counts may overlap other observations. Never add the counts.',
    'Return only the chosen ID in topic and a prediction in expect. Use yes if you predict the stated outcome, otherwise no.'
  ].join(' ')
  return {symbols, body: {
    model, stream: false, think: false, keep_alive: '5m', format,
    messages: [{role: 'system', content: system}, {role: 'user', content: JSON.stringify({prior, menu})}],
    options: {num_predict: 48, num_ctx: 2048, temperature: .45}
  }}
}

export async function consult(options, previous, signal, request = fetch) {
  const {body} = researchRequest(options, previous)
  const response = await request(endpoint, {
    method: 'POST', redirect: 'error', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
  })
  if (!response.ok) throw Error('Local model unavailable')
  const content = (await response.json())?.message?.content
  if (typeof content !== 'string' || content.length > 256) throw Error('Invalid experiment')
  const reply = JSON.parse(content)
  if (!reply || typeof reply !== 'object' || Array.isArray(reply) || Object.keys(reply).length !== 2 ||
      !Object.hasOwn(reply, 'topic') || !Object.hasOwn(reply, 'expect') ||
      !['yes', 'no'].includes(reply.expect)) throw Error('Invalid experiment')
  const index = body.format.properties.topic.enum.indexOf(reply.topic)
  if (index < 0) throw Error('Invalid experiment')
  return {index, expect: reply.expect === 'yes'}
}

export async function beginStudy(memory, view, signal, advisor = consult, menu = undefined) {
  const lab = memory.lab ??= {history: []}
  if (lab.active || memory.version !== 2) return
  const options = menu ?? questions(memory, view)
  if (!options.length) return
  for (const option of options) {
    const pattern = recallPattern(memory.dayMemory, option)
    if (pattern) option.pattern = pattern
  }
  // Avoid a language model's preference for whichever option comes first.
  for (let i = options.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const current = options[i]
    options[i] = options[j]
    options[j] = current
  }
  const last = lab.history.at(-1)
  let plan
  try {
    const vote = await advisor(structuredClone(options), structuredClone(last), signal)
    if (Number.isSafeInteger(vote?.index) && vote.index >= 0 && vote.index < options.length &&
        typeof vote.expect === 'boolean') plan = {index: vote.index, expect: vote.expect}
  } catch { /* No valid vote. Keep the local sampler available. */ }
  if (signal.aborted) return
  const index = plan?.index ?? Math.floor(Math.random() * options.length)
  const chosen = options[index]
  const [description, prediction, question] = describe(chosen, readable)
  const test = chosen.family === 'repeat' ? 'Repeat step ' + chosen.origin + ' · ' + readable(chosen.key) +
    ' · I predicted a ' + chosen.estimate + '% chance of an effect and saw ' + (chosen.prior ? 'one' : 'none') + '.' : description
  const display = chosen.family === 'repeat' ? 'Can I repeat what I saw at step ' + chosen.origin +
    ' when I tried to ' + readable(chosen.key.split(' · ')[0].split(' [')[0]) + '?' : question
  lab.active = {...chosen, test, prediction, question: display, expect: plan?.expect,
    start: memory.steps + 1, source: plan ? model : 'Local sampler', trials: [], offTopic: 0}
}

export function studyBadge(q) {
  if (!q) return
  return {start: q.start, family: q.family, question: q.question, source: q.source, test: q.test,
    prediction: q.prediction, expect: q.expect, limit: q.limit, count: q.trials.length, origin: q.origin}
}

// This code, not language output, determines the evidence and verdict.
export function recordStudy(memory, before, choice, entry) {
  const lab = memory.lab, q = lab?.active
  if (!q) return
  const matching = choice.study && (choice.decision?.matching ?? matches(q, choice.action, choice.key, before))
  const stopped = entry.unmeasured && matching
  if (stopped || entry.result === 'death' || entry.damage || entry.beforeDamage || choice.decision?.safety || memory.survival?.alert) {
    q.finished = entry.step
    q.verdict = 'Inconclusive'
    q.measurements = (stopped ? 'The action stopped before I could measure its effect.' : 'I stopped the study to recover.') +
      ' I kept the ' + q.trials.length + ' earlier measurements.'
    entry.conclusion = {start: q.start, question: q.question, findings: q.measurements, verdict: q.verdict,
      steps: q.trials.map(t => t.step)}
    lab.history = [...lab.history.slice(-11), q]
    delete lab.active
    return
  }
  if (!choice.study) return
  entry.study = studyBadge(q)
  if (entry.interrupted || entry.unmeasured) return
  if (matching) {
    q.trials.push({step: entry.step, kind: entry.kind, key: entry.key, effect: !!entry.effect,
      ...(q.scene ? {scene: context(before)} : {}),
      distance: entry.distance, gain: entry.changes.some(x => x.startsWith('+')), newRegion: entry.newRegion, first: !!entry.first.length})
  } else q.offTopic++
  const rows = q.trials
  if (rows.length < q.limit && q.offTopic < 5 && entry.step - q.start < 11) return
  const effects = rows.filter(r => r.effect).length
  let result = effects > 0
  let findings = effects + ' of ' + rows.length + ' trials had a measurable effect.'
  if (q.family === 'combine') findings = effects + ' of ' + rows.length + ' layouts produced an item.'
  if (q.family === 'surface') findings = 'The target changed on ' + effects + ' of ' + rows.length + ' attempts.'
  if (q.family === 'attach') findings = 'I saw a placement on ' + effects + ' of ' + rows.length + ' attempts.'
  if (q.family === 'collect') findings = effects ? 'I collected the matching item.' : 'I saw no matching pickup.'
  if (q.family === 'compare') {
    const [a, b] = q.controls.map(k => rows.filter(r => r.kind === k))
    result = a.length && b.length ? avg(b) > avg(a) : null
    findings = q.controls.map((k, i) => {
      const trials = i ? b : a
      return k + ' — ' + (trials.length ? avg(trials) + ' blocks on average over ' + trials.length + ' tries' : 'untested')
    }).join('. ') + '.'
  } else if (q.family === 'survey') {
    const count = rows.filter(r => r.newRegion || r.first).length
    result = count > 0
    findings = count + ' of ' + rows.length + ' moves revealed a new region or label.'
  } else if (q.family === 'repeat') {
    const count = rows.filter(r => r.effect === q.prior).length
    result = count > 0
    findings = count + ' of ' + rows.length + ' replications matched the earlier observation.'
  }
  q.finished = entry.step
  q.measurements = findings
  q.verdict = result == null || rows.length < q.limit ? 'Inconclusive' :
    q.expect === undefined ? 'Measured' : result === q.expect ? 'Consistent with prediction' : 'Contradicted prediction'
  finishMotion(lab, q, result)
  entry.conclusion = {start: q.start, question: q.question, findings, verdict: q.verdict, steps: rows.map(r => r.step)}
  lab.history = [...lab.history.slice(-11), q]
  delete lab.active
}
