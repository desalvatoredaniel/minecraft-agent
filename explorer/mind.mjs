import { breakSequence, curiosity, encode, freshModel, predict, random, train, unpack } from './brain.mjs'
import { matches, recordStudy, studyBadge } from './science.mjs'
import { assess, noteSafety, warning, recoveryOptions, safetyQuestion } from './survival.mjs'
import { awardSurvival } from './adventure.mjs'
import { attention } from './perception.mjs'
import { familiar } from './hearing.mjs'
import { previousChange, placementLabel, feedback, effectRate, recentEffort, sampleUncertain } from './experience.mjs'
import { layouts, largeLayouts, layoutKey, tried } from './layouts.mjs'
import { context, motionOpen, observeRun, observeMotion, openQuestion, unfinished, priorTrial, logTrial, keepEvidence } from './inquiry.mjs'
import { purpose, goalBadge, onCourse, hazard, advanceGoal } from './goals.mjs'
import { spatialInputs, relativeTarget, noteMobility, breakMobility } from './mobility.mjs'
import { basicKey, bearings, movements, motions, motionKey, movementKey, timingGroups, variants } from './controls.mjs'
import { forecast, observeWorld } from './foresight.mjs'
import { rangeOptions } from './reach.mjs'
import { routeForecast } from './route-memory.mjs'
import { ambition, forecastValue, intentionInputs, recordPurpose, relevance } from './purpose.mjs'
import { matchesLink, projectGoal, recordProject } from './projects.mjs'

export { layouts, largeLayouts }

export const newMemory = (seed = undefined) => ({
  version: 2, steps: 0, trials: {}, places: {}, sightings: {}, recent: [], model: freshModel(1, seed)
})

const travel = kind => ['walk', 'jump', 'swim'].includes(kind)
const region = pos => pos.map(n => Math.floor(n / 4)).join(',')
const heading = yaw => (Math.round(yaw / 45) % 8 + 8) % 8
const changed = (a, b) => Math.hypot(b[0] - a[0], b[2] - a[2])
const count = (object, key) => Object.hasOwn(object, key) ? object[key] : 0

function fitsStudy(memory, study, action, key, view) {
  if (!matches(study, action, key, view)) return false
  if (study.family === 'combine') return !tried(memory, key)
  return !!study.trials?.length || ['survey', 'compare'].includes(study.family) || openQuestion(memory ?? {}, key)
}

function *options(view, memory, study = undefined, plan = undefined) {
  const scene = context(view)
  if (view.wet) yield {action: {kind: 'swim'}, key: 'swim · ' + scene}
  for (const move of movements) {
    const action = move.direction === 'forward' ? {kind: move.kind} : {...move}
    yield {action, key: movementKey(move, scene)}
  }
  // A recorded combination can be repeated exactly, independent of the
  // fresh target samples used during ordinary exploration.
  function *click(action, key) {
    yield {action, key}
    if (study?.family !== 'repeat' || !study.key?.startsWith(key + ' · ')) return
    const motion = motions.find(m => motionKey(key, m) === study.key)
    if (motion) yield {action: {...action, motion: {...motion}}, key: study.key}
  }
  const turns = [90, -90, 45, -45, 180]
  if (view.contact && view.contact.source !== 'sight') turns.push(135, -135)
  for (const degrees of turns) yield {action: {kind: 'turn', degrees}, key: 'turn ' + degrees + '°'}
  // Share the turn pool. Each vertical stop has its own evidence, with
  // no extra exploration draw or bonus just for changing the gaze.
  for (const pitch of [90, -90, 0]) {
    if ((view.pitch ?? 0) === pitch) continue
    yield {action: {kind: 'turn', pitch}, key: pitch > 0 ? 'turn up' : pitch < 0 ? 'turn down' : 'turn level'}
  }
  for (const target of view.creatures ?? []) {
    if (target.distance <= 3) yield {action: {kind: 'attack', target}, key: 'attack ' + target.name}
  }
  let larger
  for (const target of view.blocks) {
    if (target.distance > 4) continue
    yield {action: {kind: 'mine', target}, key: 'mine ' + target.name}
    yield* click({kind: 'use', target}, 'use ' + target.name)
    if ((!larger || (target.name === plan?.station && larger.name !== plan.station)) && memory?.grids?.[target.name]?.side === 3) larger = target
    for (const item of Object.keys(view.inventory)) {
      yield* click({kind: 'place', item, target}, 'place ' + item + ' against ' + target.name)
    }
  }
  for (const target of view.drops) {
    yield {action: {kind: 'pickup', target}, key: 'pickup ' + target.name}
  }
  for (const grid of layouts(view.inventory)) {
    yield {action: {kind: 'craft', grid}, key: layoutKey(grid)}
  }
  if (larger) {
    // A sampled nine-cell layout may never be drawn again. Allow replay of
    // the exact recorded pattern if the same stock and a grid are in reach.
    const remembered = [study?.family === 'repeat' && study.grid, plan?.grid].filter(grid =>
      grid?.length === 9 && grid.every(s => s === null || (typeof s === 'string' &&
        count(view.inventory, s) >= grid.filter(v => v === s).length)))
    const offered = new Set()
    for (const grid of [...remembered, ...largeLayouts(view.inventory, memory.steps)]) {
      if (offered.has(grid.join('/'))) continue
      offered.add(grid.join('/'))
      yield {action: {kind: 'craft', target: larger, grid}, key: layoutKey(grid)}
    }
  }
}

