// Public read model. Never copy an event, inventory, note, address, chat or
// model response wholesale. Only this projection can reach the website.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { objective } from './goals.mjs'
import { movementFinding } from './mobility.mjs'
import { gazeLabel } from '../watch/hud.js'
import { broadcastStatus } from './connection.mjs'
import { diary } from './reflections.mjs'

const item = s => typeof s === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(s)
const clean = s => s.replaceAll('_', ' ')
const title = s => s[0].toUpperCase() + clean(s.slice(1))
const integer = n => Number.isSafeInteger(n) && n >= 0
const safeQuestion = s => typeof s === 'string' && /^[a-zA-Z0-9 ’'()%,.-]{2,170}\?$/.test(s) &&
  !/(?:[a-z0-9]\.[a-z]|\d+\.\d+\.\d+|[a-z0-9-]{24}|\b(?:secret|token|password|key|credential|email|address)\b)/i.test(s)
const found = s => typeof s === 'string' && s.length <= 145 && (
  /^(?:The target changed on |I saw a placement on )?\d+ of \d+ (?:attempts|trials had a measurable effect|layouts produced an item|moves revealed a new region or label|replications matched the earlier observation)\.$/.test(s) ||
  /^I (?:collected the matching item|saw no matching pickup)\.$/.test(s) ||
  /^(?:walk|jump|swim) — [\d.]+ blocks on average over \d+ tries\. (?:walk|jump|swim) — [\d.]+ blocks on average over \d+ tries\.$/.test(s))
const activity = {walk: 'Walking', jump: 'Jumping', turn: 'Looking around', swim: 'Swimming',
  craft: 'Trying a layout', mine: 'Mining', place: 'Placing a block', pickup: 'Collecting an item',
  use: 'Interacting', attack: 'Facing a creature'}
const activityName = row => gazeLabel(row) ?? activity[row.kind]
const topics = {survey: 'Exploration', combine: 'Crafting test', surface: 'Surface test', attach: 'Placement test',
  compare: 'Movement test', repeat: 'Repeat test', collect: 'Pickup test', use: 'Interaction'}
const verdicts = new Set(['Consistent with prediction', 'Contradicted prediction', 'Measured', 'Inconclusive'])

export const videoId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null
export function videoFromLink(value) {
  if (videoId(value)) return value
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
    if (url.hostname === 'youtu.be') return videoId(url.pathname.slice(1))
    if (!['youtube.com', 'www.youtube.com', 'm.youtube.com'].includes(url.hostname)) return null
    if (url.pathname === '/watch') return videoId(url.searchParams.get('v'))
    return videoId(/^\/(?:live|embed)\/([a-zA-Z0-9_-]+)\/?$/.exec(url.pathname)?.[1])
  } catch { return null }
}

function question(study) {
  const value = study?.question
  if (typeof value !== 'string' || !Object.hasOwn(topics, study?.family ?? '')) return null
  if (safeQuestion(value)) return value
  // Early reports sometimes appended a second question. Only include the
  // first if both pass the same disclosure checks as a current study.
  const pair = value.split(/(?<=\?) /)
  return pair.length === 2 && pair.every(safeQuestion) ? pair[0] : null
}

function words(s) {
  return s.replace(/^(walk|jump|swim) — /, word => title(word))
    .replace(/\. (walk|jump|swim) — /, word => '. ' + title(word.slice(2)))
    .replaceAll(/\b1 tries/g, '1 try')
}

// Report what was available at the decision, never the spectator's full
// entity list. A sound has no identity and memory has no current position.
function observation(c) {
  if (!Number.isFinite(c?.offset) || Math.abs(c.offset) > 180) return
  const where = Math.abs(c.offset) <= 22 ? 'ahead' : Math.abs(c.offset) >= 135 ? 'behind' : c.offset > 0 ? 'on the left' : 'on the right'
  if (c.source === 'heard' && integer(c.age) && c.age < 2) {
    return {question: 'I heard movement ' + where + '.', topic: 'Listening', verdict: 'Measured',
      findings: 'The sound gave Pip a direction. Its source is unknown.'}
  }
  if (!item(c.name)) return
  const name = clean(c.name)
  if (c.source === 'memory' && integer(c.age) && c.age < 6) {
    return {question: 'Where did the ' + name + ' go?', topic: 'Last seen',
      findings: 'Pip lost sight of the ' + name + ' ' + (c.age ? c.age + (c.age === 1 ? ' second ago.' : ' seconds ago.') : 'just now.')}
  }
  if (c.source !== 'sight' || !(c.distance > 0 && c.distance <= 24) || !Number.isFinite(c.distance)) return
  const distance = Math.round(c.distance * 10) / 10
  return {question: 'Can I keep the ' + name + ' in sight?', topic: 'In sight',
    findings: 'Pip saw a ' + name + ' ' + where + ', ' + distance + (distance === 1 ? ' block away.' : ' blocks away.')}
}

