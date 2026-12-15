import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { creatureMarkers, follow, playerHud, snapshot, startWatch } from './watch.mjs'
import { choiceLabel, fillAt, respawnNotice, sunriseNotice, motionLabel, peakLabel, forecastLine } from '../watch/hud.js'
import { newMemory, choose, learn } from './mind.mjs'

const view = {pos: [0, 3, 0], inventory: {x: 1}, health: 20, wet: false, yaw: 90, blocks: [], drops: []}

test('pre-action estimates report only measured attempts and distinguish a single observation', () => {
  const one = {n: 3, measured: 1, movement: 2 / 3, discovery: 1 / 3}
  assert.match(forecastLine(one), /only one similar attempt,.*67%.*33%/)
  assert.match(forecastLine({...one, measured: 2}), /2 similar attempts,/)
  assert.equal(forecastLine({...one, measured: 0}), '')
  assert.equal(forecastLine({...one, movement: NaN}), '')
})

test('motion captions preserve direction and timing while only the local display names items', () => {
  assert.equal(motionLabel({kind: 'jump', key: 'jump still · dry, open view'}), 'Jumping in place')
  assert.equal(motionLabel({kind: 'walk', key: 'walk left · wet, close surface'}), 'Walking left')
  const place = {kind: 'place', key: 'place dirt against smooth_stone · jump still 5 ticks'}
  assert.equal(motionLabel(place), 'Jump in place · Place after 5 ticks')
  assert.equal(motionLabel(place, true), 'Jump in place · Place dirt against smooth stone after 5 ticks')
  for (const ticks of [2, 5, 8]) for (const way of ['left', 'right', 'back', 'forward']) {
    const use = {kind: 'use', key: 'use hidden_name · walk ' + way + ' ' + ticks + ' ticks'}
    assert.equal(motionLabel(use), 'Walk ' + way + ' · Use after ' + ticks + ' ticks')
    assert.equal(motionLabel(use, true), 'Walk ' + way + ' · Use hidden name after ' + ticks + ' ticks')
    assert.equal(motionLabel({...use, key: use.key.replace('walk', 'jump')}), 'Jump ' + way + ' · Use after ' + ticks + ' ticks')
  }
})

test('motion captions ignore invalid or mismatched keys and report only observed positive peaks', () => {
  for (const key of ['use x', 'place x against y · jump left 2 ticks', 'use x · walk still 5 ticks',
    'use x · walk back 3 ticks', 'use x · walk back 8 ticks private', 'use x · jump __proto__ 5 ticks',
    'use <private> · jump still 2 ticks', undefined, null, [], 1]) {
    assert.equal(motionLabel({kind: 'use', key}), undefined)
  }
  assert.equal(motionLabel({kind: 'walk', key: 'walk still · wet, close surface'}), undefined)
  assert.equal(motionLabel({kind: 'jump', key: 'walk right · dry, open view'}), undefined)
  for (const peak of [0, -1, NaN, Infinity, '1', undefined, null]) assert.equal(peakLabel({peak}), undefined)
  assert.equal(peakLabel({peak: 1}), 'Peak rise 1 block')
  assert.equal(peakLabel({peak: 1.25}), 'Peak rise 1.25 blocks')
})

test('free exploration, goal-free model picks and interruptions have distinct viewer labels', () => {
  assert.equal(choiceLabel({exploring: false}), 'Model pick')
  assert.equal(choiceLabel({exploring: true}), 'Random trial')
  assert.equal(choiceLabel({exploring: true, uncertain: true}), 'Testing uncertainty')
  assert.equal(choiceLabel({testing: true, choices: 1, exploring: true}), 'Study trial')
  assert.equal(choiceLabel({safety: {cause: 'hurt'}, exploring: true}), 'Recovering')
  assert.equal(choiceLabel({encounter: true}), 'Checking surroundings')
  assert.equal(choiceLabel(null), '')
})

test('respawn notice requires a current recorded death and clears on a restored connection', () => {
  const row = {step: 1825, day: 3, result: 'death', interrupted: true, pos: [3, 4, 6]}
  const state = {status: 'I died. Rejoining', current: {result: row}, steps: row.step, recent: [row]}
  assert.equal(respawnNotice(state), 'Day 3   /   Step 1,825')
  assert.equal(respawnNotice({...state, current: null}), respawnNotice(state))
  for (const other of [{status: 'Exploring · recovering'}, {status: 'Attempt interrupted. Reconnecting'}, {steps: 1826},
    {current: {result: {...row, result: 'interrupted'}}}, {current: null, recent: []}]) {
    assert.equal(respawnNotice({...state, ...other}), null)
  }
})

