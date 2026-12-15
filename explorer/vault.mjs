import fs from 'node:fs'
import path from 'node:path'
import { newMemory } from './mind.mjs'
import { unpack } from './brain.mjs'
import { recordDay, reviewFile, reviewText } from './review.mjs'
import { contactNotice, movementLine, movementChange, forecastLine } from '../watch/hud.js'
import { notebook, saveNote } from './notebook.mjs'
import { workingPages } from './working-mind.mjs'
import { projectLinks, projectSummary } from './project-notes.mjs'
import { learnedSkills } from './foresight.mjs'
import { agreement, applyRuns, settled } from './inquiry.mjs'

const instructions = `---
mode: run
focus: balanced
---
# Intention

[[Thinking]] · [[Discoveries]] · [[Memory]]

Edit the two properties above. I read them between attempts. I leave everything you write here intact.

- **mode** — \`run\` explores, \`pause\` disconnects me and waits, and \`stop\` saves and shuts down. Set it back to \`run\` before restarting.
- **focus** — \`balanced\`, \`travel\`, \`interact\`, or \`craft\`. This changes priority. I still choose individual experiments from what I can sense and carry.

I pause when either property is missing or invalid. The rest of this page is yours.
`

export function readIntention(text) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? ''
  function value(key) {
    const lines = header.split(/\r?\n/).filter(l => l.startsWith(key + ':'))
    return lines.length === 1 ? lines[0].slice(key.length + 1).trim() : ''
  }
  const mode = value('mode'), focus = value('focus')
  if (mode === 'stop') return {mode, focus}
  if (!['run', 'pause'].includes(mode) || !['balanced', 'travel', 'interact', 'craft'].includes(focus)) {
    return {mode: 'pause', focus: 'invalid settings'}
  }
  return {mode, focus}
}

const page = n => 'Journal ' + String(Math.ceil(n / 100)).padStart(5, '0')
const link = n => '[[' + page(n) + '#Step ' + n + '|step ' + n + ']]'
const tableLink = n => link(n).replace('|', '\\|')
const list = values => values.length ? values.join(', ') : 'none'
const inventory = view => list(Object.entries(view.inventory).map(([name, n]) => name + ' × ' + n))
const seen = view => list([...new Set([...view.blocks, ...view.drops, ...(view.creatures ?? [])].map(x => x.name))])
const time = () => new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
const label = choice => choice.key + (choice.action.target ? ' at ' + choice.action.target.pos.join(', ') : '')

function outcome(entry) {
  if (entry.interrupted) return entry.result === 'death'
    ? 'I died during this attempt.' : 'I lost contact before I could verify the result.'
  const change = [entry.result, 'horizontal travel ' + entry.distance, 'health change ' + entry.health]
  if (entry.damage) change.push('took ' + entry.damage + ' damage in ' + entry.hits + (entry.hits === 1 ? ' hit' : ' hits'))
  if (entry.unmeasured) change.push('inconclusive' + (entry.stopCause ? ' · stopped by ' + entry.stopCause : ''))
  if (entry.deferredSounds) change.push('kept going through ' + entry.deferredSounds +
    (entry.deferredSounds === 1 ? ' familiar sound' : ' familiar sounds'))
  if (entry.airChange) change.push('air ' + entry.air + '/20')
  if (entry.recovered) change.push(entry.recovered + ' stable steps, resuming exploration')
  if (entry.mobility) change.push(movementChange(entry.mobility) + ' See [[Learning]].')
  if (entry.kills?.length) change.push(...entry.kills.map(k => 'confirmed ' + k.name + ' kill, +' + k.bonus + ' to ' + link(k.step)))
  if (entry.survived) change.push('survived night ' + entry.survived + ', +' + entry.nightBonus + ' across ' + entry.nightSteps.length + ' earlier actions')
  if (entry.rise) change.push('vertical change ' + entry.rise)
  if (entry.feedback?.returnOf) change.push('reversed the change at ' + link(entry.feedback.returnOf))
  if (entry.feedback?.returning?.length) change.push('held recently ' + list(entry.feedback.returning))
  if (entry.feedback?.cost) change.push('time cost ' + entry.feedback.cost + ' for ' + (entry.elapsedMs / 1000).toFixed(1) + ' seconds')
  if (entry.reward != null) change.push('immediate reward ' + entry.reward)
  if (entry.changes.length) change.push('inventory ' + list(entry.changes))
  if (entry.nearby?.length) change.push('new drops nearby ' + list(entry.nearby))
  if (entry.first.length) change.push('first sightings of ' + list(entry.first))
  return change.join(' · ')
}

