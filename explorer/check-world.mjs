// Opt-in integration test. Fixed fixtures and console commands live ONLY in
// this disposable server. Pip never imports this file or this world.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { spawn } from 'node:child_process'
import readline from 'node:readline'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import mineflayer from 'mineflayer'
import { trackAdventure, awardSurvival } from './adventure.mjs'
import { newSafety } from './survival.mjs'
import { newMemory, choose, learn } from './mind.mjs'
import { recordDay, sunrise } from './review.mjs'
import { encode, train } from './brain.mjs'
import { perform, sense } from './body.mjs'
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
const server = spawn(java, ['-Xms256M', '-Xmx1G', '-jar', path.join(home, 'server.jar'), 'nogui'], {cwd})
const exit = once(server, 'close')
server.stderr.resume()
server.stdin.on('error', () => {})
const send = line => server.stdin.write(line + '\n')
const lines = readline.createInterface({input: server.stdout})
let bot
const overnight = process.argv.includes('--night')
const limit = setTimeout(() => server.kill('SIGTERM'), overnight ? 820000 : 120000)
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
  send('tp ObserverTest 0.5 150 0.5 180 0')
  send('give ObserverTest wheat 9')
  await bot.waitForTicks(15)
  await bot.look(0, 0, true)
  const target = sense(bot).blocks.find(b => b.name === 'crafting_table')
  assert.ok(target, 'visible fixture')
  console.log('Client difficulty', bot.game.difficulty)
  assert.equal(await perform(bot, {kind: 'use', target}), 'Opened a 3×3 grid')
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
  await bot.waitForTicks(10)
  await bot.look(0, 0, true)
  const support = sense(bot).blocks.find(b => b.name === 'stone' && b.pos[1] === 150)
  assert.ok(support)
  const edits = newMemory(331)
  const edit = async action => {
    const before = sense(bot)
    const result = await perform(bot, action)
    return learn(edits, before, {action, key: action.kind + ' ' + action.target.name, decision: {},
      inputs: encode(action.kind, []), reason: 'fixture'}, result, sense(bot))
  }
  const put = {kind: 'place', item: 'oak_button', target: support, placed: undefined}
  const placement = await edit(put)
  assert.equal(placement.result, 'Placement observed')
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
  send('setblock 0 150 -1 air')
  send('setblock 0 150 -2 air')
  send('summon zombie 0.5 150 -1.5 {NoAI:1b,Health:1.0f,PersistenceRequired:1b}')
  await bot.waitForTicks(12)
  const entity = Object.values(bot.entities).find(e => e.name === 'zombie')
  assert.ok(entity, 'live adversary in fixture')
  const tracker = trackAdventure(bot)
  await bot.waitForTicks(6)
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
    if (!result.startsWith('Creature ')) continue
    const inputs = encode('attack', [])
    const step = ++memory.steps
    train(memory.model, inputs, {step, reward: 0, effect: true, gain: false})
    const entry = {step, kind: 'attack', key: 'attack ' + sight.name, effect: true, result}
    awardSurvival(memory, before, entry, tracker.read())
    if (result === 'Creature fell after contact') break
  }
  bot.attack = attack
  assert.equal(memory.survival.kills, undefined)
  await bot.waitForTicks(340)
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
  await bot.waitForTicks(12)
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
  await bot.waitForTicks(5)
  await bot.look(0, 0, true)
  assert.equal(eyes().creatures, undefined)
  perception.close()
  const fresh = trackCreatures(bot)
  assert.equal(fresh.read(), undefined)
  send('playsound minecraft:entity.zombie.ambient hostile ObserverTest 0.5 150 6.5 1 1')
  await bot.waitForTicks(6)
  const heard = fresh.read()
  assert.equal(heard?.source, 'heard')
  assert.ok(Math.abs(heard.offset) >= 178)
  assert.ok(!('name' in heard) && !('distance' in heard))
  console.log('PASS real sound from behind has direction only')
  send('fill -1 150 -11 1 152 -11 air')
  send('tp @e[type=zombie,limit=1,sort=nearest] 0.5 150 -5.5')
  await bot.waitForTicks(12)
  const close = sense(bot)
  const cue = fresh.read(close.creatures)
  assert.equal(cue?.source, 'sight')
  assert.ok(cue.distance > 5 && cue.distance < 7)
  const watch = choose(newMemory(19), {...close, contact: cue})
  assert.ok(watch.decision.encounter)
  assert.ok(['walk', 'jump', 'turn'].includes(watch.action.kind))
  fresh.close()
  send('kill @e[type=zombie]')
  console.log('PASS direct sight at fourteen blocks, last seen behind, full occlusion, six-block attention before reach')
  if (overnight) {
    // Set up before nightfall, then wait for every server clock update to
    // dawn. No further changes to the clock and no data from Pip's vault.
    send('time set 12800')
    send('gamerule doDaylightCycle true')
    await bot.waitForTicks(45)
    assert.ok(bot.time.timeOfDay < 13000 && bot.time.doDaylightCycle)
    const night = trackAdventure(bot)
    const learner = newMemory(19)
    const view = (consume = false) => ({...sense(bot), ...night.read(consume), day: bot.time.day + 1, tick: bot.time.timeOfDay})
    const waitForTime = async () => once(bot, 'time', {signal: AbortSignal.timeout(10000)})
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
