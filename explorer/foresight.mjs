// Predict the next observation from a bounded window of real transitions.
// Keys are opaque identities. There is no initial table, action preference,
// lookup of a surface's properties, generated experience or reward here.
import { context, unfinished } from './inquiry.mjs'
import { relativeTarget } from './mobility.mjs'

const horizon = 12
const outcomes = ['gain', 'discovery', 'movement', 'effect']
const position = p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const validKey = key => typeof key === 'string' && key.length <= 144 && /^[a-z][a-z0-9 _·°,.[\]-]*$/.test(key)
const keyOf = signature => signature.slice(signature.indexOf('|') + 1)
const round = n => +n.toFixed(3)

function signature(view, {key, action}) {
  if (!validKey(key) || !position(view?.pos) || !Array.isArray(view.blocks)) return
  const tilt = view.pitch === 90 ? 'u' : view.pitch === -90 ? 'd' : 'l'
  const target = action?.target
  const geometry = position(target?.pos) ? relativeTarget(view, target) : '-'
  return context(view) + '/' + tilt + '/' + geometry + '|' + key
}

function stateOf(memory) {
  const s = memory.foresight
  if (s?.version === 1 && s.table && s.pairs && Number.isSafeInteger(s.through)) return s
}

function append(table, key, step, fields) {
  // Flags are compact because this whole checkpoint is written each step.
  const rows = table[key] ??= []
  rows.push([step, fields])
  if (rows.length > horizon) rows.shift()
}

function prune(table, limit) {
  const keys = Object.keys(table)
  if (keys.length <= limit) return
  // A run of one-off combinations should not immediately erase a skill.
  // Repeated evidence gets a finite retention advantage, never immunity.
  const last = k => table[k].at(-1)[0] + limit * Math.min(3, table[k].length - 1)
  delete table[keys.reduce((a, b) => last(a) < last(b) ? a : b)]
}

function seen(view, label) {
  return view.blocks?.some(b => b.name === label) || view.drops?.some(d => d.name === label) ||
    view.creatures?.some(e => e.name === label) || (view.inventory?.[label] ?? 0) > 0
}

const stable = v => v.wet || v.grounded !== false
const join = (a, b) => a + '>' + b
const flags = {gain: 1, discovery: 2, movement: 4, effect: 8, harm: 16, unknown: 32}
const count = (rows, flag) => rows.filter(([, fields]) => fields & flag).length

export function breakWorld(memory) {
  if (memory.foresight) delete memory.foresight.previous
}

function contiguous(last, step, view) {
  return last?.step === step - 1 && !view.damage && position(last.to) && position(view.pos) &&
    distance(last.to, view.pos) < .6
}

// An action that was attempted and refused is data. An action that never
// reached the world has no effect label. An injury is observable either way.
export function observeWorld(memory, before, choice, entry, after) {
  const {step} = entry
  if (!Number.isSafeInteger(step) || step < (memory.model?.start ?? 1)) return
  const state = stateOf(memory) ?? (memory.foresight = {version: 1, through: 0, table: {}, pairs: {}})
  if (step <= state.through) return
  const last = state.previous
  state.through = step
  breakWorld(memory)
  const current = signature(before, choice)
  if (!current || (entry.key && entry.key !== choice.key)) return
  const hurt = entry.result === 'death' || entry.damage > 0 || entry.health < 0 ||
    after?.damage > 0 || after?.health < before.health
  const measured = position(after?.pos) && !entry.interrupted && !entry.unmeasured &&
    !unfinished(entry.result) && typeof entry.effect === 'boolean'
  if (!measured && !hurt) return

  const gains = measured ? Object.keys(after.inventory ?? {}).filter(k =>
    after.inventory[k] > (before.inventory?.[k] ?? 0)) : []
  const moved = measured && stable(before) && stable(after) && distance(before.pos, after.pos) >= .6
  const discovery = measured && (entry.newRegion || entry.newGrid ||
    entry.first?.some(k => !seen(before, k) && seen(after, k)))
  const fields = (hurt ? flags.harm : 0) | (measured ?
    (gains.length ? flags.gain : 0) | (discovery ? flags.discovery : 0) |
    (moved ? flags.movement : 0) | (entry.effect ? flags.effect : 0) : flags.unknown)
  append(state.table, current, step, fields)
  prune(state.table, 128)

  // Track even unsuccessful pairs, preventing selection on successes alone.
  // Repeated identical controls, involuntary reactions, reversals and jumps
  // that end at their starting point cannot establish a useful sequence.
  if (!measured || entry.beforeDamage || before.damage || entry.decision?.safety || entry.decision?.encounter) return
  const undo = entry.feedback?.returnOf || entry.feedback?.returning?.length
  if (contiguous(last, step, before) && keyOf(last.signature) !== choice.key) {
    const pair = join(last.signature, current)
    const gain = gains.some(k => after.inventory[k] > (last.inventory?.[k] ?? 0))
    const progress = moved && stable(last) && distance(last.from, after.pos) >= .6
    const interaction = entry.effect && !!choice.action?.target
    const result = hurt || undo ? 0 : (gain ? flags.gain : 0) | (discovery ? flags.discovery : 0) |
      (progress ? flags.movement : 0) | (interaction ? flags.effect : 0)
    append(state.pairs, pair, step, result)
    prune(state.pairs, 64)
  }
  if (!hurt && !undo) state.previous = {step, signature: current, from: before.pos.slice(), to: after.pos.slice(),
    wet: before.wet, grounded: before.grounded, inventory: {...before.inventory}}
}

