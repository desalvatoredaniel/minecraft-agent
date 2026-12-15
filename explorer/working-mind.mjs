// One-way projection of the checkpoint. These pages are for people.
// No model completions, personal notes or raw event text are interpreted here.
import { measured, quantity, readable, stepLink } from './day-memory.mjs'
import { footprint } from './footprint.mjs'
import { projectLinks, projectPages, projectSummary } from './project-notes.mjs'
import { spatialNote } from './spatial-memory.mjs'

const motivations = {
  curiosity: 'Seeing something unfamiliar',
  competence: 'Learning to repeat a result',
  autonomy: 'Reaching different places',
  survival: 'Staying safe',
  understanding: 'Checking a difference I noticed'
}
const drives = Object.keys(motivations)
const outcomes = {effect: 'a measured effect', gain: 'an inventory gain', movement: 'movement',
  discovery: 'a discovery', harm: 'harm'}
const count = n => Number.isSafeInteger(n) && n >= 0
const positive = n => count(n) && n > 0
const rows = list => Array.isArray(list) ? list : []
const newest = (list, limit) => rows(list).slice(-limit).reverse()
const percent = value => Math.round(value * 100) + '%'
const validKey = key => typeof key === 'string' && key.length <= 600 && !key.includes('[[') && !key.includes(']]') &&
  /^(?:walk|jump|swim|turn|mine|place|use|pickup|attack|craft)(?: [a-z0-9 _·°,.[\]-]+)?$/.test(key)