// A question prepared asynchronously may refer to an item Pip has already
// consumed, a surface no longer in reach or a different environment.
export function canTest(study, view, memory = undefined) {
  if (study.scene && (study.scene !== context(view) || !motionOpen(memory ?? {}, study.family, study.scene))) return false
  for (const candidate of options(view, memory, study)) {
    if (fitsStudy(memory, study, candidate.action, candidate.key, view)) return true
  }
  return false
}

// Resolve a remembered action against today's visible targets and stock.
// No random samples, changed inventory or previously saved click positions.
function *projectOptions(memory, view, plan) {
  if (!plan?.link) return
  const key = plan.link.control.split('|')[0]
  const prior = memory.recent.at(-1)
  if (prior?.interrupted && prior.key === key) return
  for (const option of options(view, memory, {family: 'repeat', key})) {
    if (option.key === key && matchesLink(plan, view, option)) yield option
  }
}

const suitable = (risk, outlook) => risk < .5 && !(outlook?.harm > .5)

export function canTestProject(memory, view, plan) {
  if (warning(memory, view) || attention(view.contact) || view.creatures?.some(c => c.distance <= 10)) return false
  for (const o of projectOptions(memory, view, plan)) {
    if (suitable(assess(memory, view, o.action, false).risk, forecast(memory, view, o))) return true
  }
  return false
}

const group = kind => travel(kind) || kind === 'turn' ? 'travel' : kind === 'craft' ? 'craft' : 'interact'
const displacement = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]))
const pick = (model, all) => all[Math.floor(random(model) * all.length)]
function observeLabels(model, view) {
  const labels = new Set([...view.blocks, ...view.drops, ...(view.creatures ?? [])].map(x => x.name))
  for (const key of Object.keys(view.inventory)) labels.add(key)
  const first = [...labels].filter(s => !model.seen.includes(s))
  model.seen.push(...first)
  return first
}

// Reservoir sampling limits the cost of large inventories without permanently
// hiding a valid combination. Each motor verb has its own reservoir.
function candidates(view, memory, last, study, plan, responding) {
  const {model} = memory
  const groups = new Map()
  const experiments = new Map()
  const goals = new Map()
  for (const option of options(view, memory, study, plan)) {
    // Preserve the existing emergency choices and bearing checks.
    if (responding && (option.action.pitch !== undefined || option.action.direction)) continue
    if (last?.interrupted && option.key === last.key) continue
    if (!option.action.motion) sample(groups, option)
    if (fitsStudy(memory, study, option.action, option.key, view)) sample(experiments, option)
    if (!option.action.motion && onCourse(plan, option.action, option.key, memory)) sample(goals, option)
  }
  // One sampled visible target/item per movement, with all timings
  // competing on that same input. Never displace a plain hand action.
  if (!responding) for (const kind of ['use', 'place']) {
    const pool = groups.get(kind)
    if (!pool) continue
    const plain = [...pool.items]
    for (const timings of timingGroups) {
      const base = pick(model, plain)
      for (const m of timings) {
        const key = motionKey(base.key, m)
        if (last?.interrupted && last.key === key) continue
        pool.items.push({action: {...base.action, motion: {...m}}, key})
      }
    }
  }
  function sample(groups, option) {
    const {kind} = option.action
    if (!groups.has(kind)) groups.set(kind, {total: 0, items: []})
    const pool = groups.get(kind)
    pool.total++
    const index = pool.total <= 32 ? pool.total - 1 : Math.floor(random(model) * pool.total)
    if (index < 32) pool.items[index] = option
  }
  const pools = samples => [...samples.values()].map(pool => pool.items)
  return {all: pools(groups), tests: pools(experiments), aimed: pools(goals)}
}

