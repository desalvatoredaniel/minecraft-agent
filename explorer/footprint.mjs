// A private view of measured positions. Never read terrain or infer a route.
import { quantity, stepLink } from './day-memory.mjs'

const count = n => Number.isSafeInteger(n) && n >= 0
const span = (first, last) => first === last ? stepLink(first) : stepLink(first) + ' through ' + stepLink(last)

function routeNotes(memory) {
  const {summary: s, trials, forecast: f, through} = memory.reach
  const valid = n => count(n) && n >= (memory.model?.start ?? 1) && n <= memory.steps && n <= (through ?? memory.steps)
  const counts = (n, moved, expanded) => count(n) && n > 0 && count(moved) && moved <= n && count(expanded) && expanded <= n
  const lines = []
  if (valid(s?.from) && valid(s.through) && counts(s.attempts, s.moved, s.expanded) &&
      s.attempts <= 48 && s.attempts <= s.through - s.from + 1) {
    lines.push('## Movement and range', '', span(s.from, s.through), '',
      'In ' + quantity(s.attempts, 'travel attempt') + ' I moved at least 0.6 blocks ' + quantity(s.moved, 'time') +
      ' and extended my range ' + quantity(s.expanded, 'time') + '. I can move a long way by circling familiar places.', '')
  }
  const complete = Array.isArray(trials) ? trials.filter(t => valid(t?.start) && valid(t.end) && count(t.attempts) &&
    t.attempts > 0 && t.attempts <= 6 && t.attempts <= t.end - t.start + 1 &&
    typeof t.expanded === 'boolean' && (t.expanded || t.attempts === 6)).slice(-6).reverse() : []
  if (complete.length) {
    lines.push('## Recent route tests', '', 'I checked whether I reached beyond the places in my recent memory.', '')
    for (const t of complete) lines.push('- ' + span(t.start, t.end) + ' · ' + quantity(t.attempts, 'travel attempt') +
      ' · ' + (t.expanded ? 'Range extended' : 'No extension'))
    lines.push('')
  }
  // The forecast can span multiple links. Its counts describe the first choice only.
  if (valid(f?.step) && counts(f.attempts, f.moved, f.expansions) && f.attempts <= 8 &&
      Number.isFinite(f.score) && Math.abs(f.score) <= 1 && count(f.hops) && f.hops > 0 && f.hops <= 4 &&
      Array.isArray(f.evidence) && f.evidence.length > 0 && f.evidence.length <= 6 &&
      f.evidence.every((n, i) => valid(n) && n < f.step && (!i || n > f.evidence[i - 1]))) {
    lines.push('## Last route forecast', '', 'At ' + stepLink(f.step) + ' I considered ' + quantity(f.hops, 'step') +
      '. I gave this route a score of ' + Number(f.score.toFixed(3)) + ' on a scale from −1 to +1. The outcome was still open.', '',
      'Earlier tests of the first choice · ' + quantity(f.attempts, 'attempt') + ' · ' + f.moved + ' with movement · ' +
      f.expansions + ' with more range.', '', 'Evidence · ' + f.evidence.map(stepLink).join(' · '), '')
  }
  return lines
}

export function footprint(memory) {
  const source = memory.reach?.points
  const points = Array.isArray(source) ? source.slice(-512).filter(p =>
    Array.isArray(p) && p.length === 3 && p.every(n => Number.isFinite(n) && Number.isSafeInteger(Math.floor(n)))) : []
  const lines = ['# Places I visited', '', '[[Mind]] · [[Thinking]]', '']
  if (!points.length) return [...lines, 'I have no recorded positions yet.', ''].join('\n')
  const [x, y, z] = points.at(-1).map(Math.floor)
  const radius = 10, width = 2 * radius + 1
  const counts = Array.from({length: width}, () => Array(width).fill(0))
  const heights = []
  for (const [px, py, pz] of points) {
    const col = Math.floor(px) - x + radius, row = Math.floor(pz) - z + radius
    if (row < 0 || row >= width || col < 0 || col >= width) continue
    counts[row][col]++
    heights.push(Math.floor(py))
  }
  lines.push('One cell per horizontal block. Up is −Z and right is +X. Heights share a cell.', '',
    '`@` latest recorded position · `1`–`9` samples · `+` ten or more · `.` unknown', '',
    '```text')
  for (const [row, cells] of counts.entries()) {
    const symbols = cells.map((n, col) => row === radius && col === radius ? '@' : n > 9 ? '+' : n || '.')
    lines.push(symbols.join(''))
  }
  lines.push('```', '',
    'Samples in view · ' + heights.length + ' of ' + points.length + ' · At the marker · ' + counts[radius][radius], '',
    'Height range ' + Math.min(...heights) + ' to ' + Math.max(...heights) + ' blocks. Latest height ' + y + '.', '',
    'Repeated samples can mean I stayed in place. Unknown cells give no evidence of walls or open space.', '')
  return [...lines, ...routeNotes(memory)].join('\n')
}
