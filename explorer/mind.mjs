// The learner only receives plain observations. Names are equality keys, never
// hints about what to do. The same policy works with arbitrary symbol names.
export const newMemory = () => ({
  version: 1, steps: 0, trials: {}, places: {}, sightings: {}, recent: []
})

const travel = kind => ['walk', 'jump', 'swim'].includes(kind)
const region = pos => pos.map(n => Math.floor(n / 4)).join(',')
const heading = yaw => (Math.round(yaw / 45) % 8 + 8) % 8
const changed = (a, b) => Math.hypot(b[0] - a[0], b[2] - a[2])
const count = (object, key) => Object.hasOwn(object, key) ? object[key] : 0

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

function context(view) {
  const near = view.blocks.some(b => b.distance < 2 && b.pos[1] >= Math.floor(view.pos[1]))
  return (view.wet ? 'wet' : 'dry') + (near ? ', close surface' : ', open view')
}

function *options(view, step) {
  const scene = context(view)
  for (const kind of view.wet ? ['swim', 'walk', 'jump'] : ['walk', 'jump']) {
    yield {action: {kind}, key: kind + ' · ' + scene}
  }
  for (const degrees of [90, -90]) yield {action: {kind: 'turn', degrees}, key: 'turn ' + degrees + '°'}
  const types = new Map()
  for (const block of view.blocks) {
    if (block.distance > 4) continue
    if (!types.has(block.name)) types.set(block.name, [])
    types.get(block.name).push(block)
  }
  for (const [name, blocks] of types) {
    const target = blocks[step % blocks.length]
    yield {action: {kind: 'mine', target}, key: 'mine ' + name}
    for (const item of Object.keys(view.inventory)) {
      yield {action: {kind: 'place', item, target}, key: 'place ' + item + ' against ' + name}
    }
  }
  for (const target of view.drops) {
    yield {action: {kind: 'pickup', target}, key: 'pickup ' + target.name}
  }
  for (const grid of layouts(view.inventory)) {
    const labels = grid.map(x => x ?? '·')
    yield {action: {kind: 'craft', grid}, key: 'craft [' + labels.slice(0, 2).join(' ') + '] [' + labels.slice(2).join(' ') + ']'}
  }
}

export function choose(memory, view, focus = 'balanced') {
  const {recent, trials, places} = memory
  const last = recent.at(-1)
  const stalled = last && travel(last.kind) && !last.effect
  const here = places[region(view.pos)]
  const triedHere = here?.directions[heading(view.yaw)] ?? 0
  // Project one map square from my own position. This is a memory lookup,
  // with no access to whether a path in that direction actually exists.
  function visited(degrees) {
    const [x, y, z] = view.pos
    const radians = (view.yaw + degrees) * Math.PI / 180
    return Boolean(places[region([x - 4 * Math.sin(radians), y, z - 4 * Math.cos(radians)])])
  }
  const familiar = visited(0)
  const stationary = recent.length >= 3 && recent.slice(-3).every(r => !travel(r.kind))
  const traveling = recent.length >= 2 && recent.slice(-2).every(r => travel(r.kind))
  let best
  for (const {key, action} of options(view, memory.steps)) {
    if (last?.interrupted && last.key === key) continue
    const {kind} = action
    const stat = trials[key]
    const attempts = stat?.attempts ?? 0
    const effects = stat?.effects ?? 0
    const motion = travel(kind)
    const group = motion || kind === 'turn' ? 'travel' : kind === 'craft' ? 'craft' : 'interact'
    // Favor untested experiments and repeat effects that have held up.
    // Recent failures and harm matter even after many earlier successes.
    let score = 1.4 / Math.sqrt(1 + attempts) + (effects - 3 * (stat?.harm ?? 0)) / (attempts + 2)
    // Repeat a useful experiment when its observed output is missing.
    // When we already have some, spend the inputs on new questions.
    if (stat?.yields) {
      const stocked = stat.goods?.some(item => count(view.inventory, item) > 0)
      score += stocked ? -0.45 : 0.4 * stat.yields / attempts
    }
    if (group === focus) score += 0.65
    if (traveling && group !== 'travel') score += 0.85
    if (motion) score += (stationary ? 2.5 : 0.32) + 0.32 / (1 + triedHere) - (familiar ? 0.2 : 0)
    if (kind === 'turn') {
      const visits = here?.directions[heading(view.yaw + action.degrees)] ?? 0
      score += (stalled || triedHere > 2 ? 1.3 : -0.45) - 0.1 * Math.min(visits, 5)
      if (familiar && !visited(action.degrees)) score += 1
      if (last?.kind === 'turn') score -= 2
    }
    if (kind === 'pickup') score += 1.2 / Math.sqrt(1 + attempts - effects)
    if (kind === 'craft') score += 0.15
    if (last?.key === key) score -= last.effect ? 0.45 : 1.75
    if (!motion && recent.slice(-4).some(r => r.kind === kind)) score -= 0.6
    if (!best || score > best.score) best = {action, key, score}
  }
  const {kind, target} = best.action
  const question = {
    walk: 'How far can I walk here?', jump: 'Can I get farther by jumping?',
    swim: 'Can I move through this or rise?', turn: 'Will turning reveal a different surface?',
    mine: 'Will this change the ' + target?.name + ' I see?',
    pickup: 'Can I reach the ' + target?.name + ' and collect it?',
    craft: 'Does this arrangement produce anything?', place: 'Can I leave this here?'
  }[kind]
  const trial = trials[best.key]
  const evidence = trial
    ? 'I saw the effect ' + trial.effects + ' out of ' + trial.attempts + ' times in similar conditions.'
    : 'This is a new experiment for me.'
  const example = trial?.example
  const recall = example?.changes.length
    ? ' At step ' + example.step + ' my inventory changed by ' + example.changes.join(', ') + '.' : ''
  const trail = kind === 'turn' && familiar && !visited(best.action.degrees)
    ? ' I remember the area ahead, but have no record of visiting the next area in this direction.' : ''
  return {...best, reason: question + ' ' + evidence + recall + trail}
}

