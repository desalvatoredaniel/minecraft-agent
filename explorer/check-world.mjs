// Opt-in integration test. Fixed fixtures and console commands live ONLY in
// this disposable server. Pip never imports this file or this world.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import mineflayer from 'mineflayer'
import { Vec3 } from 'vec3'
import { trackAdventure, awardSurvival } from './adventure.mjs'
import { newSafety, trackVitals } from './survival.mjs'
import { newMemory, choose, learn } from './mind.mjs'
import { recordDay, sunrise } from './review.mjs'
import { encode, train } from './brain.mjs'
import { perform, sense } from './body.mjs'
import { motionKey } from './controls.mjs'
import { profile } from './mobility.mjs'
import { routeForecast } from './route-memory.mjs'
import { attention, trackCreatures } from './perception.mjs'

const home = path.resolve(import.meta.dirname, '../server')
assert.match(fs.readFileSync(path.join(home, 'eula.txt'), 'utf8'), /^eula=true\s*$/m, 'The installed server requires an accepted EULA.')
const bind = net.createServer()
bind.listen(0, '127.0.0.1')
await once(bind, 'listening')
const address = bind.address()
if (!address || typeof address === 'string') throw Error('Missing loopback port')
const port = address.port
bind.close()
await once(bind, 'close')
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-fixture-'))
fs.copyFileSync(path.join(home, 'eula.txt'), path.join(cwd, 'eula.txt'))
fs.writeFileSync(path.join(cwd, 'server.properties'), [
  'server-ip=127.0.0.1', 'server-port=' + port, 'online-mode=false', 'gamemode=survival',
  'enable-query=false', 'enable-rcon=false', 'difficulty=easy', 'spawn-monsters=true', 'view-distance=3',
  'level-type=flat', 'level-seed=418270', 'spawn-protection=0'
].join('\n'))
const jdk = process.env.MC_JAVA_HOME || '/opt/homebrew/opt/openjdk@17'
const java = fs.existsSync(jdk) ? path.join(jdk, 'bin/java') : 'java'
const server = spawn(java, ['-Xms128M', '-Xmx768M', '-XX:ActiveProcessorCount=2', '-jar', path.join(home, 'server.jar'), 'nogui'], {cwd})
const exit = once(server, 'close')
server.stderr.resume()
server.stdin.on('error', () => {})
const send = line => server.stdin.write(line + '\n')
// Confirm the server actually supplied the fixture before testing the
// agent's observations. Never wait for the policy's answer to turn true.
async function fixture(description, check) {
  const end = performance.now() + 10000
  while (!check()) {
    assert.ok(performance.now() < end, 'Missing server update for ' + description)
    await delay(30)
  }
}
const lines = readline.createInterface({input: server.stdout})
let bot
const overnight = process.argv.includes('--night')
const limit = setTimeout(() => server.kill('SIGTERM'), overnight ? 900000 : 180000)
try {
  await new Promise((resolve, reject) => {
    lines.on('line', line => {
      if (line.includes('Done (')) resolve(undefined)
      if (/Unknown or incomplete|Exception|Incorrect argument/.test(line)) console.error(line.slice(-130))
    })
    server.on('error', reject)
    server.once('exit', () => reject(Error('Fixture world terminated before startup')))
  })
  for (const cmd of ['gamerule doMobSpawning false', 'gamerule doDaylightCycle false', 'time set midnight',
    'fill -5 149 -5 5 149 5 stone', 'setblock 0 150 -2 crafting_table']) send(cmd)
  bot = mineflayer.createBot({username: 'ObserverTest', host: '127.0.0.1', port, auth: 'offline', version: '1.16.5',
    plugins: {craft: false, creative: false}, logErrors: false})
  await new Promise((resolve, reject) => {
    bot.once('spawn', () => resolve(undefined))
    bot.once('error', reject)
  })
  await bot.waitForChunksToLoad()
  const block = (y, z) => bot.blockAt(new Vec3(0, y, z))?.name
  const zombie = z => Object.values(bot.entities).find(e => e.name === 'zombie' && e.isValid &&
    e.position.distanceTo(new Vec3(.5, 150, z)) < .1)
  const holding = (name, n) => bot.inventory.items().some(item => item.name === name && item.count >= n)
  send('tp ObserverTest 0.5 150 0.5 180 0')
  send('give ObserverTest wheat 9')
  await fixture('crafting station and inventory', () => bot.entity.position.distanceTo(new Vec3(.5, 150, .5)) < .1 &&
    block(150, -2) === 'crafting_table' && holding('wheat', 9))
  // Two stacked blocks hide one another directly above the eyes. Use a
  // nonzero heading so a pitch control that resets yaw fails this check.
  send('fill 0 153 0 0 154 0 stone')
  send('setblock 0 148 0 stone')
  await fixture('vertical surfaces', () => [148, 149, 153, 154].every(y => block(y, 0) === 'stone'))
  await bot.look(Math.PI / 12, 0, true)
  const level = sense(bot)
  const inColumn = (view, y) => view.blocks.find(b => b.pos.join() === '0,' + y + ',0')
  const look = async pitch => {
    await perform(bot, {kind: 'turn', pitch})
    const view = sense(bot)
    assert.equal(view.pitch, pitch)
    assert.equal(view.yaw, level.yaw)
    return view
  }
  assert.equal(inColumn(level, 153), undefined)
  const standingEyeHeight = 1.62
  const above = await look(90)
  assert.deepEqual(inColumn(above, 153)?.face, [0, -1, 0])
  assert.ok(Math.abs(inColumn(above, 153).distance - (3 - standingEyeHeight)) < .01)
  assert.equal(inColumn(above, 154), undefined)
  send('setblock 0 153 0 air')
  await fixture('opening overhead', () => block(153, 0) === 'air')
  assert.deepEqual(inColumn(sense(bot), 154)?.face, [0, -1, 0])
  const below = await look(-90)
  assert.deepEqual(inColumn(below, 149)?.face, [0, 1, 0])
  assert.ok(Math.abs(inColumn(below, 149).distance - standingEyeHeight) < .01)
  assert.equal(inColumn(below, 148), undefined)
  assert.equal(inColumn(below, 154), undefined)
  const restored = await look(0)
  assert.equal(inColumn(restored, 154), undefined)
  assert.ok(restored.blocks.some(b => b.name === 'crafting_table'))
  send('setblock 0 154 0 air')
  send('setblock 0 148 0 air')
  await fixture('cleared vertical surfaces', () => [148, 153, 154].every(y => block(y, 0) === 'air'))
  console.log('PASS up, down and level preserve heading and reveal only the first vertical surface')
  await bot.look(0, 0, true)
  // Exercise independent controls in a fresh test memory. The choice of
  // surface, timing and material here never enters the running policy.
  const released = () => {
    for (const key of /** @type {const} */ (['forward', 'back', 'left', 'right', 'jump', 'sneak', 'sprint'])) {
      assert.equal(bot.getControlState(key), false, key + ' still pressed')
    }
  }
  const origin = bot.entity.position.clone()
  let peak = 0
  const height = () => { peak = Math.max(peak, bot.entity.position.y - origin.y) }
  bot.on('physicsTick', height)
  try { await perform(bot, {kind: 'jump', direction: 'still'}) }
  finally { bot.off('physicsTick', height) }
  released()
  assert.ok(peak > 1 && bot.entity.onGround && bot.entity.position.distanceTo(origin) < .01)
  await perform(bot, {kind: 'walk', direction: 'left'})
  released()
  const left = bot.entity.position.clone()
  assert.ok(left.x < origin.x - .6 && Math.abs(left.z - origin.z) < .05)
  await perform(bot, {kind: 'walk', direction: 'back'})
  released()
  assert.ok(bot.entity.position.z > left.z + .6 && Math.abs(bot.entity.position.x - left.x) < .05)
  console.log('PASS stationary jump and landing, independent left and backward movement')
  send('tp ObserverTest 0.5 150 0.5 180 0')
  send('give ObserverTest dirt 1')
  await fixture('motion placement stock and pose', () => holding('dirt', 1) &&
    bot.entity.position.distanceTo(origin) < .01 && bot.entity.onGround)
  await perform(bot, {kind: 'turn', pitch: -90})
  const start = {...sense(bot), day: bot.time.day + 1, tick: bot.time.timeOfDay}
  const feet = bot.entity.position.floored()
  const floor = inColumn(start, feet.y - 1)
  assert.deepEqual(floor?.face, [0, 1, 0])
  assert.equal(bot.blockAt(feet)?.name, 'air')
  const motion = {direction: 'still', jump: true, ticks: 5}
  const action = {kind: 'place', item: 'dirt', target: floor, motion, placed: undefined}
  const response = await perform(bot, action)
  released()
  assert.equal(response, 'Placement observed')
  assert.deepEqual(action.placed, {name: 'dirt', pos: feet.toArray()})
  await fixture('server placement and landing', () => bot.blockAt(feet)?.name === 'dirt' &&
    !holding('dirt', 1) && bot.entity.onGround && bot.entity.position.distanceTo(origin.offset(0, 1, 0)) < .01)
  const key = motionKey('place dirt against stone', motion)
  const practice = {...newMemory(335), spatial: undefined, projects: undefined}
  const attempt = {action, key, decision: {}, inputs: encode('place', []), reason: 'fixture'}
  const landed = sense(bot)
  const outcome = learn(practice, start, attempt, response, landed)
  assert.equal(outcome.effect, true)
  assert.ok('rise' in outcome && outcome.rise === 1)
  assert.ok(outcome.changes.includes('-1 dirt'))
  assert.equal(practice.trials[key].example.placed, 'dirt')
  assert.equal(practice.trials['place dirt against stone'], undefined)
  // Only the two sensed views and the real hand response go to the recorder.
  assert.ok(practice.projects.concepts.length > 0)
  assert.equal(practice.spatial.cells[floor.pos.join(',')].name, floor.name)
  assert.equal(practice.spatial.cells[feet.toArray().join(',')].name, 'dirt')
  assert.deepEqual(practice.spatial.revisions.filter(r => r.source === 'place'),
    [{step: outcome.step, pos: feet.toArray(), from: null, to: 'dirt', source: 'place'}])
  console.log('PASS observed geometry and confirmed placement recorded at the touched face')
  send('setblock 0 150 0 air')
  await fixture('cleared motion fixture', () => block(150, 0) === 'air' && bot.entity.onGround &&
    bot.entity.position.distanceTo(origin) < .01)
  await bot.look(0, 0, true)
  assert.deepEqual(sense(bot).inventory, {wheat: 9})
  console.log('PASS server-confirmed placement during motion, one-block rise and separate trial credit')
  const target = sense(bot).blocks.find(b => b.name === 'crafting_table')
  assert.ok(target, 'visible fixture')
  console.log('Client difficulty', bot.game.difficulty)
  // Make the client's settling delay elapse before the server can answer.
  // Both a real window and an inert surface must still be classified.
  async function useWithoutDelay(target) {
    const wait = bot.waitForTicks
    bot.waitForTicks = ticks => ticks === 6 ? Promise.resolve() : wait.call(bot, ticks)
    try { return await perform(bot, {kind: 'use', target}) }
    finally { bot.waitForTicks = wait }
  }
  assert.equal(await useWithoutDelay(target), 'Opened a 3×3 grid')
  assert.equal(bot.currentWindow, null)
  assert.equal(sense(bot).inventory.wheat, 9)
  const miss = ['wheat', null, null, null, 'wheat', null, null, null, 'wheat']
  assert.equal(await perform(bot, {kind: 'craft', target, grid: miss}), 'no output')
  assert.equal(sense(bot).inventory.wheat, 9)
  assert.equal(bot.inventory.selectedItem, null)
  const success = await perform(bot, {kind: 'craft', target, grid: Array(9).fill('wheat')})
  console.log('Observed result', success, sense(bot).inventory)
  assert.equal(success, 'crafted 1 hay_block')
  assert.deepEqual(sense(bot).inventory, {hay_block: 1})
  assert.equal(bot.currentWindow, null)
  console.log('PASS empty-hand use, menu loaded, 3×3 miss restored stock, 3×3 success confirmed')
  send('setblock 0 150 -2 stone')
  send('give ObserverTest oak_button 1')
  await fixture('attachment and support', () => block(150, -2) === 'stone' && holding('oak_button', 1))
  await bot.look(0, 0, true)
  const support = sense(bot).blocks.find(b => b.name === 'stone' && b.pos[1] === 150)
  assert.ok(support)
  assert.equal(await useWithoutDelay(support), 'No visible response')
  assert.equal(bot.currentWindow, null)
  console.log('PASS server-confirmed grid and inert surface with no local settling delay')
  const edits = newMemory(331)
  const edit = async action => {
    const before = sense(bot)
    const result = await perform(bot, action)
    const key = action.kind === 'place' ? 'place ' + action.item + ' against ' + action.target.name :
      action.kind + ' ' + action.target.name
    return learn(edits, before, {action, key, decision: {},
      inputs: encode(action.kind, []), reason: 'fixture'}, result, sense(bot))
  }
  const put = {kind: 'place', item: 'oak_button', target: support, placed: undefined}
  const placement = await edit(put)
  assert.equal(placement.result, 'Placement observed')
  assert.equal(edits.trials[placement.key].example.placed, put.item)
  const attached = sense(bot).blocks.find(b => b.name === 'oak_button')
  assert.ok(attached, 'can reidentify a non-colliding attachment')
  assert.deepEqual(put.placed, {pos: attached.pos, name: attached.name})
  assert.equal(await perform(bot, {kind: 'use', target: attached}), 'State changed after use')
  console.log('PASS observed and used a real placed attachment without a collision shape')
  const removal = await edit({kind: 'mine', target: attached})
  assert.equal(removal.effect, true)
  assert.equal(removal.feedback?.returnOf, placement.step)
  console.log('PASS confirmed reversal using the actual position of the server placement')
  // The agent receives no mining times. Measure whether an unassisted,
  // slow action can finish when there is no interruption or danger.
  await bot.look(0, 0, true)
  const started = performance.now()
  const slow = await edit({kind: 'mine', target: support})
  const elapsed = Math.round(performance.now() - started)
  console.log('Slow empty-hand trial', slow.result, elapsed, 'ms')
  assert.equal(slow.effect, true)
  assert.ok(elapsed > 7000)
  assert.ok(!sense(bot).blocks.some(b => b.pos.join() === support.pos.join() && b.name === support.name))
  assert.ok(!slow.changes.some(change => change.endsWith(' ' + support.name)))
  console.log('PASS measured a slow surface change independently of inventory gain')
  // Reproduce the distinction observed on Day 46. Only this disposable
  // fixture supplies the material. The policy never receives a mapping.
  send('setblock 0 149 -2 grass_block')
  send('give ObserverTest bone_meal 1')
  await fixture('surface trial', () => block(149, -2) === 'grass_block' && holding('bone_meal', 1))
  await bot.look(0, 0, true)
  const soil = sense(bot).blocks.find(b => b.name === 'grass_block' && b.pos.join() === '0,149,-2')
  assert.ok(soil)
  const applied = await edit({kind: 'place', item: 'bone_meal', target: soil})
  const changed = block(150, -2)
  assert.ok(changed && changed !== 'air' && changed !== 'bone_meal')
  assert.equal(applied.result, 'Surface changed to ' + changed)
  assert.equal(applied.effect, false)
  assert.equal(edits.trials[applied.key].example, undefined)
  assert.deepEqual(edits.trials[applied.key].response, {name: changed, step: applied.step})
  assert.ok(applied.changes.includes('-1 bone_meal'))
  console.log('PASS observed a different surface without claiming a placement:', changed)
  send('setblock 0 149 -2 stone')
  send('setblock 0 150 -1 air')
  send('setblock 0 150 -2 air')
  send('summon zombie 0.5 150 -1.5 {NoAI:1b,Health:1.0f,PersistenceRequired:1b}')
  await fixture('close target', () => zombie(-1.5))
  const entity = zombie(-1.5)
  assert.ok(entity, 'live adversary in fixture')
  const baseline = once(bot._client, 'statistics', {signal: AbortSignal.timeout(10000)})
  const tracker = trackAdventure(bot)
  await baseline
  const initialAge = bot.time.age
  const memory = newMemory(316)
  memory.survival = newSafety()
  const before = tracker.read()
  assert.deepEqual(before.counters, {})
  const sight = sense(bot).creatures?.find(e => e.id === entity.id)
  assert.ok(sight)
  // Check the hand at contact. A server drop can fill the slot by the
  // time the action settles, especially when the fixture dies in one hit.
  const attack = bot.attack.bind(bot)
  bot.attack = target => {
    assert.equal(bot.heldItem, null)
    attack(target)
  }
  for (let i = 0; i < 3 && entity.isValid; i++) {
    const result = await perform(bot, {kind: 'attack', target: sight})
    console.log('Isolated contact', i + 1, result)
    if (!['Creature took a hit', 'Creature fell after contact'].includes(result)) continue
    const inputs = encode('attack', [])
    const step = ++memory.steps
    train(memory.model, inputs, {step, reward: 0, effect: true, gain: false})
    const entry = {step, kind: 'attack', key: 'attack ' + sight.name, effect: true, result}
    awardSurvival(memory, before, entry, tracker.read())
    if (result === 'Creature fell after contact') break
  }
  bot.attack = attack
  assert.ok(memory.steps > 0, 'no observed contact in fixture')
  assert.equal(memory.survival.kills, undefined)
  // The tracker requests statistics on the server clock. Physics ticks
  // advance locally and can run ahead of the next response under load.
  const signal = AbortSignal.timeout(45000)
  for (let replies = 0; replies < 2 && !tracker.read().counters?.zombie; replies++) {
    await once(bot._client, 'statistics', {signal})
    console.log('Statistics received after', bot.time.age - initialAge, 'server ticks')
  }
  const stats = tracker.read()
  const entry = {step: ++memory.steps, kind: 'walk'}
  awardSurvival(memory, before, entry, stats)
  assert.equal(stats.counters?.zombie, 1)
  assert.equal(memory.survival.kills, 1)
  assert.equal(memory.model.replay.at(-1).value, 2)
  awardSurvival(memory, before, entry, stats)
  assert.equal(memory.survival.kills, 1)
  tracker.close()
  console.log('PASS vanilla kill statistic awarded once to the earlier encounter')
  // The target is outside the old ten-block scan and screened by a low
  // wall. Only the head should be exposed. A taller wall removes all sight.
  send('fill -2 149 -16 2 149 -6 stone')
  send('fill -1 150 -11 1 150 -11 stone')
  send('fill -1 151 -11 1 151 -11 oak_slab[type=bottom]')
  send('summon zombie 0.5 150 -13.5 {NoAI:1b,Silent:1b,PersistenceRequired:1b}')
  await fixture('low wall and distant target', () => block(150, -11) === 'stone' &&
    block(151, -11) === 'oak_slab' && block(149, -14) === 'stone' && zombie(-13.5))
  await bot.look(0, 0, true)
  const perception = trackCreatures(bot)
  const eyes = () => {
    const view = sense(bot)
    return {...view, contact: perception.read(view.creatures)}
  }
  const exposed = eyes()
  assert.equal(exposed.contact?.source, 'sight')
  assert.ok(exposed.creatures[0].distance > 13 && exposed.creatures[0].distance < 15)
  assert.ok(exposed.creatures[0].pos[1] > 151.5, 'only the upper body is visible above the low wall')
  assert.notEqual(choose(newMemory(17), exposed).action.kind, 'attack')
  await bot.look(Math.PI, 0, true)
  const lost = eyes()
  assert.equal(lost.creatures, undefined)
  assert.equal(lost.contact?.source, 'memory')
  assert.ok(Math.abs(lost.contact.offset) >= 178)
  assert.ok(attention(lost.contact, true))
  send('fill -1 151 -11 1 152 -11 stone')
  await fixture('high wall', () => block(151, -11) === 'stone' && block(152, -11) === 'stone')
  await bot.look(0, 0, true)
  assert.equal(eyes().creatures, undefined)
  perception.close()
  const vitals = trackVitals(bot, cause => fresh.warning(cause))
  const fresh = trackCreatures(bot, vitals.wake)
  assert.equal(fresh.read(), undefined)
  send('setblock 0 151 -2 stone')
  await fixture('slow surface in front', () => block(151, -2) === 'stone')
  const surface = sense(bot).blocks.find(b => b.pos.join() === '0,151,-2')
  assert.ok(surface)
  const startTrial = () => perform(bot, {kind: 'mine', target: surface}, vitals.interrupted)
  let played = false
  const heardSound = name => { if (/zombie[._]ambient/.test(name)) played = true }
  bot.on('soundEffectHeard', heardSound)
  async function play() {
    played = false
    send('playsound minecraft:entity.zombie.ambient hostile ObserverTest 0.5 150 6.5 1 1')
    await fixture('sound behind the player', () => played)
  }
  const initial = startTrial()
  await fixture('active trial', () => bot.targetDigBlock)
  await play()
  const heard = fresh.read()
  assert.equal(heard?.source, 'heard')
  assert.ok(Math.abs(heard.offset) >= 178)
  assert.ok(!('name' in heard) && !('distance' in heard))
  assert.equal(await initial, 'Digging stopped')
  assert.equal(vitals.read(true).digStop, 'sound')
  assert.equal(block(151, -2), 'stone')
  console.log('PASS a novel sound from behind interrupts the trial without revealing a target')
  for (let i = 1; i <= 4; i++) {
    await delay(10400)
    if (i < 4) await play()
  }
  const repeated = startTrial()
  await fixture('second active trial', () => bot.targetDigBlock)
  await play()
  bot.off('soundEffectHeard', heardSound)
  const known = fresh.read()
  assert.ok(known && 'checks' in known && known.checks === 4 && known.warnings === 0)
  assert.equal(attention(known), false)
  assert.equal(fresh.takeDeferred(), 1)
  assert.equal(await repeated, 'Target changed in view')
  assert.equal(vitals.read(true).digStop, undefined)
  assert.equal(block(151, -2), 'air')
  console.log('PASS the same sound after four observed quiet intervals allows a server-confirmed change')
  send('playsound minecraft:entity.zombie.hurt hostile ObserverTest 0.5 150 6.5 1 1')
  await fixture('different signal from the same direction', () => fresh.read()?.source === 'heard')
  assert.deepEqual(fresh.read(), {source: 'heard', offset: -180, age: 0})
  assert.ok(attention(fresh.read()))
  console.log('PASS a new signal from the same direction triggers attention with no borrowed observations')
  send('fill -1 150 -11 1 152 -11 air')
  send('tp @e[type=zombie,limit=1,sort=nearest] 0.5 150 -5.5')
  await fixture('moved target', () => block(150, -11) === 'air' && zombie(-5.5))
  const close = sense(bot)
  const cue = fresh.read(close.creatures)
  assert.equal(cue?.source, 'sight')
  assert.ok(cue.distance > 5 && cue.distance < 7)
  const watch = choose(newMemory(19), {...close, contact: cue})
  assert.ok(watch.decision.encounter)
  assert.ok(['walk', 'jump', 'turn'].includes(watch.action.kind))
  fresh.close()
  vitals.close()
  send('kill @e[type=zombie]')
  console.log('PASS direct sight at fourteen blocks, last seen behind, full occlusion, six-block attention before reach')
  // Isolated sensor calibration. The fixture changes the available space.
  // The learner gets no obstacle location, route or command access.
  send('fill 7 153 -25 11 153 23 stone')
  send('fill 7 154 0 11 156 0 stone')
  send('tp ObserverTest 9.5 154 20.5 180 0')
  const wall = () => bot.blockAt(new Vec3(9, 155, 0))?.name
  await fixture('movement lane', () => wall() === 'stone' &&
    bot.entity.position.distanceTo(new Vec3(9.5, 154, 20.5)) < .1 && bot.entity.onGround)
  await bot.look(0, 0, true)
  const walker = newMemory(29)
  const stride = async () => {
    const before = {...sense(bot), day: bot.time.day + 1, tick: bot.time.timeOfDay}
    let choice
    for (let n = 0; n < 500; n++) {
      choice = choose(walker, before)
      if (choice.action.kind === 'walk' && (choice.action.direction ?? 'forward') === 'forward') break
    }
    assert.equal(choice.action.kind, 'walk')
    assert.equal(choice.action.direction ?? 'forward', 'forward')
    const result = await perform(bot, choice.action)
    await bot.waitForTicks(4)
    const after = sense(bot)
    assert.equal(after.grounded, true)
    learn(walker, before, choice, result, after)
  }
  for (let n = 0; n < 6; n++) await stride()
  assert.equal(walker.mobility.status, 'mobile')
  assert.equal(walker.mobility.history.length, 0)
  for (let n = 0; n < 16 && walker.mobility.status !== 'limited'; n++) await stride()
  const loss = walker.mobility.history.at(-1)
  assert.ok(loss?.status === 'limited' && loss.credits.some(c => c.delta < 0 && loss.step - c.step > 2))
  const originView = sense(bot)
  const trial = {action: {kind: 'walk'}}
  const blocked = routeForecast(walker, originView, trial)
  assert.ok(blocked && blocked.attempts >= 3 && blocked.score < 0)
  const constrained = profile(sense(bot))
  send('fill 7 154 0 11 156 0 air')
  await fixture('movement lane opened', () => wall() === 'air')
  assert.notDeepEqual(profile(sense(bot)), constrained)
  for (let n = 0; n < 7 && walker.mobility.status !== 'mobile'; n++) await stride()
  const recovery = walker.mobility.history.at(-1)
  assert.ok(recovery?.status === 'mobile' && recovery.credits.some(c => c.delta > 0))
  assert.equal(walker.mobility.history.length, 2)
  assert.equal(walker.steps, walker.model.trained)
  const revised = routeForecast(walker, originView, trial)
  assert.ok(revised && revised.score > blocked.score && revised.moved > blocked.moved)
  console.log('PASS route estimate revised after a real departure from the formerly blocked position')
  console.log('PASS real movement at a barrier and after the fixture opened it', {
    lossSpan: loss.span, regainedSpan: recovery.span, attempts: walker.steps,
    oldestAdjusted: loss.step - loss.credits[0].step})
  if (overnight) {
    // Set up before nightfall, then wait for every server clock update to
    // dawn. No further changes to the clock and no data from Pip's vault.
    send('time set 12800')
    send('gamerule doDaylightCycle true')
    await fixture('evening', () => bot.time.timeOfDay >= 12800 && bot.time.timeOfDay < 13000 && bot.time.doDaylightCycle)
    assert.ok(bot.time.timeOfDay < 13000 && bot.time.doDaylightCycle)
    const night = trackAdventure(bot)
    const learner = newMemory(19)
    const view = (consume = false) => ({...sense(bot), ...night.read(consume), day: bot.time.day + 1, tick: bot.time.timeOfDay})
    const waitForTime = async () => once(bot, 'time', {signal: AbortSignal.timeout(60000)})
    const day = bot.time.day + 1
    while (bot.time.timeOfDay < 13000) await waitForTime()
    assert.equal(night.read().nightStarted, day)
    console.log('Watching one unskipped night on the isolated server.')
    const prior = view()
    let turn
    for (let n = 0; n < 200; n++) {
      const choice = choose(learner, prior)
      if (choice.action.kind === 'turn') { turn = choice; break }
    }
    assert.ok(turn)
    const action = await perform(bot, turn.action)
    const event = learn(learner, prior, turn, action, view(true))
    recordDay(learner, event)
    const value = learner.model.replay[0].value
    while (bot.time.day + 1 === day) await waitForTime()
    const next = view(true)
    assert.equal(next.survived, day)
    assert.equal(night.read().survived, undefined)
    awardSurvival(learner, prior, {step: 2, kind: 'turn'}, next)
    sunrise(learner, next)
    assert.equal(learner.survival.nights, 1)
    assert.equal(learner.model.replay[0].value, value + 3)
    assert.equal(learner.calendar.recent[0].survived, true)
    assert.equal(learner.calendar.recent[0].practiced, 1)
    assert.equal(learner.model.trained, 1)
    night.close()
    console.log('PASS uninterrupted vanilla night, one survival credit and morning review')
  }
} finally {
  bot?.end('Fixture finished')
  server.stdin.end('stop\n')
  const cleanup = setTimeout(() => server.kill('SIGKILL'), 25000)
  await exit
  clearTimeout(cleanup)
  clearTimeout(limit)
  fs.rmSync(cwd, {recursive: true, force: true})
}
