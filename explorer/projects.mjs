// A small empirical transition graph. Nothing here knows which surface,
// direction, control or arrangement ought to be valuable. Associations
// affect planning only. They never manufacture training rewards or replay.
import { describeScene, patternAt, recordScene } from './spatial-memory.mjs'
import { relativeTarget } from './mobility.mjs'
import { unfinished } from './inquiry.mjs'
import { attention } from './perception.mjs'
import { warning } from './survival.mjs'

const round = n => +n.toFixed(4)
const mean = xs => xs.reduce((a, b) => a + b, 0) / Math.max(xs.length, 1)
const clamp = n => Math.max(-1, Math.min(1, n))
const control = (view, choice) => choice.key + '|' +
  (choice.action?.target?.pos ? relativeTarget(view, choice.action.target) : '-')
const state = () => ({through: 0, serial: 0, concepts: [], edges: [], returns: [], visits: [],
  anchors: [], credit: [], plans: [], history: []})
const ids = (s, view) => describeScene(view).map(k => s.concepts.find(c => c.key === k)?.id).filter(Boolean)
const routeKey = route => JSON.stringify(route.map(e => [e.from, e.to, e.control, !!e.edit]))

function identify(s, keys, step) {
  return keys.map(key => {
    let c = s.concepts.find(item => item.key === key)
    if (!c) {
      c = {key, id: 'C' + ++s.serial, first: step, last: step, samples: 0, positive: 0, negative: 0,
        preference: 0, values: []}
      s.concepts.push(c)
    }
    c.last = step
    return c
  })
}

function compact(s) {
  if (s.concepts.length > 96) {
    const keep = new Set(s.active?.route.flatMap(e => [e.from, e.to]))
    const rank = c => (keep.has(c.id) ? Infinity : c.last + 8 * Math.min(12, c.samples))
    s.concepts.sort((a, b) => rank(b) - rank(a))
    s.concepts.length = 96
    const live = new Set(s.concepts.map(c => c.id))
    s.edges = s.edges.filter(e => live.has(e.from))
    s.visits = s.visits.filter(v => live.has(v.target))
    s.anchors = s.anchors.filter(v => live.has(v.target))
  }
  if (s.edges.length > 480) {
    const rank = e => e.last + 100 * Math.min(4, e.attempts)
    s.edges.sort((a, b) => rank(b) - rank(a))
    s.edges.length = 480
  }
}

// Evaluate what followed an appearance, excluding the immediate action
// that produced it. Windows for the same pattern never overlap. An injury
// closes the window early with its actual negative outcome.
function evaluate(s, step, reward, hurt) {
  const value = clamp(reward)
  s.returns = [...s.returns.slice(-191), value]
  const baseline = mean(s.returns)
  s.visits = s.visits.filter(v => {
    v.outcomes.push(value)
    if (v.outcomes.length < 6 && !hurt) return true
    const c = s.concepts.find(c => c.id === v.target)
    if (!c) return false
    const observed = round(mean(v.outcomes))
    c.values = [...c.values.slice(-31), observed]
    c.samples = c.values.length
    c.positive = c.values.filter(n => n > 0).length
    c.negative = c.values.filter(n => n < 0).length
    c.last = step
    if (v.steps?.length) {
      const credit = {target: c.id, steps: v.steps, start: v.steps[0], end: step,
        value: round(clamp(observed - v.baseline)), control: v.control, route: v.route}
      s.credit = [...s.credit.slice(-31), credit]
    }
    return false
  })
  for (const c of s.concepts) {
    c.preference = round(clamp((mean(c.values) - baseline) * c.samples / (c.samples + 4)))
  }
}

function transition(s, from, seen, action, step, harm, edits) {
  for (const c of from) {
    let e = s.edges.find(e => e.from === c.id && e.control === action)
    if (!e) {
      e = {from: c.id, control: action, attempts: 0, harm: 0, next: []}
      s.edges.push(e)
    }
    e.last = step
    e.attempts++
    if (harm) { e.harm++; continue }
    for (const to of seen) {
      let t = e.next.find(t => t.to === to.id)
      if (!t) {
        t = {to: to.id, successes: 0, changes: 0}
        e.next = [...e.next.slice(-11), t]
      }
      t.successes++
      t.step = step
      if (edits.has(to.id)) {
        t.changes++
        t.editStep = step
        if (edits.get(to.id).adjacent) t.adjacent = (t.adjacent ?? 0) + 1
      }
    }
  }
}