function features(model, view, recent, near, visited, space, {action, key, priorEdit, rate, recentlyStopped, outlook, fit}, intent) {
  const {kind, target, grid, item, degrees} = action
  const last = recent.at(-1)
  const symbol = name => model.seen.indexOf(name)
  const preceding = last ? last.kind + '/' + Number(!!last.effect) : 'start'
  const repeats = recent.filter(r => r.key === key).length
  const common = [context(view), 'near=' + near, 'after=' + preceding, 'repeats=' + Math.min(repeats, 2),
    'visible=' + symbol(view.blocks[0]?.name), 'drops=' + !!view.drops.length, ...space.inputs]
  if (view.health < 20) common.push('health=' + Math.floor(view.health / 4))
  if (view.tick >= 13000) common.push('night')
  if (view.creatures?.length) common.push('nearby=' + symbol(view.creatures[0].name), 'proximity=' + Math.floor(view.creatures[0].distance))
  const contact = view.contact
  if (contact) {
    common.push('sense=' + contact.source, 'bearing=' + Math.round(contact.offset / 45))
    if (familiar(contact)) common.push('repeatedSound')
    if (contact.source === 'sight') common.push('motion=' + contact.movement, 'number=' + Math.min(3, contact.count))
    if (contact.source === 'memory') common.push('last=' + symbol(contact.name), 'ago=' + contact.age)
    if (degrees !== undefined) common.push('afterTurn=' + Math.round(Math.abs(((contact.offset - degrees + 540) % 360) - 180) / 45))
  }
  if (Number.isFinite(view.air) && view.air < 20) common.push('air=' + Math.floor(view.air / 4))
  if (last?.damage || view.damage) common.push('hurt')
  if (last?.result === 'death') common.push('respawn')
  const labels = [kind + '/scene=' + context(view) + '/' + near]
  common.push(...intent)
  if (fit) labels.push('evidence=' + fit)
  if (outlook) {
    labels.push('support=' + Math.min(3, Math.floor(outlook.n / 3)))
    for (const k of ['effect', 'movement', 'discovery', 'harm', 'gain']) {
      if (outlook[k] !== .5) labels.push('estimate/' + k + '=' + Math.round(outlook[k] * 4))
    }
    if (outlook.skill) labels.push('sequence=' + outlook.skill.outcome + '/' + outlook.skill.phase)
  }
  // The empirical effect rate is an input, never a forced value or veto.
  if (rate !== .5) labels.push('pastEffects=' + Math.round(rate * 4))
  if (recentlyStopped) labels.push('recentlyStopped')
  if (priorEdit) labels.push('revisit')
  if ((travel(kind) && action.direction !== 'still') || degrees !== undefined) {
    labels.push('visited=' + visited(degrees ?? bearings[action.direction ?? 'forward']))
  }
  if (action.direction) labels.push('direction=' + action.direction)
  if (action.motion) {
    const {direction, jump, ticks} = action.motion
    labels.push('direction=' + direction, 'jump=' + jump, 'ticks=' + ticks, 'timing=' + [direction, jump, ticks])
  }
  if (Number.isFinite(last?.peak)) common.push('peak=' + Math.min(4, Math.floor(last.peak * 2)))
  if (degrees) labels.push('rotation=' + degrees)
  if (action.pitch !== undefined) labels.push('look=' + action.pitch)
  if (target) {
    const [x, y, z] = target.pos
    const a = view.yaw * Math.PI / 180
    const side = (x + .5 - view.pos[0]) * Math.cos(a) - (z + .5 - view.pos[2]) * Math.sin(a)
    labels.push('target=' + symbol(target.name), 'height=' + (y - Math.floor(view.pos[1])), 'relative=' + relativeTarget(view, target),
      'side=' + Math.sign(Math.round(side)), 'range=' + Math.floor(target.distance))
  }
  if (item) labels.push('item=' + symbol(item), 'pair=' + [symbol(item), symbol(target.name)])
  if (grid) {
    labels.push('grid=' + grid.map(symbol), 'layout=' + grid.map(x => Number(!!x)))
    for (const name of new Set(grid.filter(Boolean))) labels.push('material=' + symbol(name))
  }
  return encode(kind, [...common, ...common.map(v => kind + '/' + v), ...labels.map(v => kind + '/' + v)])
}

function contactQuestion(contact, kind) {
  if (contact.source === 'heard') {
    const degrees = Math.round(Math.abs(contact.offset) / 45) * 45
    const where = degrees >= 180 ? 'behind me' : !degrees ? 'ahead' :
      'about ' + degrees + '° to my ' + (contact.offset > 0 ? 'left' : 'right')
    return 'I heard a sound ' + where + '.'
  }
  const name = contact.name.replaceAll('_', ' ')
  if (contact.source === 'memory') return 'Where did the ' + name + ' go?'
  if (kind === 'attack') return 'What happens if I strike this ' + name + '?'
  if (kind === 'turn') return 'Can I keep the ' + name + ' in view?'
  return 'Can I move near the ' + name + ' without getting hurt?'
}

