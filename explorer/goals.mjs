// Form objectives from witnessed state transitions. Labels are opaque. The
// only ways to obtain a prerequisite come from this notebook's own trials.
import { random } from './brain.mjs'
import { opportunities, tried } from './layouts.mjs'

const readable = name => name.replaceAll('_', ' ')
const valid = name => typeof name === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(name)
const uniq = rows => [...new Set(rows)]
const names = grid => uniq(grid.filter(Boolean))
const stock = (inventory, item) => Object.hasOwn(inventory, item) ? inventory[item] : 0
const room = (grid, inventory) => names(grid).every(name => stock(inventory, name) >= grid.filter(x => x === name).length)
const visible = (view, name) => view.blocks.some(b => b.distance <= 4 && b.name === name)
const dropped = (view, name) => view.drops.some(d => d.name === name)
const period = tick => tick >= 13000 ? 'night' : 'day'
const notebook = () => ({history: [], stats: {}, risks: {}, losses: [], sources: [], finished: 0, attempted: 0})

// Compact associations with actual step numbers. A nearby drop is a lead,
// not proof that an action created it. A death does not erase these links.
export function observeGoalEvidence(state, row) {
  if (!row.day || !Number.isSafeInteger(row.step) || row.step <= (state.through ?? 0)) return
  state.through = row.step
  const death = row.result === 'death'
  if (row.interrupted && !death) return
  if (death) {
    state.losses = [...state.losses.slice(-31), {step: row.step, day: row.day, at: period(row.tick)}]
  }
  const bucket = period(row.tick) + '/' + (row.decision?.safety ? 'recovering' : 'free') + '/' + row.kind
  const stats = state.risks[bucket] ??= {total: 0, harmed: 0}
  stats.total++
  stats.harmed += Number(death || row.damage > 0 || row.health < 0)
  if (row.kind !== 'mine' || !row.effect || !row.key.startsWith('mine ')) return
  const object = row.key.slice(5)
  const gains = row.changes?.flatMap(s => /^\+\d+ /.test(s) ? [s.split(' ')[1]] : []) ?? []
  for (const item of uniq([...gains, ...row.nearby ?? []])) {
    if (!valid(item) || !valid(object)) continue
    const link = state.sources.find(x => x.item === item && x.object === object)
    if (link) { link.count++; link.step = row.step; delete link.misses }
    else state.sources = [...state.sources.slice(-95), {item, object, count: 1, step: row.step}]
  }
}

export function previousGoals(memory, rows) {
  if (memory.goals || !memory.model?.trained) return
  const state = notebook()
  for (const row of rows) {
    if (row.step >= memory.model.start && row.step <= memory.steps) observeGoalEvidence(state, row)
  }
  return state
}

// A production edge exists only after a matching inventory gain. Never
// consult the game registry, a recipe book, an LLM or a test fixture.
function graph(memory) {
  const products = new Map(), uses = new Map(), placed = new Map(), outputs = new Map()
  for (const [key, trial] of Object.entries(memory.trials)) {
    const example = trial.example
    if (!trial.since?.effects || !(example?.step >= memory.model.start && example.step <= memory.steps)) continue
    const grid = example.grid
    if (key.startsWith('craft ') && Array.isArray(grid) && [4, 9].includes(grid.length) && grid.some(Boolean) &&
        grid.every(x => x === null || valid(x))) {
      const product = /^crafted (\d+) ([a-z][a-z0-9_]*)$/.exec(example.result)
      if (!product || !example.changes.includes('+' + product[1] + ' ' + product[2])) continue
      const item = product[2]
      if (!products.has(item)) products.set(item, [])
      products.get(item).push({key, grid, step: example.step, count: trial.since.effects,
        confidence: (1 + trial.since.effects) / (2 + trial.since.attempts)})
      for (const input of names(grid)) {
        if (!outputs.has(input)) outputs.set(input, new Set())
        outputs.get(input).add(item)
      }
    } else if (key.startsWith('place ') && example.result === 'Placement observed') {
      const item = key.split(' ')[1]
      // Older notes recorded any adjacent change as a placement. Keep
      // their history but require a matching observation for new plans.
      if (valid(item) && example.placed === item) placed.set(item, example.step)
    } else if (key.startsWith('use ')) uses.set(key.slice(4).split(' · ')[0], example.step)
  }
  return {products, uses, placed, outputs}
}

