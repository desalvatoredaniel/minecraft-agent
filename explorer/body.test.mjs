import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { Vec3 } from 'vec3'
import { perform, sense } from './body.mjs'

const positionOf = ({pos: [x, y, z]}) => new Vec3(x, y, z)

// Exercise the same raycaster as the game client against opaque test shapes.
function scene() {
  const World = createRequire(import.meta.url)('prismarine-world')('1.16.5')
  const world = new World().sync
  const cells = new Map()
  world.getBlock = p => {
    const position = p.floored()
    const name = cells.get(position.toString())
    return { position, name, stateId: 88, shapes: name ? [[0, 0, 0, 1, 1, 1]] : [] }
  }
  const controls = []
  const bot = {
    world, blockAt: world.getBlock, health: 17, _client: new EventEmitter(),
    entity: { position: new Vec3(0.5, 1, 0.5), eyeHeight: 1.62, yaw: 0, pitch: 0, isInWater: true },
    entities: {},
    inventory: { items: () => [{ name: 'x', count: 3 }, { name: 'x', count: 2 }] },
    setControlState(key, value) { controls.push([key, value]) },
    clearControlStates() { controls.push('clear') },
    async waitForTicks(ticks) { controls.push(ticks) },
    async look(yaw, pitch) { Object.assign(this.entity, {yaw, pitch}) },
    async lookAt(point) { controls.push(point.toArray()) }
  }
  const wall = (z, name) => {
    for (let x = -10; x <= 10; x++) {
      for (let y = -8; y <= 12; y++) cells.set(new Vec3(x, y, z).toString(), name)
    }
  }
  const drop = (z, name) => {
    bot.entities[name] = { position: new Vec3(0.5, 1, z), getDroppedItem: () => ({ name }) }
  }
  return { bot, controls, wall, drop, cells }
}

test('observations contain only first hits and exposed drops in the gaze sweep', () => {
  const { bot, wall, drop } = scene()
  wall(-3, 'near')
  wall(-4, 'behind')
  wall(2, 'back')
  drop(-1, 'visible')
  drop(-5, 'occluded')
  drop(1, 'back')
  drop(-12, 'far')
  bot.entities.pending = { position: new Vec3(0.5, 1, -1), getDroppedItem() { throw Error('pending') } }
  const { blocks, drops, ...self } = sense(bot)
  assert.deepEqual(self, { pos: [0.5, 1, 0.5], yaw: 0, pitch: 0, health: 17, wet: true, inventory: { x: 5 } })
  assert.deepEqual(blocks[0], { name: 'near', pos: [0, 2, -3], face: [0, 0, 1], distance: 2.5 })
  assert.ok(blocks.every(block => block.name === 'near' && block.distance <= 10))
  assert.equal(new Set(blocks.map(block => block.pos.join())).size, blocks.length)
  assert.deepEqual(drops, [{ name: 'visible', pos: [0.5, 1, -1], distance: 2.12 }])
})

test('turns change the field of view and distance limits hold without occlusion', async () => {
  const { bot, wall, drop } = scene()
  wall(-12, 'far')
  wall(4, 'behind')
  drop(-12, 'far')
  assert.deepEqual(sense(bot).blocks, [])
  assert.deepEqual(sense(bot).drops, [])
  await perform(bot, { kind: 'turn', degrees: -90 })
  assert.equal(sense(bot).yaw, 270)
  await perform(bot, { kind: 'turn', degrees: -90 })
  assert.equal(sense(bot).blocks[0].name, 'behind')
})