// Link a later visit to a witnessed change only after leaving the area,
// seeing the very same surfaces again and checking for conflicting edits.
// An old picture, a respawn or seeing a similar shape elsewhere cannot pay.
function checkAnchors(s, spatial, before, after, step) {
  if (!s.anchors.length) return
  const touched = new Set(spatial.revisions.filter(r => r.step === step).map(r => r.pos.join(',')))
  const views = [before, after].filter(Boolean).map(v =>
    new Map(v.blocks.filter(b => b.pos).map(b => [b.pos.join(','), b.name])))
  // An edit receipt can outlive eviction from the short-term map. Any
  // contradictory observation or further touch invalidates it immediately.
  s.anchors = s.anchors.filter(a => step - a.step <= 2048 && a.cells.every(([k, name]) =>
    !touched.has(k) && views.every(view => !view.has(k) || view.get(k) === name)))
}

function revisit(s, after, seen, step) {
  if (!s.anchors.length) return new Map()
  const visible = new Map(after.blocks.filter(b => b.pos).map(b => [b.pos.join(','), b.name]))
  const seenIds = new Set(seen.map(c => c.id))
  const matches = new Map()
  s.anchors = s.anchors.filter(a => {
    const dist = Math.hypot(...a.pos.map((n, i) => n - after.pos[i]))
    if (dist >= 6 && !visible.has(a.pos.join(','))) a.away = true
    if (!a.away || step - a.step < 32 || !seenIds.has(a.target) ||
        s.visits.some(v => v.target === a.target) || !a.cells.every(([k, name]) => visible.get(k) === name)) return true
    if (matches.has(a.target)) return false
    matches.set(a.target, a)
    return false
  })
  return matches
}

function observePatterns(spatial, after, appeared, step, target) {
  const edits = new Map()
  const changes = spatial.revisions.filter(r => r.step === step && r.source !== 'sight' && r.to && r.to !== r.from)
  for (const c of appeared) for (const change of changes) {
    const points = patternAt(after, c.key, change.pos)
    if (points && points.every(p => spatial.cells[p.join(',')]?.name)) {
      const adjacent = target?.face && change.pos.every((n, i) => n - target.pos[i] === target.face[i])
      edits.set(c.id, {target: c.id, pos: change.pos, adjacent, cells: points.map(p =>
        [p.join(','), spatial.cells[p.join(',')].name])})
    }
  }
  return edits
}

// Simulate only paths assembled from previously observed transitions.
// Preserve candidates with different target patterns and lengths rather
// than enumerating every possible sequence in the action space.
function links(s) {
  const graph = new Map()
  const known = new Set(s.concepts.filter(c => c.samples).map(c => c.id))
  for (const {from, control, attempts, harm, next} of s.edges) {
    if (attempts < 2 || !known.has(from)) continue
    for (const t of next) {
      if (!known.has(t.to)) continue
      const edit = t.changes > 0
      const successes = edit ? t.changes : t.successes
      const edge = {from, control, attempts, harm, to: t.to, successes, edit, step: edit ? t.editStep : t.step,
        adjacent: edit && t.adjacent === t.changes}
      const later = s.credit.filter(c => !c.route && c.target === t.to && c.control === control)
      const association = mean(later.map(c => c.value)) * later.length / (later.length + 4)
      const reliability = (successes + 1) / (attempts + 2) * (1 - harm / attempts)
      const options = graph.get(from) ?? []
      options.push({...edge, weight: reliability * (1 + association / 2)})
      graph.set(from, options)
    }
  }
  for (const group of graph.values()) group.sort((a, b) => b.weight - a.weight)
  return graph
}

const linkPlan = (s, link) => ({link, pattern: s.concepts.find(c => c.id === link.to)?.key})

