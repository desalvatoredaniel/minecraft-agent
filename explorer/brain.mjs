// A small action-value network, trained online. The observation encoder is
// sparse, so inference and SGD touch only the active input rows. The two
// auxiliary outputs predict immediate effects and inventory gains.
import { randomBytes } from 'node:crypto'

const INPUTS = 512, HIDDEN = 24, OUTPUTS = 3
const HEAD = INPUTS * HIDDEN
const SIZE = HEAD + HIDDEN * OUTPUTS
const REPLAY = 128
const clamp = n => Math.max(-1, Math.min(1, n))
const pack = weights => Buffer.from(weights.buffer).toString('base64')

// Save the exploration generator alongside the network. Reloading the same
// notebook before an action produces exactly the same experiment.
export function random(model) {
  let n = model.seed
  n ^= n << 13
  n ^= n >>> 17
  n ^= n << 5
  model.seed = n >>> 0
  return model.seed / 4294967296
}

export function freshModel(start = 1, seed = randomBytes(4).readUInt32LE()) {
  const model = {format: 1, objective: 2, start, trained: 0, seed: (seed >>> 0) || 1, weights: '', replay: [], seen: []}
  const weights = new Float32Array(SIZE)
  // Break symmetry in the hidden layer. All output weights start at zero.
  for (let i = 0; i < HEAD; i++) weights[i] = (random(model) - .5) * .42
  model.weights = pack(weights)
  return model
}

// The original distance-heavy returns are on a different scale. Keep the
// learned representation and both outcome predictors when changing objectives.
export function curiosity(model, step) {
  if (model.objective === 2) return
  const weights = unpack(model)
  weights.fill(0, HEAD, HEAD + HIDDEN)
  model.weights = pack(weights)
  model.replay = []
  model.objective = 2
  model.revised = step
}

export function unpack(model) {
  const bytes = Buffer.from(model.weights, 'base64')
  if (model.format !== 1 || !Number.isSafeInteger(model.trained) || model.trained < 0 ||
      !Number.isSafeInteger(model.start) || model.start < 1 || !Number.isSafeInteger(model.seed) || !model.seed ||
      !Array.isArray(model.replay) || model.replay.length > REPLAY || !Array.isArray(model.seen) ||
      bytes.byteLength !== SIZE * 4) throw Error('Invalid model checkpoint in Memory.md')
  const params = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))
  if (!params.every(Number.isFinite)) throw Error('Non-finite weights in Memory.md')
  return params
}

// Hash opaque categorical features into a fixed input space. No vocabulary
// or embeddings are loaded. The first slots are reserved for the controls.
export function encode(kind, attributes) {
  const kinds = ['walk', 'jump', 'swim', 'turn', 'mine', 'place', 'pickup', 'craft']
  // Later motor controls get an opaque hashed input so existing checkpoints
  // keep exactly the same eight dedicated indices and remaining hash space.
  if (!kinds.includes(kind)) attributes = ['control=' + kind, ...attributes]
  const features = new Set([0, 1 + kinds.indexOf(kind)])
  for (const text of attributes) {
    let hash = 2166136261
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
    features.add(9 + (hash >>> 0) % (INPUTS - 9))
  }
  return [...features]
}

function forward(weights, inputs) {
  const hidden = new Float64Array(HIDDEN)
  for (const index of inputs) {
    for (let j = 0; j < HIDDEN; j++) hidden[j] += weights[index * HIDDEN + j]
  }
  for (let j = 0; j < HIDDEN; j++) hidden[j] = Math.tanh(hidden[j])
  const out = [0, 0, 0]
  for (let k = 0; k < OUTPUTS; k++) {
    for (let j = 0; j < HIDDEN; j++) out[k] += hidden[j] * weights[HEAD + k * HIDDEN + j]
  }
  for (const k of [1, 2]) out[k] = 1 / (1 + Math.exp(-out[k]))
  return {hidden, out}
}

export function predict(weights, inputs) {
  const [value, effect, gain] = forward(weights, inputs).out
  return {value, effect, gain}
}