test('the whole sight fan rotates, with an exact center ray at either pole even on cell boundaries', async () => {
  const {bot, cells} = scene()
  for (const y of [4, 5, 0, -1]) cells.set(new Vec3(0, y, 0).toString(), 'same')
  assert.ok(!sense(bot).blocks.some(b => b.pos[1] >= 4))
  const cast = bot.world.raycast.bind(bot.world)
  const rays = []
  bot.world.raycast = (origin, ray, distance) => {
    rays.push(ray.toArray().map(x => +x.toFixed(8)).join())
    return cast(origin, ray, distance)
  }
  for (const yaw of [0, .72, 3, 4.91]) {
    bot.entity.yaw = yaw
    for (const x of [0, .5, .999999]) {
      bot.entity.position = new Vec3(x, 1, x)
      for (const sign of [1, -1]) {
        await perform(bot, {kind: 'turn', pitch: sign * 90})
        bot.entity.pitch -= sign * .07 * Math.PI / 180
        rays.length = 0
        const view = sense(bot)
        assert.equal(bot.entity.yaw, yaw)
        assert.equal(view.pitch, sign * 90)
        assert.equal(new Set(rays).size, 72)
        assert.ok(rays.includes([0, sign, 0].join()))
        assert.deepEqual(view.blocks.map(b => b.pos[1]), [sign > 0 ? 4 : 0])
        assert.deepEqual(view.blocks[0].face, [0, -sign, 0])
      }
    }
  }
  await perform(bot, {kind: 'turn', degrees: 45})
  assert.equal(sense(bot).pitch, 0)
})

test('drops and reachable targets follow the current pitch and still require clear sight', async () => {
  const {bot, cells} = scene()
  const item = y => ({position: new Vec3(.5, y, .5), getDroppedItem: () => ({name: 'item'})})
  bot.entities = {near: item(4), hidden: item(7), far: item(15)}
  cells.set(new Vec3(0, 5, 0).toString(), 'ceiling')
  assert.deepEqual(sense(bot).drops, [])
  await perform(bot, {kind: 'turn', pitch: 90})
  const {blocks: [target], drops} = sense(bot)
  assert.deepEqual(drops.map(d => d.pos[1]), [4])
  assert.equal(target.name, 'ceiling')
  await perform(bot, {kind: 'turn', pitch: 0})
  assert.match(await perform(bot, {kind: 'use', target}), /no longer visible/)
  for (const action of [{pitch: NaN}, {pitch: 45}, {pitch: 90, degrees: 45}, {pitch: null}]) {
    assert.equal(await perform(bot, {kind: 'turn', ...action}), 'Invalid turn')
  }
  assert.equal(sense(bot).pitch, 0)
  bot.entity.pitch = NaN
  assert.throws(() => sense(bot), /valid player position/)
})

test('only visible monsters can be approached with the attack control, never players, passive creatures or stale IDs', async () => {
  const {bot, wall} = scene()
  const mob = {type: 'mob', kind: 'Hostile mobs', name: 'x', id: 4, position: new Vec3(.5, 1, -1), height: 2}
  bot.entities[4] = mob
  bot.entities[6] = {...mob, id: 6, type: 'player'}
  bot.entities[7] = {...mob, id: 7, kind: 'Passive mobs'}
  bot.entities[8] = {...mob, id: 8, position: new Vec3(.5, 1, -4)}
  wall(-2, 'stone')
  const seen = sense(bot).creatures
  assert.deepEqual(seen.map(e => e.id), [4])
  delete bot.entities[4]
  assert.match(await perform(bot, {kind: 'attack', target: seen[0]}), /out of reach/)
})

test('a missing pose during respawn never enters the raycaster', () => {
  const { bot } = scene()
  bot.world.raycast = () => assert.fail('invalid ray')
  bot.entity.position.y = NaN
  assert.throws(() => sense(bot), /valid player position/)
})

test('walk, jump and swim hold bounded controls, released even on a failed tick', async () => {
  const { bot, controls } = scene()
  for (const kind of ['walk', 'jump', 'swim']) {
    await perform(bot, { kind })
    assert.deepEqual(controls.splice(0), [
      ['forward', true], ...(kind === 'walk' ? [] : [['jump', true]]),
      kind === 'swim' ? 16 : 10, 'clear', 6
    ])
  }
  bot.waitForTicks = async () => { throw Error('offline') }
  await assert.rejects(perform(bot, { kind: 'walk' }), /offline/)
  assert.equal(controls.at(-1), 'clear')
})

