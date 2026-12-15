// The goal and study planners use exactly the layouts the body can try.
// Generating a menu never consumes randomness from the action network.
import { random } from './brain.mjs'
import { priorTrial } from './inquiry.mjs'

const pick = (model, all) => all[Math.floor(random(model) * all.length)]

// Try layouts in order of increasing complexity. Translate to the top left
// and use at most two distinct labels to keep the search small.
export function *layouts(inventory) {
  const items = Object.keys(inventory).filter(k => inventory[k] > 0)
  for (const mask of [1, 3, 5, 6, 9, 7, 11, 13, 14, 15]) {
    const cells = [0, 1, 2, 3].filter(i => mask & (1 << i))
    for (const first of items) {
      if (inventory[first] >= cells.length) yield cellsToGrid(cells, first, null, 0)
      for (const second of items) {
        if (first === second) continue
        // The first occupied cell is always "first", avoiding duplicates.
        for (let bits = 2; bits < (1 << cells.length); bits += 2) {
          const grid = cellsToGrid(cells, first, second, bits)
          const n = grid.filter(v => v === first).length
          if (n <= inventory[first] && cells.length - n <= inventory[second]) yield grid
        }
      }
    }
  }
}

function cellsToGrid(cells, first, second, bits) {
  const grid = [null, null, null, null]
  cells.forEach((cell, i) => { grid[cell] = bits & (1 << i) ? second : first })
  return grid
}

// Sample the newly observed shape without enumerating an exponential number
// of layouts. One-material patterns and mixed arrangements are both possible.
export function *largeLayouts(inventory, step) {
  const stock = Object.entries(inventory).filter(([, n]) => Number.isSafeInteger(n) && n > 0)
  if (!stock.length) return
  const generator = {seed: Math.imul(1 + step, 2654435761) >>> 0 || 1}
  const indices = Array.from({length: 9}, (_, i) => i)
  const total = stock.reduce((sum, [, n]) => sum + n, 0)
  const seen = new Set()
  for (let attempt = 0; attempt < 96; attempt++) {
    const size = 1 + (attempt % Math.min(9, total))
    const full = stock.filter(([, n]) => n >= size)
    const single = full.length && random(generator) < .5 ? pick(generator, full)[0] : null
    const left = {...inventory}
    const grid = Array(9).fill(null)
    const empty = [...indices]
    for (let n = 0; n < size; n++) {
      const index = pick(generator, empty)
      empty.splice(empty.indexOf(index), 1)
      const item = single ?? pick(generator, stock.filter(([name]) => left[name] > 0))[0]
      left[item]--
      grid[index] = item
    }
    const id = grid.join('/')
    if (seen.has(id)) continue
    seen.add(id)
    yield grid
  }
}

export function layoutKey(grid) {
  const side = Math.sqrt(grid.length)
  const rows = []
  for (let n = 0; n < grid.length; n += side) {
    rows.push('[' + grid.slice(n, n + side).map(x => x ?? '·').join(' ') + ']')
  }
  return 'craft ' + rows.join(' ')
}

export function tried(memory, key) {
  const trial = priorTrial(memory, key)
  return trial?.observed ? trial.observed.attempts > 0 : !!trial?.since
}

// Count enough distinct unknown patterns for a study. A material repeated
// in three cells still contributes just one trial. A sampled large grid is
// a snapshot of what is offered now, never a claim about every possibility.
export function opportunities(memory, inventory, side) {
  const grids = side === 3 ? largeLayouts(inventory, memory.steps) : layouts(inventory)
  const remaining = new Set(Object.keys(inventory).filter(k => inventory[k] > 0))
  const counts = new Map()
  for (const grid of grids) {
    if (tried(memory, layoutKey(grid))) continue
    for (const item of new Set(grid)) {
      if (!remaining.has(item)) continue
      const n = (counts.get(item) ?? 0) + 1
      counts.set(item, n)
      if (n === 3) remaining.delete(item)
    }
    if (!remaining.size) break
  }
  return counts
}
