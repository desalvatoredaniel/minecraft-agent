import test from 'node:test'
import assert from 'node:assert/strict'
import { heard, makeTrack, material, synthesize } from '../watch/sounds.js'
import { gameAudio, soundtrack } from './film.mjs'

const ground = (x = 0, y = 1, more = {}) => ({pos: [x, y, 1], surface: 'wood', onGround: true, wet: false, health: 20, ...more})
const collect = () => {
  const cues = []
  const track = makeTrack((cue, t) => cues.push({...cue, t}))
  return {...track, cues}
}

test('spatial sound packets are normalized, quieter in the distance and restricted to known events', () => {
  const listener = {position: {x: 0, y: 1, z: 0}, yaw: 0}
  const sound = (name, x) => heard(name, {x, y: 1, z: 0}, 1, 1, listener)
  const right = sound('minecraft:block_wood_place', 2)
  const left = sound('block.wood.place', -10)
  assert.ok(right.pan > 0 && left.pan < 0 && right.gain > left.gain)
  assert.equal(left.material, 'wood')
  assert.equal(left.kind, 'place')
  assert.equal(sound('entity.player.splash', 0).kind, 'splash')
  assert.equal(sound('entity.cow.ambient', 10).kind, 'cow')
  assert.equal(sound('block.stone.break', 30), undefined)
  assert.equal(sound('block.stone.break', NaN), undefined)
  assert.equal(sound('private.name', 1), undefined)
  assert.equal(material('birch_leaves'), 'grass')
  assert.equal(material('crafting_table'), 'earth')
  assert.equal(material('birch_planks'), 'wood')
})

test('only actual motion, landings, damage and water transitions trigger sounds', () => {
  const {feed, cues} = collect()
  let t = 0
  for (const data of [ground(), ground(), ground(.45), ground(1.2), ground(1.5, 2, {onGround: false}),
    ground(1.7), ground(3, 1, {wet: true}), ground(4, 1, {wet: true, health: 18}), ground(200)]) {
    feed('pose', data, t += 400)
  }
  assert.deepEqual(cues.map(x => x.kind), ['step', 'step', 'land', 'splash', 'hurt', 'swim'])
  assert.equal(cues[0].material, 'wood')
  feed('reset', {}, 0)
  feed('pose', ground(201), 10)
  assert.equal(cues.length, 6)
})

test('server events and local outcomes never double the same pickup or break, and reset cancels mining', () => {
  const {feed, advance, cues} = collect()
  const mine = {kind: 'mine', key: 'mine stone'}
  feed('begin', mine, 0)
  feed('sound', {kind: 'break', material: 'stone', gain: .8}, 930)
  feed('sound', {kind: 'pickup'}, 970)
  feed('end', {...mine, effect: true, changes: ['+1 x']}, 1230)
  feed('begin', mine, 2000)
  feed('reset', {}, 2010)
  advance(50000)
  assert.deepEqual(cues.map(x => x.kind), ['hit', 'hit', 'hit', 'break', 'pickup'])
  assert.deepEqual(cues.slice(0, 3).map(x => x.t), [140, 510, 880])
  assert.equal(cues[0].material, 'stone')
})

test('attempts get light taps, only measured successes get the corresponding sound', () => {
  const {feed, cues} = collect()
  for (const [i, kind] of ['craft', 'place', 'mine'].entries()) {
    for (const effect of [false, true]) {
      const t = i * 3000 + Number(effect) * 1500
      const row = {kind, key: kind + ' oak_log against stone'}
      feed('begin', row, t)
      feed('end', {...row, effect}, t + 160)
    }
  }
  assert.deepEqual(cues.map(x => x.kind), ['craft', 'craft', 'made', 'tap', 'tap', 'place', 'hit', 'hit', 'break'])
  assert.equal(cues[5].material, 'wood')
})

test('rendered effects are deterministic, bounded and audible at browser and video sample rates', () => {
  for (const kind of ['hit', 'tap', 'step', 'land', 'break', 'place', 'craft', 'made', 'pickup', 'hurt',
    'swim', 'splash', 'water', 'cave', 'chicken', 'sheep', 'pig', 'cow']) {
    const cue = {kind, material: 'stone', seed: 43}
    const pcm = synthesize(cue)
    assert.deepEqual(pcm, synthesize(cue))
    for (const samples of [pcm, synthesize(cue, 48000)]) {
      assert.ok(samples.every(x => Number.isFinite(x) && Math.abs(x) < 1), kind)
      assert.ok(samples.some(x => Math.abs(x) > .04), kind)
      assert.ok(Math.abs(samples.at(-1)) < .0001, kind)
    }
  }
  assert.notDeepEqual(synthesize({kind: 'step', material: 'wood'}), synthesize({kind: 'step', material: 'sand'}))
})

test('a real-time cue lands at its visual frame in the film and tails stop at the cut', () => {
  const blank = {pose: ground(), updates: []}
  const clip = {...blank, updates: [
    {type: 'pose', data: ground(1.2), at: .5},
    {type: 'sound', data: {kind: 'cave'}, at: .9}
  ]}
  const pcm = gameAudio([clip, blank])
  assert.equal(pcm.length, 44100 * 8)
  assert.ok(pcm.slice(0, 44100 * 2).every(x => x === 0))
  assert.ok(pcm.slice(44100 * 2, 44100 * 2 + 950).some(x => Math.abs(x) > .05))
  assert.ok(pcm.slice(44100 * 4 - 1).every(x => x === 0))
  const mix = soundtrack([clip], 1)
  const quiet = soundtrack([blank], 1)
  assert.equal(mix.length, 44100 * 4 * 4)
  assert.deepEqual(mix.subarray(0, 44100 * 8), quiet.subarray(0, 44100 * 8))
  assert.ok(!mix.equals(quiet))
})