test('sunrise camera recap uses bounded totals from the prior day only', () => {
  const review = {day: 3, questions: 15, surprises: 1, practiced: 32, text: 'private'}
  const row = {day: 4, step: 200, review}
  assert.deepEqual(sunriseNotice(row), {day: 3, heading: 'Day 3 in review', tests: '15 experiments   ·   1 surprise',
    practice: '32 outcomes rehearsed'})
  for (const invalid of [{day: 5}, {questions: -1}, {surprises: 16}, {practiced: 33}, {questions: '15'}]) {
    assert.equal(sunriseNotice({...row, review: {...review, ...invalid}}), null)
  }
  assert.equal(sunriseNotice(null), null)
})
test('monster markers preserve scale and position without user data, players or faraway creatures', () => {
  const entity = {id: 1, position: new Vec3(2, 64, 2), yaw: 1, type: 'mob', kind: 'Hostile mobs',
    width: .6, height: 2, username: 'private', metadata: {text: 'private'}}
  const markers = creatureMarkers({entity: {position: new Vec3(2, 64, 3)}, entities: [entity,
    {...entity, type: 'player'}, {...entity, position: new Vec3(200, 0, 0)}]})
  assert.deepEqual(markers, [{id: 1, pos: [2, 64, 2], width: .6, height: 2, yaw: 1}])
})

test('the spectator sees the same pre-action prediction and later evidence without model weights', () => {
  const memory = newMemory(11)
  const choice = choose(memory, view)
  const first = snapshot(memory, 'Exploring', view, choice, null)
  assert.equal(first.current.step, 1)
  assert.deepEqual(first.current.decision, choice.decision)
  assert.equal(first.current.result, null)
  const entry = learn(memory, view, choice, 'held', view)
  const next = snapshot(memory, 'Exploring', view, choice, entry)
  assert.equal(next.current.step, first.current.step)
  assert.equal(next.current.result.effect, entry.effect)
  assert.equal(next.trained, 1)
  assert.doesNotMatch(JSON.stringify(next), /weights|replay|lastEntry/)
})

test('terrain strips private data, accepts zero state ID and detaches all bot listeners', async () => {
  const column = JSON.stringify({sections: [], biomes: [], sectionMask: 0,
    blockEntities: {box: 'private'}, blockLightSections: ['private']})
  const bot = Object.assign(new EventEmitter(), {
    time: {timeOfDay: 343, day: 2}, health: 17,
    entity: {position: new Vec3(0, 64, 0), yaw: 1, pitch: .1},
    blockAt: () => ({name: 'grass_block'}),
    world: {getColumnAt: async () => ({toJson: () => column})}
  })
  const messages = []
  let resolveColumn
  const loaded = new Promise(resolve => { resolveColumn = resolve })
  const detach = follow(bot, (name, data) => {
    messages.push({name, data})
    if (name === 'column') resolveColumn(data)
  })
  const result = await loaded
  assert.equal(messages[0].name, 'reset')
  assert.deepEqual(messages[1].data.pos, [0, 64, 0])
  assert.doesNotMatch(JSON.stringify(result), /private/)
  bot.entity['onGround'] = true
  bot.emit('move')
  assert.equal(messages.at(-1).data.surface, 'grass')
  bot.emit('soundEffectHeard', 'entity.sheep.ambient', new Vec3(2, 64, 1), .9, 1)
  assert.equal(messages.at(-1).name, 'sound')
  assert.equal(messages.at(-1).data.kind, 'sheep')
  bot.emit('playerCollect', {})
  assert.equal(messages.at(-1).data.kind, 'sheep')
  bot.emit('playerCollect', bot.entity)
  assert.equal(messages.at(-1).data.kind, 'pickup')
  bot.emit('blockUpdate', {}, {position: new Vec3(-1, 64, -3), stateId: 0})
  assert.deepEqual(messages.at(-1), {name: 'block', data: {pos: [-1, 64, -3], stateId: 0}})
  bot.entity.position.x = NaN
  bot.emit('move')
  assert.equal(messages.at(-1).name, 'block')
  detach()
  assert.deepEqual(bot.eventNames(), [])
})

