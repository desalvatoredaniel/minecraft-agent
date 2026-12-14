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
