import path from 'node:path'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import mineflayer from 'mineflayer'
import { sense, perform } from './body.mjs'
import { tryGrid } from './craft.mjs'
import { choose, learn } from './mind.mjs'
import { openVault } from './vault.mjs'
import { startWorld } from './world.mjs'

function connect(port) {
  const bot = mineflayer.createBot({
    username: 'Pip', host: '127.0.0.1', port, auth: 'offline', version: '1.16.5',
    plugins: {craft: false, creative: false}, logErrors: false
  })
  const session = new AbortController()
  const {signal} = session
  for (const event of /** @type {const} */ (['error', 'end', 'kicked', 'death'])) {
    bot.on(event, () => session.abort(Error(event)))
  }
  // Remove both the timer and the disconnect listener after every action.
  async function bounded(task, timeout) {
    signal.throwIfAborted()
    let timer, interrupt
    const failure = new Promise((_, reject) => {
      interrupt = () => reject(signal.reason)
      signal.addEventListener('abort', interrupt, {once: true})
      timer = setTimeout(() => reject(Error('Timed out waiting for player')), timeout)
    })
    try { return await Promise.race([task(), failure]) }
    finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', interrupt)
    }
  }
  return {
    ready: () => bounded(async () => {
      await new Promise(resolve => bot.once('spawn', () => resolve(undefined)))
      await bot.waitForChunksToLoad()
      await bot.waitForTicks(8)
    }, 30000),
    observe() {
      signal.throwIfAborted()
      return sense(bot)
    },
    act: action => bounded(() => action.kind === 'craft' ? tryGrid(bot, action.grid) : perform(bot, action), 16000),
    close() {
      bot.clearControlStates?.()
      bot.end('Resting')
    }
  }
}

export async function explore({vault, join, signal, limit = Infinity, wait = ms => sleep(ms), log = console.log}) {
  let connection, completed = 0, failures = 0, paused = false
  let memory = vault.load()
  let view
  try {
    while (!signal.aborted && completed < limit) {
      const {mode, focus} = vault.intention()
      if (mode === 'stop') break
      if (mode === 'pause') {
        connection?.close()
        connection = undefined
        if (!paused) vault.show(memory, 'Paused · ' + focus, view)
        paused = true
        await wait(1000)
        continue
      }
      paused = false
      memory = vault.load()
      let before, choice, after, result, deciding = false
      try {
        if (!connection) {
          connection = join()
          await connection.ready()
          continue // Check for edits made while connecting.
        }
        before = connection.observe()
        deciding = true
        choice = choose(memory, before, focus)
        vault.show(memory, 'Exploring · ' + focus, before, choice)
        deciding = false
        result = await connection.act(choice.action)
        after = connection.observe()
      } catch (error) {
        connection?.close()
        connection = undefined
        if (deciding) throw error
        const death = error.message === 'death'
        const message = death ? 'I died. Rejoining' : 'Attempt interrupted. Reconnecting'
        if (choice) {
          learn(memory, before, choice, death ? 'death' : 'interrupted', null)
          vault.record(memory, before, choice, null)
          completed++
        }
        log(message, error.message)
        vault.show(memory, message, before)
        // A fresh spawn and inventory observation must precede any new action.
        if (!signal.aborted && completed < limit) await wait(Math.min(15000, 1000 * 2 ** Math.min(4, failures++)))
        continue
      }
      const entry = learn(memory, before, choice, result, after)
      vault.record(memory, before, choice, after)
      failures = 0
      view = after
      completed++
      log(entry.step, entry.key, entry.result, entry.changes.join(', '), after.pos.join(','))
      await wait(500)
    }
    vault.show(memory, 'Stopped', view)
    return completed
  } finally {
    connection?.close()
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length && (args.length !== 2 || args[0] !== '--steps' || !/^[1-9]\d*$/.test(args[1]) ||
      !Number.isSafeInteger(Number(args[1])))) throw Error('Usage: npm start [-- --steps N]')
  const root = path.resolve(import.meta.dirname, '..')
  const dir = path.join(root, 'Minecraft Field Notes', 'First Contact')
  const directory = path.join(root, 'runs/explorer/world-server')
  if (fs.existsSync(path.join(dir, 'Memory.md')) && !fs.existsSync(path.join(directory, 'world/level.dat'))) {
    throw Error('Pip has memories but the world save is missing. Restore the matching save before starting.')
  }
  const port = 25589
  const shutdown = new AbortController()
  const {signal} = shutdown
  const stop = () => shutdown.abort()
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  console.log('Starting a private world on 127.0.0.1:' + port)
  const server = await startWorld({directory, port, signal})
  let failed = false
  server.exited.then(() => {
    if (!signal.aborted) {
      failed = true
      stop()
    }
  })
  try {
    console.log('Follow Pip in', path.join(dir, 'Thinking.md'))
    const vault = openVault(dir)
    await explore({vault, join: () => connect(port), signal, limit: args.length ? Number(args[1]) : Infinity})
    if (failed) throw Error('Local Minecraft server exited unexpectedly')
  } finally {
    stop()
    await server.stop()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    if (error.name === 'AbortError') return
    console.error(error.message)
    process.exitCode = 1
  })
}