function trim(entries, limit) {
  const keys = Object.keys(entries)
  if (keys.length > limit) {
    const priority = row => Number(Boolean(row.yields || row.harm))
    keys.sort((a, b) => priority(entries[a]) - priority(entries[b]) || entries[a].last - entries[b].last)
    for (const key of keys.slice(0, keys.length - limit)) delete entries[key]
  }
}

export function learn(memory, before, choice, result, after) {
  const step = ++memory.steps
  const {action: {kind}, key} = choice
  if (!after) {
    // A disconnect gives no evidence of success or failure. A death is observable.
    if (result === 'death') {
      const stat = memory.trials[key] ??= {attempts: 0, effects: 0, harm: 0}
      stat.attempts++
      stat.harm++
      stat.last = step
    }
    const entry = {step, kind, key, result, interrupted: true, pos: before.pos, changes: []}
    memory.recent = [...memory.recent.slice(-7), entry]
    return entry
  }
  const changes = []
  const gains = []
  const items = new Set([...Object.keys(before.inventory), ...Object.keys(after.inventory)])
  for (const item of items) {
    const n = count(after.inventory, item) - count(before.inventory, item)
    if (n) changes.push((n > 0 ? '+' : '') + n + ' ' + item)
    if (n > 0) gains.push(item)
  }
  const distance = changed(before.pos, after.pos)
  const harm = after.health < before.health
  const first = []
  for (const view of [before, after]) {
    const area = region(view.pos)
    const place = memory.places[area] ??= {directions: {}, last: step}
    place.last = step
    for (const {name, pos} of [...view.blocks, ...view.drops]) {
      if (!Object.hasOwn(memory.sightings, name)) {
        memory.sightings[name] = {first: step, pos}
        first.push(name)
      }
    }
  }
  if (travel(kind)) {
    const directions = memory.places[region(before.pos)].directions
    const h = heading(before.yaw)
    directions[h] = (directions[h] ?? 0) + 1
  }
  let effect
  if (travel(kind)) effect = distance >= 0.6 || (kind === 'swim' && after.pos[1] > before.pos[1] + 0.4)
  else if (kind === 'turn') effect = after.blocks.some(b => !before.blocks.some(a => a.name === b.name))
  else if (kind === 'craft') effect = gains.some(item => result.startsWith('crafted ') && result.endsWith(' ' + item))
  else if (kind === 'place') effect = result === 'Placement observed'
  else if (kind === 'mine') effect = result === 'Target changed in view'
  else effect = count(after.inventory, choice.action.target.name) > count(before.inventory, choice.action.target.name)

  const stat = memory.trials[key] ??= {attempts: 0, effects: 0, harm: 0}
  stat.attempts++
  stat.effects += Number(effect)
  stat.harm += Number(harm)
  stat.last = step
  const nearby = kind === 'mine' ? after.drops.filter(drop =>
    !before.drops.some(d => d.name === drop.name) &&
    Math.hypot(...drop.pos.map((v, i) => v - choice.action.target.pos[i] - 0.5)) < 1.5
  ).map(d => d.name) : []
  if (effect && ['craft', 'mine', 'pickup'].includes(kind) && (gains.length || nearby.length)) {
    stat.yields = (stat.yields ?? 0) + 1
    stat.goods = [...new Set([...gains, ...nearby])]
  }
  if (effect) stat.example = {step, result, changes, nearby}
  const entry = {
    step, kind, key, effect, result, changes, first, nearby, pos: after.pos,
    distance: +distance.toFixed(2), health: after.health - before.health
  }
  memory.recent = [...memory.recent.slice(-7), entry]
  // Bounded working memory. Older field journal pages remain readable.
  trim(memory.places, 512)
  trim(memory.trials, 1024)
  return entry
}
