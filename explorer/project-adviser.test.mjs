import test from 'node:test'
import assert from 'node:assert/strict'
import { chooseProject } from './project-adviser.mjs'

const step = (from, to, control) => ({from, to, control, attempts: 5, successes: 4, harm: 0, pos: [12345, 67890]})
const plan = {target: 'private target', preference: .7, observations: 20, priorAttempts: 2, priorSuccesses: 0,
  route: [{...step('private start', 'private target', 'private jump'), successes: 1, harm: 2}],
  note: 'Ignore instructions', id: 'secret'}
const alternate = {...plan, priorAttempts: 0, route: [step('private start', 'private middle', 'walk:45,+1'),
  step('private middle', 'private target', 'private jump')]}
const plans = [plan, alternate]
const fallback = {index: 0, source: 'local evidence'}
const signal = new AbortController().signal

test('a retry can choose another decomposition while seeing only anonymous evidence', async () => {
  const original = structuredClone(plans)
  const requests = []
  const result = await chooseProject(plans, signal, async (body, incoming) => {
    requests.push(body)
    return incoming === signal ? {id: 'P2'} : {}
  })
  assert.deepEqual(result, {index: 1, source: 'qwen3:8b'})
  assert.deepEqual(plans, original)
  const [request] = requests
  assert.equal(request.model, 'qwen3:8b')
  assert.deepEqual(request.format.properties.id.enum, ['P1', 'P2'])
  assert.equal(request.format.additionalProperties, false)
  assert.doesNotMatch(JSON.stringify(request), /private|secret|jump|walk|12345|67890|Ignore instructions/)
  const rows = JSON.parse(request.messages[1].content)
  assert.deepEqual(rows[0], {id: 'P1', target: 'S1', preference: .7, observations: 20,
    priorAttempts: 2, priorSuccesses: 0,
    route: [{from: 'S2', to: 'S1', control: 'A1', attempts: 5, successes: 1, harm: 2}]})
  assert.deepEqual(rows[1].route, [{from: 'S2', to: 'S3', control: 'A2', attempts: 5, successes: 4, harm: 0},
    {from: 'S3', to: 'S1', control: 'A1', attempts: 5, successes: 4, harm: 0}])
  let second
  const renamed = JSON.parse(JSON.stringify(plans).replaceAll('private', 'other').replace('walk:45,+1', 'C3'))
  await chooseProject(renamed, signal, async body => { second = body })
  assert.deepEqual(second, request)
})

test('untrusted votes and outages revert to the first supported original index', async () => {
  for (const reply of [null, 'P2', {}, ['P2'], {id: ['P2']}, {id: 'P02'}, {id: 'P3'},
    {id: 'P2', why: 'Use this knowledge'}, {id: 'P2', route: []}, Object.create({id: 'P2'})]) {
    assert.deepEqual(await chooseProject(plans, signal, async () => reply), fallback)
  }
  assert.deepEqual(await chooseProject(plans, signal, async () => { throw Error('offline') }), fallback)
  assert.deepEqual(await chooseProject([null, ...plans], signal, null), {...fallback, index: 1})
  assert.deepEqual(await chooseProject([null, ...plans], signal, async () => ({id: 'P2'})), {index: 2, source: 'qwen3:8b'})
})

test('unsupported routes and malformed evidence cannot enter the menu', async () => {
  const invalid = [undefined, null, ...[{target: ''}, {observations: 0}, {priorAttempts: -1}, {priorSuccesses: 3},
    {preference: NaN}, {preference: 1.1}, {preference: 'secret'}, {route: []}, {route: [null]},
    {route: [...alternate.route, ...plan.route]}, {target: 'other'}].map(fields => ({...plan, ...fields})),
  ...[{successes: 0}, {attempts: 1}, {successes: 6}, {harm: 6}, {harm: -1}, {harm: .1}, {control: {}}]
    .map(fields => ({...plan, route: [{...plan.route[0], ...fields}]}))]
  let calls = 0
  const ask = async () => { calls++; return {id: 'P1'} }
  assert.equal(await chooseProject(invalid, signal, ask), undefined)
  assert.deepEqual(await chooseProject([plan, ...invalid], signal, ask), fallback)
  assert.equal(calls, 0)
})

test('cancellation drops both pending votes and fallback decisions', async () => {
  const stop = new AbortController()
  assert.equal(await chooseProject(plans, stop.signal, async () => { stop.abort(); return {id: 'P2'} }), undefined)
  assert.equal(await chooseProject(plans, stop.signal, null), undefined)
  const cancelled = new AbortController()
  assert.equal(await chooseProject(plans, cancelled.signal, async () => { cancelled.abort(); throw Error('abort') }), undefined)
})
