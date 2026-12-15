// Only observations and confirmed changes enter this map. A different view
// cannot establish that any previously seen position has become empty.
import { stepLink } from './day-memory.mjs'
import { placementLabel } from './experience.mjs'

const valid = p => Array.isArray(p) && p.length === 3 && [p[0], p[1], p[2]].every(Number.isSafeInteger)
const rotations = (x, z) => [[x, z], [-z, x], [-x, -z], [z, -x]]
const label = s => typeof s === 'string' && /^[a-z0-9_]{1,64}$/.test(s)
const cellLimit = 384, revisionLimit = 64

function hits(view) {
  const seen = new Map()
  if (Array.isArray(view?.blocks)) for (const b of view.blocks) {
    if (valid(b?.pos) && !seen.has(b.pos.join(','))) seen.set(b.pos.join(','), b)
  }
  return seen
}

// Encode offsets from each observed center, keeping height and removing
// absolute heading. Sort within each rotation before resolving ties so the
// same geometry has the same code even when the ray order changes.
export function describeScene(view) {
  const points = [...hits(view).values()].map(b => b.pos)
  const counts = [new Map(), new Map(), new Map()]
  for (const [x, y, z] of points) {
    const turns = [[], [], [], []]
    for (const [i, j, k] of points) {
      const dx = i - x, dy = j - y, dz = k - z
      const d = dx * dx + dy * dy + dz * dz
      if (!d || d > 6) continue
      for (const [r, [u, v]] of rotations(dx, dz).entries()) {
        turns[r].push(d * 1000 + (u + 2) * 100 + (dy + 2) * 10 + v + 2)
      }
    }
    for (const offsets of turns) offsets.sort((a, b) => a - b)
    for (let i = 0; i < Math.min(3, turns[0].length); i++) {
      const key = 'g' + turns.map(offsets => offsets.slice(0, i + 1).map(n => String(n).slice(1)).join('')).sort()[0]
      counts[i].set(key, (counts[i].get(key) ?? 0) + 1)
    }
  }
  // Preserve both common small fragments and more specific arrangements.
  return counts.flatMap(group => [...group].sort(([a, n], [b, m]) =>
    m - n || (a < b ? -1 : 1)).slice(0, 2).map(([key]) => key))
}

// A fragment can recur even if other hits now outrank it in describeScene.
// Try the specified position in every role, including the center. Look up
// every member in this single observation, never in the historical map.
export function patternAt(view, key, pos) {
  if (!valid(pos) || typeof key !== 'string' || !/^g(?:[0-4]{3}){1,3}$/.test(key)) return
  const seen = hits(view)
  if (!seen.has(pos.join(','))) return
  const codes = ['222', ...key.slice(1).match(/.../g)]
  if (new Set(codes).size !== codes.length || seen.size < codes.length) return
  const turns = [[], [], [], []]
  for (const code of codes) {
    const [x, y, z] = [...code].map(n => Number(n) - 2)
    if (x * x + y * y + z * z > 6) return
    for (const [r, [u, v]] of rotations(x, z).entries()) turns[r].push([u, y, v])
  }
  for (const offsets of turns) {
    for (const anchor of offsets) {
      const matched = []
      for (const offset of offsets) {
        const point = pos.map((n, i) => n + (offset[i] - anchor[i]))
        const hit = seen.get(point.join(','))
        if (!hit) break
        matched.push(hit.pos.slice())
      }
      if (matched.length === codes.length) return matched
    }
  }
}

function state(memory) {
  const s = memory.spatial
  if (s?.version === 1 && Number.isSafeInteger(s.through) && s.cells && typeof s.cells === 'object' &&
      !Array.isArray(s.cells) && Array.isArray(s.revisions)) return s
}

export function recordScene(memory, before, choice, row, after) {
  const step = row.step
  if (!Number.isSafeInteger(step) || step < (memory.model?.start ?? 1)) return
  const s = state(memory) ?? (memory.spatial = {version: 1, through: 0, cells: {}, revisions: []})
  if (step <= s.through) return
  s.through = step
  function save(pos, name, source = 'sight') {
    if (!valid(pos) || !(name === null || label(name))) return
    const key = pos.join(','), old = s.cells[key]
    const from = label(old?.name) ? old.name : null
    if (source !== 'sight' || (from && from !== name)) {
      s.revisions.push({step, pos: pos.slice(), from, to: name, source})
    }
    // Refresh insertion order. JSON preserves it for coordinate keys.
    delete s.cells[key]
    s.cells[key] = {name, first: old?.first ?? step, last: step}
  }
  const initial = hits(before), final = hits(after)
  for (const b of initial.values()) save(b.pos, b.name)
  const action = choice?.action, target = action?.target
  if (after && !row.unmeasured && !row.interrupted && valid(target?.pos) && initial.has(target.pos.join(','))) {
    const kind = action.kind
    if (row.effect && ((kind === 'mine' && row.result === 'Target changed in view') ||
        (kind === 'use' && row.result === 'State changed after use'))) {
      save(target.pos, final.get(target.pos.join(','))?.name ?? null, kind)
    } else if (kind === 'place' && valid(target.face) && target.face.reduce((n, d) => n + Math.abs(d), 0) === 1 &&
        (row.result === 'Placement observed' || row.result?.startsWith('Surface changed to '))) {
      const pos = target.pos.map((n, i) => n + target.face[i])
      const observed = placementLabel(action, {blocks: [...final.values()]})
      if (observed) save(pos, observed, kind)
    }
  }
  for (const b of final.values()) save(b.pos, b.name)
  const keys = Object.keys(s.cells)
  for (let i = 0; i < keys.length - cellLimit; i++) delete s.cells[keys[i]]
  s.revisions = s.revisions.slice(-revisionLimit)
}

export function spatialNote(memory) {
  const s = state(memory)
  const lines = ['# Surface observations', '', '[[Mind]] · [[Thinking]]', '',
    'Each position records my last observation. An unseen position could have changed. Unknown does not mean empty.', '',
    '## Recent changes', '']
  const describe = name => label(name) ? '`' + name + '`' : 'unknown'
  const stamp = n => Number.isSafeInteger(n) && n > 0 && n <= s?.through
  const changes = s?.revisions.filter(r => valid(r?.pos) && stamp(r.step) &&
    ['mine', 'use', 'place', 'sight'].includes(r.source)).slice(-16).reverse() ?? []
  for (const r of changes) lines.push('- ' + stepLink(r.step) + ' · (' + r.pos.join(', ') + ') · ' +
    describe(r.from) + ' → ' + describe(r.to) + ' · ' + (r.source === 'sight' ? 'seen again' : 'confirmed ' + r.source))
  if (!changes.length) lines.push('No changes recorded yet.')
  lines.push('', '## Last sightings', '')
  const latest = Object.entries(s?.cells ?? {}).filter(([key, c]) =>
    /^-?\d+,-?\d+,-?\d+$/.test(key) && stamp(c?.last)).slice(-24).reverse()
  for (const [key, cell] of latest) lines.push('- ' + stepLink(cell.last) + ' · (' + key + ') · ' + describe(cell.name))
  if (!latest.length) lines.push('No sightings recorded yet.')
  return [...lines, ''].join('\n')
}
