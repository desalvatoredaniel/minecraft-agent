import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { adjustReturns, encode, freshModel, train, unpack } from './brain.mjs'
import { spatialInputs, profile, relativeTarget } from './mobility.mjs'
import { choose, learn, newMemory } from './mind.mjs'
import { sunrise, reviewText } from './review.mjs'
import { openVault } from './vault.mjs'
import { movementChange, movementLine } from '../watch/hud.js'

const cell = (x, y, z, distance, face = [0, 0, 1]) => ({name: 'opaque', pos: [x, y, z], distance, face})
const view = (extra = {}) => ({pos: [.5, 2, .5], health: 20, yaw: 0, grounded: true, wet: false,
  inventory: {}, blocks: [], drops: [], ...extra})
const target = cell(0, 1, 0, 1.8, [0, 1, 0])
function pick(m, v, kind) {
  for (let i = 0; i < 500; i++) {
    const c = choose(m, v)
    if (c.action.kind === kind) return c
  }
  throw Error('No free sample')
}

// Simulate observations in isolation. Each choice still traverses learn(),
// the regular return trace, replay, and optionally the real vault writer.
function series(m = newMemory(23), start = view(), vault = undefined) {
  let here = start
  const step = (kind = 'walk', dx = 0, dy = 0, result = 'Held movement controls', extra = {}) => {
    const before = here
    const after = {...before, pos: [before.pos[0] + dx, before.pos[1] + dy, before.pos[2]], ...extra}
    const control = kind === 'turn' && extra.yaw !== undefined
      ? {action: {kind, degrees: extra.yaw - before.yaw}, key: 'turn ' + (extra.yaw - before.yaw) + '°'}
      : kind === 'turn' && extra.pitch !== undefined
        ? {action: {kind, pitch: extra.pitch}, key: extra.pitch > 0 ? 'turn up' : extra.pitch < 0 ? 'turn down' : 'turn level'}
        : {action: {kind, target}, key: kind + ' opaque'}
    const c = {...control, inputs: encode(kind, []), reason: 'test', decision: {trained: m.model.trained, focus: 'balanced'}}
    learn(m, before, c, result, result === 'death' || result === 'interrupted' ? null : after)
    if (vault) vault.record(m, before, c, after)
    here = after
    return m.recent.at(-1)
  }
  const run = (n, dx, kind = 'walk') => { for (let i = 0; i < n; i++) step(kind, dx) }
  return {m, step, run, now: () => here, evidence: () => spatialInputs(m, here).recent}
}

test('only first hits, relative height, lane and face enter spatial observations', () => {
  const a = view({blocks: [target, cell(0, 2, -2, 1.7), cell(-1, 3, -2, 2.5), cell(3, 3, -4, 5)]})
  const p = profile(a)
  assert.equal(p.levels, '112?')
  assert.equal(p.lanes, '213')
  const shifted = {...a, pos: [-12.5, -2, -2.5], blocks: a.blocks.map(b => ({...b, name: 'another',
    pos: [b.pos[0] - 13, b.pos[1] - 4, b.pos[2] - 3]}))}
  assert.deepEqual(profile(shifted), p)
  assert.equal(relativeTarget(a, target), relativeTarget(shifted, shifted.blocks[0]))
  assert.notEqual(relativeTarget(a, target), relativeTarget(a, cell(0, 1, -1, 1.8, [0, 1, 0])))
  assert.notEqual(relativeTarget(a, target), relativeTarget(a, {...target, face: [0, -1, 0]}))
  assert.deepEqual(profile(view()), {levels: '????', lanes: '???'})
  const one = view({blocks: [target]})
  const other = view({blocks: [target, cell(0, 3, -3, 2.8)]})
  assert.notDeepEqual(pick(newMemory(4), one, 'walk').inputs, pick(newMemory(4), other, 'walk').inputs)
  assert.equal(pick(newMemory(3), one, 'mine').action.target, target)
  assert.ok(spatialInputs(newMemory(1), a).inputs.every(x => !x.includes('opaque')))
})

test('turning recalls a glimpse at the same spot, then forgets it with movement, time or lost contact', () => {
  const s = series(newMemory(7), view({blocks: [cell(0, 2, -1, 1)]}))
  s.step('turn', 0, 0, 'Turned', {yaw: 90, blocks: []})
  const glimpse = v => spatialInputs(s.m, v).inputs.some(k => k === 'glimpses=??1')
  assert.ok(glimpse(s.now()))
  assert.ok(!glimpse({...s.now(), pos: [1.6, 2, .5]}))
  s.run(24, 0, 'turn')
  assert.ok(!glimpse(s.now()))
  s.step('turn', 0, 0, 'interrupted')
  assert.ok(spatialInputs(s.m, s.now()).inputs.every(x => !x.startsWith('glimpses=')))
})