// Only questions from the local goal templates enter prose. Comparisons
// below are reconstructed entirely from keys, observations and IDs.
const statement = value => typeof value === 'string' &&
  /^[a-zA-Z0-9 _.,%°’'“”()–—-]{1,200}\.$/.test(value) ? value.replaceAll('_', ' ') : undefined
const question = value => typeof value === 'string' &&
  /^[a-zA-Z0-9 _.,%°’'“”()–—-]{1,200}\?$/.test(value) ? value.replaceAll('_', ' ') : undefined
const progress = g => count(g.progress) && positive(g.target) ? ' · ' + g.progress + ' of ' + g.target : ''
const navigation = '[[Mind/Ambitions|Ambitions]] · [[Mind/Beliefs|Beliefs]] · [[Mind/Open questions|Open questions]] · ' +
  '[[Mind/Skills|Skills]] · [[Mind/Sunrises|Sunrises]]'
const page = (name, lines) => ['# ' + name, '', '[[Mind]] · [[Thinking]]', '', ...lines, ''].join('\n')

// A conservative check against an even split. Display the uncertainty
// as a range, separate from the action network's pre-action prediction.
function belief(r) {
  const p = r.effects / r.attempts, z = 1.96
  const k = z * z / r.attempts
  const width = Math.sqrt(k * (p * (1 - p) + k / 4))
  const low = (p + k / 2 - width) / (1 + k), high = (p + k / 2 + width) / (1 + k)
  const status = low > .5 ? 'Supported' : high < .5 ? 'Contradicted' : 'Tentative'
  const range = percent(low) + '–' + percent(high)
  return {status, text: '**' + readable(r.key) + '** · ' + measured(r) +
    (r.days ? ' over ' + r.days + ' days' : '') + '. Range ' + range + ' · ' + stepLink(r.last)}
}

function beliefs(memory, valid) {
  const acceptable = r => validKey(r?.key) && valid(r.last) && positive(r.attempts) &&
    r.attempts <= r.last && count(r.effects) && r.effects <= r.attempts
  const recent = Object.entries(memory.trials ?? {}).map(([key, t]) => ({...t?.observed, key}))
    .filter(acceptable).sort((a, b) => b.last - a.last).slice(0, 64).map(belief)
  const saved = rows(memory.dayMemory?.rows).filter(r => acceptable(r) &&
    positive(r.days) && r.days >= 2 && r.days <= r.attempts)
  const lines = ['**My working assumption** · The action has its measured effect more often than not.',
    '', 'I mark it supported when the whole range is above half and contradicted when it is below half. ' +
    'The rest are tentative. These 95% Wilson confidence intervals assume independent attempts. ' +
    'My trials may be related, so these are rough estimates. A pattern cannot establish a cause.', '',
    '## Recently tested', '']
  for (const status of ['Tentative', 'Supported', 'Contradicted']) {
    const group = recent.filter(b => b.status === status).slice(0, 4)
    lines.push('### ' + status, '', ...(group.length ? group.map(b => '- ' + b.text) : ['No examples yet.']), '')
  }
  lines.push('## Across days', '', 'These [[Long-term memory|earlier counts]] may overlap the examples above. I keep them separate.', '')
  for (const r of saved.slice(0, 6)) {
    const {status, text} = belief(r)
    lines.push('- ' + status + ' · ' + text)
  }
  if (!saved.length) lines.push('I need measurements from at least two days.')
  return page('Beliefs', lines)
}

function ambitions(p, legacy, valid, cite) {
  const lines = ['## Current ambition', '']
  const goal = g => {
    const why = cite(g.evidence)
    lines.push('**' + question(g.question) + '**' + progress(g), '')
    if (drives.includes(g.drive)) lines.push('Motivation · ' + g.drive, '')
    if (why && statement(g.why)) lines.push(statement(g.why), '')
    if (valid(g.start)) lines.push('Started at ' + stepLink(g.start) + (why ? ' · Earlier evidence ' + why : '') + '.', '')
  }
  if (question(p.active?.question)) goal(p.active)
  else lines.push('I am between ambitions.', '')
  if (question(legacy?.question)) lines.push('Related [[Goals|project]] · ' + question(legacy.question) + progress(legacy), '')
  for (const [title, success] of [['Set aside', false], ['Completed', true]]) {
    lines.push('## ' + title, '')
    const history = rows(p.history).filter(g => g?.success === success && valid(g.end) && question(g.question))
    for (const g of newest(history, 6)) lines.push('- ' + question(g.question) + progress(g) +
      (statement(g.outcome) ? ' · ' + statement(g.outcome) : '') + ' · ' + stepLink(g.end))
    if (!history.length) lines.push('None recorded yet.')
    lines.push('')
  }
  return page('Ambitions', lines)
}

function questions(p, valid, cite) {
  const lines = ['I check an earlier difference on fresh attempts. Three observations per action can suggest a pattern, ' +
    'but other conditions may have changed.', '', '## Still open', '']
  function compare(q) {
    if (!validKey(q?.a) || !validKey(q.b) || q.a === q.b || !Object.hasOwn(outcomes, q.metric) ||
        typeof q.expect !== 'boolean' || !cite(q.evidence)) return false
    const seen = new Set(rows(q.evidence))
    const tests = rows(q.trials).filter(t => {
      if (!valid(t?.step) || t.step < q.start || t.step > q.end || seen.has(t.step) ||
          ![q.a, q.b].includes(t.key) || typeof t.value !== 'boolean') return false
      seen.add(t.step)
      return true
    })
    const controls = [q.a, q.b].map(k => tests.filter(t => t.key === k))
    lines.push('**Did I see ' + outcomes[q.metric] + ' more often after A than after B in similar conditions?**', '',
      'I expected ' + (q.expect ? 'yes' : 'no') + '. ' +
      (q.source === 'qwen3:8b' ? 'Qwen3 8B helped choose this comparison.' : 'I used local observations.') +
      ' Earlier evidence · ' + cite(q.evidence), '')
    for (const [i, group] of controls.entries()) {
      const record = group.length ? group.filter(t => t.value).length + ' of ' + group.length + ' · ' +
        cite(group.map(t => t.step)) : 'awaiting a measurement'
      const prior = q.baseline?.[i]
      const earlier = prior && positive(prior.n) && count(prior.hits) && prior.hits <= prior.n ?
        'earlier ' + prior.hits + ' of ' + prior.n + ' · new trials ' : ''
      lines.push('- ' + (i ? 'B' : 'A') + ' · ' + readable(i ? q.b : q.a) + ' · ' + earlier + record)
    }
    if (valid(q.end) && ['Inconclusive', 'Consistent with prediction', 'Contradicted prediction'].includes(q.verdict)) {
      lines.push('', '**' + q.verdict + '** · ' + stepLink(q.end))
    }
    lines.push('')
    return true
  }
  if (!compare(p.hypothesis)) lines.push('No active comparison. See [[Questions|short experiments]] for other investigations.', '')
  lines.push('## Earlier comparisons', '')
  let closed = 0
  for (const study of newest(p.studies, 4)) if (compare(study)) closed++
  if (!closed) lines.push('None closed yet.')
  return page('Open questions', lines)
}

function skillPage(skills, valid) {
  const lines = ['I remember repeated sequences with a measured outcome. Each step is still a fresh decision. ' +
    'The sequence may have helped, or something else may have changed.', '']
  for (const s of rows(skills).slice(0, 8)) {
    if (!Array.isArray(s?.keys) || s.keys.length !== 2 || !s.keys.every(validKey) ||
        !Array.isArray(s.steps) || s.steps.length !== 2 || !valid(s.steps[0]) || !valid(s.steps[1]) || s.steps[1] !== s.steps[0] + 1 ||
        !positive(s.attempts) || !positive(s.successes) || s.successes > s.attempts ||
        s.successes < 3 || s.successes / s.attempts < .75 || !Object.hasOwn(outcomes, s.outcome)) continue
    lines.push('## ' + s.keys.map(readable).join(' → '), '', 'I observed ' + outcomes[s.outcome] + ' in ' +
      s.successes + ' of ' + s.attempts + ' sequences. Latest example · ' + s.steps.map(stepLink).join(' → ') + '.', '')
  }
  if (lines.length === 2) lines.push('No sequence has repeated reliably enough yet.')
  return page('Skills', lines)
}

function sunrises(p, valid) {
  const lines = ['[[Daily review]] · [[Short-term memory]] · [[Long-term memory]]', '']
  for (const r of newest(p.reflections, 7)) {
    if (!positive(r?.day) || !valid(r.step) || !count(r.observations) || !count(r.discoveries) || !count(r.harmed)) continue
    lines.push('## Day ' + r.day, '', quantity(r.observations, 'observation') + ' · ' + r.discoveries +
      ' with a discovery · ' + quantity(r.harmed, 'attempt') + ' with harm · ' + stepLink(r.step), '')
    if (question(r.question)) lines.push((r.continued ? 'I carried this forward' : 'I reviewed this question') +
      ' · ' + question(r.question) + progress(r), '')
  }
  if (lines.length === 2) lines.push('Waiting for my next sunrise review.')
  return page('Sunrises', lines)
}

function recentRange(summary, valid) {
  if (!summary) return []
  const {from, through, attempts, moved, expanded, plateau} = summary
  if (!valid(from) || !valid(through) || !positive(attempts) || attempts > through - from + 1 ||
      !count(moved) || moved > attempts || !count(expanded) || expanded > attempts || typeof plateau !== 'boolean') return []
  const span = from === through ? stepLink(from) : stepLink(from) + ' through ' + stepLink(through)
  return ['', '## Places I reached', '', span, '',
    'I moved at least 0.6 blocks on ' + moved + ' of ' + quantity(attempts, 'settled travel attempt') + '. ' +
    'I reached ' + quantity(expanded, 'spot') + ' at least 1.5 blocks from all the earlier positions in my comparison.',
    ...(plateau ? ['', 'My range has leveled off. I can move between familiar spots without reaching farther.'] : [])]
}

export function workingPages(memory, skills = []) {
  const p = memory.purpose ?? {}
  const valid = step => positive(step) && step <= memory.steps && step >= (memory.model?.start ?? 1)
  const cite = steps => [...new Set(rows(steps).filter(valid))].slice(-8).map(stepLink).join(' · ')
  const evidence = rows(p.evidence).filter(r => valid(r?.step) && validKey(r.key) &&
    !r.interrupted && !r.unmeasured && typeof r.effect === 'boolean').slice(-48)
  const lines = ['# Pip’s mind', '', navigation, '', ...(memory.projects ? [projectLinks, ''] : []),
    '[[Mind/Map|Map]] · ' + (memory.spatial ? '[[Mind/Spatial memory|Spatial memory]] · ' : '') +
    '[[Thinking]] · [[Learning]] · [[Short-term memory]] · [[Long-term memory]]', '',
    '## What I am working on', '', projectSummary(memory) ?? question(p.active?.question) ?? question(memory.goals?.active?.question) ??
    'I am between projects.', '', '## What my choices say about me', '']
  if (evidence.length) {
    const verbs = new Map()
    for (const r of evidence) {
      const verb = r.key.split(' ')[0]
      verbs.set(verb, (verbs.get(verb) ?? 0) + 1)
    }
    const frequent = [...verbs].sort((a, b) => b[1] - a[1]).slice(0, 3)
    lines.push('Across ' + quantity(evidence.length, 'recent observation') + ' I tried ' + quantity(verbs.size, 'control') +
      '. I recorded a discovery on ' + evidence.filter(r => r.discovery).length + ' of these attempts.', '',
      'Frequent choices · ' + frequent.map(([verb, n]) => verb + ' × ' + n).join(' · '), '')
    for (const r of newest(evidence, 4)) lines.push('- ' + stepLink(r.step) + ' · ' + readable(r.key) +
      (r.effect ? ' · measured effect' : ' · no measured effect') + (r.harm ? ' · harm observed' : ''))
  } else lines.push('I need fresh observations before I can describe a pattern.')
  lines.push(...recentRange(memory.reach?.summary, valid))
  lines.push('', '## What motivates me', '', 'These scores change with my experience. Each has its own scale from 0 to 100.', '')
  const ranked = drives.filter(d => Number.isFinite(p.drives?.[d]) && p.drives[d] >= 0 && p.drives[d] <= 1)
    .sort((a, b) => p.drives[b] - p.drives[a])
  for (const d of ranked) lines.push('- ' + d + ' · ' + Math.round(100 * p.drives[d]) + ' · ' + motivations[d])
  if (!ranked.length) lines.push('No scores yet.')
  return {
    'Mind.md': [...lines, ''].join('\n'),
    ...(memory.projects ? projectPages(memory) : {}),
    ...(memory.spatial ? {'Mind/Spatial memory.md': spatialNote(memory)} : {}),
    ...(memory.reach ? {'Mind/Map.md': footprint(memory)} : {}),
    'Mind/Ambitions.md': ambitions(p, memory.goals?.active, valid, cite),
    'Mind/Beliefs.md': beliefs(memory, valid),
    'Mind/Open questions.md': questions(p, valid, cite),
    'Mind/Skills.md': skillPage(skills, valid),
    'Mind/Sunrises.md': sunrises(p, valid)
  }
}
