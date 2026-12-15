import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openVault, readIntention } from './vault.mjs'
import { backgroundResearch, explore } from './run.mjs'
import { choose, newMemory } from './mind.mjs'
import { beginStudy } from './science.mjs'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const file = name => path.join(root, name + '.md')
  const read = name => fs.readFileSync(file(name), 'utf8')
  const write = (name, value) => fs.writeFileSync(file(name), value)
  const control = (mode, focus = 'balanced') =>
    write('Intention', '---\nmode: ' + mode + '\nfocus: ' + focus + '\n---\nMy own notes.\n')
  const vault = openVault(root)
  const load = vault.load
  vault.load = () => {
    const saved = load()
    return saved.steps ? saved : newMemory(7)
  }
  const options = {vault, signal: new AbortController().signal, wait: async () => {}, log: () => {}}
  const view = {pos: [1, 3, 2], health: 20, yaw: 0, wet: false, blocks: [], drops: [], inventory: {}}
  const actions = []
  let connections = 0, closed = 0
  function join() {
    connections++
    return {
      async ready() {},
      observe: () => structuredClone(view),
      async act(action) {
        actions.push(action)
        view.pos[2] -= 2
        return 'moved'
      },
      close() { closed++ }
    }
  }
  return {root, read, write, control, options, view, actions, join, counts: () => [connections, closed]}
}

test('only sounds heard during the action count toward the journal receipt', async t => {
  const {options, join, read} = fixture(t)
  let count = 3, n = 0
  const connection = join()
  await explore({...options, limit: 2, join: () => ({
    ...connection,
    takeDeferred() { const previous = count; count = 0; return previous },
    async act(action) {
      if (!n++) count += 2
      return connection.act(action)
    },
    async settle() { count += 5 }
  })})
  const [first, next] = options.vault.load().recent
  assert.equal(first.deferredSounds, 2)
  assert.equal(next.deferredSounds, undefined)
  assert.match(read('Thinking'), /kept going through 2 familiar sounds/)
  assert.doesNotMatch(read('Thinking'), /through [357] familiar sounds/)
})

test('only explicit settings have meaning and a missing or ambiguous mode pauses', () => {
  const good = '---\r\nmode: run\r\nfocus: craft\r\n---\r\nmode: stop'
  assert.deepEqual(readIntention(good), {mode: 'run', focus: 'craft'})
  for (const text of ['', 'mode: run', good.replace('craft', 'unknown'), good.replace('mode: run', 'mode: run\nmode: stop')]) {
    assert.equal(readIntention(text).mode, 'pause')
  }
})

test('live focus changes steer the next action, pause disconnects and stop prevents another action', async t => {
  const {read, control, options, view, actions, join, counts} = fixture(t)
  view.inventory = {x: 1}
  let tick = 0
  await explore({...options, join, wait: async () => {
    tick++
    if (tick === 1) control('pause')
    if (tick === 2) {
      assert.deepEqual(counts(), [1, 1])
      assert.match(read('Thinking'), /Paused/)
      control('run', 'craft')
    }
    if (tick === 3) control('stop')
    assert.ok(tick <= 3)
  }})
  assert.equal(actions.length, 2)
  assert.equal(actions[1].kind, 'craft')
  assert.equal(options.vault.load().recent.at(-1).decision.focus, 'craft')
  assert.deepEqual(counts(), [2, 2])
  assert.match(read('Intention'), /My own notes/)
  assert.match(read('Thinking'), /Stopped/)
})

