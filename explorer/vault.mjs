import fs from 'node:fs'
import path from 'node:path'
import { newMemory } from './mind.mjs'

const instructions = `---
mode: run
focus: balanced
---
# Intention

[[Thinking]] · [[Discoveries]] · [[Memory]]

Edit the two properties above. I read them between attempts. I leave everything you write here intact.

- **mode** — \`run\` explores, \`pause\` disconnects me and waits, and \`stop\` saves and shuts down. Set it back to \`run\` before restarting.
- **focus** — \`balanced\`, \`travel\`, \`interact\`, or \`craft\`. This changes priority. I still choose individual experiments from what I can sense and carry.

I pause when either property is missing or invalid. The rest of this page is yours.
`

export function readIntention(text) {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] ?? ''
  function value(key) {
    const lines = header.split(/\r?\n/).filter(l => l.startsWith(key + ':'))
    return lines.length === 1 ? lines[0].slice(key.length + 1).trim() : ''
  }
  const mode = value('mode'), focus = value('focus')
  if (mode === 'stop') return {mode, focus}
  if (!['run', 'pause'].includes(mode) || !['balanced', 'travel', 'interact', 'craft'].includes(focus)) {
    return {mode: 'pause', focus: 'invalid settings'}
  }
  return {mode, focus}
}

const page = n => 'Journal ' + String(Math.ceil(n / 100)).padStart(5, '0')
const link = n => '[[' + page(n) + '#Step ' + n + '|step ' + n + ']]'
const tableLink = n => link(n).replace('|', '\\|')
const list = values => values.length ? values.join(', ') : 'none'
const inventory = view => list(Object.entries(view.inventory).map(([name, n]) => name + ' × ' + n))
const seen = view => list([...new Set([...view.blocks, ...view.drops].map(x => x.name))])
const time = () => new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC'
const label = choice => choice.key + (choice.action.target ? ' at ' + choice.action.target.pos.join(', ') : '')

function outcome(entry) {
  if (entry.interrupted) return entry.result === 'death'
    ? 'I died during this attempt.' : 'I lost contact before I could verify the result.'
  const change = [entry.result, 'horizontal travel ' + entry.distance, 'health change ' + entry.health]
  if (entry.changes.length) change.push('inventory ' + list(entry.changes))
  if (entry.nearby?.length) change.push('new drops nearby ' + list(entry.nearby))
  if (entry.first.length) change.push('first sightings of ' + list(entry.first))
  return change.join(' · ')
}

function discoveries(memory) {
  const rows = ['# Discoveries', '', '[[Thinking]] · [[Intention]]', '',
    '## First sightings', '', '| Name | Coordinates | Evidence |', '| --- | --- | --- |']
  for (const [name, sight] of Object.entries(memory.sightings)) {
    rows.push('| ' + name + ' | ' + sight.pos.join(', ') + ' | ' + tableLink(sight.first) + ' |')
  }
  rows.push('', '## Experiments', '',
    'An effect means measurable travel, a different kind of surface after turning, a changed target, a placement, a matching pickup or a crafted output. Counts describe observations. Other events can happen at the same time.', '',
    '| Attempt | Effects / tries | Health losses | Last observed effect |', '| --- | ---: | ---: | --- |')
  for (const [key, stat] of Object.entries(memory.trials)) {
    const example = stat.example
    const nearby = example?.nearby?.length ? ' · nearby drops ' + list(example.nearby) : ''
    const evidence = example ? tableLink(example.step) + ' ' + list([example.result, ...example.changes]) + nearby : '—'
    rows.push('| ' + key + ' | ' + stat.effects + ' / ' + stat.attempts + ' | ' + stat.harm + ' | ' + evidence + ' |')
  }
  return rows.join('\n') + '\n'
}

function map(memory, pos) {
  const [x, , z] = pos.map(n => Math.floor(n / 4))
  const visited = new Set(Object.keys(memory.places).map(key => {
    const [a, , b] = key.split(',')
    return a + ',' + b
  }))
  const rows = ['## Recent trail', '', 'Each square spans four blocks. North is up. @ marks me and + marks areas I visited.', '', '```']
  for (let j = -4; j <= 4; j++) {
    let row = ''
    for (let i = -8; i <= 8; i++) {
      row += i === 0 && j === 0 ? '@ ' : visited.has([x + i, z + j].join(',')) ? '+ ' : '· '
    }
    rows.push(row.trimEnd())
  }
  return [...rows, '```']
}