test('relative controls can move in any direction or jump alone, measuring actual vertical motion', async () => {
  const {bot, controls} = scene()
  for (const direction of ['back', 'left', 'right', 'forward']) {
    for (const kind of ['walk', 'jump']) {
      await perform(bot, {kind, direction})
      assert.deepEqual(controls.splice(0), [[direction, true], ...(kind === 'jump' ? [['jump', true]] : []),
        10, 'clear', 6])
    }
  }
  const events = new EventEmitter()
  bot.on = events.on.bind(events)
  bot.off = events.off.bind(events)
  const jump = {kind: 'jump', direction: 'still', peak: undefined}
  bot.waitForTicks = async ticks => {
    if (ticks === 10) {
      for (const y of [1.4, 1.9, 2.23, 1.8, 1]) {
        bot.entity.position.y = y
        events.emit('physicsTick')
      }
    }
  }
  assert.equal(await perform(bot, jump), 'Held movement controls')
  assert.deepEqual(controls.filter(Array.isArray), [['jump', true]])
  assert.equal(jump.peak, 1.23)
  assert.equal(events.listenerCount('physicsTick'), 0)
  bot.waitForTicks = async () => {}
  await perform(bot, jump)
  assert.equal(jump.peak, 0)
})

test('invalid movement never presses a key or touches inventory', async () => {
  const {bot, controls} = scene()
  const motion = {direction: 'back', jump: false, ticks: 5}
  for (const action of [{kind: 'walk', direction: 'still'}, {kind: 'jump', direction: 'sprint'},
    {kind: 'swim', direction: 'back'}, {kind: 'place', motion: {...motion, ticks: 3}},
    {kind: 'use', motion: {...motion, jump: 1}}, {kind: 'use', motion: {...motion, direction: 'still'}},
    {kind: 'craft', motion}, {kind: 'mine', motion}, {kind: 'jump', motion}, {kind: 'use', motion: null}]) {
    assert.match(await perform(bot, action), /^skipped:/)
    assert.deepEqual(controls.splice(0), ['clear'])
  }
})

test('pickup approaches visible items and refuses a stale target', async () => {
  const { bot, controls, drop, wall } = scene()
  drop(-6, 'x')
  const action = { kind: 'pickup', target: sense(bot).drops[0] }
  await perform(bot, action)
  assert.deepEqual(controls.splice(0), [[0.5, 1, -6], ['forward', true], 14, 'clear', 6])
  wall(-3, 'barrier')
  assert.match(await perform(bot, action), /no longer visible/)
  assert.deepEqual(controls, ['clear', 6])
})

test('mining empties the hand and only counts a server update at the chosen target', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const { bot, wall } = scene()
  wall(-3, 'a')
  const target = sense(bot).blocks[0]
  const action = { kind: 'mine', target }
  bot.heldItem = { name: 'x' }
  bot.inventory.firstEmptyInventorySlot = () => null
  assert.match(await perform(bot, action), /No room/)
  bot.inventory.firstEmptyInventorySlot = () => 40
  bot.unequip = async () => { bot.heldItem = null }
  bot.dig = async (block, force, face) => {
    assert.equal(bot.heldItem, null)
    assert.deepEqual(block.position.toArray(), target.pos)
    assert.deepEqual(face.toArray(), target.face)
    bot._client.emit('block_change', { location: block.position.offset(0, 1, 0), type: 0 })
  }
  const result = perform(bot, action)
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(1800)
  assert.equal(await result, 'Digging attempted')
  bot.dig = async block => bot._client.emit('acknowledge_player_digging', { location: block.position, block: 0 })
  assert.equal(await perform(bot, action), 'Target changed in view')
  bot.dig = async () => { throw Error('Digging aborted') }
  assert.equal(await perform(bot, action), 'Digging stopped')
  assert.deepEqual(bot._client.eventNames(), [])
})