test('the vault is the next session’s input, with linked evidence and no old bot guidance', async t => {
  const {read, write, options, actions, root, join, view} = fixture(t)
  write('Survival guide', 'Do not walk. Make a boat.')
  view.blocks.push({name: 'symbol', pos: [1, 1, 1], distance: 7})
  await explore({...options, join, limit: 1})
  const second = openVault(root)
  const saved = second.load()
  assert.equal(saved.steps, 1)
  const expected = choose(structuredClone(saved), view)
  await explore({...options, vault: second, join, limit: 1})
  assert.deepEqual(actions[1], expected.action)
  const resumed = second.load()
  assert.equal(resumed.steps, 2)
  assert.equal(resumed.model.trained, 2)
  assert.deepEqual(resumed.recent.at(-1).decision, expected.decision)
  assert.ok(resumed.model.weights !== saved.model.weights)
  assert.match(read('Learning'), /2 training examples/)
  assert.match(read('Journal/Journal 00001'), /## Step 1[\s\S]*## Step 2/)
  assert.ok(read('Discoveries').includes('[[Journal 00001#Step 1\\|step 1]]'))
  assert.doesNotMatch(read('Memory'), /boat/)
  assert.match(read('Thinking'), /2 recorded attempts/)
})

test('a lost connection is not a failed experiment, deaths are remembered, and neither action is replayed on rejoin', async t => {
  for (const message of ['end', 'death']) {
    const {read, join, options, counts} = fixture(t)
    const tried = []
    const reconnect = () => {
      const connection = join()
      const previous = connection.act
      connection.act = async action => {
        tried.push(action.kind)
        if (tried.length === 1) throw Error(message)
        return previous(action)
      }
      return connection
    }
    await explore({...options, join: reconnect, limit: 2})
    assert.deepEqual(counts(), [2, 2])
    const memory = options.vault.load()
    assert.equal(tried.length, 2)
    assert.notEqual(memory.recent[0].key, memory.recent[1].key)
    assert.equal(memory.model.trained, message === 'death' ? 2 : 1)
    const trial = memory.trials[memory.recent[0].key]
    if (message === 'death') assert.equal(trial.harm, 1)
    else assert.equal(trial, undefined)
    assert.match(read('Journal/Journal 00001'), message === 'death' ? /I died/ : /lost contact/)
  }
})

test('reopening repairs the latest journal entry exactly once and never resets corrupted memory', async t => {
  const {read, write, root, options, join} = fixture(t)
  await explore({...options, join, limit: 2})
  const name = 'Journal/Journal 00001'
  const text = read(name)
  write(name, text.slice(0, text.indexOf('## Step 2')))
  openVault(root).load()
  openVault(root).load()
  assert.equal(read(name), text)
  write('Memory', 'malformed')
  assert.throws(() => openVault(root).load(), /Invalid Memory/)
  assert.equal(read('Memory'), 'malformed')
})

test('longer runs roll over pages and keep a bounded recent trail', async t => {
  const {read, options, join} = fixture(t)
  await explore({...options, join, limit: 101})
  assert.doesNotMatch(read('Journal/Journal 00001'), /## Step 101/)
  assert.match(read('Journal/Journal 00002'), /## Step 101/)
  assert.equal(options.vault.load().recent.length, 8)
})

test('research resumes the same question after restart and honors a stop edit while planning', async t => {
  const {root, read, control, options, join, actions} = fixture(t)
  let plans = 0
  const research = (memory, view, signal) => beginStudy(memory, view, signal, async choices => {
    plans++
    return {index: choices.findIndex(q => q.family === 'survey'), question: 'Can I see something new?', expect: true, reflection: ''}
  })
  await explore({...options, research, join, limit: 1})
  await explore({...options, vault: openVault(root), research, join, limit: 1})
  assert.equal(plans, 1)
  assert.match(read('Questions'), /What changes as I move beyond familiar ground/)
  assert.match(read('Journal/Journal 00001'), /What changes as I move beyond familiar ground/)
  assert.doesNotMatch(read('Questions'), /Can I see something new/)
  const before = actions.length
  await explore({...options, vault: openVault(root), join, limit: 20, research: () => control('stop')})
  assert.equal(actions.length - before, 6)
  assert.match(read('Questions'), /Study 1/)
})

test('a legacy checkpoint starts fresh at the next step and a damaged model cannot silently reset', async t => {
  const {write, read, root, join, options} = fixture(t)
  const old = {version: 1, steps: 18, trials: {}, recent: [], places: {}, sightings: {unknown: {first: 2, pos: [1, 2, 3]}}}
  write('Memory', '# Memory\n\n```json\n' + JSON.stringify(old) + '\n```\n')
  await explore({...options, join, limit: 1})
  const {model} = openVault(root).load()
  assert.equal(model.start, 19)
  assert.equal(model.trained, 1)
  assert.ok(!model.seen.includes('unknown'))
  write('Memory', read('Memory').replace(model.weights, 'broken'))
  assert.throws(() => openVault(root).load(), /Invalid model/)
})

test('the action model keeps playing while one language request runs and starts a study only after handoff', async t => {
  const {options, join, actions, read} = fixture(t)
  let requests = 0, resume
  const deferred = new Promise(resolve => { resume = resolve })
  const research = backgroundResearch(async (proposal, view, signal) => {
    requests++
    assert.equal(proposal.model.weights, undefined)
    await deferred
    await beginStudy(proposal, view, signal, async options => ({
      index: options.findIndex(q => q.family === 'survey'), question: 'What can I find here?', expect: true, reflection: ''
    }))
  })
  const wait = async () => {
    if (actions.length === 3) {
      assert.equal(requests, 1)
      assert.equal(options.vault.load().lab.active, undefined)
      assert.match(read('Thinking'), /exploring freely/)
      resume()
      await new Promise(resolve => setImmediate(resolve))
    }
  }
  await explore({...options, join, research, wait, limit: 5})
  const memory = options.vault.load()
  assert.equal(memory.model.trained, 5)
  assert.equal(requests, 1)
  assert.equal(memory.lab.active.start, 4)
  assert.deepEqual(memory.lab.active.trials.map(t => t.step), [4, 5])
  assert.match(read('Questions'), /What changes as I move beyond familiar ground/)
})

test('a slow world or an overloaded host can keep testing ideas without the adviser and resume it after recovery', async () => {
  for (const cause of ['host', 'world', 'reconnects']) {
    const memory = newMemory(37)
    const signal = new AbortController().signal
    const view = {day: 1, tick: 23900, health: 20, wet: false, inventory: {}, blocks: [], drops: []}
    const trials = []
    let at = 0, busy = false
    const research = backgroundResearch(async (proposal, state, signal, adviser) => {
      trials.push(adviser ? 'sampler' : 'adviser')
      if (adviser) await beginStudy(proposal, state, signal, adviser)
    }, () => at, () => busy)
    const advance = async (ms, ticks) => {
      at += ms
      view.tick += ticks
      view.day += Math.floor(view.tick / 24000)
      view.tick %= 24000
      research(memory, view, signal)
      await new Promise(resolve => setImmediate(resolve))
    }
    await advance(0, 0)
    await advance(10000, 200) // A normal day boundary.
    busy = cause === 'host'
    if (cause === 'reconnects') memory.recent = [{result: 'interrupted'}, {result: 'interrupted'}]
    await advance(12000, cause === 'world' ? 40 : 240)
    busy = false
    memory.recent = []
    await advance(1000, 20)
    assert.equal(memory.lab.active.source, 'Local sampler')
    assert.equal(memory.model.trained, 0)
    delete memory.lab.active
    await advance(180000, 3600)
    await advance(181000, 3620)
    assert.deepEqual(trials, ['adviser', 'adviser', 'sampler', 'sampler', 'adviser'])
  }
})

test('a stale proposal never steers Pip after the item is gone, a stop, or an extended pause', async () => {
  for (const reason of ['spent', 'stopped', 'old']) {
    let now = 5, attempts = 0
    const controller = new AbortController()
    const memory = newMemory(14)
    const view = {inventory: {x: 1}, wet: false, blocks: [], drops: []}
    const research = backgroundResearch(async proposal => {
      attempts++
      proposal.lab.active = {family: 'combine', item: 'x', start: 1}
    }, () => now)
    research(memory, view, controller.signal)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(memory.lab.active, undefined)
    if (reason === 'spent') delete view.inventory.x
    if (reason === 'old') now = 40000
    if (reason === 'stopped') controller.abort()
    research(memory, view, controller.signal)
    assert.equal(attempts, reason === 'stopped' ? 1 : 2)
    assert.equal(memory.lab.active, undefined)
  }
})