test('vertical glimpses retain only the nearest observed distance in the current column, independent of yaw', () => {
  const s = series(newMemory(8), view({pos: [-.3, 2, 1.5], blocks: [cell(-1, 2, 0, 1)]}))
  const inputs = () => spatialInputs(s.m, s.now()).inputs
  const overhead = cell(-1, 6, 1, 2.4, [0, -1, 0])
  s.step('turn', 0, 0, 'Looked straight up', {pitch: 90, blocks: [
    cell(0, 4, 1, 1), cell(-1, 4, 0, 1), cell(-1, 1, 1, 1.9), cell(-1, 8, 1, 4.4), overhead
  ]})
  assert.ok(inputs().includes('pitch=90'))
  assert.ok(inputs().includes('vertical=2?'))
  s.step('turn', 0, 0, 'Looked straight down', {pitch: -90, blocks: [cell(-1, 1, 1, 1.6)]})
  assert.ok(inputs().includes('pitch=-90'))
  assert.ok(inputs().includes('vertical=21'))
  s.step('use', 0, 0, 'No visible response', {pitch: 32, blocks: [cell(-1, 3, -2, 3)]})
  assert.ok(inputs().includes('pitch=upward'))
  s.step('turn', 0, 0, 'Turned', {pitch: 0, yaw: 90, blocks: []})
  assert.deepEqual(inputs(), ['levels=????', 'lanes=???', 'glimpses=??1', 'vertical=21'])
  assert.equal(s.evidence(), undefined)
  const saved = JSON.parse(JSON.stringify(s.m))
  assert.deepEqual(spatialInputs(saved, s.now()).inputs, inputs())
  delete saved.mobility.vertical
  assert.notDeepEqual(pick(s.m, s.now(), 'walk').inputs, pick(saved, s.now(), 'walk').inputs)
  s.step('turn', 0, 0, 'Looked straight up', {pitch: 90, blocks: [cell(-2, 4, 1, 1)]})
  assert.ok(inputs().includes('vertical=?1'))
  s.step('turn', 0, 0, 'Looked straight down', {pitch: -90, blocks: []})
  assert.ok(inputs().every(k => !k.startsWith('vertical=')))
})

test('vertical recall expires per direction and cannot survive leaving the cell, interruptions or death', () => {
  const remembered = () => {
    const s = series()
    s.step('turn', 0, 0, 'Looked straight up', {pitch: 90, blocks: [cell(0, 8, 0, 4.4)]})
    s.step('turn', 0, 0, 'Looked straight down', {pitch: -90, blocks: [target]})
    s.step('turn', 0, 0, 'Looked level', {pitch: 0, blocks: []})
    return s
  }
  const read = s => spatialInputs(s.m, s.now()).inputs.find(k => k.startsWith('vertical='))
  const s = remembered()
  s.run(21, 0, 'turn')
  assert.equal(read(s), 'vertical=31')
  s.run(1, 0, 'turn')
  assert.equal(read(s), 'vertical=?1')
  s.run(1, 0, 'turn')
  assert.equal(read(s), undefined)
  for (const [dx, dy] of [[.51, 0], [0, -.1]]) {
    const moved = remembered()
    moved.step('walk', dx, dy)
    moved.step('walk', -dx, -dy)
    assert.equal(read(moved), undefined)
  }
  for (const reason of ['interrupted', 'death']) {
    const lost = remembered()
    lost.step('turn', 0, 0, reason)
    assert.equal(read(lost), undefined)
  }
})

test('movements alone establish a baseline, with no reward for first readings, ordinary crafting or bouncing', () => {
  const s = series()
  s.run(17, 0, 'turn')
  s.run(11, 0, 'craft')
  assert.equal(s.evidence(), undefined)
  s.run(6, 0)
  assert.deepEqual(s.evidence(), {from: 29, last: 34, attempts: 6, moved: 0, status: 'limited', span: 0})
  assert.equal(s.m.mobility.history.length, 0)
  const fresh = structuredClone(s.m)
  delete fresh.mobility
  assert.notDeepEqual(pick(s.m, s.now(), 'jump').inputs, pick(fresh, s.now(), 'jump').inputs)
  for (let i = 0; i < 24; i++) s.step('jump', i % 2 ? -3.2 : 3.2)
  assert.equal(s.evidence().moved, 6)
  assert.equal(s.evidence().status, 'mixed')
  assert.equal(s.m.mobility.history.length, 0)
  s.run(48, 0, 'craft')
  assert.equal(s.evidence(), undefined)
  s.run(6, 1.5)
  assert.equal(s.evidence().status, 'mobile')
  assert.equal(s.m.mobility.history.length, 0)
})