function publicGoal(badge, step) {
  if (!integer(badge?.start) || !badge.start || badge.start > step || typeof badge.id !== 'string') return null
  const [type, label, other, more] = badge.id.split('/')
  if (more !== undefined || ['pair', 'transfer'].includes(type) !== !!other) return null
  const question = objective(type, label, other, badge.target)
  if (!safeQuestion(question)) return null
  const action = {use: 'Testing a response', craft: 'Repeating a layout', pickup: 'Collecting a material',
    mine: 'Looking for a material', place: 'Placing an item', search: 'Looking for an opportunity', mix: 'Trying new layouts',
    transfer: 'Testing a layout in a new space', paused: 'Goal on hold', endure: 'Learning from past injuries',
    exhausted: 'No new layouts available'}
  if (!Object.hasOwn(action, badge.stage)) return null
  const status = badge.pursuit === 'explore' ? 'Exploring freely' : badge.pursuit === 'study' ? 'Running an experiment' :
    action[badge.stage]
  const detail = type === 'endure' && integer(badge.progress) && badge.progress <= badge.target ?
    status + ' · ' + badge.progress + ' of ' + badge.target + ' steps' : status
  return {question, detail, start: badge.start}
}

const outcomes = {
  walk: ['I walked at least 0.6 blocks.', 'I walked less than 0.6 blocks.'],
  jump: ['I jumped at least 0.6 blocks across.', 'I jumped less than 0.6 blocks across.'],
  swim: ['I moved across or rose.', 'I saw little movement.'],
  turn: ['A different kind of surface came into view.', 'I saw no new kind of surface.'],
  mine: ['I saw the target change.', 'I saw no confirmed change to the target.'],
  use: ['I saw a response.', 'I saw no response.'],
  pickup: ['I collected the item.', 'I saw no matching pickup.'],
  place: ['I saw the item I placed.', 'I could not confirm a placement.'],
  craft: ['I made something.', 'That layout produced no item.']
}

// Free describes the absence of a directed task. Reconstruct the selection
// method from flags, never from journal prose or a supplied label.
function freeMethod(row) {
  const d = row.decision
  if (typeof d?.exploring !== 'boolean' || d.safety || d.encounter || d.testing || row.study ||
      row.interrupted || (row.goal && row.goal.pursuit !== 'explore') || !Object.hasOwn(outcomes, row.kind)) return
  return d.exploring ? d.uncertain === true ? 'weighted' : 'random' : 'model'
}

const validEdit = (prior, step) => integer(prior) && prior > 0 && prior < step && step - prior <= 64

function freeThought(row, method) {
  const {step, kind, decision: {priorEdit}} = row
  const {attempts, effects} = row.decision.observed ?? row.decision
  const topic = {model: 'Model pick', random: 'Random trial', weighted: 'Testing uncertainty'}[method]
  let question = ['mine', 'place'].includes(kind) && validEdit(priorEdit, step) ?
    'I tried to reverse my change from step ' + priorEdit.toLocaleString('en-US') + '.' :
    typeof row.effect === 'boolean' ? outcomes[kind][row.effect ? 0 : 1] : activityName(row)
  let evidence = integer(attempts) && integer(effects) && effects <= attempts && attempts < step ?
    attempts ? ' · Effect on ' + effects.toLocaleString('en-US') + ' of ' + attempts.toLocaleString('en-US') +
      ' earlier ' + (attempts === 1 ? 'try' : 'tries') :
      ' · No earlier trials on record' : ''
  if (['walk', 'jump', 'swim'].includes(kind) && Number.isFinite(row.distance) && row.distance >= 0 && row.distance < 32) {
    const d = +row.distance.toFixed(2)
    question = d ? 'I moved ' + d + (d === 1 ? ' block' : ' blocks') + ' horizontally.' : 'I made no horizontal progress.'
    const m = row.decision.mobility
    if (m?.attempts === 6 && integer(m.last) && m.last < step && step - m.last <= 48 &&
        Number.isFinite(m.span) && m.span >= 0 && m.span <= 100) {
      const span = +m.span.toFixed(2)
      evidence = ' · My previous six moves spanned ' + span + (span === 1 ? ' block.' : ' blocks.')
    }
  }
  return {topic, question, verdict: 'Measured', findings: activityName(row) + ' · Step ' + step.toLocaleString('en-US') + evidence}
}

