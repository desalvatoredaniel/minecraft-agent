import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { choose, learn, newMemory } from './mind.mjs'
import { projectPages } from './project-notes.mjs'
import { projectGoal, proposeProjects, recordProject, startProject } from './projects.mjs'
import { openVault } from './vault.mjs'

const concept = (id, preference, key) => ({id, preference, key, first: 11, last: 104, samples: 8, positive: 4, negative: 2})
const concepts = [concept('C1', -.3, 'g024'), concept('C2', .1, 'private'), concept('C3', .65, 'g321404')]
const edge = (from, to, step) => ({from, to, step, control: 'private control', attempts: 4, successes: 3, harm: 1})
const plan = {target: 'C3', preference: .5, observations: 7, priorAttempts: 3, priorSuccesses: 1,
  route: [edge('C1', 'C2', 35), edge('C2', 'C3', 102)], why: 'private advice'}
const active = {...plan, start: 201, day: 4, index: 1, source: 'qwen3:8b', position: [78912, 23456, 87]}
const closed = {...active, start: 120, end: 175, day: 3, index: 2, outcome: 'Reached'}
const credit = {start: 120, end: 175, target: 'C3', value: .06, steps: [121, 173]}
const render = (projects = undefined) => projectPages({steps: 222, model: {start: 10}, projects})