test('a small diagonal patch like the Day 54 recording never earns a recovery', () => {
  const s = series()
  s.run(6, 0)
  for (let i = 0; i < 12; i++) {
    s.step('jump', 1.4, 1, 'Held movement controls', {pos: [1.9, 3, 1.9]})
    s.step('jump', -1.4, 1, 'Held movement controls', {pos: [.5, 4, .5]})
    s.step('jump', 0, -2, 'Held movement controls', {pos: [1.9, 2, 1.9]})
    s.step('walk', -1.4, 0, 'Held movement controls', {pos: [.5, 2, .5]})
  }
  assert.equal(s.evidence().status, 'mixed')
  assert.equal(s.m.mobility.history.length, 0)
})

test('a later loss and recovery share bounded adjustments across prior choices, including before a long pause in motion', () => {
  const s = series(), m = s.m
  s.run(6, 1.25)
  const old = s.step('use', 0, -1, 'State changed after use')
  const immediate = old.reward
  s.run(18, 0, 'turn')
  const sample = n => m.model.replay.find(r => r.step === n)
  const previous = sample(old.step).value
  s.run(6, 0)
  const [loss] = m.mobility.history
  assert.equal(loss.status, 'limited')
  const hit = loss.credits.find(r => r.step === old.step)
  assert.ok(hit.delta < 0 && loss.step - hit.step > 8)
  assert.equal(sample(old.step).value, previous + hit.delta)
  assert.equal(old.reward, immediate)
  const total = row => row.credits.reduce((n, c) => n + c.delta, 0)
  assert.ok(Math.abs(total(loss) + .9) < .001)
  s.run(13, 0)
  const opened = s.step('use', 0, 0, 'State changed after use')
  s.run(6, 1.5, 'jump')
  const gain = m.mobility.history[1]
  assert.equal(gain.status, 'mobile')
  assert.ok(gain.credits.find(r => r.step === opened.step).delta > 0)
  assert.ok(Math.abs(total(gain) - .75) < .001)
  assert.equal(m.steps, m.model.trained)
  assert.equal(m.steps, m.model.replay.length)
  s.run(6, 0)
  s.run(7, 1.5)
  assert.ok(m.mobility.history.slice(2).every(t => !t.credits.length))
  assert.equal(sample(old.step).value, previous + hit.delta)
  assert.match(movementLine(s.evidence()), /0.6 blocks on 6 of 6/)
  assert.match(movementChange(loss), /narrowed/)
  assert.match(movementChange(gain), /farther/)
})

test('the same freely sampled downward action has the same immediate outcome and can precede either sign of delayed feedback', () => {
  const exercise = limited => {
    const s = series()
    s.run(6, limited ? 0 : 1)
    const before = {...s.now(), blocks: [{...target, pos: [Math.floor(s.now().pos[0]), 1, 0]}]}
    const c = pick(s.m, before, 'mine')
    c.decision.prediction = null
    const after = {...s.now(), pos: [s.now().pos[0], 1, .5]}
    const receipt = learn(s.m, before, c, 'Target changed in view', after)
    series(s.m, after).run(7, limited ? 1.5 : 0)
    const credit = s.m.mobility.history.at(-1).credits.find(r => r.step === receipt.step)
    return {reward: receipt.reward, change: credit.delta}
  }
  const free = exercise(false), confined = exercise(true)
  assert.equal(free.reward, confined.reward)
  assert.ok(free.change < 0 && confined.change > 0)
})