export function imagine(memory, view, available = undefined) {
  const s = memory.projects
  if (!s || s.returns.length < 24 || warning(memory, view) || attention(view.contact ?? view.creatures?.[0])) return []
  const current = ids(s, view)
  const graph = links(s)
  const previous = new Set(s.history.filter(h => memory.steps - h.end < 192).map(h => routeKey(h.route)))
  let frontier = current.map(node => ({node, route: [], weight: 1}))
  const options = []
  for (let depth = 1; depth <= 4 && frontier.length; depth++) {
    const next = new Map()
    for (const path of frontier) for (const edge of graph.get(path.node) ?? []) {
      if (current.includes(edge.to) || path.route.some(e => e.to === edge.to)) continue
      // Filter before merging paths. A better historical score for a
      // missing control must not hide a usable way to the same pattern.
      // Only the first step needs to be possible in the current scene.
      if (depth === 1 && available && !available(linkPlan(s, edge))) continue
      const weight = path.weight * edge.weight
      if (weight < .015) continue
      const route = [...path.route, edge]
      const key = edge.to + '/' + route.some(e => e.edit)
      if (next.has(key) && next.get(key).weight >= weight) continue
      next.set(key, {node: edge.to, route, weight})
    }
    frontier = [...next.values()].sort((a, b) => b.weight - a.weight).slice(0, 32)
    for (const {node, route, weight} of frontier) {
      const c = s.concepts.find(c => c.id === node)
      if (c.samples < 3 || c.preference <= .01 || previous.has(routeKey(route))) continue
      const prior = s.history.filter(p => p.target === node && p.attempts !== 0)
      const successes = prior.filter(p => p.outcome === 'Reached').length
      const novelty = (successes + 2) / (prior.length + 2)
      const path = routeKey(route)
      const later = s.credit.filter(c => c.route === path).map(c => c.value)
      const association = mean(later) * later.length / (later.length + 4)
      options.push({target: node, preference: c.preference, observations: c.samples, route,
        priorAttempts: prior.length, priorSuccesses: successes,
        score: weight * c.preference * novelty * (1 + association / 2)})
    }
  }
  options.sort((a, b) => b.score - a.score)
  const shortlist = []
  // Keep a choice of observation, transformation and composed paths when
  // all three have evidence. No goal or control is prescribed.
  for (const p of [options[0], options.find(p => p.route.some(e => e.edit)),
    options.find(p => p.route.length > 1), ...options]) {
    if (p && !shortlist.includes(p)) shortlist.push(p)
    if (shortlist.length === 6) break
  }
  return shortlist
}

export function proposeProjects(memory, view, available = undefined) {
  const s = memory.projects
  if (!s || s.active || memory.steps < (s.retry ?? 0) || s.returns.length < 24) return []
  s.plans = imagine(memory, view, available)
  s.retry = memory.steps + (s.plans.length ? 32 : 12)
  return s.plans
}

// Only a fresh, supported proposal may enter the checkpoint. Rebuild
// its steps locally, never merge a completion into goals or measurements.
export function startProject(memory, view, index, source, available = undefined) {
  const s = memory.projects
  const proposed = Number.isSafeInteger(index) && s?.plans[index]
  if (!proposed || s.active || !Number.isSafeInteger(view.day)) return false
  const plan = imagine(memory, view, available).find(p => routeKey(p.route) === routeKey(proposed.route))
  if (!plan) return false
  s.active = {...plan, source: source === 'qwen3:8b' ? source : 'local evidence',
    day: view.day, start: memory.steps + 1, index: 0, last: memory.steps + 1, steps: [],
    attempts: 0, unavailable: 0, misses: 0}
  return true
}

export function projectGoal(memory, view, focus, paused) {
  const s = memory.projects, p = s?.active
  if (!p || focus !== 'balanced') return
  const link = p.route[p.index]
  const current = ids(s, view)
  const available = current.includes(link.from) && !current.includes(link.to)
  const goal = {id: 'project/' + p.target, drive: 'project', start: p.start, progress: p.index, target: p.route.length,
    question: 'Can I ' + (p.route.at(-1).edit ? 'recreate' : 'reach') + ' the pattern ' + p.target + ' again?',
    why: 'My later outcomes were better than usual across ' + p.observations + ' samples of ' + p.target + '.'}
  const note = paused ? 'I paused to respond to my surroundings' :
    !available ? 'I am looking for the starting pattern ' + link.from :
      'I saw ' + link.from + '. My next test is ' + link.to + ' using the action from step ' + link.step
  return {kind: paused ? 'paused' : 'imagine', goal, step: link.step, note,
    ...(available && !paused ? linkPlan(s, link) : {})}
}

export function matchesLink(plan, view, option) {
  if (!plan?.link || control(view, option) !== plan.link.control) return false
  if (!plan.link.adjacent) return true
  // Only try a one-point projection after seeing this control change the
  // position along the touched face. The hypothetical point is never
  // inserted into observations, receipts, memory or training targets.
  const target = option.action.target
  if (!target?.face) return false
  const pos = target.pos.map((n, i) => n + target.face[i])
  if (view.blocks.some(b => b.pos?.every((n, i) => n === pos[i]))) return false
  return !!patternAt({blocks: [...view.blocks, {pos}]}, plan.pattern, pos)
}

function finish(s, p, step, outcome) {
  s.history = [...s.history.slice(-11), {...p, end: step, outcome}]
  s.retry = step + 48
  delete s.active
}

export function breakProjects(memory, resume = false) {
  const s = memory.projects
  if (!s) return
  s.visits = []
  // A clean reload keeps the chosen project and confirmed edit sites.
  // Each next step and any revisit still require a new observation.
  if (resume) return
  s.anchors = []
  if (s.active) finish(s, s.active, s.through, 'Interrupted')
}

