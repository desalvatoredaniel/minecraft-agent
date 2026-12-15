import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { gunzipSync } from 'node:zlib'
import { chromium } from 'playwright-core'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import { startWatch } from './watch.mjs'
import { captureDir, episodeDir, episodeName } from './record.mjs'
import { shot, story } from './story.mjs'
import { indexFilm, refreshQueue } from './queue.mjs'
import { makeTrack, synthesize } from '../watch/sounds.js'

const fps = 24, seconds = 4
const renderer = path.resolve(import.meta.dirname, '../watch/film.js')
const root = path.resolve(import.meta.dirname, '..')
const safe = n => Number.isSafeInteger(n) && n >= 1

const sampleRate = 44100

// Replay the same clock as the visuals. A cut never carries an impact or
// pending mining tap into the next experiment.
export function gameAudio(clips) {
  const size = seconds * sampleRate
  const pcm = new Float32Array(clips.length * size)
  for (const [index, clip] of clips.entries()) {
    const track = makeTrack((cue, ms) => {
      const samples = synthesize(cue, sampleRate)
      const start = Math.round(ms * sampleRate / 1000)
      for (let i = 0; i < samples.length && start + i < size; i++) {
        const fade = Math.min(1, (size - start - i - 1) / (sampleRate * .022))
        pcm[index * size + start + i] += fade * samples[i]
      }
    })
    track.feed('pose', clip.pose, 0)
    if (clip.experiment) track.feed('begin', clip.experiment, 0)
    for (const row of clip.updates) track.feed(row.type, row.data, row.at * seconds * 1000)
    track.advance(seconds * 1000)
  }
  return pcm
}

// Original instrumental backing under the game effects. No microphone,
// desktop audio or external music service is involved.
export function soundtrack(clips, day) {
  const length = clips.length * seconds
  const pcm = new Float32Array(length * sampleRate)
  const notes = [0, 7, 12, 16, 14, 12, 7, 4, 0, 7, 11, 14, 16, 19, 14, 7]
  for (let beat = 0; beat < length * 4; beat++) {
    const t = beat / 4
    const chord = [0, -5, -3, -7][Math.floor(t / 2) % 4]
    const midi = 60 + chord + notes[(beat + day * 2) % notes.length]
    const note = (pitch, strength, decay) => {
      const hz = 440 * 2 ** ((pitch - 69) / 12)
      const start = Math.round(t * sampleRate)
      for (let i = 0; i < sampleRate * 1.7 && start + i < pcm.length; i++) {
        const u = i / sampleRate, angle = Math.PI * 2 * hz * u
        const volume = strength * Math.min(1, 90 * u, (length - t - u) * 2) * Math.exp(-decay * u)
        pcm[start + i] += volume * (Math.sin(angle) + .2 * Math.sin(2 * angle) + .08 * Math.sin(3 * angle))
      }
    }
    if (beat % 4 === 0) note(36 + chord, .22, 3)
    if (beat % 8 !== 7) note(midi, beat % 2 === 0 ? .12 : .055, 6)
    if (beat % 16 === 0) note(midi + 12, .08, 3.8)
  }
  const game = gameAudio(clips)
  for (let i = 0; i < pcm.length; i++) pcm[i] = .92 * Math.tanh(.42 * pcm[i] + .95 * game[i])
  return Buffer.from(pcm.buffer)
}

function readEvents(dir) {
  const rows = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').split('\n')
  return rows.flatMap((line, i) => {
    if (!line) return []
    try { return [JSON.parse(line)] }
    catch (error) {
      if (i === rows.length - 1 || !rows[i + 1] || rows[i + 1].includes('"type":"reset"')) return []
      throw error
    }
  })
}

function terrain(dir, clip) {
  for (const c of [...clip.columns, ...clip.updates.filter(row => row.type === 'column').map(row => row.data)]) {
    if (!/^[a-f0-9]{64}$/.test(c.id)) throw Error('Invalid terrain reference')
    c.chunk ??= gunzipSync(fs.readFileSync(path.join(dir, c.id + '.gz'))).toString('utf8')
  }
  return clip
}

function journal(book, name) {
  const link = step => '[[Journal ' + String(Math.ceil(step / 100)).padStart(5, '0') + '#Step ' + step + '|step ' + step + ']]'
  const lines = ['# Pip · Day ' + book.day + (book.partial ? ' (partial)' : ''), '', '![[' + name + '.mp4]]', '',
    '[[Reviews/' + name + '|Daily review]] · [[Goals]] · [[Learning]] · [[Discoveries]] · ' + link(book.first) + ' through ' + link(book.last), '',
    book.trained + ' training examples · ' + book.total + ' blocks of horizontal travel · ' + book.areas + ' new regions', '',
    '## Highlights', '']
  for (const [i, scene] of book.scenes.entries()) {
    lines.push('### ' + i * seconds + 's · ' + scene.tag, '', scene.headline + ' ' + scene.detail, '',
      'Replay at ' + link(scene.step) + '.', '')
    if (scene.sources.length > 1 && scene.sources.length < book.last - book.first + 1) {
      lines.push('Evidence from ' + scene.sources.map(link).join(', ') + '.', '')
    }
  }
  if (book.discoveries.length) lines.push('## First sightings', '', book.discoveries.join(', '), '')
  return lines.join('\n')
}