test('a settled move prompted by a sound can share the adjustment it helped establish', () => {
  const s = series()
  s.run(6, 0)
  // Day 59. A turn brought a different surface into view. A later jump
  // during an encounter started a run of wider movement.
  const contact = {source: 'heard', age: 0, offset: 135}
  const look = s.step('turn', 0, 0, 'Turned', {blocks: [target], contact})
  const before = s.now()
  const choice = pick(s.m, before, 'jump')
  assert.ok(choice.decision.encounter && !choice.decision.safety)
  const after = {...before, pos: [1.9, 3, .5], contact: undefined}
  const jump = learn(s.m, before, choice, 'Held movement controls', after)
  const immediate = jump.reward
  const next = series(s.m, after)
  next.run(3, 1.25)
  const event = next.m.mobility.history.at(-1)
  assert.equal(event.status, 'mobile')
  assert.equal(event.onset, jump.step)
  const credit = step => event.credits.find(r => r.step === step)?.delta ?? 0
  assert.ok(credit(look.step) > 0)
  assert.ok(credit(jump.step) > credit(look.step))
  assert.ok(Math.abs(credit(jump.step) + credit(look.step) - .75) < .001)
  assert.equal(jump.reward, immediate)
  assert.equal(next.m.model.trained, next.m.steps)
})

test('controlled vertical travel counts, an airborne jump does not, and harm or a discontinuity cannot produce a recovery', () => {
  const wet = series(newMemory(47), view({wet: true, grounded: false}))
  wet.run(6, 0, 'swim')
  for (let n = 0; n < 6; n++) wet.step('swim', 0, .9)
  assert.equal(wet.evidence().status, 'mobile')
  assert.ok(wet.m.mobility.history.at(-1).credits.length)
  const air = series()
  for (let n = 0; n < 6; n++) {
    air.step('jump', 0, 1, 'Held movement controls', {grounded: false})
    air.step('jump', 0, -1, 'Held movement controls', {grounded: true})
  }
  assert.equal(air.evidence(), undefined)
  for (const cause of ['death', 'interrupted', 'hit', 'offset']) {
    const s = series()
    s.run(6, 0)
    if (cause === 'hit') s.step('walk', 4, 0, 'Held movement controls', {damage: 1, health: 19})
    else if (cause !== 'offset') s.step('jump', 0, 0, cause)
    const resumed = series(s.m, view({pos: [cause === 'offset' ? 50 : .5, 2, .5]}))
    assert.equal(resumed.evidence(), undefined)
    resumed.run(7, 1.5)
    assert.equal(s.m.mobility.history.length, 0)
  }
})

test('delayed returns cannot update an absent, duplicate, stopped or previous-life sample, or auxiliary output weights', () => {
  const model = freshModel(1, 18)
  for (let i = 1; i < 6; i++) train(model, encode('walk', []), {
    step: i, reward: 0, effect: true, gain: false, terminal: i === 2, unmeasured: i === 3})
  const old = structuredClone(model)
  const applied = adjustReturns(model, [1, 2, 3, 4, 4, 7].map(step => ({step, delta: .5})))
  assert.deepEqual(applied, [{step: 4, delta: .5}])
  assert.deepEqual(model.replay.map(r => r.value), [0, 0, 0, .5, 0])
  assert.deepEqual(unpack(model).slice(-48), unpack(old).slice(-48))
  assert.equal(model.seed, old.seed)
  assert.equal(model.trained, 5)
})

test('a real vault restart retains partial evidence, a review links the confirmed event and replay stays bounded', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-movement-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const vault = openVault(root)
  const s = series(newMemory(44), view({day: 2, tick: 100}), vault)
  s.run(6, 1.5)
  s.run(3, 0)
  const next = openVault(root), m = next.load()
  const again = series(m, s.now(), next)
  again.run(3, 0)
  next.show(m, 'Exploring', again.now(), choose(m, again.now()))
  const note = name => fs.readFileSync(path.join(root, name + '.md'), 'utf8')
  assert.match(note('Thinking'), /\*\*Movement\*\* I moved at least 0.6 blocks on 0 of 6/)
  assert.match(note('Learning'), /Later adjustments to .*#Step 6/)
  assert.equal(m.calendar.today.mobility.limited, 1)
  sunrise(m, {...again.now(), day: 3, tick: 1})
  assert.match(reviewText(m.calendar.recent.at(-1)), /My range of movement narrowed 1 time/)
  assert.equal(m.model.trained, 12)
  const stress = series(m, view({pos: again.now().pos}))
  for (let n = 0; n < 10; n++) { stress.run(9, 1); stress.run(9, 0) }
  assert.equal(m.mobility.history.length, 6)
  assert.ok(m.mobility.history.every(r => r.credits.length <= 8))
  assert.ok(m.mobility.trace.length <= 49)
  assert.ok(m.mobility.moves.length <= 6)
  assert.ok(Object.keys(m.mobility.look).length <= 8)
  assert.equal(m.model.replay.length, 128)
  const saved = structuredClone(m)
  assert.deepEqual(choose(m, stress.now()), choose(saved, stress.now()))
})