export function openVault(root) {
  const journal = path.join(root, 'Journal')
  fs.mkdirSync(journal, {recursive: true})
  const file = name => path.join(root, name + '.md')
  function publish(name, text) {
    const tmp = file(name) + '.' + process.pid + '.tmp'
    fs.writeFileSync(tmp, text)
    fs.renameSync(tmp, file(name))
  }
  if (!fs.existsSync(file('Intention')) && !fs.existsSync(file('Memory'))) {
    fs.writeFileSync(file('Intention'), instructions, {flag: 'wx'})
  }
  function intention() {
    try { return readIntention(fs.readFileSync(file('Intention'), 'utf8')) }
    catch (error) {
      if (error.code === 'ENOENT') return readIntention('')
      throw error
    }
  }
  // Only the current 100-step page ever needs rewriting. If the process
  // stopped after checkpointing, the final entry can be recovered exactly once.
  function syncPage(memory) {
    if (!memory.lastEntry) return
    const name = path.join('Journal', page(memory.steps))
    const text = fs.existsSync(file(name)) ? fs.readFileSync(file(name), 'utf8') : ''
    if (text.endsWith(memory.lastEntry)) return
    if (text.includes('\n## Step ' + memory.steps + '\n')) throw Error('Journal conflicts with Memory.md')
    publish(name, text + memory.lastEntry)
  }
  let previous
  function load() {
    if (!fs.existsSync(file('Memory'))) {
      if (previous || fs.readdirSync(journal).length) throw Error('Missing Memory.md for an existing journal')
      return newMemory()
    }
    const state = fs.readFileSync(file('Memory'), 'utf8').split('\n```json\n')[1]?.split('\n```')[0]
    const memory = state && JSON.parse(state)
    if (memory?.version !== 1 || !Number.isSafeInteger(memory.steps) || memory.steps < 1 || !Array.isArray(memory.recent) ||
        !memory.trials || !memory.places || !memory.sightings) throw Error('Invalid Memory.md')
    if (previous && previous !== memory.steps) throw Error('Memory.md changed unexpectedly')
    if (!previous) {
      syncPage(memory)
      publish('Discoveries', discoveries(memory))
    }
    previous = memory.steps
    delete memory.lastEntry
    return memory
  }
  function show(memory, status, view = null, choice = null) {
    const lines = ['# Thinking', '', '[[Intention]] · [[Discoveries]] · [[Memory]]', '',
      '**' + status + '** · ' + time() + ' · ' + memory.steps + ' recorded attempts', '']
    if (view) lines.push('I am at ' + view.pos.join(', ') + ' facing ' + view.yaw + '°. My health is ' + view.health +
      ' and I am ' + (view.wet ? 'wet.' : 'dry.'), '', '**In sight** ' + seen(view), '', '**Carrying** ' + inventory(view), '')
    if (choice) lines.push('## Next experiment', '', '**' + label(choice) + '**', '', choice.reason, '')
    const last = memory.recent.at(-1)
    if (last) {
      lines.push('## Recent experiences', '')
      for (const entry of memory.recent.slice(-5).reverse()) {
        lines.push('- ' + link(entry.step) + ' · **' + entry.key + '** · ' + outcome(entry))
      }
      lines.push('', ...map(memory, view?.pos ?? last.pos))
    }
    publish('Thinking', lines.join('\n') + '\n')
  }
  function record(memory, before, choice, after) {
    const entry = memory.recent.at(-1)
    const n = entry.step
    const lines = []
    if (n % 100 === 1) lines.push('# ' + page(n), '', '[[Thinking]] · [[Discoveries]]' + (n > 1 ? ' · [[' + page(n - 1) + '|Earlier]]' : ''), '')
    lines.push('## Step ' + n, '', time() + ' · **' + label(choice) + '**', '', choice.reason, '',
      'I started at ' + before.pos.join(', ') + ' and saw ' + seen(before) + '.', '')
    if (after) lines.push('Afterward I was at ' + after.pos.join(', ') + ' and saw ' + seen(after) + '.', '',
      outcome(entry) + '.', '', 'Carrying ' + inventory(after) + '.', '', '')
    else lines.push(outcome(entry), '', '')
    const checkpoint = {...memory, lastEntry: lines.join('\n')}
    publish('Memory', '# Memory\n\nI load this checkpoint before deciding. Edit [[Intention]] to steer me. Read [[Discoveries]] for the evidence.\n\n```json\n' +
      JSON.stringify(checkpoint) + '\n```\n')
    previous = n
    syncPage(checkpoint)
    publish('Discoveries', discoveries(memory))
  }
  return {intention, load, show, record}
}
