import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import { chromium } from 'playwright-core'

const root = path.resolve(import.meta.dirname, '..')
const origin = 'http://127.0.0.1:3078'
const renderer = path.join(root, 'watch/cast.js')
const studio = path.join(root, 'runs/explorer/broadcast')
const streamProfile = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'webm', '-i', 'pipe:0',
  '-map', '0:v:0', '-map', '0:a:0', '-pix_fmt', 'yuv420p', '-r', '30', '-c:v', 'libx264', '-threads', '3',
  '-preset', 'veryfast', '-tune', 'zerolatency', '-profile:v', 'high', '-b:v', '3000k', '-minrate', '3000k',
  '-maxrate', '3000k', '-bufsize', '6000k', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0',
  '-x264-params', 'nal-hrd=cbr:force-cfr=1', '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '128k']

// Run a separate, fixed-size camera with no user browser profile. A recording
// is never sourced from a window, screen, camera, microphone or sound card.
export async function capture(output, {seconds = 0, signal = new AbortController().signal} = {}) {
  const browser = await chromium.launch({channel: 'chrome', headless: true,
    args: ['--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows']})
  let encoder, timeout, health, stop, lastData
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 720}})
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/cast') return route.fulfill({contentType: 'text/html', body:
        '<!doctype html><button disabled>Start</button><script type="module" src="/cast.js"></script>'})
      if (url.pathname === '/cast.js') return route.fulfill({path: renderer, contentType: 'text/javascript'})
      return route.continue()
    })
    let done, fail
    const completed = new Promise((resolve, reject) => { done = resolve; fail = reject })
    completed.catch(() => {})
    page.on('pageerror', e => fail(Error('Renderer error: ' + e.message)))
    page.on('crash', () => fail(Error('Camera stopped')))
    await page.exposeFunction('finished', () => done())
    await page.exposeFunction('writePacket', async payload => {
      lastData = Date.now()
      await new Promise((resolve, reject) => {
        encoder.stdin.write(Buffer.from(payload, 'base64'), error => error ? reject(error) : resolve(undefined))
      })
    })
    await page.goto(origin + '/cast')
    await Promise.race([page.waitForSelector('button:enabled', {timeout: 35000}), completed])
    signal.throwIfAborted()
    encoder = spawn(ffmpeg.path, [...streamProfile, ...output], {stdio: ['pipe', 'ignore', 'pipe']})
    // Only print fixed diagnostic labels. Encoder diagnostics may contain an endpoint.
    if (seconds && output.at(-1)?.startsWith(studio + path.sep)) encoder.stderr.pipe(process.stderr, {end: false})
    else encoder.stderr.resume()
    const closed = once(encoder, 'close')
    closed.then(([code]) => { if (code !== 0) fail(Error('Encoder exited with code ' + code)) }, fail)
    encoder.stdin.on('error', () => fail(Error('Encoder input ended unexpectedly')))
    await page.getByRole('button', {name: 'Start'}).click()
    lastData = Date.now()
    let stopping = false
    stop = () => {
      if (stopping) return
      stopping = true
      void page.evaluate(() => Reflect.get(globalThis, 'endCapture')()).catch(fail)
    }
    if (seconds) timeout = setTimeout(stop, seconds * 1000)
    signal.addEventListener('abort', stop, {once: true})
    if (signal.aborted) stop()
    health = setInterval(() => {
      if (Date.now() - lastData > 15000) fail(Error('No camera frames received'))
    }, 3000)
    console.log('Capturing Pip at 1280 × 720 with game sound.')
    await completed
    encoder.stdin.end()
    const [code] = await closed
    if (code !== 0) throw Error('Encoder failed')
  } finally {
    if (stop) signal.removeEventListener('abort', stop)
    clearTimeout(timeout)
    clearInterval(health)
    if (encoder && encoder.exitCode == null) encoder.kill()
    await browser.close()
  }
}

export async function record(seconds = 24) {
  if (!Number.isInteger(seconds) || seconds < 3 || seconds > 300) throw Error('Choose 3–300 seconds of local recording.')
  fs.mkdirSync(studio, {recursive: true})
  const output = path.join(studio, 'replay-' + process.pid + '.mp4')
  try {
    await capture(['-movflags', '+faststart', '-f', 'mp4', output], {seconds})
    if (fs.statSync(output).size < 50000) throw Error('Empty recording')
    const file = path.join(studio, 'replay.mp4')
    fs.renameSync(output, file)
    return file
  } finally { fs.rmSync(output, {force: true}) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  record(Number(process.argv[2] || 24)).then(console.log).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
