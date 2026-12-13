// Live camera integration check. There is deliberately no upload endpoint
// or account credential in this process. Decode what the uploader would get.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import { playlist } from './ingest.mjs'
import { streamCamera } from './hls.mjs'

let expected, total = 0, media = [], latestSequence = 0
const receive = playlist(async (name, bytes) => {
  if (name.endsWith('.m3u8')) {
    const text = bytes.toString()
    assert.match(text, /^#EXTM3U/)
    const number = Number(/#EXT-X-MEDIA-SEQUENCE:(\d+)/.exec(text)[1])
    assert.equal(number, Math.max(0, media.length - 2))
    assert.ok(number >= latestSequence)
    latestSequence = number
    expected = text.trim().split('\n').at(-1)
    total += Number([...text.matchAll(/#EXTINF:([0-9.]+)/g)].at(-1)[1])
    return 200
  }
  assert.equal(name, expected)
  assert.ok(bytes.length > 20000)
  assert.ok(bytes.length % 188 === 0)
  const pids = Array.from({length: 12}, (_, i) => bytes.readUInt16BE(i * 188 + 1) & 0x1fff)
  assert.ok(pids.includes(0), 'missing program association table')
  // The segment must work on its own, including a key frame and audio.
  const one = spawnSync(ffmpeg.path, ['-hide_banner', '-i', 'pipe:0', '-frames:v', '1', '-f', 'null', '-'],
    {input: bytes})
  assert.equal(one.status, 0)
  const info = one.stderr.toString()
  assert.match(info, /Video: h264.*1280x720.*30 fps/)
  assert.match(info, /Audio: aac.*44100 Hz, stereo/)
  media.push(bytes)
  return 200
})
const source = new AbortController()
const timeout = setTimeout(() => source.abort(), 65000)
try {
  const count = await streamCamera(receive, source.signal, 13)
  assert.ok(count >= 5 && latestSequence > 0)
  assert.ok(total >= 10 && total <= 18)
  const decode = spawnSync(ffmpeg.path, ['-hide_banner', '-i', 'pipe:0', '-af', 'volumedetect', '-f', 'null', '-'],
    {input: Buffer.concat(media)})
  assert.equal(decode.status, 0)
  const audio = Number(/max_volume: (-?[\d.]+) dB/.exec(decode.stderr.toString())?.[1])
  assert.ok(Number.isFinite(audio) && audio > -80 && audio <= 0, 'No audible game sound in this interval')
  console.log('PASS local HLS camera,', count, 'independently decoded segments,', total.toFixed(2),
    'seconds of 720p30 H.264, stereo AAC at 44.1 kHz, peak', audio, 'dB. No upload.')
} finally { clearTimeout(timeout) }
