import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openVault, readIntention } from './vault.mjs'
import { explore } from './run.mjs'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const file = name => path.join(root, name + '.md')
  const read = name => fs.readFileSync(file(name), 'utf8')
  const write = (name, value) => fs.writeFileSync(file(name), value)
  const control = (mode, focus = 'balanced') =>
    write('Intention', '---\nmode: ' + mode + '\nfocus: ' + focus + '\n---\nMy own notes.\n')
  const vault = openVault(root)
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
  assert.deepEqual(actions.map(a => a.kind), ['walk', 'craft'])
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
  assert.equal(second.load().steps, 1)
  await explore({...options, vault: second, join, limit: 1})
  assert.deepEqual(actions.map(a => a.kind), ['walk', 'jump'])
  assert.equal(second.load().steps, 2)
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
    assert.notEqual(tried[0], tried[1])
    const memory = options.vault.load()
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
