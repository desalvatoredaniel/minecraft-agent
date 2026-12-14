// Build the captions from verified outcomes. Each scene keeps its journal
// references, including the attempts behind a claimed success rate.
import { unfinished } from './inquiry.mjs'
import { movementFinding } from './mobility.mjs'
const clean = s => s.replaceAll('_', ' ')
const title = s => s.charAt(0).toUpperCase() + s.slice(1)
const action = row => row.kind === 'craft' ? 'Crafting' :
  title(clean(row.key.split(' · ')[0]).replace(/^pickup /, 'pick up '))
const count = (n, singular, plural = singular + 's') => n + ' ' + (n === 1 ? singular : plural)
const pct = n => Math.round(n * 100) + '%'
const span = rows => rows.map(r => r.step)
const effect = row => ({
  walk: 'I moved at least 0.6 blocks', jump: 'I moved at least 0.6 blocks',
  swim: 'I moved or rose', mine: 'The target changed', place: 'I saw a placement',
  pickup: 'I picked it up', turn: 'A different surface came into view', craft: 'Something came out',
  use: 'I saw a response', attack: 'I saw the creature take a hit'
})[row.kind]

function observation(row) {
  if (['walk', 'jump', 'swim'].includes(row.kind)) {
    if (row.rise > .4 && row.kind === 'swim') return 'I rose ' + count(row.rise, 'block') + '.'
    return row.distance ? 'I moved ' + count(row.distance, 'block') + '.' : 'I didn’t move forward.'
  }
  if (row.effect) return effect(row) + '.'
  return {craft: 'I got no verified output.', mine: 'The target didn’t visibly change.',
    pickup: 'I didn’t collect it.', place: 'I saw no placement.', use: 'I saw no response.', attack: 'I couldn’t verify a hit.'}[row.kind]
}

function finding(row, hits, trials) {
  const rates = {
    walk: ['walks', 'I moved at least 0.6 blocks'],
    jump: ['jumps', 'I moved at least 0.6 blocks'],
    swim: ['swims', 'I moved forward or rose'],
    mine: ['attempts', 'I saw the target change'],
    place: ['attempts', 'I saw a placement'],
    pickup: ['attempts', 'I collected the item'],
    use: ['attempts', 'I saw a response'],
    attack: ['attempts', 'I observed a hit'],
    craft: ['attempts', 'I got an output']
  }
  const [noun, label] = rates[row.kind]
  return {headline: hits === trials ? 'Every try worked.' : hits ? 'It worked ' + Math.round(100 * hits / trials) + '% of the time.' : 'No luck so far.',
    detail: label + ' on ' + hits + ' of ' + trials + ' ' + noun + '.'}
}

function studyEvidence(measured, study) {
  const {start, steps} = study.conclusion
  if (steps?.length) return steps
  // Older recordings saved the counter before each attempt. An increase
  // on the next attempt tells us this one contributed to the measurement.
  const rows = measured.filter(r => r.study?.start === start)
  return span(rows.filter((row, i) => row === study || row.decision?.testing ||
    rows[i + 1]?.study.count > row.study.count))
}

function sayFinding({study, conclusion}) {
  const {findings} = conclusion
  const hits = /^(\d+) of (\d+) layouts produced an item\.$/.exec(findings)
  if (study.family === 'combine' && hits) {
    const item = study.test?.replace(/^Try layouts using /, '')
    if (item && item.length < 22) {
      return hits[1] === '0' ? 'None of my ' + hits[2] + ' ' + item + ' layouts worked.' :
        'With ' + item + ', ' + hits[1] + ' of ' + hits[2] + ' layouts worked.'
    }
  }
  if (findings.length <= 64 && !findings.includes('—')) return findings
  if (study.family === 'compare') {
    const matches = [...findings.matchAll(/(walk|jump|swim) — ([0-9.]+) blocks/g)]
    if (matches.length === 2) {
      const [a, b] = matches
      const verb = {walk: 'Walking', jump: 'Jumping', swim: 'Swimming'}
      return a[2] === b[2] ? 'Both moves took me the same distance on average.' :
        verb[Number(a[2]) > Number(b[2]) ? a[1] : b[1]] + ' took me farther on average here.'
    }
  }
  return conclusion.verdict === 'Contradicted prediction' ? 'That test proved my guess wrong.' : 'I wrote down what changed.'
}

