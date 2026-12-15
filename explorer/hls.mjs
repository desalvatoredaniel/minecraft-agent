// The camera encodes one audio/video transport stream into a private,
// bounded directory. Only complete segments ever reach the uploader.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { capture } from './cast.mjs'

export function segments(list) {
  return Array.from(list.matchAll(/^#EXTINF:([0-9.]+),\s*\npart-(\d+)\.ts\s*$/gm), match => ({
    seconds: Number(match[1]), part: Number(match[2]), name: 'part-' + match[2] + '.ts'
  }))
}

export async function streamCamera(push, signal, seconds = 0, source = capture) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-stream-'))
  const index = path.join(dir, 'index.m3u8')
  const stop = new AbortController()
  const running = AbortSignal.any([stop.signal, signal])
  let finished = false, error, sent = 0
  let encoding
  try {
    encoding = source(['-flags', '+cgop', '-f', 'hls', '-hls_time', '2', '-hls_list_size', '7',
      '-hls_flags', 'delete_segments+temp_file+omit_endlist', '-hls_segment_filename', path.join(dir, 'part-%d.ts'),
      index], {signal: running, seconds}).catch(err => { error = err }).finally(() => { finished = true })
    while (!signal.aborted) {
      const last = finished
      if (error) throw Error('Camera or encoder unavailable.')
      if (fs.existsSync(index)) {
        const list = segments(fs.readFileSync(index, 'utf8'))
        for (const {part, name, seconds} of list) {
          if (part < sent) continue
          if (part !== sent) throw Error('The encoder fell behind the live feed.')
          const bytes = fs.readFileSync(path.join(dir, name))
          await push(seconds, bytes, sent === 0)
          sent++
          if (signal.aborted) break
        }
      }
      if (last) break
      await delay(100, undefined, {signal}).catch(() => {})
    }
    if (!signal.aborted && !sent) throw Error('The encoder did not produce a playable segment.')
    return sent
  } finally {
    stop.abort()
    await encoding
    fs.rmSync(dir, {recursive: true, force: true})
  }
}