function prediction(decision) {
  if (!decision) return 'Earlier scoring policy'
  const {prediction: p, trained, exploring, focus} = decision
  const scope = focus === 'balanced' ? '' : ' · ' + focus + ' focus'
  const method = decision.testing && decision.choices === 1 ? 'Single available test' :
    decision.uncertain ? 'Sampling by past results' : exploring ? 'Random exploration' : 'Model selection'
  return method + scope + ' · ' + trained + ' training examples' + (p
    ? ' · predicted return ' + p.value.toFixed(2) + ' · estimated effect ' + Math.round(p.effect * 100) + '%' +
      ' · estimated inventory gain ' + Math.round(p.gain * 100) + '%' : ' · untrained')
}

function investigation(q) {
  const source = q.source === 'qwen3:8b' ? 'Local Qwen3 8B' : q.source
  const prediction = q.expect == null ? '' : 'My guess is ' + (q.expect ? 'yes' : 'no') + ' — ' + q.prediction + '.'
  return ['**' + q.question + '**', '', source + ' · ' + q.test + ' · ' + (q.count ?? q.trials.length) +
    ' of ' + q.limit + ' trials recorded.', '', prediction, '']
}

function questions(memory) {
  const lab = memory.lab
  const lines = ['# Questions', '', '[[Thinking]] · [[Learning]] · [[Discoveries]]', '',
    'The local language model proposes tests with anonymous labels. Guesses and follow-up questions are speculative. The game supplies the measurements.', '']
  if (lab.active) lines.push('## In progress', '', ...investigation(lab.active))
  const onHold = Object.keys(memory.trials).filter(key => settled(memory, key) &&
    /^(mine|use|place|pickup|craft|jump|walk|swim) /.test(key))
    .sort((a, b) => memory.trials[b].observed.last - memory.trials[a].observed.last).slice(0, 3)
  if (onHold.length) {
    lines.push('## Set aside for now', '', 'At least ' + agreement +
      ' results in a row agreed. I can still try these freely. A different outcome reopens the question.', '')
    for (const key of onHold) {
      const t = memory.trials[key]
      lines.push('- ' + key.replaceAll('_', ' ').replaceAll('[', '(').replaceAll(']', ')') +
        ' · ' + (t.run > 0 ? 'effect' : 'no effect') + ' · ' + link(t.observed.last))
    }
    lines.push('')
  }
  for (const q of [...lab.history].reverse()) {
    lines.push('## Study ' + q.start, '', ...investigation(q),
      '**' + q.verdict + '** · ' + q.measurements, '',
      'Evidence — ' + (q.trials.map(t => link(t.step)).join(', ') || 'no matching trials'), '')
    if (q.reflection) lines.push('Follow-up from Qwen — ' + q.reflection, '')
  }
  return lines.join('\n') + '\n'
}