const ground = (goal, kind, item, note, other = {}) => ({goal, kind, item, note, ...other})
const search = (goal, item) => ground(goal, 'search', item, 'Looking for ' + readable(item))

// Translate a pattern that actually worked into a larger observed space.
// Each offset is a hypothesis. No output is assumed from the layout.
function translated(grid, side, offset) {
  const width = Math.sqrt(grid.length)
  const shifts = side - width + 1
  const result = Array(side * side).fill(null)
  const start = Math.floor(offset / shifts) * side + offset % shifts
  for (const [i, cell] of grid.entries()) result[start + Math.floor(i / width) * side + i % width] = cell
  return result
}

// Work backwards a few edges from a desired result. Every decision starts
// from the real inventory again. Alternative routes and cycles are bounded.
function route(memory, view, map, goal) {
  const {inventory} = view
  const has = item => stock(inventory, item) > 0
  const allowed = key => !(goal.blocked?.[key] > memory.steps)
  const hasGrid = view.blocks.some(b => b.distance <= 4 && memory.grids?.[b.name]?.side === 3)
  let budget = 40
  function acquire(item, chain = []) {
    if (--budget < 0 || chain.length > 4 || chain.includes(item)) return search(goal, item)
    const mustMake = goal.type === 'repeat' && !chain.length
    if (!mustMake && dropped(view, item) && allowed('pickup ' + item)) return ground(goal, 'pickup', item, 'Collecting ' + readable(item))
    const prior = map.products.get(item) ?? []
    const paths = prior.filter(p => allowed(p.key) && (p.grid.length === 4 || hasGrid)).sort((a, b) => b.confidence - a.confidence)
    const available = paths.find(p => room(p.grid, inventory))
    if (available) return ground(goal, 'craft', item, 'Repeating a layout for ' + readable(item), available)
    // A coincidental drop can make even a very common object look like a
    // source. Compare hits with all attempts and with longer proven paths.
    const alternatives = []
    if (!mustMake) for (const link of memory.goals.sources) {
      const key = 'mine ' + link.object
      if (link.item !== item || !visible(view, link.object) || !allowed(key)) continue
      const attempts = Math.max(link.count, memory.trials[key]?.since?.effects ?? 0)
      const confidence = (link.count + 1) / (attempts + 2)
      // Defer weak leads after repeated misses. Free exploration can
      // always revisit the surface and supply new evidence.
      if ((link.misses ?? 0) >= 2 && confidence < .15) continue
      alternatives.push(ground(goal, 'mine', link.object, 'Looking for ' + readable(item) + ' near ' + readable(link.object),
        {step: link.step, wanted: item, confidence, hits: link.count, attempts}))
    }
    for (const edge of paths) {
      for (const input of names(edge.grid)) {
        if (stock(inventory, input) >= edge.grid.filter(x => x === input).length) continue
        const plan = acquire(input, [...chain, item])
        if (plan.kind !== 'search') alternatives.push({...plan, confidence: .9 * edge.confidence * (plan.confidence ?? 1)})
      }
    }
    return alternatives.sort((a, b) => b.confidence - a.confidence)[0] ?? search(goal, item)
  }
  const {subject, type, other} = goal
  if (type === 'endure') return ground(goal, 'endure', null, 'Comparing my injury rates for this part of the day')
  if (type === 'pair') return acquire(has(subject) ? other : subject)
  if (type === 'transfer') {
    if (!visible(view, other)) {
      if (!map.placed.has(other)) return search(goal, other)
      if (has(other) && view.blocks.some(b => b.distance <= 4)) return ground(goal, 'place', other,
        'Trying to reach the larger grid', {step: map.placed.get(other)})
      return acquire(other)
    }
    if (!room(goal.pattern, inventory)) {
      const missing = names(goal.pattern).find(n => stock(inventory, n) < goal.pattern.filter(v => v === n).length)
      return acquire(missing)
    }
    return ground(goal, 'transfer', subject, 'Trying my earlier layout in a new space', {
      station: other, grid: translated(goal.pattern, goal.side, goal.tries), step: goal.evidence[0]})
  }
  if (type === 'probe') {
    if (visible(view, subject) && allowed('use ' + subject)) return ground(goal, 'use', subject, 'Testing ' + readable(subject))
    if (has(subject) && view.blocks.some(b => b.distance <= 4)) {
      return ground(goal, 'place', subject, 'Trying to put ' + readable(subject) + ' within reach')
    }
  }
  if (type === 'invent' && has(subject)) {
    const large = hasGrid && (map.large ??= opportunities(memory, inventory, 3)).has(subject)
    if (!large && !(map.small ??= opportunities(memory, inventory, 2)).has(subject)) {
      return ground(goal, 'exhausted', null, 'I have no untried layouts for this material within reach')
    }
    return ground(goal, 'mix', subject, 'Testing new layouts with ' + readable(subject), {large})
  }
  return acquire(subject)
}