export function story(events, day) {
  const starts = new Map(events.filter(r => r.type === 'begin').map(r => [r.data.step, r]))
  const rows = events.filter(r => r.type === 'end' && starts.has(r.data.step) && r.data.day === day).map(r => r.data)
  if (!rows.length) throw Error('No completed steps recorded for day ' + day)
  const measured = rows.filter(r => !r.interrupted && !r.unmeasured && !unfinished(r.result))
  const first = rows[0], last = rows.at(-1)
  const partial = first.tick > 100 || last.tick < 23800
  const newPlaces = measured.filter(r => r.newRegion)
  const discoveries = [...new Set(measured.flatMap(r => r.first))]
  const breakthroughs = new Set(measured.filter(r => r.effect && (r.decision?.observed ?? r.decision)?.attempts >= 2 && !r.decision?.effects).map(r => r.key))
  const recipes = new Set(measured.filter(r => r.kind === 'craft' && r.effect && !r.decision?.effects).map(r => r.key))
  const surprise = measured.reduce((n, r) => r.decision?.prediction ?
    Math.max(n, Math.abs(r.decision.prediction.effect - Number(r.effect))) : n, 0)
  const total = Math.round(measured.reduce((n, r) => n + r.distance, 0))
  const attempts = new Map()
  for (const row of measured) {
    if (!attempts.has(row.key)) attempts.set(row.key, [])
    attempts.get(row.key).push(row)
  }
  const scenes = []
  function add(row, tag, headline, detail, voice, sources = [row.step]) {
    scenes.push({step: row.step, tag, headline, detail, voice, sources, grid: row.grid})
  }
  const start = starts.get(first.step).data.pos
  const farthest = Math.max(0, ...measured.map(r => Math.hypot(r.pos[0] - start[0], r.pos[2] - start[2])))
  const stuck = farthest < 6 && rows.length >= 6
  const debut = first.decision?.trained === 0
  const craft = measured.find(r => r.kind === 'craft' && r.effect && !r.decision?.effects) ??
    measured.find(r => r.kind === 'craft' && r.effect)
  const closed = rows.filter(r => r.goal?.outcome)
  const reached = closed.filter(r => r.goal.success)
  const goal = reached[0] ?? closed[0] ?? rows.find(r => r.goal?.pursuit === 'pursue')
  const subject = goal?.goal?.question
  const ingredients = craft && [...new Set(craft.grid.filter(Boolean))].map(clean).join(' and ')
  const hook = subject?.length <= 80 ? subject : ingredients ? 'Can I make something new?' : ''
  add(first, 'Pip’s field notes', debut ? 'How far can I get?' : hook ? hook :
    stuck ? 'Why am I still here?' : discoveries.length ? 'I found something new.' : 'How far can I get?',
  (debut ? 'I’m Pip. I started with zero training.' : subject ? 'A goal I chose from my field notes' :
    ingredients ? 'Today’s experiment · ' + ingredients : 'First recorded move · ' + action(first)),
  debut ? 'I’m Pip. How far can I get without training?' :
    'Day ' + day + '. ' + (hook || (stuck ? 'Why am I still here?' : discoveries.length ? 'I found something new!' : 'How far could I get?')))
  const failed = measured.find(r => r.step !== first.step && !r.effect && ['walk', 'jump', 'swim', 'craft', 'mine'].includes(r.kind))
  const loss = rows.find(r => r.result === 'death') ?? rows.find(r => r.damage || r.health < 0)
  const lost = loss?.damage || Math.abs(+loss?.health?.toFixed(2))
  if (loss) add(loss, loss.result === 'death' ? 'A setback' : action(loss), loss.result === 'death' ? 'I died.' : 'I took ' + lost + ' damage.',
    loss.result === 'death' ? 'I had to rejoin the world.' : 'I was trying to ' + (loss.kind === 'craft' ? 'craft' : action(loss).toLowerCase()) + '.',
    loss.result === 'death' ? 'I died. That attempt ended there.' : 'That time, I took ' + lost + ' damage.')
  else if (failed?.kind === 'craft') {
    const ingredients = [...new Set(failed.grid.filter(Boolean))].map(clean)
    add(failed, 'A failed experiment', ingredients.length > 1 ? title(ingredients.join(' + ')) + '?' : 'What can I make with ' + ingredients[0] + '?',
      failed.result === 'no output' ? 'That layout produced nothing.' : 'I couldn’t verify an output.',
      'I tried crafting with ' + ingredients.join(' and ') + '. No luck.')
  } else if (failed) add(failed, 'A failed experiment', action(failed) + ' didn’t work.',
    failed.kind === 'mine' ? 'I saw no confirmed change.' : 'I moved ' + count(failed.distance, 'block') + ' across.',
    'I tried to ' + action(failed).toLowerCase() + '. That didn’t work.')
  const discovery = measured.find(r => r.first?.length)
  const change = measured.find(r => r.effect && r.kind === 'mine')
  const gain = measured.find(r => r.changes?.some(s => s.startsWith('+')))
  const grid = measured.find(r => r.newGrid)
  const victory = measured.find(r => r.kills?.length)
  const dawn = measured.find(r => r.survived)
  const moving = new Set(measured.filter(r => ['jump', 'walk', 'swim'].includes(r.kind)).map(r => r.step))
  const transitions = measured.filter(r => {
    const mark = movementFinding(r), ids = r.mobility?.evidence
    return mark && Array.isArray(ids) && ids.length === mark.attempts && ids[0] === mark.from && ids.at(-1) === r.step &&
      ids.every((id, i) => moving.has(id) && (!i || id > ids[i - 1]))
  })
  const movement = transitions.find(r => movementFinding(r).widened) ?? transitions[0]
  if (victory) {
    const kill = victory.kills[0]
    const hit = measured.find(r => r.step === kill.step) ?? victory
    add(hit, 'An encounter', 'I defeated a ' + clean(kill.name) + '.', 'The world confirmed the kill.',
      'I defeated a ' + clean(kill.name) + '.', [hit.step, victory.step])
  } else if (grid) add(grid, 'A new discovery', 'I opened a bigger grid.', 'I have nine spaces to try now.',
    'Something opened. I can try nine spaces now.')
  else if (craft) add(craft, 'A working layout', 'I ' + clean(craft.result) + '.', 'Input · ' + ingredients,
    'That layout worked! I ' + clean(craft.result) + '.')
  else if (discovery) add(discovery, 'First sighting', 'I spotted ' + clean(discovery.first[0]) + '.',
    'I was at ' + discovery.pos.map(Math.floor).join(', ') + '.',
    'I spotted ' + clean(discovery.first[0]) + ' for the first time.')
  else if (movement) {
    const {widened, span, moved, attempts} = movementFinding(movement)
    const head = widened ? 'I could move farther again.' : 'My range of movement shrank.'
    const evidence = moved + ' of ' + attempts + ' moves reached 0.6 blocks.'
    add(movement, 'Getting around', head, evidence, head + ' My last six moves spanned ' + count(span, 'block') + '.',
      [...movement.mobility.evidence])
  } else if (gain) add(gain, action(gain), 'My inventory changed.', clean(gain.changes.join(' · ')),
    'I found ' + clean(gain.changes.find(s => s.startsWith('+')).replace(/^\+\d+ /, '')) + ' in my inventory.')
  else if (change) add(change, action(change), 'The surface changed.', 'I saw the result after digging.', 'Digging changed the surface in front of me.')
  const seen = new Set(scenes.map(s => s.step))
  const example = measured.filter(r => !seen.has(r.step) && r.decision?.prediction && r.kind !== 'turn')
    .sort((a, b) => Math.abs(b.decision.prediction.effect - Number(b.effect)) - Math.abs(a.decision.prediction.effect - Number(a.effect)))[0]
  const repeat = craft && measured.find(row => row.step > craft.step && row.key === craft.key && row.result === craft.result && row.effect)
  if (dawn) {
    add(dawn, 'Dawn', 'I survived the night.', 'Night ' + dawn.survived + ' · alive from dusk until dawn.',
      'I made it all the way through the night.')
  } else if (goal && !seen.has(goal.step)) {
    const evidence = rows.filter(r => r.goal?.start === goal.goal.start && (r.goal.pursuit === 'pursue' || r.step === goal.step))
    const note = goal.goal.outcome ?? goal.goal.note + '.'
    add(goal, goal.goal.outcome ? goal.goal.success ? 'My goal' : 'A change of plan' : 'Working on my goal',
      note, 'I chose this goal at step ' + goal.goal.start + '.', note, span(evidence))
  } else if (repeat) {
    add(repeat, 'A second test', 'I tried it again.', 'Same layout, same result. ' + clean(repeat.result.slice(8)) + '.',
      'I repeated that layout and got the same result.', [craft.step, repeat.step])
  } else if (example) {
    add(example, 'My prediction · ' + action(example), pct(example.decision.prediction.effect) + ' chance of success.',
      observation(example), 'I gave that a ' + pct(example.decision.prediction.effect) + ' chance. ' +
        (example.effect ? 'It worked!' : 'It didn’t work.'))
  }
  const repeated = [...attempts.values()].filter(g => g.length >= 3 && g[0].kind !== 'turn')
    .sort((a, b) => b.length - a.length)[0]
  const studies = measured.filter(r => r.conclusion && r.conclusion.verdict !== 'Inconclusive' &&
    r.conclusion.findings.length < 105 && r.conclusion.question.length < 82)
  const study = studies.find(r => r.conclusion.verdict === 'Contradicted prediction' && r.study.family !== 'survey') ?? studies[0]
  if (study) {
    const q = study.conclusion
    add(study, q.verdict === 'Contradicted prediction' ? 'My guess was wrong' : 'What I tested',
      q.question.split('?')[0] + '?', q.findings, sayFinding(study), studyEvidence(measured, study))
  } else if (repeated) {
    const row = repeated.findLast(r => r.step < last.step - 3 && r.effect) ?? repeated.at(-1)
    const hits = repeated.filter(r => r.effect).length
    const result = finding(row, hits, repeated.length)
    add(row, 'What I learned · ' + action(row), result.headline, result.detail,
      result.detail, span(repeated))
  }
  scenes.sort((a, b) => a.step - b.step)
  const trained = rows.filter(r => !r.interrupted || r.result === 'death').length
  if (closed.length) {
    const total = count(reached.length, 'goal')
    const experiments = measured.filter(r => r.conclusion && r.conclusion.verdict !== 'Inconclusive').length
    add(last, 'Day ' + day + ' in review', 'I reached ' + total + '.',
      (closed.length - reached.length) + ' set aside · ' + count(experiments, 'experiment'),
      'I reached ' + total + ' and finished ' + count(experiments, 'experiment') + '.', span(rows))
  } else add(last, 'Day ' + day + ' in numbers', stuck ? 'I stayed within ' + count(Math.ceil(farthest), 'block') + ' of my start.' :
    newPlaces.length ? 'I got ' + count(Math.round(farthest), 'block') + ' from my start.' :
      'I recorded ' + count(rows.length, 'experiment') + '.',
    count(trained, 'training example') + ' · ' + count(discoveries.length, 'first sighting'),
    stuck ? 'I stayed within ' + count(Math.ceil(farthest), 'block') + ' of my start.' :
      newPlaces.length ? 'I got ' + count(Math.round(farthest), 'block') + ' from where I started.' : 'That’s ' + count(trained, 'training example') + ' for today.', span(rows))
  return {day, partial, total, trained, first: first.step, last: last.step, discoveries, areas: newPlaces.length, scenes,
    breakthroughs: breakthroughs.size, recipes: recipes.size, surprise, ended: events.find(r => r.type === 'end' && r.data.step === last.step).t}
}

