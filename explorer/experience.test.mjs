import test from 'node:test'
import assert from 'node:assert/strict'
import { newMemory, choose, learn } from './mind.mjs'
import { encode } from './brain.mjs'
import { effectRate, previousChange, recentEffort, sampleUncertain } from './experience.mjs'

const floor = {name: 'base', pos: [1, 1, 0], face: [0, 1, 0], distance: 2}
const block = {name: 'sample', pos: [1, 2, 0], face: [0, 1, 0], distance: 2}
const carried = {blocks: [floor], inventory: {sample: 1}, drops: [], pos: [0, 2, 0], health: 20, yaw: 0}
const placed = {...carried, blocks: [block], inventory: {}}
const place = {kind: 'place', target: floor, item: block.name}
const mine = {kind: 'mine', target: block}
function attempt(action, elapsedMs = 500) {
  const {kind} = action
  return {action, elapsedMs, key: kind === 'place' ? 'place sample against base' : kind + ' sample',
    decision: {}, inputs: encode(kind, []), reason: 'trial'}
}
const put = m => learn(m, carried, attempt(place), 'Placement observed', placed)
const take = m => learn(m, placed, attempt(mine), 'Target changed in view', carried)

test('extra exploratory draws favor unknown or mixed results, with equal baseline mass per control', () => {
  const unknown = {rate: effectRate(undefined)}, mixed = {rate: effectRate({attempts: 50, effects: 25})}
  const no = {rate: effectRate({attempts: 118, effects: 0})}
  const yes = {rate: effectRate({attempts: 118, effects: 118})}
  const count = pools => {
    const counts = new Map()
    for (let i = 0; i < 1000; i++) {
      const trial = sampleUncertain(pools, (i + .5) / 1000)
      counts.set(trial, (counts.get(trial) || 0) + 1)
    }
    return counts
  }
  const balanced = count([[unknown], Array(32).fill(mixed)])
  assert.equal(balanced.get(unknown), 500)
  assert.equal(balanced.get(mixed), 500)
  const weighted = count([[no, yes], [unknown, mixed]])
  assert.equal(weighted.get(no), weighted.get(yes))
  assert.ok(weighted.get(no) > 0 && weighted.get(no) < weighted.get(unknown) / 10)
  assert.equal(weighted.get(unknown), weighted.get(mixed))
  assert.equal(effectRate({attempts: 1, effects: 2}), .5)
})

test('equal uncertainty favors a less practiced control and a faster target without excluding either slow option', () => {
  const option = (kind, key) => ({action: {kind}, key, rate: .5})
  const a = option('reach', 'reach A'), b = option('reach', 'reach B')
  const c = option('rotate', 'rotate C')
  const memory = {steps: 72, experience: {timings: [
    {step: 8, kind: 'rotate', key: c.key, ms: 16000}, // expired
    {step: 9, kind: 'reach', key: a.key, ms: 7000},
    {step: 70, kind: 'reach', key: a.key, ms: 9000},
    {step: 71, kind: 'reach', key: b.key, ms: 100},
    {step: 72, kind: 'reach', key: b.key, ms: 17000}, // above action deadline
    {step: 73, kind: 'rotate', key: c.key, ms: 3000} // future
  ]}}
  assert.deepEqual(recentEffort(memory, a), {uses: 3, timed: 2, meanMs: 8000})
  assert.deepEqual(recentEffort(memory, b), {uses: 3, timed: 1, meanMs: 100})
  assert.deepEqual(recentEffort(memory, c), {uses: 0, timed: 0, meanMs: 0})
  const count = pools => {
    const counts = new Map()
    for (let i = 0; i < 900; i++) {
      const pick = sampleUncertain(pools, (i + .5) / 900, memory)
      counts.set(pick.key, (counts.get(pick.key) ?? 0) + 1)
    }
    return counts
  }
  assert.deepEqual(count([[a, b]]), new Map([[a.key, 100], [b.key, 800]]))
  assert.deepEqual(count([[b], [c]]), new Map([[b.key, 300], [c.key, 600]]))
  memory.steps += 64
  assert.deepEqual(count([[a, b]]), new Map([[a.key, 450], [b.key, 450]]))
})