test('a late server change counts after client prediction and the extra wait yields to injury or refusal', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  for (const cause of ['late', 'injury', 'refused']) {
    const {bot, wall} = scene()
    wall(-3, 'surface')
    const target = sense(bot).blocks[0]
    const location = positionOf(target)
    const events = new EventEmitter()
    bot.on = events.on.bind(events)
    bot.off = events.off.bind(events)
    let hurt = false
    bot.dig = async () => {
      bot._client.emit('acknowledge_player_digging', {location, block: 88, status: 0, successful: true})
      bot._client.emit('block_change', {location})
    }
    const digging = perform(bot, {kind: 'mine', target}, () => hurt)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(events.listenerCount('physicsTick'), 1)
    t.mock.timers.tick(1200)
    if (cause === 'injury') {
      hurt = true
      events.emit('physicsTick')
    } else if (cause === 'refused') {
      bot._client.emit('acknowledge_player_digging', {location, block: 88, status: 2, successful: false})
    } else {
      bot._client.emit('block_change', {location, type: 0})
    }
    assert.equal(await digging, cause === 'late' ? 'Target changed in view' : 'Digging attempted')
    assert.deepEqual(bot._client.eventNames(), [])
    assert.deepEqual(events.eventNames(), [])
  }
})

test('a slow action can finish past seven seconds, and a watchdog cancellation is distinct from an interruption', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  for (const duration of [8000, 15000]) {
    const {bot, wall} = scene()
    wall(-3, 'sample')
    const target = sense(bot).blocks[0]
    let stopped = false
    bot.dig = async block => {
      t.mock.timers.tick(duration)
      if (stopped) throw Error('Digging aborted')
      bot._client.emit('block_change', {location: block.position, type: 0})
    }
    bot.stopDigging = () => { stopped = true }
    assert.equal(await perform(bot, {kind: 'mine', target}),
      duration === 8000 ? 'Target changed in view' : 'Digging stopped at time limit')
    assert.deepEqual(bot._client.eventNames(), [])
  }
})

function station() {
  const {bot, wall, controls} = scene()
  wall(-3, 'unknown')
  const target = sense(bot).blocks[0]
  const events = new EventEmitter()
  const menu = {type: 'minecraft:crafting', craftingResultSlot: 0, inventoryStart: 10, inventoryEnd: 46,
    slots: Array(46).fill(null)}
  return {target, menu, events, controls, wall, bot: Object.assign(bot, {
    on: events.on.bind(events), off: events.off.bind(events), currentWindow: null,
    activateBlock: async () => {}, closeWindow: async opened => {
      assert.equal(opened, menu)
      bot.currentWindow = null
    }
  })}
}

test('timed use empties the hand first, clicks once and releases movement before the menu opens', async () => {
  const {bot, events, target, menu, controls} = station()
  bot.heldItem = {name: 'x'}
  bot.inventory.firstEmptyInventorySlot = () => 40
  bot.unequip = async () => { controls.push('empty'); bot.heldItem = null }
  bot.lookAt = async (point, force) => {
    assert.ok(force)
    assert.deepEqual(point.toArray(), positionOf(target).offset(.5, .5, .5).toArray())
    controls.push('aim')
  }
  bot.activateBlock = async () => {
    controls.push('click')
    bot.currentWindow = menu
    events.emit('windowOpen', menu)
  }
  const motion = {direction: 'left', jump: false, ticks: 8}
  assert.equal(await perform(bot, {kind: 'use', target, motion}), 'Opened a 3×3 grid')
  assert.deepEqual(controls, ['empty', ['left', true], 8, 'clear', 'aim', 'click', 6, 'clear'])
  assert.equal(bot.currentWindow, null)
  assert.deepEqual(events.eventNames(), [])
  assert.deepEqual(bot._client.eventNames(), [])
})

test('a timed placement aims at the exposed face on the selected tick and requires server confirmation', async () => {
  const {bot, cells, controls} = scene()
  const events = new EventEmitter()
  bot.on = events.on.bind(events)
  bot.off = events.off.bind(events)
  cells.set(new Vec3(0, 0, 0).toString(), 'support')
  bot.entity.pitch = -Math.PI / 2
  const target = sense(bot).blocks[0]
  bot.equip = async item => { controls.push('equip'); bot.heldItem = item }
  bot.waitForTicks = async ticks => {
    controls.push(ticks)
    bot.entity.position.y = ticks === 5 ? 2.2 : 2
    events.emit('physicsTick')
  }
  bot.lookAt = async (point, force) => {
    assert.ok(force)
    assert.deepEqual(point.toArray(), [.5, 1, .5])
    controls.push('aim')
  }
  bot.placeBlock = async (block, face) => {
    controls.push('click')
    events.emit('blockPlaced', null, {position: block.position.plus(face), name: 'x'})
  }
  const placement = {kind: 'place', item: 'x', target, motion: {direction: 'still', jump: true, ticks: 5},
    placed: undefined, peak: undefined}
  assert.equal(await perform(bot, placement), 'Placement observed')
  assert.equal(placement.peak, 1.2)
  assert.deepEqual(placement.placed, {pos: [0, 1, 0], name: 'x'})
  assert.deepEqual(controls, ['equip', ['jump', true], 5, 'clear', 'aim', ['sneak', true], 'click', 'clear', 6])
  bot.placeBlock = async () => {}
  await assert.rejects(perform(bot, placement), /Placement response unconfirmed/)
  assert.equal(placement.placed, undefined)
  assert.deepEqual(events.eventNames(), [])
})

