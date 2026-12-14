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

// Only the extra free draws triggered by staying in one place use this
// distribution. Weight by the variance of the predicted binary outcome.
// Averaging per verb keeps a large pool of targets from dominating a draw.
export function sampleUncertain(pools, fraction) {
  const candidates = []
  let total = 0
  for (const pool of pools) {
    for (const option of pool) {
      const p = option.rate
      total += p * (1 - p) / pool.length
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
  const held = new Set(state.held.filter(recent).map(row => row.name))
  const returning = gains.filter(name => !before.inventory[name] && held.has(name))
  const fresh = gains.some(name => !before.inventory[name] && !held.has(name))
  const names = new Set([...Object.keys(before.inventory), ...Object.keys(after.inventory)])
  state.held = state.held.filter(row => recent(row) && !names.has(row.name))
  for (const name of names) state.held.push({name, step: entry.step})
  state.held = state.held.slice(-256)

  const edit = entry.effect && change(action)
  let returnOf
  if (edit) {
    // A requested placement alone is insufficient. Use the server event or
    // a matching surface visible at the destination after the action.
    const confirmed = action.kind === 'mine' || (action.placed?.name === edit.name &&
      position(action.placed.pos) && here(action.placed.pos, edit.pos)) ||
      after.blocks.some(b => b.name === edit.name && here(edit.pos, b.pos))
    if (confirmed) {
      returnOf = previousChange(memory, action, entry.step)
      state.edits = state.edits.filter(row => recent(row) && !here(row.pos, edit.pos))
      state.edits.push({...edit, step: entry.step})
    }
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