function learning(memory) {
  const {model} = memory
  if (!model) return ''
  const rows = ['# Learning', '', '[[Thinking]] · [[Discoveries]] · [[Intention]]', '',
    'Pip started with random hidden weights and a neutral output at ' + link(model.start) + '. ' +
    'Earlier journal steps used scoring rules and did not train this network.', '',
    '**' + model.trained + ' training examples** · ' + model.replay.length + ' saved examples for practice', '',
    'Ordinary returns cover three actions. Injury and death also affect up to eight earlier decisions. [[Survival]] records danger and recovery. Pip can explore freely during a [[Questions|study]].', '',
    'Percentages are predictions made before acting. An effect is a measured change specific to that action. The immediate reward is only the first part of the predicted return.', '',
    '| Step | Action | Selection | Expected effect | Actual effect | Reward |',
    '| --- | --- | --- | ---: | --- | ---: |']
  for (const entry of [...memory.recent].reverse()) {
    const d = entry.decision
    if (!d) continue
    rows.push('| ' + tableLink(entry.step) + ' | ' + entry.key + ' | ' + (d.exploring ? 'Explore' : 'Model') +
      ' | ' + (d.prediction ? Math.round(d.prediction.effect * 100) + '%' : '—') +
      ' | ' + (entry.interrupted || entry.unmeasured ? entry.result : entry.effect ? 'Yes' : 'No') + ' | ' + (entry.reward ?? '—') + ' |')
  }
  if (memory.mobility) {
    rows.push('', '## Changes in movement', '',
      'I compare six movement attempts. When my range narrows or grows again, I revisit up to eight observed changes within 48 decisions. These associations can be coincidental. The original rewards above stay unchanged.', '')
    for (const m of [...memory.mobility.history].reverse()) {
      const changes = m.credits.map(c => link(c.step) + ' ' + (c.delta > 0 ? '+' : '') + c.delta)
      rows.push('- ' + link(m.step) + ' · ' + movementChange(m) + ' ' +
        (changes.length ? 'Later adjustments to ' + changes.join(', ') + '.' : 'No additional adjustment.'))
    }
    if (!memory.mobility.history.length) rows.push('No confirmed transition yet.')
  }
  return rows.join('\n') + '\n'
}

function discoveries(memory) {
  const rows = ['# Discoveries', '', '[[Thinking]] · [[Intention]]', '',
    '## First sightings', '', '| Name | Coordinates | Evidence |', '| --- | --- | --- |']
  for (const [name, sight] of Object.entries(memory.sightings)) {
    rows.push('| ' + name + ' | ' + sight.pos.join(', ') + ' | ' + tableLink(sight.first) + ' |')
  }
  for (const [name, grid] of Object.entries(memory.grids ?? {})) {
    rows.push('', 'Using ' + name + ' revealed a ' + grid.side + '×' + grid.side + ' grid at ' + link(grid.first) + '.')
  }
  rows.push('', '## Experiments', '',
    'An effect means measurable travel, a different kind of surface after turning, a changed target, a placement, a matching pickup or a crafted output. Counts describe observations. Other events can happen at the same time.', '',
    'All tries include stopped actions. The measured column includes only completed trials in the recorded training history.', '',
    '| Attempt | All tries | Effects / measured | Health losses | Last observed effect |', '| --- | ---: | ---: | ---: | --- |')
  for (const [key, stat] of Object.entries(memory.trials)) {
    const example = stat.example
    const nearby = example?.nearby?.length ? ' · nearby drops ' + list(example.nearby) : ''
    const evidence = example ? tableLink(example.step) + ' ' + list([example.result, ...example.changes]) + nearby : '—'
    const rate = stat.observed?.attempts ? stat.observed.effects + ' / ' + stat.observed.attempts : '—'
    rows.push('| ' + key + ' | ' + stat.attempts + ' | ' + rate + ' | ' + stat.harm + ' | ' + evidence + ' |')
  }
  return rows.join('\n') + '\n'
}

function map(memory, pos) {
  const [x, , z] = pos.map(n => Math.floor(n / 4))
  const visited = new Set(Object.keys(memory.places).map(key => {
    const [a, , b] = key.split(',')
    return a + ',' + b
  }))
  const rows = ['## Recent trail', '', 'Each square spans four blocks. North is up. @ marks me and + marks areas I visited.', '', '```']
  for (let j = -4; j <= 4; j++) {
    let row = ''
    for (let i = -8; i <= 8; i++) {
      row += i === 0 && j === 0 ? '@ ' : visited.has([x + i, z + j].join(',')) ? '+ ' : '· '
    }
    rows.push(row.trimEnd())
  }
  return [...rows, '```']
}