test('timings are bounded to voluntary trials, persist across reloads and affect only extra draws', () => {
  const m = newMemory(27)
  for (let i = 0; i < 66; i++) {
    if (i % 2) learn(m, placed, attempt(mine, 8000), 'Target changed in view', {...placed, blocks: [floor]})
    else learn(m, placed, attempt(mine, 8000), 'Digging attempted', placed)
  }
  assert.equal(m.experience.timings.length, 64)
  const observed = attempt(mine, 500)
  assert.deepEqual(recentEffort(m, observed), {uses: 64, timed: 64, meanMs: 8000})
  const copy = JSON.parse(JSON.stringify(m))
  learn(m, placed, {...observed, decision: {encounter: true}}, 'Digging stopped', placed)
  learn(m, placed, {...observed, decision: {safety: {cause: 'hurt'}}}, 'Digging stopped', placed)
  assert.deepEqual(recentEffort(m, observed), {uses: 62, timed: 62, meanMs: 8000})
  assert.deepEqual(recentEffort(copy, observed), {uses: 64, timed: 64, meanMs: 8000})
  const legacy = structuredClone(copy)
  delete legacy.experience.timings
  let uniform = 0, model = 0, weighted = 0, fewer = 0
  for (let i = 0; i < 500; i++) {
    const a = choose(copy, placed), b = choose(legacy, placed)
    assert.equal(!!a.decision.uncertain, !!b.decision.uncertain)
    if (a.decision.uncertain) {
      weighted++
      assert.ok(a.decision.effort)
      fewer += Number(b.action.kind === 'mine') - Number(a.action.kind === 'mine')
    } else {
      assert.equal(a.decision.effort, undefined)
      assert.equal(a.key, b.key)
      if (a.decision.exploring) uniform++
      else model++
    }
  }
  assert.ok(uniform && model && weighted && fewer > 0, JSON.stringify({uniform, model, weighted, fewer}))
})

test('the model gets prior rates as evidence while free exploration keeps both uniform and weighted trials', () => {
  const m = newMemory(105)
  for (let i = 0; i < 8; i++) learn(m, placed, attempt(mine), 'Digging stopped', placed)
  const replay = structuredClone(m)
  const known = Array.from({length: 180}, () => choose(m, placed))
  const again = Array.from({length: 180}, () => choose(replay, placed))
  assert.deepEqual(again.map(c => [c.key, c.decision.uncertain]), known.map(c => [c.key, c.decision.uncertain]))
  assert.ok(known.some(c => c.decision.uncertain && c.decision.exploring && /mixed results/.test(c.reason)))
  const uniform = known.find(c => c.action.kind === 'mine' && c.decision.exploring && !c.decision.uncertain)
  assert.ok(uniform)
  assert.equal(uniform.decision.attempts, 8)
  assert.equal(uniform.decision.effects, 0)
  const blank = newMemory(105)
  const fresh = Array.from({length: 100}, () => choose(blank, placed))
  assert.ok(fresh.every(c => !c.decision.uncertain))
  delete replay.trials['mine sample']
  const untried = Array.from({length: 150}, () => choose(replay, placed)).find(c => c.action.kind === 'mine')
  assert.notDeepEqual(untried.inputs, uniform.inputs)
  for (let i = 0; i < 60; i++) {
    assert.equal(choose(m, {...placed, health: 4}).decision.uncertain, undefined)
    assert.equal(choose(m, {...placed, contact: {source: 'heard', age: 0, offset: 135}}).decision.uncertain, undefined)
    assert.equal(choose(m, {...placed, pos: [40, 2, 0]}).decision.uncertain, undefined)
  }
})

test('a first experiment can pay off, a familiar reversible loop stops paying for the same change and gain', () => {
  const m = newMemory(4)
  choose(m, carried) // register the starting view before the first edit
  const initial = put(m)
  assert.ok(initial.reward > 0)
  assert.equal(previousChange(m, mine), 1)
  const copy = structuredClone(m)
  const repeat = take(m)
  assert.equal(repeat.feedback.returnOf, 1)
  assert.deepEqual(repeat.feedback.returning, ['sample'])
  assert.equal(repeat.effect, true)
  assert.equal(m.model.replay.at(-1).gain, 1)
  delete copy.experience
  const withoutHistory = take(copy)
  assert.equal(+(withoutHistory.reward - repeat.reward).toFixed(3), .45)
  assert.equal(put(m).feedback.returnOf, repeat.step)
  for (let i = 0; i < 32; i++) { take(m); put(m) }
  assert.ok(take(m).reward < 0)
  assert.ok(put(m).reward < 0)
  assert.equal(m.experience.edits.length, 1)
  assert.equal(m.experience.held.length, 1)
})

test('a remembered edit stays explorable, generalizes to arbitrary labels and never blocks a new discovery', () => {
  const m = newMemory(71)
  put(m)
  const picks = Array.from({length: 200}, () => choose(m, placed))
  const sample = picks.find(c => c.action.kind === 'mine')
  assert.ok(sample)
  assert.equal(sample.decision.priorEdit, 1)
  assert.match(sample.reason, /reverse my change from step 1/)
  const novel = {...carried, blocks: [...carried.blocks, {...block, name: 'unexpected', pos: [2, 2, 0]}]}
  const result = learn(m, placed, sample, 'Target changed in view', novel)
  assert.ok('first' in result && result.first.includes('unexpected'))
  assert.ok(result.reward > .4)
  assert.equal(previousChange(m, {...place, target: {...floor, pos: [2, 1, 0]}}), undefined)
  assert.equal(previousChange(m, {...place, item: 'other'}), undefined)
  assert.equal(previousChange(m, place), 2)
  const restored = JSON.parse(JSON.stringify(m))
  assert.equal(previousChange(restored, place), 2)
  restored.steps += 64
  assert.equal(previousChange(restored, place), undefined)
})