export function objective(type, subject, other = undefined, target = undefined) {
  if (!valid(subject)) return
  const label = readable(subject)
  if (type === 'probe') return 'What happens if I use ' + label + '?'
  if (type === 'invent') return 'Can I make something different with ' + label + '?'
  if (type === 'repeat') return 'Can I make ' + label + ' again?'
  if (type === 'pair' && valid(other)) return 'Can I hold both ' + label + ' and ' + readable(other) + '?'
  if (type === 'transfer' && valid(other)) return 'Can I make ' + label + ' on the larger grid?'
  if (type === 'endure' && ['day', 'night'].includes(subject) && Number.isSafeInteger(target) && target >= 2 && target <= 120) {
    return 'Can I stay alive for ' + target + ' steps ' + (subject === 'night' ? 'at night' : 'in daylight') + '?'
  }
}

function propose(memory, view, map) {
  const {goals: state, steps} = memory
  const options = []
  const offer = (type, subject, why, evidence, base, extra = {}) => {
    const question = objective(type, subject, extra.other, extra.target)
    if (!question) return
    const id = [type, subject, extra.other].filter(Boolean).join('/')
    if (state.history.some(g => g.id === id && !g.exhausted && steps - g.end < (g.success ? 700 : 300))) return
    const q = {id, type, subject, question, why, evidence, start: steps + 1, day: view.day,
      tries: 0, free: 0, directed: 0, progress: 0, decisions: 0, stalled: 0, ...extra}
    const next = route(memory, view, map, q)
    if (next.kind === 'search' || next.kind === 'exhausted') return
    const results = state.stats[type]
    const experience = results ? (results.success + 1) / (results.total + 2) : .5
    const diversity = .55 ** state.history.slice(-3).filter(g => g.type === type).length
    options.push({q, priority: base * (.6 + experience) * diversity * (.8 + .4 * random(memory.model))})
  }
  for (const [item, edges] of map.products) {
    const label = readable(item)
    const proof = edges[0].step
    for (const [station, menu] of Object.entries(memory.grids ?? {})) {
      if (menu.side !== 3 || !(menu.first >= memory.model.start && menu.first <= steps) ||
          edges.some(p => p.grid.length === menu.side ** 2) ||
          state.history.some(g => g.type === 'transfer' && g.success && steps - g.end < 400)) continue
      const layout = edges.find(e => e.grid.length === 4 && room(e.grid, view.inventory)) ?? edges.find(e => e.grid.length === 4)
      if (!layout) continue
      offer('transfer', item, 'I have observed a working arrangement and a different grid.',
        [layout.step, menu.first], 3.7, {other: station, side: menu.side, pattern: layout.grid})
    }
    if (map.placed.has(item) && !map.uses.has(item) && !memory.trials['use ' + item]?.since) {
      offer('probe', item,
        'I made it and placed it. I have no recorded use trial for it.', [proof, map.placed.get(item)], 5)
    }
    const known = [...map.outputs.get(item) ?? []]
    offer('invent', item,
      'I made ' + label + '. I know ' + known.length + ' distinct outputs using it so far.', [proof], 2.1, {known})
    if (edges.reduce((n, p) => n + p.count, 0) <= 2 && !stock(view.inventory, item)) {
      offer('repeat', item,
        'I have very few successful examples of this result.', [proof], 3)
    }
  }
  // Success at crafting is not a prerequisite for ambition. Combinations
  // can arise from separate observations of ordinary loose materials.
  const evidence = new Map([...map.products].map(([item, edges]) => [item, edges[0].step]))
  for (const source of state.sources) {
    if (evidence.has(source.item)) continue
    evidence.set(source.item, source.step)
    const known = [...map.outputs.get(source.item) ?? []]
    if (stock(view.inventory, source.item) > 0) {
      offer('invent', source.item, 'I found this material after a surface changed. I can test new arrangements.',
        [source.step], 1.4, {known})
    }
  }
  const held = [...evidence.keys()].filter(item => stock(view.inventory, item))
  const absent = [...evidence.keys()].filter(item => !stock(view.inventory, item))
  for (const first of held.slice(0, 4)) for (const other of absent.slice(0, 8)) {
    offer('pair', first,
      'I have seen both results. I want to get the second while keeping the first.',
      [evidence.get(first), evidence.get(other)], 2.5, {other})
  }
  // A survival objective can only arise from repeated losses in the same
  // phase. The evidence, task and difficulty all come from actual play.
  const at = period(view.tick)
  const losses = state.losses.filter(r => r.at === at && view.day - r.day <= 3 && r.day <= view.day)
  if (losses.length >= 2) {
    const last = losses.at(-1)
    const gap = Math.max(1, last.step - losses.at(-2).step)
    const goal = Math.min(120, gap + 1)
    offer('endure', at,
      'My last two deaths during the ' + at + ' were ' + gap + ' steps apart.', losses.slice(-2).map(x => x.step),
      5, {target: goal})
  }
  return options.sort((a, b) => b.priority - a.priority)[0]?.q
}

