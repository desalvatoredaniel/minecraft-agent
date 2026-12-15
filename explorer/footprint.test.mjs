import test from 'node:test'
import assert from 'node:assert/strict'
import { footprint } from './footprint.mjs'

const render = points => footprint({reach: {points}})
const grid = note => note.split('```text\n')[1].split('\n```')[0].split('\n')

test('missing, damaged and unrecorded positions leave no marker or invented map', () => {
  assert.equal(footprint({}), render([]))
  assert.equal(render([null, [], [99, 0], ['0', 1, 2], [0, Infinity, 2], [NaN, 2, 3]]), render([]))
  assert.doesNotMatch(render([]), /@|```/)
})

test('the marker centers on the latest recorded block, including negative coordinates and changes of height', () => {
  const note = render([[-.3, 2, -.5], [-.5, 8, -.9], [-.1, 4, -1.1], [-1.1, -2, -.1],
    [.1, 5.7, -.9], [-.2, 5.2, -.3]])
  const map = grid(note)
  assert.equal(map.length, 21)
  assert.ok(map.every(row => row.length === 21))
  assert.equal(map[10][10], '@')
  assert.equal(map[9][10], '1')
  assert.equal(map[10].slice(9, 12), '1@1')
  assert.equal(map[11][10], '.')
  assert.match(note, /At the marker · 3/)
  assert.match(note, /Height range -2 to 8 blocks. Latest height 5/)
  assert.match(note, /unknown/i)
})

test('counts saturate at ten and gaps between samples stay unknown', () => {
  const points = [...Array(10).fill([2, 1, 0]), ...Array(9).fill([-2, 3, 0]), [0, 1, 0]]
  const map = grid(render(points))
  assert.equal(map[10], '........9.@.+........')
  assert.equal(map.join('').replaceAll('.', ''), '9@+')
})

test('only recent samples within the window appear, with no terrain, coordinates or notebook prose', () => {
  const points = [[0, 9832, 1], ...Array(507).fill([1, 3, 2]), [0, 9876, 11],
    [10, 2, 10], [-10, 3, -10], [11, -1234, 0], [0, 2, 0]]
  const memory = {reach: {points, summary: 'private'}, places: {'1,1,1': 'secret'}, note: 'private'}
  const prior = structuredClone(memory)
  const note = footprint(memory)
  const map = grid(note)
  assert.equal(map[0][0], '1')
  assert.equal(map[20][20], '1')
  assert.equal(map[11][10], '.')
  assert.match(note, /510 of 512/)
  assert.doesNotMatch(note, /private|secret|9832|9876|-1234/)
  assert.equal(note, render(points.map(([x, y, z]) => [x - 913, y, z + 274])))
  assert.deepEqual(memory, prior)
})

const mapWith = data => footprint({steps: 410, model: {start: 20}, reach: {points: [[2, 1, 0]], through: 409, ...data}})
const forecast = {step: 398, attempts: 5, moved: 3, expansions: 1, hops: 3, score: -.1777, evidence: [287, 300, 312]}
const summary = {from: 320, through: 409, attempts: 48, moved: 37, expanded: 0, plateau: true}

test('map distinguishes recent movement from extended range and cites completed route tests and forecasts', () => {
  const data = {summary, forecast: {...forecast, position: [66216, 0, 12345], text: 'private'},
    trials: [{start: 21, end: 94, attempts: 6, expanded: false, signature: 'private'},
      {start: 211, end: 211, attempts: 1, expanded: true}]}
  const before = structuredClone(data)
  const note = mapWith(data)
  assert.match(note, /#Step 320.*#Step 409/)
  assert.match(note, /48 travel attempts.*37 times.*extended my range 0 times/)
  assert.match(note, /#Step 211.*1 travel attempt · Range extended/)
  assert.match(note, /#Step 21\|.*#Step 94.*6 travel attempts · No extension/)
  assert.match(note, /#Step 398.*considered 3 steps.*-0.178/)
  assert.match(note, /first choice.*5 attempts.*3 with movement.*1 with more range/)
  assert.match(note, /Evidence.*Journal 00003#Step 287.*#Step 300.*Journal 00004#Step 312/)
  assert.doesNotMatch(note, /66216|12345|private/)
  assert.deepEqual(data, before)
})

test('map limits recent trials and excludes skipped or future evidence and impossible counts', () => {
  const trials = Array.from({length: 8}, (_, i) => ({start: 100 + i, end: 100 + i, attempts: 1, expanded: true}))
  const note = mapWith({trials: [...trials, null, {start: 401, end: 409, attempts: 1, expanded: false},
    {start: 409, end: 410, attempts: 1, expanded: true}, {start: 28, end: 31, attempts: 6, expanded: false}]})
  assert.equal(note.match(/Range extended/g)?.length, 6)
  assert.doesNotMatch(note, /#Step (100|101|401|409|28)/)
  for (const invalid of [{step: 410}, {attempts: 0}, {moved: 6}, {expansions: -1}, {score: 1.2}, {score: 'private'},
    {evidence: []}, {evidence: [124, 124]}, {evidence: [398]}, {evidence: [19]}, {evidence: [399]}, {hops: 0}]) {
    assert.equal(mapWith({forecast: {...forecast, ...invalid}}), mapWith({}))
  }
  for (const invalid of [{through: 410}, {from: 401}, {moved: 49}, {expanded: -1}, {expanded: 'unknown'}]) {
    assert.equal(mapWith({summary: {...summary, ...invalid}}), mapWith({}))
  }
})