test('read-only HTTP and SSE use fixed local assets and reject foreign origins and mutations', async t => {
  const watch = await startWatch(0)
  t.after(() => watch.close())
  assert.match(watch.origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const get = (file, init = {}) => fetch(watch.origin + file, init)
  const doc = await get('/')
  assert.equal(doc.status, 200)
  assert.match(await doc.text(), /Pip’s thoughts/)
  assert.doesNotMatch(doc.headers.get('Content-Security-Policy'), /unsafe-eval/)
  assert.doesNotMatch(doc.headers.get('Content-Security-Policy'), /ws:/)
  const camera = await get('/cast')
  assert.match(camera.headers.get('Content-Security-Policy'), /connect-src 'self' ws:\/\/127\.0\.0\.1:\*/)
  assert.match(await camera.text(), /src="\/cast.js"/)
  const worker = await get('/terrain-worker.js')
  assert.match(worker.headers.get('Content-Security-Policy'), /default-src 'none'; script-src 'unsafe-eval'/)
  await worker.body.cancel()
  for (const file of ['/scene.js', '/cast.js', '/audio.js', '/sounds.js', '/hud.js', '/three.js', '/atlas.png', '/blocks.json', '/item/dirt.png']) {
    const asset = await get(file)
    assert.equal(asset.status, 200, file)
    await asset.body.cancel()
  }
  for (const file of ['/Memory.md', '/%2e%2e/Intention.md', '/.env', '/events?action=step']) {
    assert.equal((await get(file)).status, 404)
  }
  assert.equal((await get('/events', {method: 'POST'})).status, 405)
  assert.equal((await get('/events', {headers: {Origin: 'http://outside.invalid'}})).status, 403)
  const memory = newMemory(8), choice = choose(memory, view)
  watch.publish(memory, 'Exploring', view, choice)
  const stream = await get('/events')
  assert.equal(stream.headers.get('content-type'), 'text/event-stream')
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader()
  let received = ''
  while (!received.includes('event: state')) received += (await reader.read()).value
  assert.ok(received.includes(choice.key))
  await reader.cancel()
})

test('a freely selected matching trial advances the counter only after the result and the finding survives recent activity', () => {
  const memory = newMemory(1)
  memory.lab = {history: [{question: 'What changed?', verdict: 'Measured', measurements: 'One change.'}],
    active: {start: 1, family: 'survey', question: 'What else?', trials: [], limit: 8, offTopic: 0}}
  const empty = {...view, inventory: {}}
  const choice = choose(memory, empty)
  assert.equal(choice.decision.testing, false)
  assert.equal(choice.decision.matching, true)
  const before = snapshot(memory, 'Exploring', empty, choice, null)
  const entry = learn(memory, empty, choice, 'held', empty)
  const after = snapshot(memory, 'Exploring', empty, choice, entry)
  assert.equal(before.current.study.count, 0)
  assert.equal(after.current.study.count, 1)
  assert.equal(choice.study.count, 0)
  assert.equal(after.conclusion.findings, 'One change.')
})

test('HUD preserves hotbar order, duplicate stacks and empty slots, excluding armor, offhand and private item metadata', () => {
  const slots = Array(46).fill(null)
  slots[35] = slots[45] = {name: 'private', count: 1}
  slots[36] = {name: 'stick', count: 1, displayName: 'private', nbt: {note: 'private'}}
  slots[44] = {name: 'stick', count: 7}
  const bot = {inventory: {hotbarStart: 36, slots}, quickBarSlot: 8, food: 13, health: 7}
  const data = playerHud(bot)
  assert.deepEqual(data.slots, [{name: 'stick', count: 1}, ...Array(7).fill(null), {name: 'stick', count: 7}])
  assert.equal(data.selected, 8)
  assert.doesNotMatch(JSON.stringify(data), /private/)
  assert.equal(data.food, 13)
  assert.equal(data.health, 7)
  assert.deepEqual([0, 1, 2, 3, 4].map(i => fillAt(data.health, i)), [1, 1, 1, .5, 0])
  assert.equal(fillAt(data.food, 6), .5)
  assert.equal(playerHud({...bot, quickBarSlot: null, food: undefined}).food, null)
  assert.equal(playerHud({...bot, quickBarSlot: null}).selected, null)
  assert.equal(playerHud({}), undefined)
})

test('a stationary spectator receives inventory, hand and food changes once and releases every listener', () => {
  const inventory = Object.assign(new EventEmitter(), {hotbarStart: 36, slots: Array(46).fill(null)})
  const bot = Object.assign(new EventEmitter(), {
    time: {timeOfDay: 50, day: 1}, health: 20, food: 20, quickBarSlot: 0, inventory,
    entity: {position: new Vec3(0, 64, 0), yaw: 0, pitch: .1},
    world: {getColumnAt: async () => null}
  })
  const frames = []
  const detach = follow(bot, (type, value) => { if (type === 'hud') frames.push(value) })
  assert.equal(frames.length, 1)
  inventory.slots[39] = {name: 'dirt', count: 3}
  inventory.emit('updateSlot', 39)
  bot.emit('heldItemChanged')
  assert.equal(frames.length, 2)
  assert.equal(frames.at(-1).slots[3].count, 3)
  bot.quickBarSlot = 3
  bot.emit('heldItemChanged')
  assert.equal(frames.at(-1).selected, 3)
  bot.food = 17
  bot.emit('health')
  assert.equal(frames.at(-1).food, 17)
  Object.assign(bot, {oxygenLevel: 7})
  bot.emit('breath')
  assert.equal(frames.at(-1).air, 7)
  bot.emit('breath')
  assert.equal(frames.length, 5)
  detach()
  assert.deepEqual(inventory.eventNames(), [])
  assert.deepEqual(bot.eventNames(), [])
})