function freeRecord() {
  return {choices: 0, model: 0, random: 0, weighted: 0, reversals: 0, latest: 0}
}

function freeTiming() {
  return {enabled: false, count: 0, allMs: 0, mineMs: 0}
}

function duration(ms) {
  const seconds = Math.round(ms / 1000)
  if (!seconds && ms) return 'under 1s'
  return seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's'
}

export function newTimeline(onDawn = undefined) {
  const days = new Map(), seen = new Map(), crafts = new Set(), collected = new Set()
  const sightings = new Map()
  let last = null, trials = 0, regions = 0, thought = null, lastResult = null, airAlarm = false, kills = 0, nights = 0
  let goal = null, free = freeRecord(), measured = false
  let timing = freeTiming()
  function append(t, row, elapsed = undefined) {
    if (!integer(row?.day) || !row.day || !integer(row.tick) || row.tick >= 24000 ||
        !integer(row.step) || !row.step || !integer(t) || row.step <= (last?.step ?? 0) ||
        row.day < (last?.day ?? 0) || typeof row.kind !== 'string' || !Object.hasOwn(activity, row.kind)) return
    const {step, tick, day} = row
    const fresh = !days.has(day)
    if (fresh && last && last.day < day) {
      const previous = days.get(last.day)
      const findings = previous.filter(r => r.type === 'study').length
      const discoveries = previous.filter(r => r.type === 'discovery').length
      const review = row.review
      const practice = review?.day === last.day && integer(review.practiced) && review.practiced > 0 && review.practiced <= 32 ?
        ' Pip rehearsed ' + review.practiced + ' saved ' + (review.practiced === 1 ? 'outcome.' : 'outcomes.') : ''
      const surprises = previous.filter(r => r.type === 'study' && r.verdict === 'Contradicted prediction').length
      // Only days with an observed weighted draw support the three-way
      // breakdown. Leave older published days and their evidence intact.
      const digs = free.model + free.random + free.weighted
      if (measured) {
        // Compare like intervals, from recorded choice through the result
        // including settling. Omit the whole ratio if any interval is missing.
        const timed = timing.enabled && timing.count === free.choices && timing.allMs > 0
        const share = timed ? ' · Mining took ' + duration(timing.mineMs) + ' of ' + duration(timing.allMs) +
          ' (' + Math.round(100 * timing.mineMs / timing.allMs) + '%) from choice to result.' : ''
        const detail = 'Pip chose to mine ' + digs + (digs === 1 ? ' time' : ' times') + ' in ' + free.choices +
          (free.choices === 1 ? ' free choice.' : ' free choices.') + (digs ?
            ' Model picks ' + free.model + ' · Random trials ' + free.random + ' · Trials weighted by earlier results ' +
            free.weighted + ' · Recent placements reversed ' + free.reversals : '') + share
        previous.push({day: last.day, step: last.step, tick: last.tick, type: 'explore',
          name: 'Mining during free exploration', detail, mining: free,
          ...(timed ? {timing: {allMs: timing.allMs, mineMs: timing.mineMs}} : {})})
      }
      previous.push({day: last.day, step: last.step, tick: last.tick, type: 'review', name: 'Day ' + last.day + ' in review',
        detail: findings + ' completed ' + (findings === 1 ? 'experiment' : 'experiments') + ' and ' +
          discoveries + ' first ' + (discoveries === 1 ? 'sighting.' : 'sightings.') +
          (surprises ? ' ' + surprises + (surprises === 1 ? ' result' : ' results') + ' went against Pip’s prediction.' : '') + practice})
      onDawn?.(previous, {at: t, gap: day !== last.day + 1, survived: row.survived === last.day ? last.day : null})
    }
    if (fresh) {
      days.set(day, [])
      collected.clear()
      sightings.clear()
      free = freeRecord()
      timing = freeTiming()
      measured = false
    }
    const list = days.get(day)
    const add = (type, name, detail, extra = {}) => list.push({day, tick, step, type, name, detail, ...extra})
    if (fresh) add('sunrise', 'Day ' + day + ' begins', tick > 400 ? 'The first recorded moment of this day.' : 'A new day of exploration begins.')
    last = {day, tick, step, at: t, action: activityName(row)}
    thought = null
    goal = publicGoal(row.goal, step)
    const contact = row.decision?.contact
    const notice = observation(contact)
    if (notice?.topic === 'In sight') {
      if (step - (sightings.get(contact.name) ?? -Infinity) > 12) {
        add('monster', 'Spotted ' + clean(contact.name), notice.findings, {topic: notice.topic})
      }
      sightings.set(contact.name, step)
    }
    if (goal?.start === step) add('goal', goal.question, 'Pip chose a goal based on earlier observations.', {topic: 'New goal'})
    if (goal && typeof row.goal.success === 'boolean') {
      const topic = row.goal.success ? 'Goal reached' : 'Goal set aside'
      const duration = step - goal.start + 1
      add('goal', goal.question, topic + ' after ' + duration + (duration === 1 ? ' recorded attempt.' : ' recorded attempts.'), {topic, duration})
      goal = null
    }
    if (row.interrupted) {
      sightings.clear()
      if (row.result === 'death') {
        add('health', 'Pip died', 'The attempt ended. Pip had to rejoin the world.')
        last.action = 'Rejoining'
        airAlarm = false
      }
      return
    }
    const method = freeMethod(row)
    if (method) {
      free.choices++
      if (method === 'weighted') measured = true
      if (row.kind === 'mine') free[method]++
      if (method === 'weighted' && row.decision.effort) timing.enabled = true
      if (integer(elapsed) && elapsed > 0 && elapsed <= 30000) {
        timing.count++
        timing.allMs += elapsed
        if (row.kind === 'mine') timing.mineMs += elapsed
      }
    }
    const undo = row.feedback?.returnOf
    if (row.effect === true && ['mine', 'place'].includes(row.kind) && validEdit(undo, step)) {
      if (method && row.kind === 'mine') {
        free.reversals++
        free.latest = step
      }
      add('explore', 'Reversed a recent change', 'Pip changed the same spot in the opposite way after step ' +
        undo.toLocaleString('en-US') + '. This counts as a familiar change.')
    }
    const loss = Number.isFinite(row.damage) ? row.damage : -row.health
    if (loss > 0 && loss <= 100) add('health', 'Took ' + +loss.toFixed(2) + ' damage', 'Pip was ' + activityName(row).toLowerCase() + ' at the time.')
    if (row.beforeDamage > 0 && row.beforeDamage <= 100 && Number.isFinite(row.beforeDamage)) {
      add('health', 'Took ' + row.beforeDamage + ' damage', 'Pip was between attempts.')
    }
    if (integer(row.air) && row.air <= 12 && !airAlarm) {
      airAlarm = true
      add('health', 'Air fell to ' + row.air + ' of 20', 'Pip paused its experiments to recover.')
    }
    if ([3, 6].includes(row.recovered)) {
      add('recover', 'Back to exploring', 'Pip completed ' + row.recovered + ' stable actions without another hit.')
      airAlarm = false
    }
    if (integer(row.survived) && row.survived > 0 && [day, day - 1].includes(row.survived)) {
      nights++
      add('night', 'Survived night ' + row.survived, 'Pip stayed alive from nightfall through dawn.')
    }
    for (const kill of Array.isArray(row.kills) ? row.kills : []) {
      if (!item(kill?.name) || !integer(kill.step) || kill.step > step) continue
      kills++
      add('monster', 'Defeated a ' + clean(kill.name), 'The server credited Pip for the encounter at step ' + kill.step + '.')
    }
    for (const change of Array.isArray(row.changes) ? row.changes : []) {
      const gain = typeof change === 'string' && /^\+([1-9]\d?) ([a-z][a-z0-9_]{0,63})$/.exec(change)
      if (!gain || row.kind === 'craft' || collected.has(gain[2])) continue
      collected.add(gain[2])
      add('pickup', 'Collected ' + clean(gain[2]), 'First recorded gain of ' + clean(gain[2]) + ' today.', {label: gain[2]})
    }
    if (row.newRegion && ++regions % 10 === 0) {
      add('explore', regions + ' new areas explored', 'Pip found another unfamiliar part of the world.')
    }
    const movement = movementFinding(row)
    if (movement) {
      const {widened, moved, attempts, span} = movement
      add('explore', widened ? 'Pip moved farther again' : 'Pip’s movement narrowed',
        'Pip moved at least 0.6 blocks on ' + moved + ' of ' + attempts + ' tries. The farthest two positions were ' +
        span + (span === 1 ? ' block apart.' : ' blocks apart.'))
    }
    if (row.kind === 'use' && row.newGrid) add('craft', 'Found a larger grid', 'Pip opened an interface with nine input cells for the first time.')
    for (const label of Array.isArray(row.first) ? row.first : []) {
      if (!item(label) || seen.has(label)) continue
      seen.set(label, {label, day, tick, step})
      add('discovery', 'Discovered ' + clean(label), 'The first time Pip observed ' + clean(label) + '.', {label})
    }
    if (row.kind === 'craft' && row.effect && Array.isArray(row.grid) && [4, 9].includes(row.grid.length) && row.grid.some(Boolean) &&
        row.grid.every(v => v === null || item(v))) {
      const match = /^crafted ([1-9]\d?) ([a-z][a-z0-9_]{0,63})$/.exec(row.result)
      if (match) {
        const [, count, label] = match
        const key = JSON.stringify(row.grid)
        if (!crafts.has(key)) {
          crafts.add(key)
          const inputs = [...new Set(row.grid.filter(Boolean))].map(clean).join(' and ')
          add('craft', 'Crafted ' + (count === '1' ? '' : count + ' ') + clean(label),
            'A layout using ' + inputs + ' worked for the first time on record.', {label, grid: [...row.grid]})
        }
      }
    }
    const q = row.study, sentence = question(q)
    if (notice && row.decision?.encounter && !(integer(row.air) && row.air <= 12)) {
      thought = notice
    } else if (row.decision?.safety && !row.recovered) {
      const message = integer(row.air) && row.air <= 12 ? 'How can I get my air back?' :
        row.decision.safety.inspect ? 'I felt a push. What’s behind me?' :
        row.decision.safety.cause === 'death' ? 'Can I find a safer way through?' : 'Can I move without getting hurt?'
      thought = {question: message, topic: 'Recovery', findings: 'Pip is testing movements while its other experiments are on hold.'}
    } else if (row.unmeasured) {
      thought = {question: 'I stopped before I could measure the result.', topic: 'Interrupted', verdict: 'Inconclusive',
        findings: activityName(row) + ' · Step ' + step.toLocaleString('en-US') + ' · No finding recorded'}
    } else if (sentence && integer(q.limit) && q.limit >= 1 && q.limit <= 12 && integer(q.count)) {
      thought = {question: sentence, topic: topics[q.family],
        count: Math.min(q.limit, q.count + Number(!!(row.decision?.matching ?? row.decision?.testing))), limit: q.limit}
    } else if (method) thought = freeThought(row, method)
    const end = row.conclusion
    if (!row.unmeasured && end && sentence && verdicts.has(end.verdict) && found(end.findings)) {
      thought = null
      if (end.verdict === 'Inconclusive') return
      trials++
      const findings = words(end.findings)
      const result = {question: sentence, topic: topics[q.family], findings, verdict: end.verdict}
      lastResult = result
      add('study', sentence, findings, {topic: result.topic, verdict: result.verdict})
    }
  }
  function summary(history = [], video = null) {
    const labels = new Map(seen)
    for (const {label, step} of history) {
      if (!labels.has(label) && item(label) && integer(step) && step <= (last?.step ?? 0)) labels.set(label, {label, step})
    }
    const discoveries = [...labels.values()].sort((a, b) => b.step - a.step)
    return {current: last, thought: thought ?? lastResult, goal, video: videoId(video), discoveries,
      counts: {discoveries: discoveries.length, experiments: trials, layouts: crafts.size, regions, nights, kills},
      days: [...days.keys()].sort((a, b) => b - a), latest: days.get(last?.day)?.length ?? 0}
  }
  return {append, summary, days}
}

