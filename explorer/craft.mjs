// A 1.16.5 inventory has four input cells (1–4). The server sends the
// resulting preview in slot 0 before acknowledging each input click.
export async function tryGrid(bot, grid) {
  const inv = bot.inventory
  if (bot.currentWindow || inv.selectedItem || inv.slots.slice(0, 5).some(Boolean)) {
    throw new Error('Crafting inventory is not clear')
  }
  if (!Array.isArray(grid) || grid.length !== 4 || !grid.some(Boolean)) return 'skipped: invalid grid'

  // Reserve one unit per occupied cell before touching any stack.
  const stock = inv.items().map(({ name, count, slot }) => ({ name, count, slot }))
  const moves = []
  for (const [index, name] of grid.entries()) {
    if (name === null) continue
    const source = stock.find(s => s.name === name && s.count > 0)
    if (!source) return 'skipped: missing inputs'
    source.count--
    moves.push({ source: source.slot, cell: index + 1, name })
  }

  // An unconfirmed click must end this attempt. Never replay it or click
  // blindly with an unknown cursor. Reconnect for a fresh inventory instead.
  async function click(slot, button = 0) {
    if (bot.currentWindow || bot.inventory !== inv) throw new Error('Inventory changed')
    await bot.clickWindow(slot, button, 0)
  }
  function checkCursor() {
    if (inv.selectedItem) throw new Error('Unexpected item on cursor')
  }
  for (const { source, cell, name } of moves) {
    if (inv.slots[source]?.name !== name) throw new Error('Crafting input changed')
    await click(source)
    await click(cell, 1)
    if (inv.selectedItem) await click(source)
    checkCursor()
  }

  const output = inv.slots[0]
  const stack = output && inv.items().find(s => s.name === output.name &&
    s.metadata === output.metadata && !s.nbt && !output.nbt && s.count + output.count <= s.stackSize)
  const destination = stack?.slot ?? inv.firstEmptyInventorySlot()
  if (!output || destination == null) {
    // Even if an intermediate layout had a preview, only take the final one.
    for (const { source, cell } of moves.reverse()) {
      await click(cell)
      await click(source)
      checkCursor()
    }
    return output ? 'skipped: no room for output' : 'no output'
  }

  await click(0)
  if (inv.selectedItem?.name !== output.name || inv.selectedItem.count !== output.count) {
    throw new Error('Crafting output changed')
  }
  await click(destination)
  checkCursor()
  await closeGrid(bot, inv, output.constructor)
  return `crafted ${output.count} ${output.name}`
}

async function closeGrid(bot, inv, Item) {
  // Some attempts leave items in the input cells. Closing returns them to
  // the inventory via window -2 (raw player slots), ignored by Mineflayer
  // 4.39. Decode only what the server returned, with the same Item class.
  function onReturn({ windowId, slot, item }) {
    if (windowId !== -2 || slot < 0 || slot > 35) return
    inv.updateSlot(slot < 9 ? inv.hotbarStart + slot : slot, Item.fromNotch(item))
  }
  bot._client.on('set_slot', onReturn)
  try {
    await bot.closeWindow(inv)
    // As in Mineflayer's craft plugin, consumed inputs are not echoed.
    for (let i = 1; i <= 4; i++) inv.updateSlot(i, null)
  } finally {
    bot._client.off('set_slot', onReturn)
  }
}
