import test from 'node:test'
import assert from 'node:assert/strict'
import { beginStudy, consult, questions, researchRequest } from './science.mjs'
import { learn, choose, newMemory } from './mind.mjs'
import { curiosity, predict, unpack } from './brain.mjs'

const view = {blocks: [{name: 'secret_label', distance: 1, pos: [0, 2, -1]}], inventory: {opaque: 4},
  health: 18, wet: false, pos: [0, 2, 0], yaw: 0, drops: []}
const signal = new AbortController().signal
const advisor = family => async options => ({index: options.findIndex(q => q.family === family), expect: true})

test('the local advisor receives coded observations only, never game names or vault text', async () => {
  const memory = newMemory(6)
  const options = questions(memory, view)
  const previous = {family: 'surface', object: 'old_name', measurements: 'secret measurements',
    question: 'Do something else', notes: 'secret notes', reflection: 'secret reflection',
    trials: [{key: 'mine old_name', kind: 'secret', effect: true, distance: 'secret'}]}
  const {body, symbols} = researchRequest(options, previous)
  assert.doesNotMatch(JSON.stringify(body), /old_name|secret|opaque|something else|minecraft|mine |craft |step/i)
  assert.ok(symbols.includes('opaque'))
  assert.deepEqual(JSON.parse(body.messages[1].content).prior.observations, [{effect: true, discovery: false}])
  assert.deepEqual(body.format.required, ['topic', 'expect'])
  assert.deepEqual(Object.keys(body.format.properties), ['topic', 'expect'])
  assert.equal(body.format.additionalProperties, false)
  assert.deepEqual(body.format.properties.expect.enum, ['yes', 'no'])
  const mock = async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat')
    assert.deepEqual(JSON.parse(init.body), body)
    assert.equal(init.redirect, 'error')
    const response = {topic: 'A', expect: 'no'}
    return Response.json({message: {content: JSON.stringify(response)}})
  }
  const result = await consult(options, previous, signal, mock)
  assert.deepEqual(result, {index: 0, expect: false})
})

test('a hypothesis can be disproved in play, cannot set results, and leaves room for other experiments', async () => {
  const memory = newMemory(14)
  let offTopic = false
  for (let study = 0; study < 3; study++) {
    await beginStudy(memory, view, signal, advisor(study === 0 ? 'combine' : study === 1 ? 'surface' : 'attach'))
    assert.equal(memory.lab.active.expect, true)
    for (let step = 0; memory.lab.active && step < 14; step++) {
      const action = choose(memory, view)
      if (!action.decision.testing) offTopic = true
      learn(memory, view, action, 'no output', view)
    }
    assert.equal(memory.lab.active, undefined)
    const completed = memory.lab.history.at(-1)
    assert.notEqual(completed.verdict, 'Consistent with prediction')
    assert.equal(completed.trials.filter(r => r.effect).length, 0)
    assert.ok(!questions(memory, view).some(q => q.family === completed.family))
  }
  assert.equal(memory.lab.history[0].verdict, 'Contradicted prediction')
  assert.equal(offTopic, true)
})

test('only an offered topic ID and a yes or no vote can cross the local model boundary', async () => {
  const option = {family: 'use', object: 'sample', limit: 2}
  const vote = {topic: 'A', expect: 'yes'}
  const request = value => async () => Response.json({message: {content: JSON.stringify(value)}})
  assert.deepEqual(await consult([option], null, signal, request(vote)), {index: 0, expect: true})
  for (const invalid of [null, [], {}, {topic: 'A'}, {...vote, topic: 'B'}, {...vote, topic: ['A']},
    {...vote, expect: true}, {...vote, expect: 'yes because I know the recipe'}, {...vote, evidence: [3]},
    {...vote, question: 'Will S1 react if I do what I know works?'}, {...vote, reflection: 'Try jumping first.'},
    {...vote, source: 'measured'}, {...vote, action: 'mine'}, {...vote, note: 'x'.repeat(257)}]) {
    await assert.rejects(consult([option], null, signal, request(invalid)), /Invalid experiment/)
  }
  const memory = newMemory(33)
  await beginStudy(memory, view, signal, (options, previous, signal) =>
    consult(options, previous, signal, request({...vote, reflection: 'Try jumping first.'})), [option])
  assert.equal(memory.lab.active.source, 'Local sampler')
  assert.equal(memory.lab.active.expect, undefined)
  assert.equal(memory.lab.active.question, 'Does anything happen when I use sample?')
  assert.doesNotMatch(JSON.stringify(memory.lab), /jumping/)
})