function explain(action, decision) {
  const {kind, target} = action
  if (decision.safety) {
    const {question, tries, relief} = decision.safety
    const detail = tries ? ' Air or health rose without a hit on ' + relief + ' of ' + tries + ' similar attempts.' :
      ' I have no recovery results for this move here yet.'
    return question + (decision.exploring ? ' I’m testing a response.' : ' I’m using my recovery scores.') + detail
  }
  const object = target?.name?.replaceAll('_', ' ') ?? 'the target'
  const effect = {
    walk: 'I walked at least 0.6 blocks', jump: 'I jumped at least 0.6 blocks horizontally',
    swim: 'I moved or rose', turn: 'I saw a different kind of surface after ' +
      (action.pitch === undefined ? 'this turn' : action.pitch > 0 ? 'looking up' : action.pitch < 0 ? 'looking down' : 'looking level'),
    pickup: 'I collected ' + object, mine: 'I saw ' + object + ' change',
    place: 'I saw a response at ' + object, craft: 'I made something with this layout',
    use: 'I saw a response from ' + object, attack: 'I observed a hit'
  }[kind]
  const {trained, exploring, near, example} = decision
  const {attempts, effects} = decision.observed ?? decision
  const timing = decision.effort
  const why = decision.testing && decision.choices === 1 ? 'This is the available test for my question.' : !trained ? 'First try with a blank model.' : exploring
    ? decision.uncertain ? 'I’m sampling unfamiliar tests and mixed results, giving less weight to slow or repeated trials.' +
      (timing?.timed ? ' This averaged ' + (timing.meanMs / 1000).toFixed(1) + ' seconds over ' + timing.timed +
        (timing.timed === 1 ? ' recent try.' : ' recent tries.') : '') :
      near ? 'I’ve stayed close to one spot. I’m sampling an action.' : 'I’m sampling an action to learn from it.'
    : decision.adjusted ? 'I chose the best score after accounting for previous injuries.' : 'My model predicted the most progress for this choice.'
  const evidence = attempts ? effect + ' on ' + effects + ' of ' + attempts +
    (attempts === 1 ? ' earlier try.' : ' earlier tries.') : 'I have no previous results for this action here.'
  const recall = example ? ' At step ' + example.step + ' my inventory changed by ' + example.changes.join(', ') + '.' : ''
  const response = decision.response
  const observed = response ? ' At step ' + response.step + ' I saw ' + response.name.replaceAll('_', ' ') +
    ' at the spot I touched.' : ''
  const cue = decision.encounter ? contactQuestion(decision.contact, kind) :
    decision.priorEdit ? 'I might reverse my change from step ' + decision.priorEdit + '.' : ''
  const hearing = familiar(decision.contact) ? ' I heard movement there again. In my last ' +
    decision.contact.checks + ' checks here I saw no creature and took no hit in the next ten seconds.' : ''
  return (cue || evidence) + ' ' + (decision.inspect ? 'I’m turning toward the last direction I noticed.' : why) +
    (cue ? ' ' + evidence : '') + recall + observed + hearing
}