test('older saves get five linked pages without a guessed identity, plan or history', () => {
  const pages = render()
  assert.deepEqual(Object.keys(pages), ['Mind/Identity.md', 'Mind/Concepts.md', 'Mind/Imagination.md',
    'Mind/Long-term ambitions.md', 'Mind/Active projects.md'])
  const text = Object.values(pages).join('\n')
  for (const link of ['Mind', 'Mind/Skills', 'Mind/Beliefs', 'Mind/Spatial memory', 'Mind/Map',
    'Mind/Sunrises', 'Short-term memory', 'Long-term memory']) assert.ok(text.includes('[[' + link))
  assert.doesNotMatch(text, /#Step|undefined|NaN|#C\d/)
})

test('the current stage, predicted links and previous outcomes cite private evidence with no advice or raw controls', () => {
  const projects = {concepts, active, plans: [plan], history: [closed], credit: [credit]}
  const before = structuredClone(projects)
  const pages = render(projects)
  assert.match(pages['Mind/Identity.md'], /highest current score.*#C3.*\+0\.65.*both signs/)
  assert.match(pages['Mind/Concepts.md'], /2 relative surface positions · \(1, 0, -1\) · \(2, -2, 2\)/)
  assert.match(pages['Mind/Concepts.md'], /Preference -0\.3.*Journal 00001#Step 11.*Journal 00002#Step 104/)
  assert.match(pages['Mind/Imagination.md'], /3 of 4 attempts.*1 with harm.*#Step 35/)
  assert.match(pages['Mind/Active projects.md'], /Qwen3 8B.*#Step 201/)
  assert.match(pages['Mind/Active projects.md'], /Current subgoal.*#C2.*#C3.*#Step 102/)
  assert.match(pages['Mind/Long-term ambitions.md'], /Reached.*#Step 120.*#Step 175/)
  assert.match(pages['Mind/Long-term ambitions.md'], /\+0\.06.*#Step 121.*#Step 173/)
  assert.doesNotMatch(Object.values(pages).join(''), /private|78912|23456|g321404/)
  assert.deepEqual(projects, before)
})

test('missing concepts, disconnected routes, impossible counts and unverified step numbers cannot become predictions', () => {
  const [a, b] = plan.route
  for (const bad of [{target: 'C1'}, {target: 'C9'}, {preference: 2}, {observations: 0}, {priorSuccesses: 6},
    {route: []}, {route: [a, null]}, {route: [a, {...b, from: 'C1'}]}, {route: [a, {...b, step: 223}]},
    {route: [a, {...b, step: 2}]}, {route: [a, {...b, successes: 0}]}, {route: [a, {...b, harm: 5}]},
    {route: [a, {...b, control: ''}]}, {route: [a, {...b, attempts: 1, successes: 1}]}]) {
    const pages = render({concepts, plans: [{...plan, ...bad}], active: {...active, ...bad}})
    assert.doesNotMatch(pages['Mind/Imagination.md'], /Could I reach/)
    assert.doesNotMatch(pages['Mind/Active projects.md'], /Current subgoal/)
  }
})

test('untrusted project prose, out of range credit and ungrounded concepts stay out of the notes', () => {
  const pages = render({concepts: [...concepts, concept('C0', 0, 'x'), concept('[[private]]', 0, 'x'),
    {...concept('C4', .7, 'x'), last: 230}], active: {...active, source: 'private'},
  history: [{...closed, outcome: 'private'}], credit: [{...credit, steps: [119, 173]}, {...credit, target: 'C4'}]})
  assert.doesNotMatch(Object.values(pages).join(''), /private|## C0|## C4|Observed difference|Current subgoal/)
})

test('project pages separate measured tests from unavailable choices without inferring counts for earlier projects', () => {
  const stalled = {...closed, outcome: 'Inconclusive', index: 0, attempts: 0, unavailable: 8}
  const pages = render({concepts, active: {...active, attempts: 3, unavailable: 2}, history: [stalled]})
  assert.match(pages['Mind/Active projects.md'], /3 measured tests.*2 consecutive project decisions without a usable action/)
  assert.match(pages['Mind/Long-term ambitions.md'], /Inconclusive.*0 measured tests.*8 consecutive project decisions/)
  const old = render({concepts, active, history: [closed]})
  assert.doesNotMatch(Object.values(old).join(''), /measured test|consecutive project decision/)
  for (const bad of [{attempts: -1, unavailable: 'private'}, {attempts: 0, unavailable: 9},
    {attempts: 99, unavailable: -1}, {attempts: 1.1, unavailable: 8}]) {
    assert.deepEqual(render({concepts, active: {...active, ...bad}, history: [{...closed, ...bad}]}), old)
  }
})

test('vault links, progress, completion and later evidence refresh within one twelve-step window', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-projects-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const vault = openVault(root)
  const read = name => fs.readFileSync(path.join(root, name + '.md'), 'utf8')
  const empty = {pos: [0, 1, 0], yaw: 0, day: 1, tick: 100, health: 20, wet: false, inventory: {}, drops: [], blocks: []}
  const scene = pos => ({...empty, blocks: [[0, 0, 0], pos].map(p => ({pos: p, name: 'sample', distance: 1}))})
  const a = scene([1, 0, 0]), b = scene([2, 0, 0]), c = scene([1, 1, 0])
  const memory = newMemory(17)
  const choice = choose(memory, empty)
  const template = learn(memory, empty, choice, 'attempt', empty)
  memory.steps = 0
  delete memory.projects
  delete memory.spatial
  function observe(before, after, reward, pursue = false, save = false) {
    const row = {...template, step: ++memory.steps, reward, day: 1, effect: true}
    const goal = pursue ? {...projectGoal(memory, before, 'balanced', false).goal, pursuit: 'pursue'} : undefined
    const action = {...choice, goal}
    recordProject(memory, before, action, row, after)
    if (save) {
      memory.recent = [row]
      vault.record(memory, before, action, after)
    }
  }
  // Each link has separate observations. Only the last pattern is followed by six positive outcomes.
  for (let i = 0; i < 4; i++) {
    observe(empty, a, -1)
    observe(a, b, -1)
    observe(b, c, -1)
    observe(c, empty, 1)
    for (let j = 0; j < 8; j++) observe(empty, empty, j < 5 ? 1 : -1)
  }
  const options = proposeProjects(memory, a)
  const index = options.findIndex(p => p.route.length === 2)
  assert.ok(startProject(memory, a, index, 'local evidence'))
  observe(a, a, 0, false, true)
  vault.show(memory, 'Observing')
  for (const file of ['Thinking', 'Mind', 'Goals']) assert.match(read(file), /\[\[Mind\/Active projects\|/)
  assert.match(read('Mind/Spatial memory'), /#Step 49/)
  assert.match(read('Mind/Active projects'), /passed 0 of 2/)
  fs.appendFileSync(path.join(root, 'Mind/Identity.md'), 'Personal annotation')
  observe(a, b, 0, true, true)
  assert.match(read('Mind/Active projects'), /passed 1 of 2/)
  assert.match(read('Mind'), /Stage 2 of 2/)
  observe(b, c, 0, true, true)
  assert.match(read('Mind/Active projects'), /no active project/)
  assert.match(read('Mind/Long-term ambitions'), /Reached.*#Step 51/)
  assert.doesNotMatch(read('Mind/Long-term ambitions'), /Observed difference/)
  for (let i = 0; i < 6; i++) observe(c, c, 1, false, true)
  assert.match(read('Mind/Long-term ambitions'), /Observed difference.*#Step 57.*#Step 50.*#Step 51/)
  assert.match(read('Mind/Identity'), /Personal annotation/)
})
