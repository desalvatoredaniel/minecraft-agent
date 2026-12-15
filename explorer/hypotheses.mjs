// The adviser sees only local aliases and counts. It can combine two
// observed controls with an observed outcome. It cannot author a fact,
// supply a control, set a target or add anything to the evidence.
const model = 'qwen3:8b'
const wording = {
  effect: 'see a measurable effect',
  gain: 'gain something',
  movement: 'move',
  discovery: 'discover something',
  harm: 'get hurt'
}
const metrics = Object.keys(wording)
const fields = ['a', 'b', 'metric']
const pair = (a, b, scene, metric) => JSON.stringify([scene, ...[a, b].sort(), metric])
const validLabel = value => typeof value === 'string' && value.length <= 600 && !!value.trim()

function summarize(rows) {
  const groups = new Map()
  let last = 0
  for (const row of rows.slice(-256)) {
    if (!Number.isSafeInteger(row?.step) || row.step <= last) continue
    last = row.step
    if (row.interrupted || row.unmeasured || !validLabel(row.key) || !validLabel(row.scene)) continue
    if (row.harmOnly ? row.harm !== true : !metrics.every(m => typeof row[m] === 'boolean')) continue
    const id = JSON.stringify([row.scene, row.key])
    const group = groups.get(id) ?? {scene: row.scene, key: row.key, examples: []}
    group.examples.push(row)
    if (group.examples.length > 4) group.examples.shift()
    groups.set(id, group)
  }
  return [...groups.values()].filter(g => g.examples.length >= 2).map(({scene, key, examples}) => ({
    scene, key, steps: examples.map(r => r.step), n: examples.length,
    // The shared denominator only applies to outcomes known for every
    // attempt. A fatal trial contributes harm, never a made-up miss.
    hits: metrics.map(m => m !== 'harm' && examples.some(r => r.harmOnly) ?
      undefined : examples.filter(r => r[m]).length)
  })).sort((a, b) => b.steps.at(-1) - a.steps.at(-1))
}

// Reversing the wording does not reopen a settled comparison. Only the
// caller determines which completed or stalled projects are still on hold.
export function hypothesisRequest(rows, exclude = [], reach = undefined) {
  const held = new Set(exclude.map(q => pair(q.a, q.b, q.scene, q.metric)))
  const groups = summarize(rows)
  const comparisons = []
  for (let i = 0; i < groups.length; i++) {
    const a = groups[i]
    for (const b of groups.slice(i + 1)) {
      if (a.scene !== b.scene) continue
      for (const [j, metric] of metrics.entries()) {
        if (a.hits[j] === undefined || b.hits[j] === undefined) continue
        const gap = a.hits[j] / a.n - b.hits[j] / b.n
        if (!gap || held.has(pair(a.key, b.key, a.scene, metric))) continue
        comparisons.push({a, b, j, gap, weight: Math.abs(gap) * Math.min(a.n, b.n)})
      }
    }
  }
  if (!comparisons.length) return
  // Bound both local inference cost and the number of original steps a
  // guess can cite. Each alias is new for this one request.
  comparisons.sort((a, b) => b.weight - a.weight)
  const selected = [...new Set(comparisons.flatMap(c => [c.a, c.b]))].slice(0, 10)
  const eligible = comparisons.filter(c => selected.includes(c.a) && selected.includes(c.b))
  const scenes = [...new Set(selected.map(g => g.scene))]
  const columns = [...new Set(eligible.map(c => c.j))]
  const observations = selected.map((g, i) => ({
    id: 'A' + (i + 1), condition: 'C' + (scenes.indexOf(g.scene) + 1), trials: g.n,
    counts: Object.fromEntries(columns.filter(j => g.hits[j] !== undefined).map(j => ['M' + (j + 1), g.hits[j]]))
  }))
  const ids = observations.map(r => r.id)
  const choice = {type: 'string', enum: ids}
  const format = {type: 'object', additionalProperties: false, required: fields, properties: {
    a: choice, b: choice, metric: {type: 'string', enum: columns.map(j => 'M' + (j + 1))}
  }}
  const system = 'Design one comparison to repeat using only these counts. Choose two DIFFERENT IDs a and b ' +
    'from the SAME condition and one metric present in BOTH where their rates (counts divided by trials) differ. ' +
    'Prefer a contrast worth testing again. The IDs have no other meaning. Return just the three IDs.'
  // Only aggregate counts cross this boundary, never positions or notes.
  const points = reach?.points?.slice(-512) ?? []
  const cells = new Set(points.map(p => p.map(Math.floor).join(',')))
  const coverage = points.length ? ' Over ' + points.length + ' position samples I occupied ' + cells.size +
    ' distinct cells.' + (reach.summary?.plateau ? ' My range stopped growing. Prefer a contrast about movement (M3) or discovery (M4) if available.' : '') : ''
  const body = {model, stream: false, think: false, keep_alive: '5m', format,
    messages: [{role: 'system', content: system + coverage}, {role: 'user', content: JSON.stringify(observations)}],
    options: {num_predict: 64, num_ctx: 2048, temperature: 0}}
  return {body, groups: selected, eligible}
}