test('prediction and feedback agree at the last remembered step and on expiry', () => {
  for (const age of [64, 65]) {
    const m = newMemory(94)
    put(m)
    m.steps += age - 1
    const anticipated = previousChange(m, mine)
    assert.equal(anticipated, age === 64 ? 1 : undefined)
    const outcome = take(m)
    assert.equal(outcome.feedback?.returnOf, anticipated)
    assert.deepEqual(outcome.feedback?.returning ?? [], age === 64 ? ['sample'] : [])
  }
})

test('no edit is inferred from a refusal, an unseen destination or a mismatched label', () => {
  for (const [result, after] of [['Placement refused', carried], ['Placement observed', {...placed, blocks: []}],
    ['Placement observed', {...placed, blocks: [{...block, name: 'other'}]}]]) {
    const m = newMemory(5)
    const row = learn(m, carried, attempt(place), result, after)
    assert.equal(row.effect, false)
    assert.equal(m.trials[row.key].example, undefined)
    assert.equal(previousChange(m, mine), undefined)
  }
  const m = newMemory(5)
  const observed = {...place, placed: {pos: block.pos, name: block.name}}
  learn(m, carried, attempt(observed), 'Placement observed', {...placed, blocks: []})
  assert.equal(previousChange(m, mine), 1)
  const failed = learn(m, placed, attempt(mine), 'Digging stopped', placed)
  assert.equal(failed.feedback, undefined)
  assert.equal(previousChange(m, mine), 1)
  learn(m, placed, attempt({kind: 'turn'}), 'Turned', {...placed, blocks: [{...block, name: 'different'}]})
  assert.equal(previousChange(m, mine), undefined)
})

test('different material at the intended face survives reload as a response, never a placement', () => {
  const m = newMemory(72)
  const changed = {...place, placed: {pos: block.pos, name: 'unexpected_label'}}
  const row = learn(m, carried, attempt(changed), 'Surface changed to unexpected_label', placed)
  assert.equal(row.effect, false)
  assert.equal(row.result, 'Surface changed to unexpected_label')
  assert.deepEqual(row.changes, ['-1 sample'])
  assert.equal(previousChange(m, mine), undefined)
  const saved = JSON.parse(JSON.stringify(m))
  const trial = saved.trials[row.key]
  assert.equal(trial.example, undefined)
  assert.deepEqual(trial.response, {step: 1, name: 'unexpected_label'})
  const choice = Array.from({length: 200}, () => choose(saved, carried)).find(c => c.key === row.key)
  assert.deepEqual(choice.decision.response, trial.response)
  assert.match(choice.reason, /step 1 I saw unexpected label at the spot I touched/)
  const otherSpot = {...place, placed: {pos: [1, 3, 0], name: 'sample'}}
  const unverified = learn(saved, carried, attempt(otherSpot), 'Placement observed', placed)
  assert.equal(unverified.result, 'Placement unconfirmed')
  assert.equal(unverified.effect, false)
  assert.equal(trial.example, undefined)
  put(saved)
  assert.equal(trial.example.placed, 'sample')
  assert.equal(previousChange(saved, mine), 3)
})

test('returning inventory stays familiar even if collection is delayed or the item changed hands another way', () => {
  const m = newMemory(24)
  put(m)
  const loose = {...placed, blocks: [floor], drops: [block]}
  const released = learn(m, placed, attempt(mine), 'Target changed in view', loose)
  assert.equal(released.feedback.returnOf, 1)
  const next = learn(m, loose, attempt({kind: 'pickup', target: block}), 'collected', carried)
  assert.deepEqual(next.feedback.returning, ['sample'])
  assert.equal(next.feedback.returnOf, undefined)
})

test('elapsed effort is measured for all actions, bounded, and never dilutes harm or invents a cost for missing time', () => {
  for (const kind of ['mine', 'use', 'craft', 'walk']) {
    const sample = (ms, health = 20) => learn(newMemory(7), placed, attempt({kind, target: block}, ms),
      'no result', {...placed, health})
    const fast = sample(200), slow = sample(7000)
    assert.equal(+(fast.reward - slow.reward).toFixed(3), .18)
    assert.equal(slow.feedback.cost, .18)
    assert.equal(sample(99999).reward, slow.reward)
    assert.equal(sample(5000, 18).reward, sample(200, 18).reward)
    assert.equal(sample(5000, 18).feedback?.cost, undefined)
    assert.equal(sample(NaN).reward, fast.reward)
  }
})
