// A private view of measured positions. Never read terrain or infer a route.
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
  return lines.join('\n')
}