function summary(pair, rows) {
  if (rows.length < 3) return
  const outcome = outcomes.find(k => (rows.at(-1)[1] & flags[k]) && count(rows, flags[k]) >= .75 * rows.length)
  if (!outcome) return
  const evidence = rows.filter(([, bits]) => bits & flags[outcome]).map(([step]) => step)
  const end = evidence.at(-1)
  return {keys: pair.split('>').map(keyOf), steps: [end - 1, end], attempts: rows.length,
    successes: evidence.length, outcome, evidence}
}

export function learnedSkills(memory) {
  const pairs = stateOf(memory)?.pairs ?? {}
  return Object.entries(pairs).map(([pair, rows]) => summary(pair, rows)).filter(Boolean)
    .sort((a, b) => b.steps[1] - a.steps[1])
}

// Derive the starts index once per decision. It lives only in RAM and is
// discarded when the checkpoint object goes out of scope or advances.
const starts = new WeakMap()
function startingSkills(state) {
  const cached = starts.get(state)
  if (cached?.through === state.through) return cached.index
  const index = new Map()
  for (const pair of Object.keys(state.pairs)) {
    const match = summary(pair, state.pairs[pair])
    if (!match) continue
    const key = pair.slice(0, pair.indexOf('>'))
    const best = index.get(key)
    if (!best || match.successes > best.successes) index.set(key, match)
  }
  starts.set(state, {through: state.through, index})
  return index
}

function skillFor(state, view, current) {
  if (view.damage) return
  if (contiguous(state.previous, state.through + 1, view)) {
    const pair = join(state.previous.signature, current)
    const match = summary(pair, state.pairs[pair] ?? [])
    if (match) return {...match, phase: 'continue'}
  }
  // Only a candidate that actually exists here can match the first half.
  // The second half must be queried again after a fresh observation.
  const best = startingSkills(state).get(current)
  if (best) return {...best, phase: 'start', keys: [...best.keys], steps: [...best.steps], evidence: [...best.evidence]}
}

export function recallSkill(memory, view, option) {
  const state = stateOf(memory)
  const current = signature(view, option)
  if (state && current) return skillFor(state, view, current)
}

export function forecast(memory, view, option) {
  const state = stateOf(memory)
  if (!state) return
  const current = signature(view, option)
  const rows = current && state.table[current]
  if (!rows?.length) return
  const n = rows.length, measured = n - count(rows, flags.unknown)
  const rate = (flag, samples = measured) => round((1 + count(rows, flag)) / (2 + samples))
  const skill = skillFor(state, view, current)
  // Confidence expresses support, not certainty or a guaranteed outcome.
  // Hazard-only samples leave each unobserved outcome at the neutral prior.
  return {n, measured, effect: rate(flags.effect), gain: rate(flags.gain), discovery: rate(flags.discovery),
    movement: rate(flags.movement), harm: rate(flags.harm, n), confidence: round(n / (n + 4)),
    evidence: rows.map(([step]) => step), ...(skill ? {skill} : {})}
}