// Read only identifiers and first-seen step numbers for sightings recorded
// before the spectator recorder existed. No journal prose goes into the site.
function earlyDiscoveries(root, firstRecorded) {
  try {
    const file = path.join(root, 'Minecraft Field Notes/First Contact/Memory.md')
    const note = fs.readFileSync(file, 'utf8')
    const state = JSON.parse(note.split('\n```json\n')[1].split('\n```')[0])
    return Object.entries(state.sightings).flatMap(([label, row]) =>
      item(label) && integer(row?.first) && row.first < firstRecorded ? [{label, step: row.first}] : [])
  } catch { return [] }
}

export function historyReader(root) {
  const source = path.join(root, 'runs/explorer/recordings')
  const journal = diary(root)
  const timeline = newTimeline(journal.closeDay)
  const sender = broadcastStatus(root)
  let current, offset = 0, earliest, history, started
  function readDay(day) {
    const file = path.join(source, 'Day ' + String(day).padStart(5, '0'), 'events.jsonl')
    if (!fs.existsSync(file)) return
    if (day !== current) { current = day; offset = 0; started = undefined }
    const size = fs.statSync(file).size
    if (size <= offset) return
    const descriptor = fs.openSync(file, 'r')
    try {
      // Consume complete rows only, even when Pip is appending to the file.
      while (offset < size) {
        const bytes = Buffer.alloc(Math.min(size - offset, 1024 * 1024))
        fs.readSync(descriptor, bytes, 0, bytes.length, offset)
        const end = bytes.lastIndexOf(10)
        if (end === -1) break
        offset += end + 1
        for (const line of bytes.toString('utf8', 0, end).split('\n')) {
          if (!line.includes('"type":"end"') && !line.includes('"type":"begin"')) continue
          try {
            const {t, type, data} = JSON.parse(line)
            if (type === 'begin') {
              started = data?.day === day && integer(t) ? {step: data.step, kind: data.kind, t} : undefined
              continue
            }
            if (type !== 'end' || data?.day !== day) continue
            const elapsed = started && started.step === data.step && started.kind === data.kind ? t - started.t : undefined
            started = undefined
            timeline.append(t, data, elapsed)
            if (!earliest && integer(data.step)) earliest = data.step
          } catch { /* A power loss can leave a torn final row. */ }
        }
      }
    } finally { fs.closeSync(descriptor) }
  }
  function update() {
    if (fs.existsSync(source)) {
      for (const day of fs.readdirSync(source).map(n => Number(/^Day (\d+)$/.exec(n)?.[1]))
        .filter(d => d && (!current || d >= current)).sort((a, b) => a - b)) readDay(day)
    }
    if (earliest && !history) history = earlyDiscoveries(root, earliest)
    return {...timeline.summary(history, sender.video()), diary: journal.index()}
  }
  const reader = {update, days: timeline.days, dirty: new Set(), async reflect(signal, advisor = undefined) {
    update()
    for (const day of await journal.prepare(signal, advisor)) reader.dirty.add(day)
    return journal.ready()
  }}
  return reader
}

// Only inert JSON. The game, raw recording files and vault stay on the Mac.
export function exportFeed(reader, dir) {
  const now = reader.update()
  if (!now.current) throw Error('Waiting for a completed recorded attempt')
  fs.mkdirSync(dir, {recursive: true})
  const changed = []
  function write(name, data) {
    const file = path.join(dir, name)
    const body = JSON.stringify(data) + '\n'
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === body) return
    const tmp = file + '.' + process.pid + '.tmp'
    fs.writeFileSync(tmp, body)
    fs.renameSync(tmp, file)
    changed.push(name)
  }
  for (const day of now.days) {
    const name = 'day-' + day + '.json'
    if (day !== now.current.day && !reader.dirty?.has(day) && reader.ready && fs.existsSync(path.join(dir, name))) continue
    write(name, [...reader.days.get(day)].reverse())
  }
  reader.ready = true
  reader.dirty = new Set([now.current.day])
  const version = createHash('sha256').update(JSON.stringify(now.discoveries)).digest('hex').slice(0, 12)
  write('discoveries.json', now.discoveries)
  const {current, thought, goal, video, counts, days, latest, diary} = now
  write('now.json', {current, thought, goal, video, counts, days, latest, diary, version})
  return changed
}