function survival(memory) {
  const s = memory.survival
  const rows = ['# Survival', '', '[[Thinking]] · [[Learning]] · [[Questions]]', '',
    '**' + s.hits + ' hits · ' + s.damage + ' damage · ' + s.deaths + (s.deaths === 1 ? ' death · ' : ' deaths · ') +
      s.recoveries + (s.recoveries === 1 ? ' recovery**' : ' recoveries**'), '',
    '**' + (s.nights || 0) + ' full nights survived · ' + (s.kills || 0) + ' confirmed monster kills**', '',
    s.alert ? 'I paused my experiments. I have had ' + s.alert.stable + ' stable steps since the last warning.' :
      'I can explore. I keep testing what helps when I get hurt or lose air.', '',
    'A hit counts even if I healed before the next observation. These associations do not prove what caused an injury.', '']
  if (s.importedThrough) rows.push('Earlier evidence came from my saved recordings through ' + link(s.importedThrough) + '. Recovery counts start after that.', '')
  rows.push('## Recovery attempts', '', 'Relief means my air or health rose without a new hit.', '')
  for (const [key, row] of Object.entries(s.outcomes)) {
    if (!row.tries) continue
    const [wet, air, kind] = key.split('/')
    rows.push('- ' + kind + ' · ' + (+wet ? 'wet' : 'dry') + (air === 'short' ? ', low air' : '') +
      ' · relief on ' + row.relief + ' of ' + row.tries + ' attempts')
  }
  rows.push('', '## Recent incidents', '')
  for (const hit of [...s.history].reverse()) {
    rows.push('### ' + (hit.death ? 'Death' : 'Injury') + ' at step ' + hit.step, '',
      link(hit.step) + ' · ' + hit.kind + ' · ' + hit.damage + ' damage at ' + hit.pos.join(', ') + '.', '')
    if (hit.trail.length) rows.push('Earlier actions — ' + hit.trail.map(r => r.kind + ' (' + link(r.step) + ')').join(' → '), '')
  }
  return rows.join('\n') + '\n'
}

function projects(memory) {
  const state = memory.goals
  const goal = state.active
  const pursuit = projectSummary(memory)
  const rows = ['# Goals', '', '[[Thinking]] · [[Daily review]] · [[Questions]] · [[Learning]]', '',
    ...(memory.projects ? [projectLinks, ''] : []),
    'I build goals from outcomes I have observed. I can change how I pursue them, take time to explore or put them aside.', '']
  if (pursuit) rows.push('## Current project', '', pursuit, '')
  else if (goal) {
    rows.push('## ' + goal.question, '', goal.why, '',
      'Evidence at ' + goal.evidence.map(link).join(' and ') + '. I picked this goal at ' + link(goal.start) + '.', '')
    const last = memory.recent.at(-1)?.goal
    if (last?.start === goal.start) rows.push('**Current approach** · ' + last.note +
      (last.evidence ? ' · based on ' + link(last.evidence) : '') + '.', '')
    if (goal.target) rows.push('Progress · ' + goal.progress + ' / ' + goal.target + ' steps.', '')
    if (goal.tested?.length) rows.push('Distinct layouts tested · ' + goal.tested.length + '.', '')
    rows.push(goal.directed + ' decisions for the goal · ' + goal.free + ' free choices · ' +
      goal.decisions + ' decisions tracked.', '')
  } else if (memory.purpose?.active) {
    const project = memory.purpose.active
    rows.push('## ' + project.question, '', project.why, '', 'Progress · ' + project.progress + ' of ' + project.target +
      ' · [[Mind/Ambitions|Current ambitions]] · [[Mind/Open questions|Comparisons]]', '')
  } else rows.push('I am gathering evidence for my next goal. See [[Mind]].', '')
  rows.push('## Previous goals', '', state.finished + ' answered or reached · ' + state.attempted + ' concluded.', '')
  for (const old of [...state.history].reverse()) rows.push('### ' + old.question, '',
    old.outcome, '', link(old.start) + ' to ' + link(old.end) + ' · ' + old.directed + ' directed choices · ' +
    old.free + ' free choices.', '')
  return rows.join('\n') + '\n'
}

