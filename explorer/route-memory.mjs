// Private, directed observations. No route is inferred from neighboring
// positions, a missing sight line or a transition in the opposite direction.
import { bearings } from './controls.mjs'
import { unfinished } from './inquiry.mjs'

const capacity = 384, horizon = 4
const indexes = new WeakMap()
const valid = pos => Array.isArray(pos) && pos.length === 3 &&
  pos.every(n => Number.isFinite(n) && Number.isSafeInteger(Math.floor(n)))
const cell = p => p.map(Math.floor).join(',')
const sector = yaw => (Math.round(yaw / 45) % 8 + 8) % 8
const distance = (a, b) => Math.hypot(...a.map((n, i) => n - b[i]))

// The same travel control turned to the same bearing can be tried again.
// A different vertical level, touched position, face or timing is distinct.
function signature(view, option) {
  const a = option?.action
  if (!a?.kind) return
  const yaw = Number.isFinite(view.yaw) ? view.yaw : 0
  const medium = view.wet ? 'w/' : 'd/'
  if (a.kind === 'walk' || a.kind === 'jump') {
    const d = a.direction ?? 'forward'
    return medium + a.kind + '/' + (d === 'still' ? d : sector(yaw + bearings[d]))
  }
  const key = option.key ?? [a.kind, a.degrees, a.pitch, a.motion?.direction, a.motion?.ticks, a.motion?.jump].join('/')
  if (typeof key !== 'string' || key.length > 192) return
  const target = a.target
  if (target && !valid(target.pos)) return
  const touch = target ? '/' + cell(target.pos) + '/' + (valid(target.face) ? target.face.join(',') : '?') : ''
  return medium + key + touch + '/' + sector(yaw) + '/' + sector(view.pitch ?? 0)
}

export function breakRoute(memory) {
  const s = memory.routes
  if (!s) return
  delete s.last
  delete s.open
  s.recent = []
  indexes.delete(s)
}

function changed(action, row) {
  if (!valid(action?.target?.pos)) return
  if (row.effect && (row.result === 'Target changed in view' || row.result === 'State changed after use')) {
    return action.target.pos
  }
  if (row.result === 'Placement observed' || row.result?.startsWith('Surface changed to ')) {
    if (valid(action.placed?.pos)) return action.placed.pos
    if (valid(action.target.face)) return action.target.pos.map((n, i) => n + action.target.face[i])
  }
}

export function recordRoute(memory, before, choice, row, after, expanded) {
  const start = memory.model?.start ?? 1
  const step = row.step
  if (!Number.isSafeInteger(step) || step < start) return
  if (memory.routes?.rows?.[0]?.step < start) delete memory.routes
  const s = memory.routes ??= {through: 0, rows: [], recent: []}
  if (step <= s.through) return
  if (step !== s.through + 1 || (s.last && valid(before?.pos) && distance(s.last, before.pos) >= .6)) breakRoute(memory)
  s.through = step
  indexes.delete(s)
  if (![before, after].every(v => valid(v?.pos) && !v.damage && (v.wet || v.grounded !== false)) ||
      row.interrupted || row.unmeasured || row.result === 'death' || unfinished(row.result) ||
      row.decision?.safety || row.decision?.encounter || row.damage || row.beforeDamage || row.health < 0 ||
      after.health < before.health || typeof row.effect !== 'boolean') return breakRoute(memory)
  const control = signature(before, choice)
  if (!control) return breakRoute(memory)
  const from = cell(before.pos), to = cell(after.pos)
  const edit = changed(choice.action, row)
  if (edit) {
    // Local edits can open or close passages. Discard nearby predictions
    // while keeping the history of visits and unrelated transitions.
    const near = key => key.split(',').every((n, i) => Math.abs(Number(n) - edit[i]) <= 2)
    for (const r of s.rows) if (near(r.from) || near(r.to)) delete r.control
    delete s.open
  }
  const moved = distance(before.pos, after.pos) >= .6
  const receipt = {step, from, to, control, moved, expanded: expanded === true}
  // A stationary change can precede movement. Link only the latest such
  // event to a first witnessed departure from that cell, never across gaps.
  if (s.open) {
    const prior = s.rows.find(r => r.step === s.open)
    if (!prior || step - prior.step > 4 || prior.to !== from) delete s.open
    else if (to !== from) {
      if (moved) prior.follow = step
      delete s.open
    }
  }
  if (row.effect && from === to && !moved) s.open = step
  if (from !== to) s.recent = [...s.recent.slice(-5), from]
  s.last = after.pos.slice()
  s.rows = [...s.rows.slice(1 - capacity), receipt]
}

// Build the local graph just once per observation, even for a large set
// of candidates. Only actual directed movements become continuation links.
function index(s) {
  if (indexes.has(s)) return indexes.get(s)
  const local = new Map(), steps = new Map(), visits = new Map(), paths = new Map()
  for (const r of s.rows) {
    visits.set(r.to, (visits.get(r.to) ?? 0) + 1)
    if (!r.control) continue
    steps.set(r.step, r)
    const key = r.from + '|' + r.control
    local.set(key, [...(local.get(key) ?? []).slice(-7), r])
  }
  for (const group of local.values()) {
    const r = group.at(-1)
    if (!r.moved || r.from === r.to) continue
    const outgoing = paths.get(r.from) ?? new Map()
    outgoing.set(r.to, r)
    paths.set(r.from, outgoing)
  }
  const value = {local, steps, visits, paths}
  indexes.set(s, value)
  return value
}

export function routeForecast(memory, view, option) {
  const s = memory.routes
  if (!s?.rows?.length || !valid(view?.pos) || view.damage || (!view.wet && view.grounded === false)) return
  if (s.through > memory.steps || s.rows[0].step < (memory.model?.start ?? 1)) return
  const control = signature(view, option)
  if (!control) return
  const origin = cell(view.pos)
  const {local, steps, visits, paths} = index(s)
  const rows = local.get(origin + '|' + control)
  if (!rows?.length) return
  const attempts = rows.length, moved = rows.filter(r => r.moved).length
  const expansions = rows.filter(r => r.expanded).length
  const latest = rows.at(-1)
  const opening = latest.moved ? latest : steps.get(latest.follow)
  const evidence = rows.slice(-2).map(r => r.step)
  let best = 0, path = []
  if (opening && opening.to !== origin) {
    const visited = new Set([origin, opening.to])
    let queue = [{edge: opening, via: opening === latest ? [] : [opening.step]}]
    // Breadth first bounds both cycles and cost. A rare destination can
    // justify crossing a well-practiced junction, with less trust per hop.
    while (queue.length) {
      const next = []
      for (const {edge, via} of queue) {
        const novelty = 1 / Math.sqrt(visits.get(edge.to))
        const value = (.85 * novelty + (edge.expanded ? .3 : 0) - (s.recent.includes(edge.to) ? .3 : 0)) * .8 ** via.length
        if (value > best) { best = value; path = via }
        if (via.length + 1 >= horizon) continue
        for (const r of paths.get(edge.to)?.values() ?? []) {
          if (visited.has(r.to)) continue
          visited.add(r.to)
          next.push({edge: r, via: [...via, r.step]})
        }
      }
      queue = next
    }
  }
  const followed = rows.filter(r => steps.has(r.follow)).length
  const reliability = (moved + followed * .5 + expansions * .5) / attempts
  const score = Math.max(-1, Math.min(1, (best + .55 * reliability - .75) * attempts / (attempts + 1)))
  return {score: +score.toFixed(4), attempts, moved, expansions, hops: path.length + 1,
    evidence: [...new Set([...evidence, ...path])].sort((a, b) => a - b)}
}