async function studio(origin) {
  const browser = await chromium.launch({channel: 'chrome', headless: true})
  try {
    const page = await browser.newPage({viewport: {width: 720, height: 1280}})
    page.on('pageerror', error => console.warn('Replay error', error.message))
    // Route the two private entry points in this isolated browser context.
    // Only the viewer's fixed, local render assets are otherwise accessible.
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.origin !== origin) return route.abort()
      if (url.pathname === '/') return route.fulfill({contentType: 'text/html',
        body: '<!doctype html><body style="margin:0"><script type="module" src="/film.js"></script></body>'})
      if (url.pathname === '/film.js') return route.fulfill({path: renderer, contentType: 'text/javascript'})
      return route.continue()
    })
    await page.goto(origin)
    await page.waitForFunction(() => Reflect.has(globalThis, 'pipFilm'), null, {timeout: 15000})
    return {browser, page}
  } catch (error) {
    await browser.close()
    throw error
  }
}

async function encode(page, book, events, dir, movie, audio) {
  const clips = book.scenes.map(scene => shot(events, scene.step))
  fs.writeFileSync(audio, soundtrack(clips, book.day))
  const encoder = spawn(ffmpeg.path, ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(fps),
    '-vcodec', 'mjpeg', '-i', 'pipe:0', '-f', 'f32le', '-ar', '44100', '-ac', '1', '-i', audio,
    '-vcodec', 'libx264', '-threads', '3', '-preset', 'veryfast', '-crf', '19', '-pix_fmt', 'yuv420p',
    '-acodec', 'aac', '-b:a', '128k', '-movflags', '+faststart', '-shortest', movie],
  {stdio: ['pipe', 'ignore', 'inherit']})
  let failure
  const done = once(encoder, 'close').catch(error => { failure = error; return [-1] })
  encoder.stdin.on('error', error => { failure = error })
  try {
    for (const [index, scene] of book.scenes.entries()) {
      console.log('Day', book.day, '· scene', index + 1, 'of', book.scenes.length, '· step', scene.step)
      const clip = terrain(dir, clips[index])
      let timeout
      try {
        await Promise.race([page.evaluate(data => Reflect.get(globalThis, 'pipFilm').load(data), {book, shot: clip, index}),
          new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('Terrain playback timed out')), 20000) })])
      } finally { clearTimeout(timeout) }
      for (let i = 0; i < seconds * fps; i++) {
        if (failure) throw failure
        const jpeg = await page.evaluate(n => Reflect.get(globalThis, 'pipFilm').frame(n), i / (seconds * fps - 1))
        await new Promise((resolve, reject) => encoder.stdin.write(Buffer.from(jpeg, 'base64'),
          error => error ? reject(error) : resolve(undefined)))
      }
    }
    encoder.stdin.end()
    const [code] = await done
    if (failure || code !== 0) throw failure ?? Error('Video encoding failed with code ' + code)
  } finally {
    if (encoder.exitCode == null) encoder.kill()
  }
}

export async function render(day, preview = false) {
  if (!safe(day)) throw Error('Usage: npm run film -- DAY [--preview]')
  const dir = captureDir(root, day)
  const name = episodeName(day)
  const out = preview ? path.join(root, 'runs/explorer/preview') : episodeDir(root)
  const finished = path.join(out, name + '.mp4')
  const note = path.join(out, name + '.md')
  if (!preview && !fs.readdirSync(path.dirname(dir)).some(n => Number(/^Day (\d+)$/.exec(n)?.[1]) > day)) {
    throw Error('This day is still open. Use --preview to view it without finalizing.')
  }
  const events = readEvents(dir)
  const book = story(events, day)
  if (!preview && fs.existsSync(note) && fs.existsSync(finished)) {
    indexFilm(root, book)
    return finished
  }
  if (!preview && (fs.existsSync(note) || fs.existsSync(finished))) throw Error('Incomplete existing episode. Keep the original and render a preview.')
  fs.mkdirSync(out, {recursive: true})
  const movie = path.join(out, '.' + name + '-' + process.pid + '.mp4')
  const audio = path.join(dir, 'sound-' + process.pid + '.pcm')
  const server = await startWatch(0)
  let studioPage
  try {
    studioPage = await studio(server.origin)
    await encode(studioPage.page, book, events, dir, movie, audio)
    fs.renameSync(movie, finished)
    fs.writeFileSync(note, journal(book, name))
    if (!preview) indexFilm(root, book)
    return finished
  } finally {
    await studioPage?.browser.close()
    server.close()
    for (const tmp of [audio, movie]) fs.rmSync(tmp, {force: true})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const preview = process.argv[3] === '--preview'
  render(Number(process.argv[2]), preview).then(async file => {
    console.log(file)
    if (!preview) await refreshQueue(root, {dispatch: true})
  }).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
