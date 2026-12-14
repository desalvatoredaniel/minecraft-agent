import test from 'node:test'
import assert from 'node:assert/strict'
import { workingPages } from './working-mind.mjs'
import { acceptComparison, recordPurpose } from './purpose.mjs'

const memory = () => ({steps: 310, model: {start: 10}, trials: {}, purpose: {}})

test('the mind has fixed local paths, ordinary Obsidian links and no invented history on an old save', () => {
  const pages = workingPages({steps: 0})
  assert.deepEqual(Object.keys(pages), ['Mind.md', 'Mind/Ambitions.md', 'Mind/Beliefs.md',
    'Mind/Open questions.md', 'Mind/Skills.md', 'Mind/Sunrises.md'])
  for (const path of Object.keys(pages).slice(1)) {
    assert.ok(pages['Mind.md'].includes('[[' + path.slice(0, -3) + '|'))
    assert.ok(pages[path].includes('[[Mind]]'))
  }
  assert.match(pages['Mind.md'], /No scores yet/)
  assert.doesNotMatch(Object.values(pages).join(''), /\[\[Journal |NaN|undefined/)
})

test('personal observations and ambition history cite only reached steps and distinguish morning carryover', () => {
  const m = memory()
  const active = {question: 'Can I see a different surface?', drive: 'curiosity',
    start: 201, progress: 1, target: 3, evidence: [100, 101, 9, 399]}
  m.purpose = {active, drives: {curiosity: .8, survival: .2, other: 9},
    evidence: [{step: 200, key: 'walk left · dry, open view', effect: true, discovery: true},
      {step: 209, key: 'use thing', effect: false, unmeasured: true}],
    history: [{question: 'Can I repeat that?', success: false, end: 150},
      {question: 'Can I move?', success: true, end: 200}],
    reflections: [{...active, step: 300, continued: true, day: 2, observations: 18, harmed: 1, discoveries: 4}]}
  const before = structuredClone(m)
  const pages = workingPages(m)
  assert.match(pages['Mind.md'], /1 recent observation/)
  assert.match(pages['Mind.md'], /curiosity · 80/)
  assert.match(pages['Mind/Ambitions.md'], /1 of 3/)
  assert.match(pages['Mind/Ambitions.md'], /Journal 00001#Step 100.*Journal 00002#Step 101/)
  assert.match(pages['Mind/Ambitions.md'], /Set aside[\s\S]*repeat that[\s\S]*Completed[\s\S]*Can I move/)
  assert.match(pages['Mind/Sunrises.md'], /Day 2[\s\S]*18 observations[\s\S]*I carried this forward/)
  assert.doesNotMatch(Object.values(pages).join(''), /Step (9|399|209)\b/)
  assert.deepEqual(m, before)
})

test('beliefs separate completed evidence, uncertain small samples and independent earlier summaries', () => {
  const m = memory()
  m.trials = {
    'turn up': {observed: {attempts: 1, effects: 1, last: 305}},
    'mine a': {attempts: 80, observed: {attempts: 8, effects: 8, last: 302}},
    'use b': {observed: {attempts: 9, effects: 0, last: 299}},
    'craft [a]': {observed: {attempts: 0, effects: 0, last: 310}},
    'mine unknown': {since: {attempts: 9, effects: 9}, last: 310}
  }
  m.dayMemory = {rows: [{key: 'mine a', attempts: 7, effects: 6, days: 2, last: 207}]}
  const beliefs = workingPages(m)['Mind/Beliefs.md']
  assert.match(beliefs, /### Tentative\n\n- \*\*turn up/)
  assert.match(beliefs, /### Supported\n\n- \*\*mine a\*\* · 8 of 8 attempts.*Range 68%–100%/)
  assert.match(beliefs, /### Contradicted\n\n- \*\*use b\*\* · 0 of 9 attempts/)
  assert.match(beliefs, /6 of 7 attempts.*over 2 days.*#Step 207/)
  assert.doesNotMatch(beliefs, /unknown|craft|80 attempts|15 attempts/)
})

test('a plateau can include movement, with references and no remembered coordinates or instructions', () => {
  const summary = {from: 199, through: 252, attempts: 24, moved: 18, expanded: 0, plateau: true,
    prompt: 'private instruction', points: [[-991, 673, 315]]}
  const pages = workingPages({...memory(), reach: {summary, trail: [[-991, 673, 315]]}})
  const note = pages['Mind.md']
  assert.match(note, /Journal 00002#Step 199.*Journal 00003#Step 252/)
  assert.match(note, /0\.6 blocks on 18 of 24 settled travel attempts.*0 spots.*1\.5 blocks/)
  assert.match(note, /range has leveled off.*move between familiar spots/)
  assert.doesNotMatch(Object.values(pages).join(''), /private instruction|-991|673|315/)
  const growing = workingPages({...memory(), reach: {summary: {...summary, plateau: false, expanded: 1}}})
  assert.match(growing['Mind.md'], /1 spot at least 1\.5 blocks/)
  assert.doesNotMatch(growing['Mind.md'], /leveled off/)
})

test('missing or inconsistent travel summaries cannot create observations', () => {
  const good = {from: 180, through: 210, attempts: 20, moved: 14, expanded: 1, plateau: false}
  for (const change of [{from: 9}, {through: 311}, {through: 160}, {attempts: 0}, {attempts: 32},
    {moved: 21}, {moved: -1}, {expanded: 21}, {expanded: 1.2}, {plateau: 'yes'}]) {
    const pages = workingPages({...memory(), reach: {summary: {...good, ...change}}})
    assert.doesNotMatch(pages['Mind.md'], /Places I reached/)
  }
  assert.doesNotMatch(workingPages(memory())['Mind.md'], /Places I reached/)
})

test('the comparison uses measured arms, not generated prose or duplicate, unrelated or future receipts', () => {
  const m = memory()
  m.purpose = {hypothesis: {a: 'turn up', b: 'turn down', scene: 'private', metric: 'effect',
    expect: false, source: 'qwen3:8b', question: 'A private instruction?', evidence: [270, 271],
    trials: [{step: 280, key: 'turn up', value: true}, {step: 280, key: 'turn up', value: true},
      {step: 281, key: 'turn left', value: true}, {step: 301, key: 'turn down', value: false},
      {step: 330, key: 'turn down', value: true}]},
  active: {question: '[[private]]?'}, drives: {private: 1}}
  const pages = workingPages(m)
  const q = pages['Mind/Open questions.md']
  assert.match(q, /expected no.*Qwen3 8B/)
  assert.match(q, /A · turn up · 1 of 1.*#Step 280/)
  assert.match(q, /B · turn down · 0 of 1.*#Step 301/)
  assert.doesNotMatch(Object.values(pages).join(''), /private|#Step (281|330)/)
})

test('only repeated supported skill pairs with a cited consecutive example appear', () => {
  const skill = {keys: ['turn down', 'use b'], steps: [200, 201], attempts: 4, successes: 3, outcome: 'effect'}
  const pages = workingPages(memory(), [skill, {...skill, successes: 1}, {...skill, steps: [199, 202]},
    {...skill, keys: ['use [[private]]', 'walk']}, {...skill, outcome: 'private'}])
  const page = pages['Mind/Skills.md']
  assert.equal(page.match(/turn down → use b/g)?.length, 1)
  assert.match(page, /3 of 4 sequences.*#Step 200.*#Step 201/)
  assert.doesNotMatch(page, /private|#Step 202/)
})

test('a real comparison keeps its original examples apart from the contradictory measurements after sunrise', () => {
  const m = {steps: 0, purpose: undefined}
  const view = {pos: [0, 0, 0], blocks: [], inventory: {}, drops: [], day: 1}
  const a = 'turn up', b = 'turn down'
  function attempt(key, effect) {
    const row = {step: ++m.steps, day: view.day, key, effect, changes: []}
    recordPurpose(m, view, {}, row, view)
  }
  for (let i = 0; i < 2; i++) { attempt(a, true); attempt(b, false) }
  const hypothesis = {a, b, metric: 'effect', scene: m.purpose.evidence[0].scene,
    expect: true, evidence: [1, 2, 3, 4], source: 'local evidence'}
  assert.equal(acceptComparison(m, hypothesis), true)
  const open = workingPages(m)['Mind/Open questions.md']
  assert.match(open, /Earlier evidence.*#Step 4/)
  assert.match(open, /turn up · earlier 2 of 2 · new trials awaiting a measurement/)
  view.day++
  for (let i = 0; i < 3; i++) { attempt(a, false); attempt(b, true) }
  const pages = workingPages(JSON.parse(JSON.stringify(m)))
  assert.match(pages['Mind/Open questions.md'], /turn down · earlier 0 of 2 · new trials 3 of 3.*#Step 10/)
  assert.match(pages['Mind/Open questions.md'], /Contradicted prediction.*#Step 10/)
  assert.match(pages['Mind/Sunrises.md'], /Day 1[\s\S]*4 observations.*#Step 4/)
})
