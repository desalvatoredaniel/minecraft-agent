// YouTube's HLS ingestion contract. The key stays inside this process.
// https://developers.google.com/youtube/data/live/guides/hls-ingestion
import https from 'node:https'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const file = /^pip-[a-f0-9]{16}(?:\.m3u8|-\d+\.ts)$/
export function streamKey(key) {
  return typeof key === 'string' && /^[A-Za-z0-9-]{12,128}$/.test(key)
}

// A PUT always retries the same immutable file contents and name. Never
// follow redirects or include the URL, headers or response body in an error.
const upload = (options, callback) => https.request(options, callback)
const pause = (ms, options) => delay(ms, undefined, options)
/** @param {(options: any, cb: (res: any) => void) => {once: Function, end: Function}} request
 * @param {(ms: number, options: any) => Promise<void>} sleep */
export function youtube(key, signal, request = upload, sleep = pause) {
  if (!streamKey(key)) throw Error('Expected a YouTube HLS stream key.')
  const agent = new https.Agent({keepAlive: true, maxSockets: 1})
  function put(name, data) {
    return new Promise(resolve => {
      const options = {
        method: 'PUT', agent, hostname: 'a.upload.youtube.com', port: 443, rejectUnauthorized: true,
        path: '/http_upload_hls?cid=' + key + '&copy=0&file=' + name,
        signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
        headers: {'User-Agent': '52 Agents / Pip / 1.0', 'Content-Length': data.length,
          'Content-Type': name.endsWith('.ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl'}
      }
      try {
        const req = request(options, res => {
          res.on('error', () => resolve(0))
          res.once('end', () => resolve(res.statusCode || 0))
          res.resume()
        })
        req.once('error', () => resolve(0))
        req.end(data)
      } catch { resolve(0) }
    })
  }
  return {
    async send(name, data) {
      if (!file.test(name) || !Buffer.isBuffer(data) || !data.length) throw Error('Invalid HLS payload.')
      for (let i = 0; i < 4; i++) {
        signal.throwIfAborted()
        const code = await put(name, data)
        if (code === 200 || code === 202) return code
        if (code && code < 500) {
          if (code === 401 || code === 403) throw Error('YouTube refused this stream key. Check access in Studio.')
          throw Error('YouTube rejected an HLS upload (HTTP ' + code + '). Check Studio.')
        }
        if (i < 3) await sleep(250 * 2 ** i, {signal})
      }
      throw Error('YouTube did not acknowledge the upload. Check the stream before restarting.')
    },
    close() { agent.destroy() }
  }
}

// Keep two acknowledged segments and at most one unacknowledged segment.
// Media sequence and unique file names survive a restarted capture source.
export function playlist(send) {
  const prefix = 'pip-' + randomBytes(8).toString('hex')
  let next = 0, prior = [], discontinuities = 0
  return async (duration, bytes, reset = false) => {
    if (!Number.isFinite(duration) || duration <= 0 || duration > 4 || !Buffer.isBuffer(bytes) || !bytes.length ||
        bytes.length % 188 || bytes[0] !== 0x47) throw Error('Invalid transport stream from the camera.')
    const name = prefix + '-' + next + '.ts'
    const items = [...prior, {number: next, name, duration, reset: reset && next > 0}]
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:' + items[0].number]
    if (discontinuities) lines.push('#EXT-X-DISCONTINUITY-SEQUENCE:' + discontinuities)
    for (const item of items) {
      if (item.reset) lines.push('#EXT-X-DISCONTINUITY')
      lines.push('#EXTINF:' + item.duration.toFixed(6) + ',', item.name)
    }
    const index = Buffer.from(lines.join('\n') + '\n')
    await send(prefix + '.m3u8', index)
    const status = await send(name, bytes)
    if (status === 202) await send(prefix + '.m3u8', index)
    if (items.length > 2 && items[0].reset) discontinuities++
    prior = items.slice(-2)
    next++
    return next
  }
}
