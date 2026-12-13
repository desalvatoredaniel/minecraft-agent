// Sending video and making a public link are separate, deliberate actions.
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { playlist, youtube } from './ingest.mjs'
import { controlRoom, broadcastStatus } from './connection.mjs'
import { streamCamera } from './hls.mjs'
import { videoFromLink } from './timeline.mjs'

const root = path.resolve(import.meta.dirname, '..')

const wait = (ms, signal) => delay(ms, undefined, {signal})
export async function transmit(sink, status, signal, source = streamCamera, pause = wait, log = console.log) {
  const push = playlist(sink.send)
  let last, failed = 0, rejected = false
  async function forward(duration, bytes, reset) {
    try {
      const sequence = await push(duration, bytes, reset)
      if (sequence === 1) log('YouTube acknowledged the first segment. Verify the audience, playback and visibility in Studio.')
      if (!last || Date.now() - last >= 8000) {
        status.received()
        last = Date.now()
      }
      failed = 0
    } catch {
      rejected = true
      throw Error('YouTube ingestion failed.')
    }
  }
  try {
    while (!signal.aborted) {
      try { await source(forward, signal) }
      catch {
        if (signal.aborted) break
        if (rejected) throw Error('Ingestion stopped. Check Studio and the network before starting a new session.')
      }
      if (signal.aborted) break
      if (++failed > 5) throw Error('Camera repeatedly failed. Check the local spectator.')
      log('Restarting the local camera from live state.')
      await pause(Math.min(10000, 1000 * 2 ** (failed - 1)), signal).catch(() => {})
    }
  } finally {
    sink.close()
    status.end()
  }
}

export function linkPublicVideo(status, address) {
  if (address === '--clear') {
    status.clear()
    return 'Returning the public player to the labeled replay.'
  }
  const id = videoFromLink(address)
  if (!id || !address?.startsWith('https://')) throw Error('Use a public YouTube watch or live URL, or --clear.')
  status.select(id)
  return 'The verified public video will appear on the next timeline update.'
}

async function launch() {
  const status = broadcastStatus(root)
  if (process.argv[2] === 'embed' && process.argv.length === 4) return console.log(linkPublicVideo(status, process.argv[3]))
  if (process.argv.length !== 2) throw Error('Use npm run live without any arguments. Never pass a key here.')
  if (process.env.NODE_DEBUG || process.env.NODE_DEBUG_NATIVE || process.env.SSLKEYLOGFILE ||
      process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw Error('Turn off network debugging and enable TLS verification before streaming.')
  const stop = new AbortController()
  const {signal} = stop
  const halt = () => stop.abort()
  process.once('SIGINT', halt)
  process.once('SIGTERM', halt)
  const room = await controlRoom(signal)
  const idle = setTimeout(halt, 600000)
  try {
    console.log('Local camera setup at ' + room.origin + '/ for 10 minutes. Keep this terminal open.')
    const key = await room.key
    clearTimeout(idle)
    if (!key || signal.aborted) return
    const sink = youtube(key, signal)
    await transmit(sink, status, signal)
  } finally {
    clearTimeout(idle)
    if (!signal.aborted) stop.abort()
    console.log('Encoder stopped. Confirm the stream ended in Studio.')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  launch().catch(error => {
    console.error(error.code === 'EADDRINUSE' ? 'A local camera is already using port 3079.' : error.message)
    process.exitCode = 1
  })
}
