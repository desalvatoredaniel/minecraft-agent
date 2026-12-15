// Short-term memory of confirmed changes. The same amount of inventory
// returning, or a familiar surface being restored, carries less new evidence.
// No material names, recipes, protected structures or forbidden moves.
const horizon = 64
const position = value => Array.isArray(value) && value.length === 3 && value.every(Number.isSafeInteger)
const here = (a, b) => a.every((n, i) => n === b[i])

// Smoothed frequency from Pip’s own attempts since training began. One
// pseudocount on each side starts every unknown action at the same value.
export function effectRate(since) {
  if (!Number.isSafeInteger(since?.attempts) || since.attempts < 1 ||
      !Number.isSafeInteger(since.effects) || since.effects < 0 || since.effects > since.attempts) return .5
  return (since.effects + 1) / (since.attempts + 2)
}

// Count practice with a control across targets. Estimate its duration
// only from the same action key. An unfamiliar target inherits no delay.
export function recentEffort(memory, option) {
  let uses = 0, timed = 0, ms = 0
  for (const row of memory?.experience?.timings ?? []) {
    const age = memory.steps - row.step
    if (!Number.isSafeInteger(age) || age < 0 || age >= horizon || row.kind !== option.action.kind ||
        !Number.isSafeInteger(row.ms) || row.ms < 1 || row.ms > 16000) continue
    uses++
    if (row.key === option.key) { timed++; ms += row.ms }
  }
  return {uses, timed, meanMs: timed ? Math.round(ms / timed) : 0}
}

// Only the extra free draws triggered by staying in one place use this
// distribution. Mixed outcomes alone need not imply a lack of evidence.
// Discount recent practice and time spent, with a one-second floor so
// cheap clicks don't take over. Average per control before sampling.
export function sampleUncertain(pools, fraction, memory = undefined) {
  const candidates = []
  let total = 0
  for (const pool of pools) {
    for (const option of pool) {
      const p = option.rate
      const {uses, meanMs} = recentEffort(memory, option)
      const weight = p * (1 - p) / (3 + uses) / Math.max(1, meanMs / 1000)
      total += weight / pool.length
      candidates.push({option, end: total})
    }
  }
  const draw = fraction * total
  return (candidates.find(c => draw < c.end) ?? candidates.at(-1)).option
}

function change(action) {
  const {kind, item, target} = action
  if (!position(target?.pos)) return
  if (kind === 'mine') return {kind, pos: target.pos, name: target.name}
  if (kind === 'place' && position(target.face)) {
    return {kind, pos: target.pos.map((n, i) => n + target.face[i]), name: item}
  }
}

// Only accept a response for this face. An explicit server observation
// takes precedence over a later glimpse of the same position.
export function placementLabel(action, after) {
  const target = change(action)
  if (target?.kind !== 'place') return
  const observed = action.placed ?? after.blocks.find(b => here(target.pos, b.pos))
  if (position(observed?.pos) && here(target.pos, observed.pos)) return observed.name
}

export function previousChange(memory, action, step = memory.steps + 1) {
  if (!memory.experience?.edits.length) return
  const next = change(action)
  if (!next) return
  const old = memory.experience.edits.findLast(row => here(row.pos, next.pos))
  if (old && old.kind !== next.kind && old.name === next.name && step > old.step && step - old.step <= horizon) return old.step
}

// Duration is observed only after the action. Ignore the inter-action pause,
// unavailable timings and extreme stalls. The cost is small and saturates.
export function feedback(memory, before, choice, entry, after, gains, safety = false) {
  const {action, elapsedMs} = choice
  const state = memory.experience ??= {held: [], edits: []}
  const recent = row => entry.step - row.step <= horizon
  // Exclude forced responses. Voluntary trials, studies and goals can
  // inform later sampling, never the outcome of the current decision.
  if (!safety && !choice.decision?.safety && !choice.decision?.encounter &&
      Number.isSafeInteger(elapsedMs) && elapsedMs > 0 && elapsedMs <= 16000) {
    const timing = {step: entry.step, kind: action.kind, key: entry.key, ms: elapsedMs}
    state.timings = [...(state.timings ?? []).filter(t => entry.step - t.step < horizon), timing].slice(-horizon)
  }
  const held = new Set(state.held.filter(recent).map(row => row.name))
  const returning = gains.filter(name => !before.inventory[name] && held.has(name))
  const fresh = gains.some(name => !before.inventory[name] && !held.has(name))
  const names = new Set([...Object.keys(before.inventory), ...Object.keys(after.inventory)])
  state.held = state.held.filter(row => recent(row) && !names.has(row.name))
  for (const name of names) state.held.push({name, step: entry.step})
  state.held = state.held.slice(-256)

  // learn() has already checked the exact destination and label before
  // treating a placement as a successful edit.
  const edit = entry.effect && change(action)
  let returnOf
  if (edit) {
    returnOf = previousChange(memory, action, entry.step)
    state.edits = state.edits.filter(row => recent(row) && !here(row.pos, edit.pos))
    state.edits.push({...edit, step: entry.step})
  }
  // Invalidate changed labels, including changes made outside this action.
  // An unseen position might just be behind us. Absence is not an observation.
  const exposed = new Map(after.blocks.map(b => [b.pos.join(), b.name]))
  state.edits = state.edits.filter(row => recent(row) &&
    (!exposed.has(row.pos.join()) || (row.kind === 'place' && exposed.get(row.pos.join()) === row.name)))

  const cost = !safety && Number.isFinite(elapsedMs) && elapsedMs > 0 ?
    +Math.min(.18, Math.max(0, elapsedMs - 1000) * .00003).toFixed(3) : 0
  if (cost || returning.length || returnOf) entry.feedback = {returnOf, returning, cost}
  if (Number.isSafeInteger(elapsedMs) && elapsedMs >= 0) entry.elapsedMs = elapsedMs
  return {fresh, returnOf, cost}
}