test('movement aborts on injury, a stale target, a changed hand or a failed tick before any click', async () => {
  for (const cause of ['injury', 'range', 'occlusion', 'identity', 'hand', 'offline']) {
    const {bot, events, target, controls, wall} = station()
    let hurt = false
    bot.equip = async item => { bot.heldItem = item }
    bot.placeBlock = bot.activateBlock = async () => { assert.fail('unexpected click') }
    bot.waitForTicks = async ticks => {
      if (ticks !== 2) return
      if (cause === 'range') bot.entity.position.z += 3
      if (cause === 'occlusion') wall(-1, 'near')
      if (cause === 'identity') wall(-3, 'different')
      if (cause === 'hand') bot.heldItem = null
      if (cause === 'offline') throw Error('lost connection')
      if (cause === 'injury') {
        hurt = true
        events.emit('physicsTick')
        assert.equal(controls.at(-1), 'clear')
      }
    }
    const motion = {direction: 'right', jump: true, ticks: 2}
    const promise = perform(bot, {kind: cause === 'occlusion' ? 'use' : 'place', target, item: 'x', motion}, () => hurt)
    if (cause === 'offline') await assert.rejects(promise, /lost connection/)
    else assert.match(await promise, /^(skipped:|Target no longer visible)/)
    assert.equal(controls.at(-1), 'clear')
    assert.deepEqual(events.eventNames(), [])
  }
})

test('a delayed grid waits for its loaded slots after the local ticks have passed and closes before the next action', async () => {
  const {bot, events, target, menu} = station()
  const click = perform(bot, {kind: 'use', target})
  await new Promise(resolve => setImmediate(resolve))
  // A different surface changes, then the requested one updates while a
  // window is still loading. Neither should end the observation early.
  const location = positionOf(target)
  bot._client.emit('block_change', {location: location.offset(0, 1, 0)})
  await new Promise(resolve => setImmediate(resolve))
  bot.currentWindow = menu
  bot._client.emit('block_change', {location})
  await new Promise(resolve => setImmediate(resolve))
  events.emit('windowOpen', menu)
  assert.equal(await click, 'Opened a 3×3 grid')
  assert.equal(bot.currentWindow, null)
  assert.deepEqual(events.eventNames(), [])
  assert.deepEqual(bot._client.eventNames(), [])
  assert.equal(await perform(bot, {kind: 'turn', degrees: 45}), 'Turned')
})

test('a blank surface needs an acknowledgement and a missing reply cannot become negative evidence', async t => {
  t.mock.timers.enable({apis: ['setTimeout']})
  const {bot, events, target} = station()
  let sends = 0
  bot.activateBlock = async () => { sends++ }
  const first = perform(bot, {kind: 'use', target})
  await new Promise(resolve => setImmediate(resolve))
  bot._client.emit('block_change', {location: positionOf(target)})
  assert.equal(await first, 'No visible response')
  const missing = assert.rejects(perform(bot, {kind: 'craft', target, grid: Array(9).fill('x')}),
    /Use response unconfirmed/)
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(4000)
  await missing
  assert.equal(sends, 2)
  assert.deepEqual(events.eventNames(), [])
  assert.deepEqual(bot._client.eventNames(), [])
})