export function purpose(memory, view, focus, alert, encounter) {
  if (!view.day || !memory.model?.trained || focus !== 'balanced') return
  const state = memory.goals ??= notebook()
  if (!state.active && (alert || encounter || (state.restUntil ?? 0) > memory.steps)) return
  const map = graph(memory)
  if (!state.active) {
    const goal = propose(memory, view, map)
    if (!goal) { state.restUntil = memory.steps + 10; return }
    state.active = goal
  }
  const goal = state.active
  if (alert || encounter) return ground(goal, 'paused', null, 'Paused for safety')
  if (goal.type === 'endure' && goal.subject !== period(view.tick)) return ground(goal, 'paused', null, 'Waiting for the ' + goal.subject)
  return route(memory, view, map, goal)
}

export function onCourse(plan, action, key, memory) {
  if (!plan) return false
  if (plan.kind === 'transfer') return action.kind === 'craft' && action.target?.name === plan.station &&
    plan.grid.length === action.grid.length && plan.grid.every((value, i) => value === action.grid[i])
  if (plan.kind === 'mix') return action.kind === 'craft' && action.grid.includes(plan.item) &&
    action.grid.length === (plan.large ? 9 : 4) && !tried(memory, key)
  if (plan.kind === 'craft') return key === plan.key
  if (plan.kind !== action.kind || plan.goal.blocked?.[key] > memory.steps) return false
  return (action.item ?? action.target?.name) === plan.item
}

export function hazard(memory, view, kind, plan) {
  if (plan?.kind !== 'endure') return 0
  const r = memory.goals.risks[period(view.tick) + '/free/' + kind]
  return r ? .9 * r.harmed / (r.total + 4) : 0
}

export function goalBadge(plan, pursuit) {
  if (!plan) return
  const {goal: q} = plan
  return {id: q.id, start: q.start, question: q.question, note: plan.note, pursuit, stage: plan.kind,
    evidence: plan.step, wanted: plan.wanted, hits: plan.hits, attempts: plan.attempts,
    progress: q.progress, target: q.target, why: q.why}
}

