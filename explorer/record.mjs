// Save only the local spectator events, never the user's desktop, camera,
// microphone, chats, files, or the learner's weights.
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { spawn } from 'node:child_process'
import { follow } from './watch.mjs'

export const episodeName = day => 'Day ' + String(day).padStart(5, '0')
export const captureDir = (root, day) => path.join(root, 'runs/explorer/recordings', episodeName(day))
export const episodeDir = root => path.join(root, 'Minecraft Field Notes/First Contact/Episodes')

function queueFilms(root) {
  const jobs = []
  let busy = false
  function run() {
    if (!jobs.length || busy) return
    const day = jobs.shift()
    busy = true
    const film = spawn(process.execPath, [path.join(import.meta.dirname, 'film.mjs'), String(day)], {
      cwd: root, stdio: ['ignore', 'inherit', 'inherit']
    })
    film.once('error', error => console.warn('Episode renderer unavailable.', error.message))
    film.once('close', code => {
      if (code !== 0) console.warn('Episode remains on disk. Retry with npm run film -- ' + day)
      busy = false
      run()
    })
  }
  return day => { jobs.push(day); run() }
}

// Run after the first completed action of the new day so the sunrise
// receipt is on disk. It also catches up when publishing is disabled.
export function reflectAtDawn(root) {
  const child = spawn(process.execPath, [path.join(import.meta.dirname, 'reflect.mjs'), '--memory'], {
    cwd: root, stdio: ['ignore', 'ignore', 'inherit']
  })
  child.once('error', () => console.warn('Diary unavailable. Retry with npm run reflect.'))
  child.once('close', code => {
    if (code !== 0) console.warn('Diary remains on disk. Retry with npm run reflect.')
  })
}

export function recorder(root, onDay = queueFilms(root), onDawn = undefined) {
  let day, written, dir, bot, detach, failed, lastPose = 0, lastCheck = 0
  const recordings = path.dirname(captureDir(root, 1))
  function save(type, data) {
    if (!dir || failed) return
    const now = Date.now()
    if (type === 'pose') {
      if (now - lastPose < 45) return
      lastPose = now
    }
    try {
      if (now - lastCheck > 60000) {
        const {bavail, bsize} = fs.statfsSync(dir)
        if (bavail * bsize < 5 * 1024 ** 3) throw Error('Less than 5 GiB free')
        lastCheck = now
      }
      if (type === 'column') {
        const id = createHash('sha256').update(data.chunk).digest('hex')
        const file = path.join(dir, id + '.gz')
        if (!fs.existsSync(file)) {
          fs.writeFileSync(file + '.tmp', gzipSync(data.chunk, {level: 1}))
          fs.renameSync(file + '.tmp', file)
        }
        data = {x: data.x, z: data.z, id}
      }
      fs.appendFileSync(path.join(dir, 'events.jsonl'), JSON.stringify({t: now, type, data}) + '\n')
    } catch (error) {
      failed = true
      console.warn('Recording stopped for day', day, error.message)
    }
  }
  function detachPlayer() {
    detach?.()
    detach = undefined
  }
  function open(next) {
    detachPlayer()
    day = next
    dir = captureDir(root, day)
    fs.mkdirSync(dir, {recursive: true})
    // A saved world may have been stopped just before sunrise. On the first
    // action after a restart, also pick up any earlier unfinished renders.
    for (const name of fs.readdirSync(recordings)) {
      const prior = Number(/^Day (\d+)$/.exec(name)?.[1])
      if (!prior || prior >= day || !fs.existsSync(path.join(captureDir(root, prior), 'events.jsonl'))) continue
      if (fs.existsSync(path.join(episodeDir(root), episodeName(prior) + '.md'))) continue
      if (queued.has(prior)) continue
      queued.add(prior)
      onDay(prior)
    }
    failed = false
    // Separate the new session even if a crash tore the last JSON line.
    fs.appendFileSync(path.join(dir, 'events.jsonl'), '\n')
  }
  const queued = new Set()
  return {
    attach(player) { detachPlayer(); bot = player },
    publish(memory, status, view, choice, entry) {
      if (!choice) return
      if (entry) {
        save('end', entry)
        if (!failed && day && entry.day === day && written !== day) {
          written = day
          onDawn?.(root)
        }
        return
      }
      if (!Number.isSafeInteger(view.day) || view.day < 1) return
      if (view.day !== day) open(view.day)
      if (bot && !detach) {
        lastPose = 0
        detach = follow(bot, save)
      }
      save('begin', {step: memory.steps + 1, key: choice.key, kind: choice.action.kind,
        target: choice.action.target?.pos, grid: choice.action.grid, tick: view.tick, day: view.day, pos: view.pos})
    },
    close: detachPlayer
  }
}

// Isolate observer failures from player control.
export function audience(...sinks) {
  const active = new Set(sinks.filter(Boolean))
  const send = method => (...args) => {
    for (const sink of active) {
      try { sink[method](...args) }
      catch (error) {
        active.delete(sink)
        console.warn('Spectator disabled.', error.message)
        if (method !== 'close') sink.close()
      }
    }
  }
  return {attach: send('attach'), publish: send('publish'), close: send('close')}
}
