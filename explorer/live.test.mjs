import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { controlRoom, broadcastStatus } from './connection.mjs'
import { linkPublicVideo, transmit } from './live.mjs'
import { historyReader } from './timeline.mjs'

const credential = ['dummy', 'only', 'testing'].join('-')
const video = 'aBC_123-xYz'
const link = 'https://www.youtube.com/watch?v=' + video
const packet = Buffer.alloc(188, 0x47)

test('a local setup accepts a key only once and never echoes it, including for a wrong origin', async t => {
  const stop = new AbortController()
  const room = await controlRoom(stop.signal, 0)
  t.after(() => stop.abort())
  const url = room.origin
  const form = await fetch(url)
  assert.equal(form.headers.get('cache-control'), 'no-store')
  assert.equal(form.headers.get('referrer-policy'), 'same-origin')
  assert.match(form.headers.get('content-security-policy'), /default-src 'none'/)
  const html = await form.text()
  assert.match(html, /type="password"/)
  const match = /name="nonce" value="([0-9a-f]+)"/.exec(html)
  assert.ok(match)
  const nonce = match[1]
  const submit = (origin, proof, stream = credential) => fetch(url + '/start', {
    method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded', Origin: origin},
    body: new URLSearchParams({nonce: proof, stream}).toString(), redirect: 'manual'
  })
  assert.equal((await submit('https://example.org', nonce)).status, 403)
  assert.equal((await submit('null', nonce)).status, 403)
  assert.equal((await submit(url, 'wrong')).status, 403)
  assert.equal((await submit(url, nonce, link)).status, 400)
  assert.equal((await submit(url, nonce, credential.repeat(50))).status, 413)
  const connected = await submit(url, nonce)
  assert.equal(connected.status, 303)
  assert.equal(connected.headers.get('location'), '/')
  assert.equal(await room.key, credential)
  assert.equal((await submit(url, nonce)).status, 409)
  const result = await (await fetch(url)).text()
  assert.ok(!result.includes(credential) && !result.includes(nonce))
  assert.doesNotMatch(result, /<form/)
})

test('a stopped local connection releases the waiting camera, with no credentials saved', async () => {
  const stop = new AbortController()
  const room = await controlRoom(stop.signal, 0)
  stop.abort()
  assert.equal(await room.key, null)
})

test('the public link belongs to one acknowledged live session and the player falls back on stop or expiry', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-connection-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  let now = Date.now()
  const first = broadcastStatus(root, () => now)
  const second = broadcastStatus(root, () => now)
  assert.throws(() => linkPublicVideo(first, link), /acknowledgement/)
  first.received()
  const site = historyReader(root)
  assert.equal(site.update().video, null)
  for (const bad of [video, 'rtmps://example.org/live', credential, 'https://www.youtube.com/@52agents']) {
    assert.throws(() => linkPublicVideo(first, bad), /public/)
  }
  linkPublicVideo(first, link + '&si=test')
  assert.equal(first.video(), video)
  assert.equal(site.update().video, video)
  const selected = fs.readFileSync(path.join(root, 'runs/explorer/broadcast/public-video.json'), 'utf8')
  assert.doesNotMatch(selected, /test|https:/)
  now += 46000
  assert.equal(first.video(), null)
  second.received()
  assert.equal(second.video(), null)
  linkPublicVideo(second, link)
  first.end()
  assert.equal(second.video(), video)
  linkPublicVideo(second, '--clear')
  assert.equal(second.video(), null)
  second.end()
  assert.throws(() => second.select(video), /acknowledgement/)
})

test('camera recovery retains the live sequence and an unacknowledged upload stops the sender cleanly', async () => {
  const stop = new AbortController()
  const records = [], logs = []
  let received = 0, closed = false, ended = false, tries = 0
  const sink = {send: async (name, body) => {
    if (name.endsWith('.m3u8')) records.push(body.toString())
    if (records.length > 1 && name.endsWith('.ts')) throw Error(credential)
    return 200
  }, close() { closed = true }}
  const status = {received() { received++ }, end() { ended = true }}
  async function source(push) {
    if (++tries > 2) { stop.abort(); return 0 }
    await push(2, packet, true)
    return 1
  }
  await assert.rejects(transmit(sink, status, stop.signal, source, async () => {}, text => logs.push(text)), /Ingestion stopped/)
  assert.equal(tries, 2)
  assert.equal(received, 1)
  assert.ok(closed && ended)
  assert.match(records[1], /#EXT-X-DISCONTINUITY\n/)
  assert.ok(!logs.join('').includes(credential))
})
