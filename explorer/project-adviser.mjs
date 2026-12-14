import { localAsk } from './hypotheses.mjs'

const model = 'qwen3:8b'
const count = n => Number.isSafeInteger(n) && n >= 0
const label = value => typeof value === 'string' && value.trim().length > 0

function supported(p) {
  if (!label(p?.target) || !Number.isFinite(p.preference) || Math.abs(p.preference) > 1 ||
      !count(p.observations) || !p.observations || !count(p.priorAttempts) || !count(p.priorSuccesses) ||
      p.priorSuccesses > p.priorAttempts || !Array.isArray(p.route) || !p.route.length || p.route.length > 4) return false
  let last
  for (const step of p.route) {
    if (!label(step?.from) || !label(step.to) || !label(step.control) || (last && step.from !== last) ||
        !count(step.attempts) || step.attempts < 2 || !count(step.successes) || !step.successes || step.successes > step.attempts ||
        !count(step.harm) || step.harm > step.attempts) return false
    last = step.to
  }
  return last === p.target
}

function aliases(prefix) {
  const ids = new Map()
  return key => {
    if (!ids.has(key)) ids.set(key, prefix + (ids.size + 1))
    return ids.get(key)
  }
}

// A vote selects a whole proposed decomposition. State and control identities
// are comparable across alternatives, but their aliases last only one request.
function request(offers) {
  const state = aliases('S'), action = aliases('A')
  const rows = offers.map(({id, plan}) => ({
    id, target: state(plan.target), preference: plan.preference, observations: plan.observations,
    priorAttempts: plan.priorAttempts, priorSuccesses: plan.priorSuccesses,
    route: plan.route.map(step => ({
      from: state(step.from), to: state(step.to), control: action(step.control),
      attempts: step.attempts, successes: step.successes, harm: step.harm
    }))
  }))
  const system = 'Choose one project ID. Its target is the goal and each successive destination is a subgoal. ' +
    'Weigh higher learned preference and its observation count against the reliability and harm rates of every step. ' +
    'Reconsider unsuccessful projects using prior successes and attempts. Prefer a more reliable alternative when retrying. ' +
    'Use only the supplied numbers. IDs have no other meaning. Return just the chosen project ID in the required JSON.'
  const format = {type: 'object', additionalProperties: false, required: ['id'],
    properties: {id: {type: 'string', enum: rows.map(r => r.id)}}}
  return {model, stream: false, think: false, keep_alive: '5m', format,
    messages: [{role: 'system', content: system}, {role: 'user', content: JSON.stringify(rows)}],
    options: {num_predict: 32, num_ctx: 4096, temperature: 0}}
}

export async function chooseProject(plans, signal = new AbortController().signal, ask = localAsk) {
  if (signal.aborted || !Array.isArray(plans)) return
  const offers = []
  for (const [index, plan] of plans.entries()) {
    if (supported(plan)) offers.push({index, plan, id: 'P' + (offers.length + 1)})
    if (offers.length === 6) break
  }
  if (!offers.length) return
  if (ask && offers.length > 1) {
    try {
      const reply = await ask(request(offers), signal)
      if (signal.aborted) return
      if (reply && typeof reply === 'object' && !Array.isArray(reply) &&
          Object.keys(reply).length === 1 && Object.hasOwn(reply, 'id')) {
        const selected = offers.find(o => o.id === reply.id)
        if (selected) return {index: selected.index, source: model}
      }
    } catch {
      if (signal.aborted) return
    }
  }
  return {index: offers[0].index, source: 'local evidence'}
}
