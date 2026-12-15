// All geometry here comes from Pip's own first-hit observations and pose.
// A missing ray sample is unknown, even when a spectator can see the area.
import { adjustReturns } from './brain.mjs'

const horizon = 48, window = 6, glimpseLife = 24
const valid = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const turn = yaw => (Math.round(yaw / 45) % 8 + 8) % 8
const cell = p => p.map(Math.floor).join(',')
const range = d => d == null ? '?' : d < 2 ? '1' : d < 4 ? '2' : '3'

// Coarse distances by height and direction. Coordinates and names never
// enter the encoder. Remember only headings actually observed at this spot.
export function profile(view) {
  const levels = Array(4).fill(null), lanes = Array(3).fill(null)
  const angle = view.yaw * Math.PI / 180
  const sin = Math.sin(angle), cos = Math.cos(angle)
  for (const {pos, distance: d} of view.blocks) {
    if (!valid(pos) || !Number.isFinite(d) || d < 0) continue
    const [x, y, z] = pos
    const level = Math.min(3, Math.max(0, 1 + y - Math.floor(view.pos[1])))
    levels[level] = Math.min(levels[level] ?? Infinity, d)
    if (level !== 1 && level !== 2) continue
    const dx = x + .5 - view.pos[0], dz = z + .5 - view.pos[2]
    const cross = dx * cos - dz * sin, forward = -dx * sin - dz * cos
    const side = Math.abs(cross) < Math.max(.45, forward * .35) ? 1 : cross < 0 ? 0 : 2
    lanes[side] = Math.min(lanes[side] ?? Infinity, d)
  }
  return {levels: levels.map(range).join(''), lanes: lanes.map(range).join('')}
}

// The same description applies to any visible target, in any direction.
export function relativeTarget(view, target) {
  const [x, y, z] = target.pos.map((n, i) => Math.floor(n) - Math.floor(view.pos[i]))
  const radius = Math.min(2, Math.max(Math.abs(x), Math.abs(z)))
  const level = Math.min(2, Math.max(-2, y))
  return [radius, level, target.face?.[1] ?? '?'].join('/')
}

function continuous(state, view, step) {
  return state?.step === step && valid(state.pos) && valid(view.pos) && distance(state.pos, view.pos) < .6 && !view.damage
}

// A side ray can hit a closer surface than the one directly above or below.
// Only keep a distance bucket for the column Pip actually looked along.
function verticalSight(prior, view, step) {
  const here = cell(view.pos)
  const old = prior?.cell === here ? prior : undefined
  let up = step - old?.up?.step < glimpseLife ? old.up : undefined
  let down = step - old?.down?.step < glimpseLife ? old.down : undefined
  if (view.pitch === 90 || view.pitch === -90) {
    const [x, y, z] = view.pos.map(Math.floor)
    let nearest
    for (const {pos, distance: d} of view.blocks) {
      if (!valid(pos) || !Number.isFinite(d) || d < 0 || pos[0] !== x || pos[2] !== z) continue
      if (view.pitch === 90 ? pos[1] <= y : pos[1] > y) continue
      nearest = Math.min(nearest ?? Infinity, d)
    }
    // A fresh observation with no hit supersedes any remembered distance.
    const seen = nearest == null ? undefined : {step, center: range(nearest)}
    if (view.pitch === 90) up = seen
    else down = seen
  }
  if (up || down) return {cell: here, up, down}
}

function recall(state, step) {
  const moves = state?.moves.filter(r => step - r.step < horizon)
  if (!moves?.length) return
  let span = 0
  const positions = moves.flatMap(r => [r.from, r.to])
  for (let i = 1; i < positions.length; i++) {
    for (let j = 0; j < i; j++) span = Math.max(span, distance(positions[i], positions[j]))
  }
  const moved = moves.filter(r => r.moved).length
  // A diagonal between two corners or repeated travel between the same
  // two spots can look large. Require three separated observed positions.
  const distinct = []
  for (const r of moves) if (r.moved) {
    for (const pos of [r.from, r.to]) if (distinct.every(p => distance(p, pos) >= .6)) distinct.push(pos)
  }
  const status = moves.length < window ? 'sampling' :
    moved >= 3 && span >= 3 && distinct.length >= 3 ? 'mobile' : moved <= 1 && span < 2 ? 'limited' : 'mixed'
  return {from: moves[0].step, last: moves.at(-1).step, attempts: moves.length, moved, span: +span.toFixed(2), status}
}

export function spatialInputs(memory, view) {
  const {steps} = memory
  const state = continuous(memory.mobility, view, steps) ? memory.mobility : undefined
  const {levels, lanes} = profile(view)
  const inputs = ['levels=' + levels, 'lanes=' + lanes]
  const prior = [2, 4, 6].map(delta => {
    const seen = state?.look[(turn(view.yaw) + delta) % 8]
    return seen?.cell === cell(view.pos) && steps - seen.step < glimpseLife ? seen.center : '?'
  }).join('')
  if (prior !== '???') inputs.push('glimpses=' + prior)
  if (Number.isFinite(view.pitch) && view.pitch !== 0) {
    const tilt = Math.abs(view.pitch) === 90 ? view.pitch : view.pitch > 0 ? 'upward' : 'downward'
    inputs.push('pitch=' + tilt)
  }
  const vertical = verticalSight(state?.vertical, view, steps)
  if (vertical) inputs.push('vertical=' + (vertical.up?.center ?? '?') + (vertical.down?.center ?? '?'))
  const recent = recall(state, steps)
  if (recent) {
    inputs.push('movement=' + recent.status, 'reach=' + Math.min(4, Math.floor(recent.span)))
    if (recent.attempts >= 3) inputs.push('moving=' + Math.round(3 * recent.moved / recent.attempts))
  }
  return {inputs, recent}
}