export function choose(memory, view, focus = 'balanced') {
  // v1 notebooks keep their history. No pre-switch statistics enter the model.
  if (memory.version === 1) {
    memory.model = freshModel(memory.steps + 1)
    memory.version = 2
  }
  const model = memory.model
  curiosity(model, memory.steps + 1)
  const weights = unpack(model)
  observeLabels(model, view)
  const recent = memory.recent.filter(r => r.step >= model.start)
  const space = spatialInputs(memory, view)
  const near = recent.length >= 6 && recent.slice(-6).every(r => !r.interrupted && displacement(r.pos, view.pos) < 1.6)
  function visited(degrees) {
    const [x, y, z] = view.pos
    const radians = (view.yaw + degrees) * Math.PI / 180
    return memory.places[region([x - 4 * Math.sin(radians), y, z - 4 * Math.cos(radians)])]?.last >= model.start
  }
  const alert = warning(memory, view)
  const creature = view.creatures?.[0]
  if (!view.contact && creature) view = {...view, contact: {source: 'sight', name: creature.name, age: 0,
    offset: creature.offset ?? 0, movement: 'steady', count: view.creatures.length, distance: creature.distance}}
  const encounter = attention(view.contact, !!alert)
  let study = !alert && !encounter && focus === 'balanced' ? memory.lab?.active : undefined
  // A continuing project owns its next decision even after a restart.
  // A search can begin with a gap in observations and no known route.
  const spatial = projectGoal(memory, view, focus, alert || encounter)
  const legacy = spatial || memory.purpose?.active ? undefined : purpose(memory, view, focus, alert, encounter)
  const project = spatial ?? ambition(memory, view, focus, alert || encounter, legacy)
  const plan = legacy ?? project
  const {all, tests, aimed} = candidates(view, memory, recent.at(-1), study, plan, alert || encounter)
  const focused = all.filter(pool => group(pool[0].action.kind) === focus)
  let pools = focused.length && random(model) < .8 ? focused : all
  if (alert) pools = recoveryOptions(all, recent.at(-1), view)
  else if (encounter) pools = all.filter(([{action}]) => action.kind === 'attack' || travel(action.kind) ||
    (action.kind === 'turn' && recent.at(-1)?.kind !== 'turn'))
  let testing = false
  // Reserve an unrestricted exploration draw on every step. Questions direct
  // a short experiment, never an entire route or a fixed progression.
  const eligible = focus === 'balanced' && !alert && !encounter && memory.purpose?.evidence.length >= 12
  const draw = (plan || eligible) && !alert && !encounter ? random(model) : undefined
  const free = draw >= .75 || (eligible && memory.purpose.sinceFree >= 3)
  if (eligible && free) study = undefined
  const reviewing = study?.source?.startsWith('Day ') && tests.length
  const follow = plan && !free && !reviewing && (plan.kind === 'endure' ||
    aimed.length && (draw < .55 || !tests.length))
  if (follow && aimed.length) pools = aimed
  if ((free || follow) && !reviewing) study = undefined
  if (study && !free && tests.length && (plan || random(model) < .7)) {
    pools = tests
    testing = true
    if (study.family === 'compare') {
      const counts = tests.map(([option]) => study.trials.filter(row => row.kind === option.action.kind).length)
      pools = tests.filter((_, i) => counts[i] === Math.min(...counts))
    } else if (study.family === 'combine') {
      const unseen = tests.flat()
      const size = Math.min(...unseen.map(o => o.action.grid.filter(Boolean).length))
      pools = [unseen.filter(o => o.action.grid.filter(Boolean).length === size)]
    }
  }
  const directed = (project || follow) && !alert && !encounter && !free && !testing
  const roaming = directed && memory.reach?.summary?.plateau &&
    (project?.goal.range || project?.goal.drive === 'curiosity')
  const rangeTest = roaming && project?.goal.range && !memory.reach.pending
  if (rangeTest) pools = rangeOptions(memory, view, pools)
  const intent = directed ? intentionInputs(plan) : []
  if (directed && spatial) {
    intent.push('destination=' + spatial.goal.id)
    if (spatial.link) intent.push('next=' + spatial.link.to)
    // A sampled set of choices can omit an earlier timing or target.
    if (spatial.link && !pools.flat().some(o => matchesLink(spatial, view, o))) {
      const [option] = projectOptions(memory, view, spatial)
      if (option) pools.find(pool => pool[0].action.kind === option.action.kind)?.push(option)
    }
  }
  // A live comparison can steer sampling among available options, never
  // manufacture a target, replay a stale click, or override a safety cue.
  for (const option of pools.flat()) {
    option.priorEdit = previousChange(memory, option.action)
    const row = priorTrial(memory, option.key)
    option.recentlyStopped = memory.steps - row?.stoppedAt < 64
    option.rate = effectRate(row?.observed ?? row?.since)
    if (directed) option.outlook = forecast(memory, view, option)
    option.evidence = assess(memory, view, option.action, alert)
    const {risk, help} = option.evidence
    if (directed && spatial) {
      if (matchesLink(spatial, view, option) && suitable(risk, option.outlook)) option.fit = 'project'
    } else if (directed && project) option.fit = relevance(memory, view, project.goal, option)
    if (roaming) option.route = routeForecast(memory, view, option)
    option.inputs = features(model, view, recent, near, visited, space, option, intent)
    option.prediction = predict(weights, option.inputs)
    const investigate = option.evidence.inspect ? 1.15 : 0
    const protection = follow ? hazard(memory, view, option.action.kind, plan) : 0
    option.adjustment = directed ? forecastValue(plan.goal, option.outlook) : 0
    if (option.route) {
      const score = option.route.score
      option.adjustment += .65 * (suitable(risk, option.outlook) ? score : Math.min(score, 0))
    }
    const interest = option.fit && !risk && !(option.outlook?.harm > .5) ?
      (option.fit === 'project' ? .3 * (spatial.link.successes + 1) / (spatial.link.attempts + 2) :
        project.goal.drive === 'understanding' || option.fit === 'practice' ? .16 : .06) : 0
    option.score = (alert ? .35 : 1) * option.prediction.value + help - risk + investigate - protection + option.adjustment + interest
  }
  // A goal is a testable question. On a subset of directed draws, sample
  // a real test of its next link, just as for other experiments. Rebuild
  // the pool each step. Free draws, other studies and alarms never enter.
  const available = directed && spatial ? pools.flat().filter(o => o.fit === 'project') : []
  if (available.length && draw < .5) pools = [available]
  // Keep the baseline uniform draw. Only repurpose the extra draws when
  // stationary and exploring freely. Never redirect a study or an alarm.
  const baseline = .16 + .55 / Math.sqrt(1 + model.trained / 8)
  const epsilon = alert ? .12 : encounter ? .2 : near ? .65 : baseline
  const roll = model.trained ? random(model) : 0
  const exploring = roll < epsilon
  const uncertain = exploring && near && roll >= baseline && !alert && !encounter && !testing &&
    !study && !follow && focus === 'balanced' && pools === all
  const ranked = pools.flat().sort((a, b) => b.score - a.score)
  // During exploration adding timing choices must not crowd out the
  // original unmodified click, even with just one visible target.
  const draws = exploring ? pools.map(pool => {
    if (!pool.some(o => o.action.motion) || !pool.some(o => !o.action.motion)) return pool
    const moving = random(model) < .5
    return pool.filter(o => !!o.action.motion === moving)
  }) : pools
  const best = uncertain ? sampleUncertain(draws, random(model), memory) : exploring ? pick(model, pick(model, draws)) : ranked[0]
  const trial = priorTrial(memory, best.key)
  const example = trial?.example
  const alternatives = []
  for (const other of ranked) {
    if (other.key === best.key || alternatives.some(x => x.kind === other.action.kind)) continue
    alternatives.push({kind: other.action.kind, key: other.key, value: other.score,
      ...(other.outlook ? {forecast: other.outlook} : {})})
    if (alternatives.length === 2) break
  }
  const decision = {
    matching: fitsStudy(memory, study, best.action, best.key, view),
    trained: model.trained, exploring, near, testing, choices: ranked.length, focus: alert ? 'recovery' : pools === all ? 'balanced' : focus,
    score: best.score, adjusted: !!alert || ranked.some(o => o.evidence.risk),
    attempts: trial?.since?.attempts ?? 0, effects: trial?.since?.effects ?? 0,
    example: example?.step >= model.start && example.changes.length ? {step: example.step, changes: example.changes} : null,
    prediction: model.trained ? best.prediction : null, alternatives: model.trained ? alternatives : []
  }
  if (best.priorEdit) decision.priorEdit = best.priorEdit
  if (directed && spatial) decision.projectAvailable = available.length > 0
  if (best.route) decision.route = best.route
  if (rangeTest) decision.rangeTest = true
  if (eligible && free) decision.reserved = true
  if (best.outlook) {
    decision.forecast = best.outlook
    decision.forecastAdjustment = best.adjustment
  }
  if (best.fit) decision.investigation = best.fit
  if (space.recent) decision.mobility = space.recent
  if (trial?.observed && trial.observed.attempts !== decision.attempts) decision.observed = {...trial.observed}
  if (trial?.response?.step >= model.start && trial.response.step <= memory.steps) decision.response = trial.response
  if (uncertain) {
    decision.uncertain = true
    decision.effort = recentEffort(memory, best)
  }
  if (view.contact) {
    decision.contact = view.contact
    decision.encounter = encounter
    decision.inspect = best.evidence.inspect
  }
  if (alert) decision.safety = {cause: alert, question: encounter && alert !== 'air' && alert !== 'death' ?
    contactQuestion(view.contact, best.action.kind) : best.evidence.inspect ?
      'I felt a push. What’s behind me?' : safetyQuestion(alert, view), ...best.evidence}
  const pursuit = plan?.kind === 'paused' ? 'paused' : directed ? 'pursue' : testing ? 'study' : 'explore'
  const goal = goalBadge(plan, pursuit)
  if (spatial && directed && best.fit !== 'project') {
    goal.note = !spatial.link ? spatial.note : available.length ?
      'I tried a different action this time' : 'I cannot test this step from my current view'
  }
  if (project && directed && best.fit === 'comparison') {
    goal.note = memory.purpose.hypothesis.question
    decision.comparison = memory.purpose.hypothesis.start
  }
  const reason = project && directed ? goal.question + ' ' + goal.note + (goal.note.endsWith('?') ? '' : '.') :
    follow && aimed.length ? plan.goal.question + ' ' + plan.note +
    (plan.step ? ' from step ' + plan.step : '') + '.' +
    (plan.hits ? ' I observed it on ' + plan.hits + ' of ' + plan.attempts + ' changes here.' : '') :
    explain(best.action, decision)
  return {action: best.action, key: best.key, inputs: best.inputs, decision, goal,
    study: studyBadge(study), reason}
}

