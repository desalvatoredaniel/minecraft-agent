import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Writable } from 'node:stream'
import { WebSocket } from 'ws'
import { cameraPipe } from './camera-pipe.mjs'

const origin = 'http://127.0.0.1:3078'

async function denied(url, from) {
  const peer = new WebSocket(url, {origin: from})
  try {
    const [error] = await once(peer, 'error')
    assert.match(error.message, /Unexpected server response: (400|401)/)
  } finally { peer.terminate() }
}

test('binary camera admits one local sender and preserves order under encoder backpressure', async t => {
  const packets = []
  let beats = 0
  const dest = new Writable({highWaterMark: 1, write(chunk, encoding, done) {
    packets.push(chunk)
    setTimeout(done, 8)
  }})
  const pipe = await cameraPipe(origin, dest, () => { beats++ })
  t.after(() => pipe.close())
  assert.match(pipe.url, /^ws:\/\/127\.0\.0\.1:\d+\/frames\/[a-f0-9]{48}$/)
  await denied(pipe.url, 'https://example.org')
  await denied(pipe.url + '?wrong', origin)
  await denied(pipe.url.slice(0, -2), origin)
  const client = new WebSocket(pipe.url, {origin})
  await once(client, 'open')
  await denied(pipe.url, origin)
  const chunks = [Buffer.from([0, 3, 255]), Buffer.alloc(750000, 17), Buffer.alloc(7894, 202)]
  for (const bytes of chunks) client.send(bytes)
  client.close(1000)
  await pipe.done
  dest.end()
  await once(dest, 'finish')
  assert.deepEqual(packets, chunks)
  assert.equal(beats, chunks.length)
})

test('camera stops on text, empty media and abnormal close without leaking packet contents', async t => {
  for (const value of ['private', Buffer.alloc(0), null, Buffer.from('test')]) {
    const dest = new Writable({write(chunk, encoding, done) { done() }})
    const pipe = await cameraPipe(origin, dest)
    t.after(() => pipe.close())
    const client = new WebSocket(pipe.url, {origin})
    await once(client, 'open')
    if (value !== null) client.send(value)
    if (value === null || value?.length === 4) client.close(value === null ? 1000 : 4001)
    await assert.rejects(pipe.done, err => err instanceof Error && err.message === 'Local camera transport interrupted')
  }
})

test('stopping an unopened camera releases its port and rejects the outstanding capture', async () => {
  const dest = new Writable({write(chunk, encoding, done) { done() }})
  const pipe = await cameraPipe(origin, dest)
  pipe.close()
  await assert.rejects(pipe.done, /interrupted/)
  assert.equal(dest.listenerCount('error'), 0)
})