// Only an actual change of state gets delayed credit. Center the association
// on the first matching movement, not the later step that confirms the run.
// Spread a fixed total over recent observed changes of any kind. Ordinary
// reward and the measured outcome on each original receipt stay intact.
function associate(memory, state, status, step) {
  const regained = status === 'mobile'
  const onset = state.moves.find(r => r.moved === regained).step
  const eligible = state.trace.filter(r => r.step <= onset && step - r.step <= horizon).slice(-8)
  if (!eligible.length || step - state.paid?.[status] < horizon) return {onset, credits: []}
  const weights = eligible.map(r => (r.shift ? 2 : 1) * Math.exp((r.step - onset) / 8))
  const sum = weights.reduce((a, b) => a + b, 0)
  const amount = regained ? .75 : -.9
  const credits = adjustReturns(memory.model, eligible.map((r, i) => ({
    step: r.step, delta: +(amount * weights[i] / sum).toFixed(4)
  })))
  if (credits.length) (state.paid ??= {})[status] = step
  return {onset, credits}
}

export function breakMobility(memory) {
  if (!memory.mobility) return
  const {history, paid} = memory.mobility
  memory.mobility = {history, paid}
}

// Diary, short films and the public timeline get only a checked span and
// count. Never forward remembered locations, private credits or free text.
export function movementFinding(row) {
  const m = row.mobility
  if (!m || row.interrupted || row.unmeasured || !['walk', 'jump', 'swim'].includes(row.kind) ||
      m.step !== row.step || m.last !== row.step || m.attempts !== window ||
      !Number.isSafeInteger(m.from) || m.from < 1 || row.step - m.from < window - 1 || row.step - m.from >= horizon ||
      !Number.isSafeInteger(m.moved) || m.moved < 0 || m.moved > window ||
      !Number.isFinite(m.span) || m.span < 0 || m.span > 100) return
  const widened = m.status === 'mobile' && m.moved >= 3 && m.span >= 3
  if (!widened && !(m.status === 'limited' && m.moved <= 1 && m.span <= 2)) return
  const span = +m.span.toFixed(2)
  return {widened, from: m.from, moved: m.moved, attempts: window, span}
}

export function noteMobility(memory, before, entry, after) {
  const {step} = entry
  if (entry.interrupted || !after || !valid(before.pos) || !valid(after.pos) ||
      before.damage || after.damage || entry.damage || entry.beforeDamage || entry.health < 0) {
    breakMobility(memory)
    return
  }
  const old = memory.mobility
  const state = memory.mobility = continuous(old, before, step - 1) ? old :
    {history: old?.history ?? [], paid: old?.paid, moves: [], trace: [], look: {}}
  state.step = step
  state.pos = after.pos.slice()
  const prior = verticalSight(state.vertical, before, step - 1)
  state.vertical = verticalSight(prior, after, step)
  for (const view of [before, after]) {
    if ((view.pitch ?? 0) !== 0) continue
    const center = profile(view).lanes[1]
    state.look[turn(view.yaw)] = {step, cell: cell(view.pos), center}
  }
  state.moves = state.moves.filter(r => step - r.step < horizon)
  state.trace = state.trace.filter(r => step - r.step <= horizon)
  if (step - state.confirmed >= horizon) {
    delete state.status
    delete state.confirmed
    state.trace = []
  }
  if (entry.unmeasured || entry.decision?.safety) return
  // An unfinished jump can look like upward travel. Wait for measurements
  // taken on the ground or in a medium where vertical travel persists.
  const stable = v => v.wet || v.grounded !== false
  if (!stable(before) || !stable(after)) return
  const shift = distance(before.pos, after.pos)
  // An intentional hop in place is not an attempt to travel.
  const movement = ['walk', 'jump', 'swim'].includes(entry.kind) && !entry.key?.startsWith('jump still · ')
  // A settled displacement used in the measurement can also receive
  // credit, even when a cue drew attention. A sighting or hit alone
  // supplies no movement evidence. Emergency actions are excluded above.
  if ((entry.effect || shift >= .4) && (movement || !entry.decision?.encounter)) {
    state.trace.push({step, shift: shift >= .4})
  }
  if (!movement) return
  state.moves = [...state.moves.slice(1 - window), {step, moved: shift >= .6, from: before.pos.slice(), to: after.pos.slice()}]
  const summary = recall(state, step)
  const {status} = summary
  if (status !== 'limited' && status !== 'mobile') return
  if (state.status && status !== state.status) {
    if (summary.from <= state.history.at(-1)?.step) return
    const {onset, credits} = associate(memory, state, status, step)
    const change = {step, ...summary, onset, credits, evidence: state.moves.map(r => r.step)}
    entry.mobility = change
    state.history = [...state.history.slice(-5), change]
    state.trace = []
  }
  state.status = status
  state.confirmed = step
}