test('only a confirmed, in-view, unoccluded attachment remains available to use', async () => {
  const {bot, wall} = scene()
  wall(-4, 'support')
  const block = sense(bot).blocks.find(b => b.pos.toString() === '0,2,-4')
  assert.ok(block)
  const events = new EventEmitter()
  bot.on = events.on.bind(events)
  bot.off = events.off.bind(events)
  bot.equip = async item => { bot.heldItem = item }
  const read = bot.blockAt
  const attachment = {position: new Vec3(0, 0, 0), name: 'x', shapes: []}
  bot.blockAt = pos => attachment.position.equals(pos) ? attachment : read(pos)
  bot.placeBlock = async (target, face) => {
    const position = target.position.plus(face)
    attachment.position = position
    events.emit('blockPlaced', {position, name: 'empty'}, attachment)
  }
  const see = () => sense(bot).blocks.some(b => b.name === 'x')
  assert.equal(see(), false)
  assert.equal(await perform(bot, {kind: 'place', target: block, item: 'x'}), 'Placement observed')
  assert.equal(events.listenerCount('blockPlaced'), 0)
  assert.equal(see(), true)
  await perform(bot, {kind: 'turn', pitch: 90})
  assert.equal(see(), false)
  await perform(bot, {kind: 'turn', pitch: 0})
  assert.equal(see(), true)
  bot.entity.yaw = Math.PI
  assert.equal(see(), false)
  bot.entity.yaw = 0
  bot.entity.position.z = 4.5
  assert.equal(see(), false)
  bot.entity.position.z = .5
  attachment.name = 'different'
  assert.equal(see(), false)
  attachment.name = 'x'
  wall(-1, 'wall')
  assert.equal(see(), false)
})

test('placement uses only an inventory item and visible face within reach', async () => {
  const { bot, wall, controls } = scene()
  wall(-7, 'far')
  const action = { kind: 'place', item: 'x', target: sense(bot).blocks[0] }
  action.target.distance = 1
  assert.match(await perform(bot, action), /reach/)
  wall(-3, 'near')
  action.target = sense(bot).blocks[0]
  assert.match(await perform(bot, { ...action, item: 'y' }), /inventory/)
  bot.equip = async item => { bot.heldItem = item }
  const events = new EventEmitter()
  bot.on = events.on.bind(events)
  bot.off = events.off.bind(events)
  bot.placeBlock = async (block, face) => {
    assert.equal(bot.heldItem.name, 'x')
    assert.equal(block.name, 'near')
    assert.deepEqual(face.toArray(), [0, 0, 1])
    events.emit('blockPlaced', null, {position: block.position.plus(face), name: 'x'})
  }
  assert.equal(await perform(bot, action), 'Placement observed')
  bot.placeBlock = async () => { throw Error('Server refused to place x') }
  assert.equal(await perform(bot, action), 'Placement refused')
  assert.deepEqual(controls.slice(-3), [['sneak', true], 'clear', 6])
  bot.placeBlock = async () => { throw Error('offline') }
  await assert.rejects(perform(bot, action), /offline/)
  assert.equal(controls.at(-1), 'clear')
})

test('a changed surface, stale reply and absent placement reply are distinct', async () => {
  const {bot, wall} = scene()
  wall(-3, 'near')
  const events = new EventEmitter()
  bot.on = events.on.bind(events)
  bot.off = events.off.bind(events)
  bot.equip = async item => { bot.heldItem = item }
  const action = {kind: 'place', item: 'x', target: sense(bot).blocks[0], placed: undefined}
  bot.placeBlock = async (block, face) => {
    events.emit('blockPlaced', null, {position: block.position.plus(face), name: 'other'})
  }
  assert.equal(await perform(bot, action), 'Surface changed to other')
  assert.equal(action.placed.name, 'other')
  bot.placeBlock = async block => {
    events.emit('blockPlaced', null, {position: block.position, name: 'x'})
  }
  await assert.rejects(perform(bot, action), /Placement response unconfirmed/)
  assert.equal(action.placed, undefined)
  bot.placeBlock = async () => {}
  await assert.rejects(perform(bot, action), /Placement response unconfirmed/)
  assert.equal(events.listenerCount('blockPlaced'), 0)
})