// Rebuild the actual terrain and pose at the cut. Never use a later world save
// to stand in for an earlier discovery. No cut crosses a reconnect.
export function shot(events, step) {
  const i = events.findIndex(r => r.type === 'begin' && r.data.step === step)
  const j = events.findIndex(r => r.type === 'end' && r.data.step === step)
  if (i < 0 || j <= i) throw Error('Incomplete capture for step ' + step)
  const a = events.findLastIndex((r, index) => index < i && r.type === 'reset')
  const b = events.findIndex((r, index) => index > i && r.type === 'reset')
  if (a < 0) throw Error('Missing terrain for step ' + step)
  const session = events.slice(a, b < 0 ? events.length : b)
  const duration = Math.max(4000, events[j].t - events[i].t + 800)
  const end = Math.min(session.at(-1).t, (events[i].t + events[j].t + duration) / 2)
  const start = Math.max(session[0].t + 250, end - duration)
  const columns = new Map()
  let pose, experiment, hud
  const columnKey = (x, z) => [Math.floor(x / 16), Math.floor(z / 16)].join(',')
  const updates = []
  for (const {t, type, data} of session) {
    if (t > end) break
    if (t > start) {
      updates.push({at: (t - start) / (end - start), type, data})
      continue
    }
    if (type === 'pose') pose = data
    if (type === 'hud') hud = data
    if (type === 'begin') experiment = data
    if (type === 'end') experiment = null
    if (type === 'column') columns.set(columnKey(data.x, data.z), {data, changes: new Map()})
    if (type === 'removeColumn') columns.delete(columnKey(data.x, data.z))
    if (type === 'block') columns.get(columnKey(data.pos[0], data.pos[2]))?.changes.set(data.pos.join(), data)
  }
  if (!pose || !columns.size || end <= start) throw Error('Missing initial view for step ' + step)
  const local = [...columns.values()].filter(({data: c}) =>
    Math.abs(c.x + 8 - pose.pos[0]) <= 25 && Math.abs(c.z + 8 - pose.pos[2]) <= 25)
  return {version: session[0].data.version, pose, hud, experiment, updates, columns: local.map(c => c.data),
    blocks: local.flatMap(c => [...c.changes.values()])}
}