export function openVault(root, recall = undefined, daily = false) {
  const notes = daily ? notebook(root) : undefined
  const journal = path.join(root, 'Journal')
  fs.mkdirSync(journal, {recursive: true})
  fs.mkdirSync(path.join(root, 'Reviews'), {recursive: true})
  let previousReview, lastMind
  function writeMind(memory) {
    const state = memory.purpose ?? {}
    const plans = memory.projects
    if (!memory.purpose && !plans && !memory.spatial) return
    const closed = plans?.history?.at(-1)
    const credit = plans?.credit?.at(-1)
    const signature = [Math.floor(memory.steps / 12), state.active?.start, state.active?.progress, state.hypothesis?.start,
      state.hypothesis?.trials.length, state.today?.day, memory.goals?.active?.start,
      plans?.active?.start, plans?.active?.index, closed?.end, closed?.outcome, credit?.end, credit?.target,
      plans?.active?.attempts, plans?.active?.unavailable, memory.reach?.trials?.at(-1)?.end,
      plans?.plans?.length, memory.spatial?.revisions?.at(-1)?.step].join('/')
    if (lastMind === signature) return
    try {
      const dir = path.join(root, 'Mind')
      if (fs.existsSync(dir) && !fs.lstatSync(dir).isDirectory()) return
      const pages = workingPages(memory, learnedSkills(memory))
      for (const [name, text] of Object.entries(pages)) saveNote(root, name.slice(0, -3), text)
      lastMind = signature
    } catch { console.warn('Mind notes unavailable. The action checkpoint is intact.') }
  }
  const file = name => path.join(root, name + '.md')
  function publish(name, text) {
    const tmp = file(name) + '.' + process.pid + '.tmp'
    fs.writeFileSync(tmp, text)
    fs.renameSync(tmp, file(name))
  }
  function reviews(memory) {
    const list = memory.calendar?.recent
    if (!list?.length) return
    const latest = list.at(-1)
    const key = latest.day + '/' + latest.followUp?.start + '/' + latest.followUp?.finished
    if (key === previousReview) return
    for (const day of previousReview ? [latest] : list) publish(path.join('Reviews', reviewFile(day.day)), reviewText(day))
    const lines = ['# Daily review', '', '[[Reflections]] · [[Thinking]] · [[Survival]] · [[Questions]] · [[Learning]]', '',
      'At sunrise I review measured results and try to repeat a finding. All earlier reviews remain in the Reviews folder.', '']
    for (const day of [...list].reverse()) lines.push('- [[Reviews/' + reviewFile(day.day) + '|Day ' + day.day + ']] · ' +
      day.questions + (day.questions === 1 ? ' completed experiment' : ' completed experiments') + ' · ' +
      day.labels.length + (day.labels.length === 1 ? ' first sighting' : ' first sightings') + ' · ' +
      day.deaths + (day.deaths === 1 ? ' death' : ' deaths'))
    publish('Daily review', lines.join('\n') + '\n')
    previousReview = key
  }
  if (!fs.existsSync(file('Intention')) && !fs.existsSync(file('Memory'))) {
    fs.writeFileSync(file('Intention'), instructions, {flag: 'wx'})
  }
  function intention() {
    try { return readIntention(fs.readFileSync(file('Intention'), 'utf8')) }
    catch (error) {
      if (error.code === 'ENOENT') return readIntention('')
      throw error
    }
  }
  // Only the current 100-step page ever needs rewriting. If the process
  // stopped after checkpointing, the final entry can be recovered exactly once.
  function syncPage(memory) {
    if (!memory.lastEntry) return
    const name = path.join('Journal', page(memory.steps))
    const text = fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : ''
    if (text.endsWith(memory.lastEntry)) return
    if (text.includes('\n## Step ' + memory.steps + '\n')) throw Error('Journal conflicts with Memory.md')
    publish(name, text + memory.lastEntry)
  }
  let previous, baseline
  function load() {
    if (!fs.existsSync(file('Memory'))) {
      if (previous || fs.readdirSync(journal).length) throw Error('Missing Memory.md for an existing journal')
      return newMemory()
    }
    const state = fs.readFileSync(file('Memory'), 'utf8').split('\n```json\n')[1]?.split('\n```')[0]
    const memory = state && JSON.parse(state)
    if (![1, 2].includes(memory?.version) || !Number.isSafeInteger(memory.steps) || memory.steps < 1 || !Array.isArray(memory.recent) ||
        !memory.trials || !memory.places || !memory.sightings) throw Error('Invalid Memory.md')
    if (memory.version === 2) {
      if (!memory.model || memory.model.start + memory.model.trained > memory.steps + 1) throw Error('Invalid model in Memory.md')
      unpack(memory.model)
    }
    if (previous && previous !== memory.steps) throw Error('Memory.md changed unexpectedly')
    if (!previous) {
      if (recall) baseline = recall(memory)
      syncPage(memory)
      publish('Discoveries', discoveries(memory))
      if (memory.model) publish('Learning', learning(memory))
    }
    if (!memory.survival && baseline?.survival) memory.survival = structuredClone(baseline.survival)
    if (!memory.goals && baseline?.goals) memory.goals = structuredClone(baseline.goals)
    if (!memory.calendar?.edition && baseline?.calendar) memory.calendar = structuredClone(baseline.calendar)
    applyRuns(memory, baseline?.inquiries)
    reviews(memory)
    previous = memory.steps
    delete memory.lastEntry
    if (notes) Object.defineProperty(memory, 'dayMemory', {value: notes.read(memory)})
    return memory
  }
  function show(memory, status, view = null, choice = null) {
    const lines = ['# Thinking', '', '[[Intention]] · [[Mind]] · [[Goals]] · [[Questions]] · [[Learning]] · [[Daily review]] · [[Survival]] · [[Discoveries]] · [[Publishing queue]] · [[Memory]]', '',
      ...(memory.projects ? [projectLinks, ''] : []),
      '**' + status + '** · ' + time() + ' · ' + memory.steps + ' recorded attempts', '']
    if (notes) {
      lines.push('[[Short-term memory]] · [[Long-term memory]]', '')
      const earlier = memory.lab?.active?.pattern
      if (earlier) lines.push('**Earlier days** · On this test I observed an effect ' + earlier.effects + ' times in ' +
        earlier.attempts + ' attempts across ' + earlier.days + ' days. Latest at ' + link(earlier.last) + '.', '')
    }
    if (view) lines.push('I am at ' + view.pos.join(', ') + ' facing ' + view.yaw + '°. My health is ' + view.health +
      (view.air == null ? '' : ', my air is ' + view.air + '/20') + ' and I am ' + (view.wet ? 'wet.' : 'dry.'), '', '**In sight** ' + seen(view), '', '**Carrying** ' + inventory(view), '')
    if (choice?.goal) {
      const goal = choice.goal
      lines.push('## My goal', '', '**' + goal.question + '**', '', goal.why, '',
        goal.note + (goal.evidence ? ' · evidence at ' + link(goal.evidence) : '') + '. See [[Goals]].', '')
    }
    if (choice?.study) lines.push('## My question', '', ...investigation(choice.study))
    const h = memory.purpose?.hypothesis
    if (h) lines.push('**Open comparison** · ' + h.question + ' ' + h.trials.length +
      ' new measurements. See [[Mind/Open questions]].', '')
    const forecast = choice?.decision?.forecast
    if (forecast?.measured) {
      lines.push('**Before acting** · ' + forecastLine(forecast) + ' Most recent evidence at ' +
        link(forecast.evidence.at(-1)) + '.', '')
      const skill = forecast.skill
      if (skill) lines.push('**Remembered sequence** · ' + skill.successes + ' of ' + skill.attempts +
        ' attempts led to ' + skill.outcome + '. See [[Mind/Skills]].', '')
    }
    if (choice?.decision?.researching) lines.push('I am exploring freely while the next question takes shape.', '')
    const notice = contactNotice(view?.contact)
    if (notice) lines.push('**Awareness** ' + notice, '')
    const movement = choice?.decision?.mobility
    if (movement) lines.push('**Movement** ' + movementLine(movement) +
      ' From ' + link(movement.from) + ' through ' + link(movement.last) + '. See [[Learning]].', '')
    if (choice) lines.push(choice.decision?.safety ? '## Recovering' : choice.decision?.encounter ? '## Nearby movement' :
      choice.study || choice.goal?.pursuit === 'pursue' ? '## Next experiment' : '## Free exploration',
      '', '**' + label(choice) + '**', '', prediction(choice.decision), '', choice.reason, '')
    const last = memory.recent.at(-1)
    if (last) {
      lines.push('## Recent experiences', '')
      for (const entry of memory.recent.slice(notes ? -3 : -5).reverse()) {
        lines.push('- ' + link(entry.step) + ' · **' + entry.key + '** · ' + outcome(entry))
      }
      lines.push('', ...map(memory, view?.pos ?? last.pos))
    }
    publish('Thinking', lines.join('\n') + '\n')
  }
  function record(memory, before, choice, after) {
    const entry = memory.recent.at(-1)
    recordDay(memory, entry)
    const n = entry.step
    const lines = []
    if (n % 100 === 1) lines.push('# ' + page(n), '', '[[Thinking]] · [[Discoveries]]' + (n > 1 ? ' · [[' + page(n - 1) + '|Earlier]]' : ''), '')
    const clock = before.day ? ' · Day ' + before.day + ' · tick ' + before.tick : ''
    lines.push('## Step ' + n, '', time() + clock + ' · **' + label(choice) + '**', '', prediction(choice.decision), '', choice.reason, '',
      'I started at ' + before.pos.join(', ') + ' and saw ' + seen(before) + '.', '')
    if (choice.study) lines.push(...investigation(choice.study))
    if (entry.goal) {
      lines.push('[[Goals|Goal]] · ' + entry.goal.question + ' · ' + entry.goal.note + ' · ' + entry.goal.pursuit, '')
      if (entry.goal.outcome) lines.push('**Goal review** · ' + entry.goal.outcome, '')
    }
    if (after) lines.push('Afterward I was at ' + after.pos.join(', ') + ' and saw ' + seen(after) + '.', '',
      outcome(entry) + '.', '', 'Carrying ' + inventory(after) + '.', '', '')
    else lines.push(outcome(entry), '', '')
    if (entry.conclusion) lines.push('**' + entry.conclusion.verdict + '** · ' + entry.conclusion.findings, '', '')
    const checkpoint = {...memory, lastEntry: lines.join('\n')}
    publish('Memory', '# Memory\n\nI load this checkpoint before deciding. Edit [[Intention]] to steer me. Read [[Discoveries]] for the evidence.\n\n```json\n' +
      JSON.stringify(checkpoint) + '\n```\n')
    previous = n
    syncPage(checkpoint)
    notes?.write(memory)
    writeMind(memory)
    publish('Discoveries', discoveries(memory))
    publish('Learning', learning(memory))
    if (memory.lab) publish('Questions', questions(memory))
    if (memory.goals) publish('Goals', projects(memory))
    if (memory.survival) publish('Survival', survival(memory))
    reviews(memory)
  }
  return {intention, load, show, record}
}