function comparison(a, b, j, source) {
  const metric = metrics[j]
  // A forecast is a prediction of whether the observed direction will
  // replicate. Its verdict must come from future, separate trials.
  return {a: a.key, b: b.key, scene: a.scene, metric, expect: a.hits[j] / a.n > b.hits[j] / b.n, source,
    evidence: [...a.steps, ...b.steps].sort((x, y) => x - y),
    baseline: [a, b].map(g => ({hits: g.hits[j], n: g.n})),
    question: 'In similar conditions, will I ' + wording[metric] + ' more often with the action from step ' +
      a.steps.at(-1) + ' than with the one from step ' + b.steps.at(-1) + '?'}
}

// Rebuild the whole record at handoff. Requests can outlive the evidence
// window, and no text or counts from a callback should become memory.
export function verifiedComparison(rows, proposal) {
  const j = metrics.indexOf(proposal?.metric)
  const steps = proposal?.evidence
  if (j < 0 || !Array.isArray(steps) || steps.length < 4 || steps.length > 8 || proposal.a === proposal.b) return
  const groups = summarize(rows.filter(row => steps.includes(row.step)))
  const side = key => groups.find(g => g.key === key && g.scene === proposal.scene)
  const a = side(proposal.a), b = side(proposal.b)
  if (!a || !b || a.n + b.n !== steps.length || a.hits[j] === undefined || b.hits[j] === undefined ||
      a.hits[j] * b.n === b.hits[j] * a.n) return
  const result = comparison(a, b, j, proposal.source === model ? model : 'local evidence')
  if (result.expect === proposal.expect) return result
}

export function parseHypothesis(request, reply) {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply) || Object.keys(reply).length !== fields.length ||
      !fields.every(k => Object.hasOwn(reply, k) && typeof reply[k] === 'string')) throw Error('Invalid comparison fields')
  const a = request.groups.find((_, i) => reply.a === 'A' + (i + 1))
  const b = request.groups.find((_, i) => reply.b === 'A' + (i + 1))
  const j = metrics.findIndex((_, i) => reply.metric === 'M' + (i + 1))
  if (!request.eligible.some(c => c.j === j && ((c.a === a && c.b === b) || (c.a === b && c.b === a)))) {
    throw Error('Unsupported comparison')
  }
  return comparison(a, b, j, model)
}

export async function localAsk(body, signal = new AbortController().signal, request = fetch) {
  if (body?.model !== model || body.groups || body.eligible) throw Error('Expected anonymous observations')
  const response = await request('http://127.0.0.1:11434/api/chat', {
    method: 'POST', redirect: 'error', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
  })
  if (!response.ok) throw Error('Local adviser unavailable')
  const value = (await response.json())?.message?.content
  if (typeof value !== 'string' || value.length > 256) throw Error('Invalid comparison response')
  return JSON.parse(value)
}

export async function proposeHypothesis(rows, signal = new AbortController().signal, ask = localAsk, exclude = [], reach = undefined) {
  signal.throwIfAborted()
  const request = hypothesisRequest(rows, exclude, reach)
  if (!request) return
  if (ask) {
    try {
      const reply = await ask(request.body, signal)
      signal.throwIfAborted()
      return parseHypothesis(request, reply)
    } catch { signal.throwIfAborted() }
  }
  const {a, b, j} = request.eligible[0]
  return comparison(a, b, j, 'local evidence')
}