export function advanceGoal(memory, before, choice, row, after) {
  if (!row.day) return
  const state = memory.goals ??= notebook()
  observeGoalEvidence(state, row)
  const q = state.active
  const badge = choice.goal
  if (!q || !badge || q.start !== badge.start) return
  row.goal = {...badge}
  const death = row.result === 'death'
  if (row.interrupted && !death) {
    if (q.type === 'endure') q.progress = row.goal.progress = 0
    return
  }
  let outcome, success = false
  if (q.type === 'endure' && (death || q.subject !== period(row.tick) || row.day !== q.day)) {
    outcome = death ? 'I died before reaching my target.' : 'The conditions changed before I finished.'
  }
  if (badge.pursuit === 'paused' && !outcome && q.type !== 'endure') return
  q.decisions++
  if (badge.pursuit === 'explore') q.free++
  if (badge.pursuit === 'pursue') q.directed++
  const item = q.subject
  const output = row.effect && row.kind === 'craft' && /^crafted \d+ ([a-z0-9_]+)$/.exec(row.result)?.[1]
  if (q.type === 'transfer' && row.grid?.length === q.side ** 2 && choice.action.target?.name === q.other) {
    if (output === item) {
      success = true
      outcome = 'I made ' + readable(item) + ' on the larger grid.'
    } else if (badge.pursuit === 'pursue' && badge.stage === 'transfer' && (output || row.result === 'no output')) {
      q.tries++
      q.progress++
      if (q.tries >= (q.side - Math.sqrt(q.pattern.length) + 1) ** 2) outcome = 'None of the positions I tried gave the same result.'
    }
  } else if (q.type === 'probe' && row.kind === 'use' && choice.action.target.name === item &&
      (row.effect || row.result === 'No visible response')) {
    q.tries++
    q.progress = q.tries
    if (row.effect || q.tries >= 2) {
      success = true
      outcome = row.effect ? 'I observed a response. ' + row.result + '.' : 'I saw no response in two measured trials.'
    }
  } else if (q.type === 'invent' && badge.stage === 'exhausted') {
    outcome = 'I set this aside until I have a new layout to test.'
  } else if (q.type === 'invent' && row.grid?.includes(item)) {
    if (output && !q.known.includes(output)) {
      success = true
      outcome = 'I made ' + readable(output) + ' with ' + readable(item) + ' for the first time on record.'
    } else if ((row.result === 'no output' || output) && !(row.decision?.observed?.attempts ?? row.decision?.attempts)) {
      const tested = q.tested ??= []
      if (!tested.includes(row.key)) tested.push(row.key)
      q.progress = tested.length
      if (tested.length >= 16) outcome = 'I tried 16 layouts without finding another output.'
    }
  } else if (q.type === 'repeat' && output === item) {
    success = true
    outcome = 'I made ' + readable(item) + ' again.'
  } else if (q.type === 'pair' && after && stock(after.inventory, item) && stock(after.inventory, q.other)) {
    success = true
    outcome = 'I observed both items together in my inventory.'
  } else if (q.type === 'endure' && !outcome) {
    q.progress++
    if (q.progress >= q.target) {
      success = true
      outcome = 'I stayed alive for ' + q.progress + ' steps during the ' + item + '.'
    }
  }
  if (badge.pursuit === 'pursue') {
    let progress = row.effect || badge.stage === 'mix' && row.result === 'no output' || row.result === 'No visible response'
    if (badge.stage === 'mine' && badge.wanted && after) {
      progress = stock(after.inventory, badge.wanted) > stock(before.inventory, badge.wanted) ||
        row.nearby?.includes(badge.wanted) || dropped(after, badge.wanted)
      const link = state.sources.find(s => s.item === badge.wanted && s.object === choice.action.target.name)
      if (row.effect && !progress && link) {
        link.misses = (link.misses ?? 0) + 1
        row.goal.misses = link.misses
      }
    }
    if (progress) q.stalled = 0
    else {
      q.stalled = row.key === q.last ? q.stalled + 1 : 1
      if (q.stalled >= 3) {
        const blocked = q.blocked ??= {}
        blocked[row.key] = row.step + 16
        q.stalled = 0
      }
    }
    q.last = row.key
  }
  if (!outcome && (q.decisions >= 240 || row.day - q.day >= 2)) outcome = 'I put this goal aside to investigate something else.'
  row.goal.progress = q.progress
  if (!outcome) return
  const result = {id: q.id, type: q.type, question: q.question, start: q.start, end: row.step, outcome, success,
    directed: q.directed, free: q.free, decisions: q.decisions, evidence: q.evidence}
  if (badge.stage === 'exhausted') result.exhausted = true
  state.history = [...state.history.slice(-11), result]
  state.attempted++
  state.finished += Number(success)
  const stats = state.stats[q.type] ??= {success: 0, total: 0}
  stats.total++
  stats.success += Number(success)
  row.goal.outcome = outcome
  row.goal.success = success
  state.restUntil = row.step + 8
  delete state.active
}
