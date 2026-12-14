// A private trace of positions Pip actually occupied. It describes changes
// in observed range, never the shape of unseen terrain or a way through it.
import { relativeTarget } from './mobility.mjs'
import { unfinished } from './inquiry.mjs'

const valid = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)
const settled = view => view.wet || view.grounded !== false
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const historyLimit = 512, recent = 12, warmup = 48, trialLength = 6

export function breakReach(memory) {
  const s = memory.reach
  if (!s) return
  s.moves = []
  delete s.summary
  delete s.pending
  delete s.last
}

// On the first decision of a test, rotate through experiments that are
// available now. The same network and sampler still pick the actual action.
// Equivalent targets use observed geometry. No direction or verb is preferred.
const signature = (view, option) => option.key + '|' +
  (option.action.target ? relativeTarget(view, option.action.target) : '-')

export function rangeOptions(memory, view, pools) {
  const s = memory.reach
  if (!s?.summary?.plateau || s.pending) return pools
  const used = new Set(s.trials.map(t => t.signature))
  const fresh = pools.map(pool => pool.filter(o => !used.has(signature(view, o)))).filter(pool => pool.length)
  return fresh.length ? fresh : pools
}

export function recordReach(memory, before, choice, row, after) {
  const step = row.step
  if (!Number.isSafeInteger(step) || step < (memory.model?.start ?? 1)) return
  const s = memory.reach ??= {through: 0, points: [], moves: [], trials: []}
  if (step <= s.through) return
  if (step > s.through + 1) breakReach(memory)
  s.through = step
  if (!after || !valid(before?.pos) || !valid(after.pos) || row.interrupted || row.result === 'death' ||
      row.damage || row.beforeDamage || row.health < 0 || before.damage || after.damage || after.health < before.health) {
    breakReach(memory)
    return
  }
  if (s.last && distance(s.last, before.pos) >= .6) breakReach(memory)
  s.last = after.pos.slice()
  if (s.pending && (step - s.pending.start >= 48 || s.pending.goal !== choice.goal?.start)) delete s.pending
  if (row.decision?.safety || row.decision?.encounter) { delete s.pending; return }
  if (row.unmeasured || unfinished(row.result) || typeof row.effect !== 'boolean' ||
      !settled(before) || !settled(after)) {
    delete s.pending
    return
  }

  const pos = after.pos.slice()
  const ready = s.points.length >= warmup
  // Leave out the approach so a succession of tiny steps can still
  // register as new ground. The reference includes earlier nontravel steps.
  const outside = ready && !s.points.slice(0, -recent).some(p => distance(p, pos) < 1.5)
  s.points = [...s.points.slice(1 - historyLimit), pos]
  if (!ready) return
  const action = choice.action
  const moved = distance(before.pos, pos) >= .6
  const attempt = (['walk', 'jump', 'swim'].includes(action?.kind) && action.direction !== 'still') ||
    (action?.motion && action.motion.direction !== 'still')
  const expanded = !!attempt && outside && distance(before.pos, pos) >= .05 &&
    !s.moves.slice(-recent).some(r => r.newPosition && distance(r.newPosition, pos) < 1.5)
  if (row.decision?.rangeTest && !s.pending && s.summary?.plateau) {
    s.pending = {start: step, goal: choice.goal.start, signature: signature(before, choice), attempts: 0}
  }
  if (!attempt) return
  s.moves = [...s.moves.slice(-47), {step, moved, expanded, ...(expanded ? {newPosition: pos} : {})}]
  const n = s.moves.length, farther = s.moves.filter(r => r.expanded).length
  s.summary = {from: s.moves[0].step, through: step, attempts: n, moved: s.moves.filter(r => r.moved).length,
    expanded: farther, plateau: n >= 24 && !farther}
  if (s.pending) {
    s.pending.attempts++
    if (expanded || s.pending.attempts >= trialLength) {
      const trial = {...s.pending, end: step, expanded}
      s.trials = [...s.trials.slice(-15), trial]
      row.rangeTrial = {start: trial.start, attempts: trial.attempts, expanded}
      delete s.pending
    }
  }
  return {expanded}
}