function trim(entries, limit, preserve = undefined) {
  const keys = Object.keys(entries)
  if (keys.length > limit) {
    const priority = row => Number(Boolean(row.yields || row.harm))
    keys.sort((a, b) => priority(entries[a]) - priority(entries[b]) || entries[a].last - entries[b].last)
    for (const key of keys.slice(0, keys.length - limit)) {
      preserve?.(key, entries[key])
      delete entries[key]
    }
  }
}

export function learn(memory, before, choice, result, after, fatal = null) {
  const step = ++memory.steps
  const {action: {kind}, key} = choice
  const {model} = memory
  const pending = {step, kind, key, reason: choice.reason, grid: choice.action.grid, decision: choice.decision,
    feedback: undefined, elapsedMs: undefined,
    health: undefined, damage: undefined, beforeDamage: undefined, recovered: undefined, review: undefined,
    target: choice.action.target?.pos, day: before.day, tick: before.tick}
  if (!after) {
    breakMobility(memory)
    // A disconnect gives no evidence of success or failure. A death is observable.
    const entry = {...pending, result, interrupted: true, pos: before.pos, changes: [], effect: undefined, nearby: [],
      reward: undefined, newRegion: false}
    if (result === 'death') {
      const stat = logTrial(memory, key)
      stat.attempts++
      stat.harm++
      const since = stat.since ??= {attempts: 0, effects: 0}
      since.attempts++
      stat.last = step
      entry.reward = noteSafety(memory, before, after, entry, fatal)
      train(model, choice.inputs, {step, reward: entry.reward, effect: false, gain: false, terminal: true, harm: true})
    } else breakSequence(model)
    advanceGoal(memory, before, choice, entry, null)
    observeWorld(memory, before, choice, entry, null)
    recordPurpose(memory, before, choice, entry, null)
    recordProject(memory, before, choice, entry, null)
    recordStudy(memory, before, choice, entry)
    memory.recent = [...memory.recent.slice(-7), entry]
    return entry
  }
  const changes = []
  const gains = []
  const items = new Set([...Object.keys(before.inventory), ...Object.keys(after.inventory)])
  for (const item of items) {
    const n = count(after.inventory, item) - count(before.inventory, item)
    if (n) changes.push((n > 0 ? '+' : '') + n + ' ' + item)
    if (n > 0) gains.push(item)
  }
  const distance = changed(before.pos, after.pos)
  const harm = after.damage > 0 || after.health < before.health
  const newRegion = region(before.pos) !== region(after.pos) && !(memory.places[region(after.pos)]?.last >= model.start)
  const newLabels = observeLabels(model, after)
  const first = []
  for (const view of [before, after]) {
    const area = region(view.pos)
    const place = memory.places[area] ??= {directions: {}, last: step}
    place.last = step
    for (const {name, pos} of [...view.blocks, ...view.drops, ...(view.creatures ?? [])]) {
      if (!Object.hasOwn(memory.sightings, name)) {
        memory.sightings[name] = {first: step, pos}
        first.push(name)
      }
    }
  }
  if (travel(kind) && choice.action.direction !== 'still') {
    const directions = memory.places[region(before.pos)].directions
    const h = heading(before.yaw + bearings[choice.action.direction ?? 'forward'])
    directions[h] = (directions[h] ?? 0) + 1
  }
  let effect, surface
  if (travel(kind)) effect = distance >= 0.6 || (kind === 'swim' && after.pos[1] > before.pos[1] + 0.4)
  else if (kind === 'turn') effect = after.blocks.some(b => !before.blocks.some(a => a.name === b.name))
  else if (kind === 'craft') effect = gains.some(item => result.startsWith('crafted ') && result.endsWith(' ' + item))
  else if (kind === 'place') {
    // A response to using an item can transform the surface. Keep that
    // observation separate from proof that the item itself was placed.
    if (result === 'Placement observed' || result.startsWith('Surface changed to ')) {
      surface = placementLabel(choice.action, after)
      result = !surface ? 'Placement unconfirmed' : surface === choice.action.item ?
        'Placement observed' : 'Surface changed to ' + surface
    }
    effect = result === 'Placement observed'
  }
  else if (kind === 'mine') effect = result === 'Target changed in view'
  else if (kind === 'use') effect = ['State changed after use', 'An interface opened', 'Opened a 3×3 grid'].includes(result)
  else if (kind === 'attack') effect = ['Creature took a hit', 'Creature fell after contact'].includes(result)
  else effect = count(after.inventory, choice.action.target.name) > count(before.inventory, choice.action.target.name)

  const stat = logTrial(memory, key)
  const unmeasured = unfinished(result)
  if (!unmeasured) observeRun(stat, effect, step)
  else {
    stat.stoppedAt = step
    stat.observed ??= {attempts: 0, effects: 0}
  }
  stat.attempts++
  stat.effects += Number(effect)
  const since = stat.since ??= {attempts: 0, effects: 0}
  since.attempts++
  since.effects += Number(effect)
  stat.harm += Number(harm)
  stat.last = step
  const nearby = kind === 'mine' ? after.drops.filter(drop =>
    !before.drops.some(d => d.name === drop.name) &&
    Math.hypot(...drop.pos.map((v, i) => v - choice.action.target.pos[i] - 0.5)) < 1.5
  ).map(d => d.name) : []
  const opened = kind === 'use' && result === 'Opened a 3×3 grid'
  const newGrid = opened && !memory.grids?.[choice.action.target.name]
  if (opened) {
    const interfaces = memory.grids ??= {}
    interfaces[choice.action.target.name] ??= {side: 3, first: step}
  }
  if (effect && ['craft', 'mine', 'pickup'].includes(kind) && (gains.length || nearby.length)) {
    stat.yields = (stat.yields ?? 0) + 1
    stat.goods = [...new Set([...gains, ...nearby])]
  }
  if (surface && !effect) stat.response = {step, name: surface}
  if (effect) stat.example = {step, result, changes, nearby, grid: choice.action.grid,
    ...(surface ? {placed: surface} : {})}
  // Intrinsic feedback comes from the observed transition. Revisiting the
  // same points and repeating a familiar change earns little or no credit.
  const recent = memory.recent.filter(r => r.step >= model.start && !r.interrupted)
  const separation = Math.min(...[before, ...recent].map(row => displacement(row.pos, after.pos)))
  const progress = Math.min(1, Math.max(0, separation - .15) / 1.75)
  const surprise = choice.decision.prediction ? Math.abs(Number(effect) - choice.decision.prediction.effect) : 0
  const attempts = variants(key).reduce((total, k) => total + (priorTrial(memory, k)?.since?.attempts ?? 0), 0)
  const information = unmeasured ? 0 : (.3 + .42 * surprise) / Math.sqrt(Math.max(since.attempts, attempts))
  const entry = {
    ...pending, effect, result, changes, first, nearby, newGrid, pos: after.pos, newRegion,
    ...(Number.isFinite(choice.action.peak) ? {peak: +choice.action.peak.toFixed(2)} : {}),
    ...(unmeasured ? {unmeasured, stopCause: kind === 'mine' ? after.digStop : undefined} : {}),
    ...(after.deferredSounds ? {deferredSounds: after.deferredSounds} : {}),
    distance: +distance.toFixed(2), rise: +(after.pos[1] - before.pos[1]).toFixed(2),
    health: +(after.health - before.health).toFixed(2), reward: 0
  }
  const safety = noteSafety(memory, before, after, entry)
  const {fresh, returnOf, cost} = feedback(memory, before, choice, entry, after, gains, safety != null)
  const distinct = effect && !returnOf && !recent.some(r => r.effect && basicKey(r.key) === basicKey(key))
  const reward = safety ?? Math.min(1, -.12 + .16 * progress + .24 * Number(newRegion) +
    .52 * Number(!!newLabels.length) + .27 * Number(fresh) + .18 * Number(distinct) + .8 * Number(newGrid) + information - cost)
  entry.reward = +reward.toFixed(3)
  train(model, choice.inputs, {reward, effect, gain: !!gains.length, harm, step, night: before.nightStarted, unmeasured})
  awardSurvival(memory, before, entry, after)
  noteMobility(memory, before, entry, after)
  observeMotion(memory, before, entry)
  advanceGoal(memory, before, choice, entry, after)
  observeWorld(memory, before, choice, entry, after)
  recordPurpose(memory, before, choice, entry, after)
  recordProject(memory, before, choice, entry, after)
  recordStudy(memory, before, choice, entry)
  memory.recent = [...memory.recent.slice(-7), entry]
  // Bounded working memory. Older field journal pages remain readable.
  trim(memory.places, 512)
  trim(memory.trials, 1024, (key, row) => keepEvidence(memory, key, row))
  return entry
}
