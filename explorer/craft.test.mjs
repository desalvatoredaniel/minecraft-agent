import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import test from 'node:test'
import { tryGrid } from './craft.mjs'

const require = createRequire(import.meta.url)
const Item = require('prismarine-item')('1.16.5')
const windows = require('prismarine-windows')('1.16.5')
const input = new Item(1, 1).name

// Real Mineflayer window click semantics with arbitrary server previews.
// There is deliberately no registry, recipe API or craft helper on this bot.
function fixture(preview = null) {
  const inventory = windows.createWindow(0, 'minecraft:inventory', 'Inventory')
  const client = new EventEmitter()
  const clicks = []
  inventory.updateSlot(36, new Item(1, 3))
  return {
    _client: client, inventory, clicks,
    async clickWindow(slot, mouseButton, mode) {
      assert.ok(slot >= 0)
      clicks.push(slot)
      const click = { slot, mouseButton, mode, item: inventory.slots[slot], windowId: 0, id: clicks.length }
      if (slot === 0) inventory.updateSlot(0, null)
      inventory.acceptClick(click, 0)
      if (slot >= 1 && slot <= 4) inventory.updateSlot(0, preview?.(inventory.slots.slice(1, 5)) ?? null)
    },
    async closeWindow(window) {
      assert.equal(window, inventory)
      assert.equal(window.selectedItem, null)
    }
  }
}

test('only the final server preview counts, undo failed trials without losing inputs', async () => {
  const bot = fixture(([a, b]) => a && !b ? new Item(2, 4) : null)
  assert.equal(await tryGrid(bot, [input, input, null, null]), 'no output')
  assert.ok(!bot.clicks.includes(0))
  assert.equal(bot.inventory.slots[36].count, 3)
  assert.deepEqual(bot.inventory.slots.slice(0, 5), Array(5).fill(null))
  assert.equal(bot.inventory.selectedItem, null)
})

test('blind trials use one per cell, span stacks, collect once and sync returned items', async () => {
  const output = new Item(2, 4)
  const bot = fixture(cells => cells.every(item => item?.count === 1) ? output : null)
  const inv = bot.inventory
  inv.updateSlot(37, new Item(1, 1))
  inv.updateSlot(38, new Item(2, 2))
  bot.closeWindow = async () => {
    bot._client.emit('set_slot', { windowId: -2, slot: 0, item: Item.toNotch(new Item(3, 1)) })
  }
  assert.equal(await tryGrid(bot, Array(4).fill(input)), `crafted 4 ${output.name}`)
  assert.equal(bot.clicks.filter(s => s === 0).length, 1)
  assert.equal(inv.slots[36].type, 3)
  assert.equal(inv.slots[37], null)
  assert.equal(inv.slots[38].count, 6)
  assert.deepEqual(inv.slots.slice(0, 5), Array(5).fill(null))
  assert.equal(bot._client.listenerCount('set_slot'), 0)
})

test('a survival warning finishes the current click and restores inputs without taking a partial preview', async () => {
  const bot = fixture(([cell]) => cell ? new Item(2, 4) : null)
  const result = await tryGrid(bot, [input, input, null, null], null, () => bot.clicks.length > 0)
  assert.equal(result, 'Layout stopped to recover')
  assert.equal(bot.inventory.slots[36].count, 3)
  assert.ok(!bot.clicks.includes(0))
  assert.equal(bot.inventory.selectedItem, null)
})

test('an unknown menu or a stale handle cannot receive a grid click', async () => {
  const bot = fixture()
  const chest = windows.createWindow(1, 'minecraft:generic_9x3', 'Example')
  const grid = windows.createWindow(2, 'minecraft:crafting', 'Different')
  Object.assign(bot, {currentWindow: chest})
  await assert.rejects(tryGrid(bot, [input, ...Array(8).fill(null)], chest), /not clear/)
  await assert.rejects(tryGrid(bot, [input, ...Array(8).fill(null)], grid), /not clear/)
  assert.deepEqual(bot.clicks, [])
})

test('no space for the output leaves the ingredients untouched', async () => {
  const bot = fixture(([cell]) => cell ? new Item(2, 4) : null)
  const inv = bot.inventory
  while (inv.emptySlotCount()) inv.updateSlot(inv.firstEmptyInventorySlot(), new Item(3, 64))
  assert.equal(await tryGrid(bot, [input, null, null, null]), 'skipped: no room for output')
  assert.ok(!bot.clicks.includes(0))
  assert.equal(inv.slots[36].count, 3)
  assert.equal(inv.selectedItem, null)
})

test('invalid, missing and dirty inputs do not click, uncertain clicks are never replayed', async () => {
  const bot = fixture()
  assert.match(await tryGrid(bot, [input]), /invalid/)
  assert.match(await tryGrid(bot, Array(4).fill(input)), /missing/)
  bot.inventory.updateSlot(1, new Item(2, 1))
  await assert.rejects(tryGrid(bot, [input, null, null, null]), /not clear/)
  assert.deepEqual(bot.clicks, [])
  bot.inventory.updateSlot(1, null)
  bot.clickWindow = async slot => {
    bot.clicks.push(slot)
    throw new Error('disconnected')
  }
  await assert.rejects(tryGrid(bot, [null, null, input, null]), /disconnected/)
  assert.deepEqual(bot.clicks, [36])
})
