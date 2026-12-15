import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { playlist, streamKey, youtube } from './ingest.mjs'
import { segments } from './hls.mjs'

const block = Buffer.alloc(188, 0x47)
const key = ['test', 'only', 'dummy', 'words'].join('-')
const filename = 'pip-0123456789abcdef-0.ts'

test('HLS playlists lead each media segment, retain two acknowledgements and handle resets without sequence loss', async () => {
  const rows = []
  const send = playlist(async (name, data) => { rows.push({name, data}); return 200 })
  for (let i = 0; i < 8; i++) {
    await send(2, block, i === 3)
    const [list, part] = rows.slice(-2)
    const text = list.data.toString()
    assert.match(list.name, /\.m3u8$/)
    assert.equal(text.trim().split('\n').at(-1), part.name)
    assert.equal(text.match(/#EXTINF:/g).length, Math.min(i + 1, 3))
    assert.ok(text.includes('#EXT-X-MEDIA-SEQUENCE:' + Math.max(0, i - 2)))
    if (i === 3) assert.match(text, /#EXT-X-DISCONTINUITY\n/)
    if (i === 7) assert.match(text, /#EXT-X-DISCONTINUITY-SEQUENCE:1/)
  }
  assert.equal(new Set(rows.filter(r => r.name.endsWith('.ts')).map(r => r.name)).size, 8)
  await assert.rejects(send(8, block), /Invalid/)
  await assert.rejects(send(2, Buffer.alloc(9)), /Invalid/)
})

test('YouTube HLS uses the documented TLS endpoint, retries an identical PUT on 500 and sends no deletes', async () => {
  const writes = [], backoff = []
  let status = 500
  function request(options, cb) {
    const req = new EventEmitter()
    return Object.assign(req, {end(data) {
      writes.push({options, data})
      const res = new EventEmitter()
      cb(Object.assign(res, {statusCode: status, resume() { res.emit('end') }}))
      status = 200
    }})
  }
  const service = youtube(key, new AbortController().signal, request, async ms => { backoff.push(ms) })
  try {
    await assert.rejects(service.send('../other.ts', block), /Invalid/)
    assert.equal(await service.send(filename, block), 200)
    assert.equal(writes.length, 2)
    assert.deepEqual(backoff, [250])
    for (const {options, data} of writes) {
      assert.equal(options.hostname, 'a.upload.youtube.com')
      assert.equal(options.path, '/http_upload_hls?cid=' + key + '&copy=0&file=' + filename)
      assert.equal(options.method, 'PUT')
      assert.equal(options.rejectUnauthorized, true)
      assert.equal(data, block)
    }
    status = 401
    await assert.rejects(service.send(filename, block), err => err instanceof Error && !err.message.includes(key) && /refused/.test(err.message))
    status = 302
    await assert.rejects(service.send(filename, block), /rejected/)
    assert.equal(writes.length, 4)
  } finally { service.close() }
})

test('the local transport ignores unexpected files and a 202 requests a playlist resend', async () => {
  const entries = segments('#EXTM3U\n#EXTINF:2,\npart-2.ts\n#EXTINF:2.0000,\n../part-3.ts\n#EXTINF:2,\npart-4.ts.tmp\n')
  assert.deepEqual(entries, [{seconds: 2, part: 2, name: 'part-2.ts'}])
  const sent = []
  const post = playlist(async name => { sent.push(name); return name.endsWith('.ts') ? 202 : 200 })
  await post(2, block)
  assert.equal(sent.length, 3)
  assert.equal(sent[0], sent[2])
  for (const bad of ['https://youtube.com', 'a'.repeat(11), '', key + '&copy=1', key + '\r\n']) assert.equal(streamKey(bad), false)
})