function advance(s, row, choice, from, seen, edits, before, interrupted, hurt) {
  const p = s.active
  if (!p) return
  const selected = choice.goal?.id === 'project/' + p.target && choice.goal.start === p.start
  const edge = p.route[p.index]
  if (selected && choice.goal.pursuit === 'pursue' && !interrupted && !hurt) {
    const available = choice.decision?.projectAvailable
    if (typeof available === 'boolean') p.unavailable = available ? 0 : (p.unavailable ?? 0) + 1
    // Old decisions lack availability data. Recheck the exact projection
    // in either case, since equal control keys can describe different faces.
    const marked = available === undefined || (available && choice.decision.investigation === 'project')
    if (marked && from.some(c => c.id === edge.from) && !from.some(c => c.id === edge.to) &&
        matchesLink(linkPlan(s, edge), before, choice)) {
      p.attempts = (p.attempts ?? 0) + 1
      p.unavailable = 0
      if (seen.some(c => c.id === edge.to) && (!edge.edit || edits.has(edge.to))) {
        p.steps.push(row.step)
        p.index++
        p.last = row.step
        p.misses = 0
      } else p.misses++
    }
  }
  const stalled = p.unavailable >= 8 || p.misses >= 4 || row.step - p.last >= 96 ||
    row.step - p.start >= 1024 || row.day - p.day >= 3
  const outcome = hurt || row.interrupted ? 'Interrupted' : p.index === p.route.length ? 'Reached' :
    stalled ? 'Inconclusive' : undefined
  if (selected) {
    row.goal = {...choice.goal, progress: p.index}
    if (outcome) Object.assign(row.goal, {success: outcome === 'Reached', outcome: outcome === 'Reached' ?
      'I observed each subgoal and reached ' + p.target + '.' : p.unavailable >= 8 ?
        'I set this aside after eight checks without a way to try the next step.' :
        'I paused this project without confirming the whole path.'})
  }
  if (outcome) finish(s, p, row.step, outcome)
  return outcome === 'Reached' ? p.steps.slice() : undefined
}

export function recordProject(memory, before, choice, row, after) {
  if (!Number.isSafeInteger(row.step) || row.step < (memory.model?.start ?? 1) || !Number.isSafeInteger(row.day)) return
  const s = memory.projects ??= state()
  if (row.step <= s.through) return
  if (row.step !== s.through + 1) breakProjects(memory)
  s.through = row.step
  recordScene(memory, before, choice, row, after)
  checkAnchors(s, memory.spatial, before, after, row.step)
  const hurt = row.result === 'death' || row.damage > 0 || row.beforeDamage > 0 || row.health < 0
  const interrupted = !after || row.interrupted || row.unmeasured || unfinished(row.result) ||
    row.decision?.safety || row.decision?.encounter || typeof row.effect !== 'boolean' || !Number.isFinite(row.reward)
  const from = identify(s, describeScene(before), row.step)
  const action = control(before, choice)
  if (hurt && !row.beforeDamage && !row.decision?.safety && !row.decision?.encounter) {
    transition(s, from, [], action, row.step, true, new Map())
  }
  if (hurt && Number.isFinite(row.reward)) evaluate(s, row.step, row.reward, true)
  if (interrupted || hurt) {
    advance(s, row, choice, from, [], new Map(), before, true, hurt)
    if (hurt || !after) breakProjects(memory)
    else if (row.step - (s.lastSample ?? 0) > 24) s.visits = []
    compact(s)
    return
  }

  evaluate(s, row.step, row.reward, false)
  s.lastSample = row.step
  const seen = identify(s, describeScene(after), row.step)
  const appeared = seen.filter(c => !from.includes(c))
  const edits = observePatterns(memory.spatial, after, appeared, row.step, choice.action?.target)
  transition(s, from, appeared, action, row.step, false, edits)
  const project = s.active
  const steps = advance(s, row, choice, from, appeared, edits, before, false, false)
  const revisited = revisit(s, after, seen, row.step)
  for (const c of seen) {
    const complete = project?.target === c.id && steps
    const anchor = complete ? undefined : revisited.get(c.id)
    const milestones = anchor?.steps ?? complete
    const route = complete ? routeKey(project.route) : anchor?.route
    if (milestones) s.visits = s.visits.filter(v => v.target !== c.id)
    if (!s.visits.some(v => v.target === c.id) && (milestones || appeared.includes(c) || row.step - (c.sampled ?? -100) >= 12)) {
      s.visits.push({target: c.id, outcomes: [], baseline: mean(s.returns),
        ...(milestones ? {steps: milestones, control: anchor?.control ?? action, route} : {})})
      c.sampled = row.step
    }
    const edit = edits.get(c.id)
    if (edit) s.anchors = [...s.anchors.slice(-31), {...edit, step: row.step, control: action,
      steps: complete || [row.step], route}]
  }
  compact(s)
}
