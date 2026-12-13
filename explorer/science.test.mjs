import test from 'node:test'
import assert from 'node:assert/strict'
import { beginStudy, consult, questions, researchRequest } from './science.mjs'
import { learn, choose, newMemory } from './mind.mjs'
import { curiosity, predict, unpack } from './brain.mjs'

const view = {blocks: [{name: 'secret_label', distance: 1, pos: [0, 2, -1]}], inventory: {opaque: 4},
  health: 18, wet: false, pos: [0, 2, 0], yaw: 0, drops: []}
const signal = new AbortController().signal
const advisor = family => async options => ({index: options.findIndex(q => q.family === family), expect: true, question: '', reflection: ''})

test('the local advisor receives coded observations only, never game names or vault text', async () => {
  const memory = newMemory(6)
  const options = questions(memory, view)
  const previous = {family: 'surface', object: 'old_name', measurements: '0 of 3 trials had a measurable effect.',
    question: 'Do something else', notes: 'secret notes', trials: [{key: 'mine old_name'}]}
  const {body, symbols} = researchRequest(options, previous)
  assert.doesNotMatch(JSON.stringify(body), /old_name|secret|opaque|something else|minecraft|mine |craft |step/i)
  assert.ok(symbols.includes('opaque'))
  const mock = async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:11434/api/chat')
    assert.deepEqual(JSON.parse(init.body), body)
    assert.equal(init.redirect, 'error')
    const response = {topic: 'A', expect: 'no', question: 'Can arranging S1 yield an item?', reflection: 'What changed?'}
    return Response.json({message: {content: JSON.stringify(response)}})
  }
  const result = await consult(options, previous, signal, mock)
  assert.equal(result.question, 'Can arranging opaque yield an item?')
  assert.equal(result.expect, false)
  assert.equal(result.reflection, 'What changed?')
  const bad = async () => Response.json({message: {content: '{"topic":"fake","expect":"yes"}'}})
  await assert.rejects(consult(options, previous, signal, bad), /Invalid experiment/)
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

test('an advisor cannot describe an empty-hand use test as holding the object without touching it', async () => {
  const option = {family: 'use', object: 'sample', limit: 2}
  const request = question => async () => Response.json({message: {content: JSON.stringify({
    topic: 'A', question, expect: 'yes', reflection: ''})}})
  const bad = await consult([option], null, signal, request('Will S1 react when I hold it without touching anything?'))
  assert.equal(bad.question, '')
  assert.equal(bad.expect, true)
  const good = await consult([option], null, signal, request('Will S1 respond if I interact with it?'))
  assert.equal(good.question, 'Will sample respond if I interact with it?')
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

test('the advisor can ask just one grounded question and cannot extend it with a second suggestion', async () => {
  const options = [{family: 'combine', item: 'named_cube'}]
  const mock = async () => Response.json({message: {content: JSON.stringify({
    topic: 'A', question: 'Can S1 make something? What about doing something else?', expect: 'yes', reflection: ''
  })}})
  const reply = await consult(options, undefined, signal, mock)
  assert.equal(reply.question, 'Can named cube make something?')
})