function update(weights, sample, returnsOnly = false) {
  const {x, value, effect, gain} = sample
  const {hidden, out} = forward(weights, x)
  // Huber loss for return, binary cross-entropy for immediate outcomes.
  const delta = [clamp(value - out[0]), returnsOnly || sample.unmeasured ? 0 : .55 * (effect - out[1]),
    returnsOnly ? 0 : .55 * (gain - out[2])]
  for (let j = 0; j < HIDDEN; j++) {
    let gradient = 0
    for (let k = 0; k < OUTPUTS; k++) {
      const i = HEAD + k * HIDDEN + j
      gradient += delta[k] * weights[i]
      weights[i] += .023 * delta[k] * hidden[j]
    }
    const step = .009 * gradient * (1 - hidden[j] ** 2)
    for (const index of x) weights[index * HIDDEN + j] += step
  }
}

// A longer trace for injury and death teaches the decisions leading into
// trouble, including actions completed before the first sign of damage.
export function train(model, inputs, outcome) {
  const {reward, effect, gain, terminal = false, harm = false} = outcome
  const weights = unpack(model)
  const sample = {x: inputs, value: reward, effect: +effect, gain: +gain, terminal,
    step: outcome.step, night: outcome.night, harm}
  if (outcome.unmeasured) sample.unmeasured = true
  const replay = model.replay
  for (let age = 1; age <= (harm ? 8 : 2); age++) {
    const prev = replay.at(-age)
    if (!prev || prev.terminal) break
    prev.value += reward * (harm ? .76 : .55) ** age
    update(weights, prev)
  }
  replay.push(sample)
  if (replay.length > REPLAY) replay.shift()
  for (let i = 0; i < 12; i++) update(weights, replay[Math.floor(random(model) * replay.length)])
  update(weights, sample)
  model.weights = pack(weights)
  model.trained++
}

export function breakSequence(model) {
  if (model.replay.length) model.replay.at(-1).terminal = true
}

// Delayed mobility is evidence about return only. Do not resample the
// effect or inventory labels, touch a previous life, or count new actions.
export function adjustReturns(model, credits) {
  const since = model.replay.findLastIndex(r => r.terminal || r.harm) + 1
  const eligible = new Map(model.replay.slice(since).filter(r => !r.unmeasured).map(r => [r.step, r]))
  const applied = []
  const weights = unpack(model)
  for (const {step, delta} of credits) {
    const sample = eligible.get(step)
    if (!sample || !Number.isSafeInteger(step) || step < model.start || !Number.isFinite(delta) || !delta) continue
    sample.value += delta
    update(weights, sample, true)
    applied.push({step, delta})
    eligible.delete(step)
  }
  if (applied.length) model.weights = pack(weights)
  return applied
}

// A delayed, independently confirmed event updates its original action.
// It is not an additional training example or an invented outcome.
export function reinforce(model, step, bonus) {
  const sample = model.replay.find(r => r.step === step)
  if (!sample) return false
  sample.value += bonus
  const weights = unpack(model)
  for (let i = 0; i < 3; i++) update(weights, sample)
  model.weights = pack(weights)
  return true
}

// A day normally outlasts the short action buffer. Use the most recent
// return if an experience is still there, otherwise its saved final return.
export function rehearse(model, steps, saved = []) {
  const byStep = new Map([...saved, ...model.replay].map(r => [r.step, r]))
  const samples = [...new Set(steps)].map(step => byStep.get(step)).filter(r => r &&
    Number.isSafeInteger(r.step) && r.step >= model.start && Number.isFinite(r.value) &&
    [0, 1].includes(r.effect) && [0, 1].includes(r.gain) && Array.isArray(r.x) && r.x.length &&
    r.x.every(i => Number.isSafeInteger(i) && i >= 0 && i < INPUTS))
  if (!samples.length) return 0
  const weights = unpack(model)
  for (const row of samples) update(weights, row)
  model.weights = pack(weights)
  return samples.length
}