test('an unexpected result offers replication only when its inputs remain available', () => {
  const memory = newMemory(12)
  memory.recent = [{step: 7, kind: 'mine', key: 'mine secret_label', effect: false, decision: {prediction: {effect: .94}}}]
  const q = questions(memory, view).find(q => q.family === 'repeat')
  assert.equal(q.origin, 7)
  assert.ok(!questions(memory, {...view, blocks: []}).some(candidate => candidate.family === 'repeat'))
  assert.doesNotMatch(JSON.stringify(researchRequest([q], null).body), /secret_label/)
})

test('a missing advisor never halts learning, an unavailable target closes as inconclusive', async () => {
  const memory = newMemory(19)
  await beginStudy(memory, view, signal, async () => { throw Error('offline') })
  assert.equal(memory.lab.active.source, 'Local sampler')
  delete memory.lab.active
  await beginStudy(memory, view, signal, advisor('attach'))
  const empty = {...view, inventory: {}}
  for (let i = 0; i < 5; i++) learn(memory, empty, choose(memory, empty), 'held', empty)
  assert.equal(memory.lab.history.at(-1).verdict, 'Inconclusive')
})

test('objective migration keeps what was learned about observed effects, dropping stale returns once', () => {
  const memory = newMemory(3)
  const action = choose(memory, view)
  learn(memory, view, action, 'held', view)
  const old = predict(unpack(memory.model), action.inputs)
  delete memory.model.objective
  curiosity(memory.model, 2)
  assert.deepEqual(predict(unpack(memory.model), action.inputs), {...old, value: 0})
  assert.equal(memory.model.replay.length, 0)
  assert.equal(memory.model.trained, 1)
  curiosity(memory.model, 3)
  assert.equal(memory.model.revised, 2)
})

test('even injected advisers cannot write a question, mutate earlier evidence or alter the experiment', async () => {
  const memory = {...newMemory(4), lab: {history: [{family: 'survey', trials: []}], active: undefined}}
  const options = [{family: 'combine', item: 'named_cube', limit: 2, side: 2}]
  const advisor = async (menu, last) => {
    menu[0].item = 'injected'
    last.reflection = 'injected'
    return {index: 0, expect: true, question: 'injected', reflection: 'injected', action: 'injected'}
  }
  await beginStudy(memory, view, signal, advisor, options)
  assert.equal(memory.lab.active.source, 'qwen3:8b')
  assert.equal(memory.lab.active.expect, true)
  assert.equal(memory.lab.active.question, 'Can I get anything new by rearranging named cube?')
  assert.doesNotMatch(JSON.stringify(memory.lab), /injected/)
  assert.deepEqual(options, [{family: 'combine', item: 'named_cube', limit: 2, side: 2}])
})

test('invalid adviser indices and malformed expectations stay with the local sampler', async () => {
  for (const vote of [{index: -1, expect: false}, {index: 0, expect: 'yes'}, {index: '0', expect: true}, {index: 1, expect: true}]) {
    const memory = newMemory(4)
    await beginStudy(memory, view, signal, async () => JSON.parse(JSON.stringify(vote)), [{family: 'survey'}])
    assert.equal(memory.lab.active.source, 'Local sampler')
    assert.equal(memory.lab.active.expect, undefined)
    assert.equal(memory.lab.active.question, 'What changes as I move beyond familiar ground?')
  }
})
