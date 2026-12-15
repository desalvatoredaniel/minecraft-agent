import path from 'node:path'
import fs from 'node:fs'
import { availableParallelism, loadavg } from 'node:os'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import mineflayer from 'mineflayer'
import { sense, perform } from './body.mjs'
import { canTest, canTestProject, choose, learn } from './mind.mjs'
import { openVault } from './vault.mjs'
import { startWorld } from './world.mjs'
import { startWatch } from './watch.mjs'
import { recorder, audience, reflectAtDawn } from './record.mjs'
import { beginStudy, questions } from './science.mjs'
import { earlierRuns, studyTrials } from './inquiry.mjs'
import { trackVitals, warning, recallSafety, newSafety } from './survival.mjs'
import { trackAdventure } from './adventure.mjs'
import { attention, trackCreatures } from './perception.mjs'
import { pastDays, recordedSteps, sunrise, awaitingReview } from './review.mjs'
import { previousGoals } from './goals.mjs'
import { proposeHypothesis } from './hypotheses.mjs'
import { acceptComparison, comparisonEvidence } from './purpose.mjs'
import { breakWorld } from './foresight.mjs'
import { breakReach } from './reach.mjs'
import { breakProjects, proposeProjects, startProject } from './projects.mjs'
import { chooseProject } from './project-adviser.mjs'

function connect(port, watch) {
  const bot = mineflayer.createBot({
    username: 'Pip', host: '127.0.0.1', port, auth: 'offline', version: '1.16.5',
    plugins: {craft: false, creative: false}, logErrors: false
  })
  const session = new AbortController()
  const {signal} = session
  let adventure, perception
  const vitals = trackVitals(bot, cause => perception?.warning(cause))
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
      adventure = trackAdventure(bot)
      perception = trackCreatures(bot, vitals.wake)
      await bot.waitForTicks(8)
      signal.throwIfAborted()
      watch?.attach(bot)
    }, 30000),
    observe(consume = false) {
      signal.throwIfAborted()
      const view = sense(bot)
      // Stamp journal entries with the world's clock, separately from the
      // inputs to the neural network.
      return {...view, contact: perception.read(view.creatures), ...vitals.read(consume), ...adventure.read(consume),
        day: bot.time.day == null ? undefined : bot.time.day + 1, tick: bot.time.timeOfDay}
    },
    takeDeferred: () => perception.takeDeferred(),
    act: action => bounded(() => {
      vitals.read(true)
      return perform(bot, action, vitals.interrupted)
    }, 16000),
    settle: ms => bounded(async () => vitals.rest(ms), 1500),
    vitals: vitals.read,
    close() {
      vitals.close()
      perception?.close()
      adventure?.close()
      session.abort(Error('closed'))
      watch?.attach(null)
      bot.clearControlStates?.()
      bot.end('Resting')
    }
  }
}

// Let the action model continue to explore throughout a local model request.
// Only this synchronous handoff can introduce a question into live memory.
// The pending request owns a copy of the lab and never gets the live weights.
const overloaded = () => loadavg()[0] >= 2 * availableParallelism()
const noAdviser = async () => undefined
const adviserRest = 6 * 60 * 1000
function availableForProject(memory) {
  const goal = memory.purpose?.active
  return !memory.goals?.active && !goal?.range && goal?.drive !== 'survival' && !memory.reach?.pending
}

export function backgroundResearch(prepare = beginStudy, now = Date.now, highLoad = overloaded, compare = proposeHypothesis,
  select = chooseProject) {
  let busy = false, ready, sample, restUntil = 0
  return (memory, view, signal) => {
    if (signal.aborted || memory.version !== 2 || memory.lab?.active || warning(memory, view) || awaitingReview(memory)) return false
    if (busy) return true
    // Leave an interval for spontaneous evidence. Safety and the daily
    // review are handled separately, outside this routine study queue.
    if (memory.steps - memory.lab?.history.at(-1)?.finished < 6) {
      ready = undefined
      return false
    }
    // Keep experiment selection running when the optional language model
    // competes with the world. Compare elapsed real time with server ticks
    // over a long enough window to ignore the one-second clock granularity.
    const at = now()
    const ticks = (view.day - 1) * 24000 + view.tick
    if (Number.isSafeInteger(ticks)) {
      if (!sample || ticks < sample.ticks || at < sample.at) sample = {at, ticks}
      if (at - sample.at >= 10000) {
        if ((ticks - sample.ticks) * 50 < (at - sample.at) * .5) restUntil = at + adviserRest
        sample = {at, ticks}
      }
    }
    // Six minutes lets the five-minute adviser cache expire naturally.
    const disrupted = memory.recent.slice(-8).filter(row => row.result === 'interrupted').length >= 2
    if (highLoad() || disrupted) restUntil = at + adviserRest
    const lab = memory.lab ??= {history: []}
    const last = lab.history.at(-1)
    // Several destinations may share one opening. Cache only within this
    // observation. A new view, including the handoff, gets a fresh check.
    const openings = new Map()
    const available = plan => {
      const key = plan.link.control + '|' + (plan.link.adjacent ? plan.pattern : '')
      if (!openings.has(key)) openings.set(key, canTestProject(memory, view, plan))
      return openings.get(key)
    }
    if (ready) {
      const {proposal, comparison, project, from, requested} = ready
      ready = undefined
      if (project) {
        if (availableForProject(memory) && (memory.survival?.lastAlarm ?? 0) <= from && now() - requested < 30000 &&
            memory.steps >= from && memory.steps - from <= 24) startProject(memory, view, project.index, project.source, available)
        return false
      }
      if (comparison) {
        if ((memory.survival?.lastAlarm ?? 0) <= from && now() - requested < 30000 &&
            memory.steps >= from && memory.steps - from <= 24) acceptComparison(memory, comparison)
        return false
      }
      const prior = proposal.lab.history.at(-1)
      const question = proposal.lab.active
      if (question && (memory.survival?.lastAlarm ?? 0) <= from && prior?.start === last?.start && now() - requested < 30000 &&
          memory.steps >= from && memory.steps - from <= 12 && canTest(question, view, memory)) {
        lab.active = {...question, start: memory.steps + 1}
        return false
      }
    }
    const requested = at, from = memory.steps
    const s = memory.purpose
    if (memory.projects?.active) return false
    // Share the single background slot. An unavailable or overloaded
    // adviser cannot stall the game, or queue up multiple local models.
    const plans = availableForProject(memory) ? proposeProjects(memory, view, available) : []
    if (plans.length) {
      busy = true
      select(structuredClone(plans), signal, requested < restUntil ? null : undefined).then(project => {
        if (project && !signal.aborted) ready = {project, from, requested}
        busy = false
      }, () => { busy = false })
      return true
    }
    if (s?.evidence?.length >= 12 && !s.hypothesis && from >= (s.nextProposal ?? 0)) {
      s.nextProposal = from + 48
      busy = true
      const held = s.studies.filter(q => from - q.end < 1200)
      compare(comparisonEvidence(s), signal, requested < restUntil ? null : undefined, held, memory.reach).then(comparison => {
        if (comparison && !signal.aborted) ready = {comparison, from, requested}
        busy = false
      }, () => { busy = false })
      return true
    }
    const menu = questions(memory, view)
    if (!menu.length) return false
    const proposal = {version: memory.version, steps: from, model: {start: memory.model.start},
      recent: memory.recent, trials: studyTrials(memory.trials, memory.pastTrials), grids: memory.grids, lab: structuredClone(lab),
      dayMemory: memory.dayMemory}
    busy = true
    prepare(proposal, view, signal, requested < restUntil ? noAdviser : undefined, menu).then(() => {
      if (!signal.aborted) ready = {proposal, from, requested}
      busy = false
    }, () => { busy = false })
    return true
  }
}

export async function explore({vault, join, signal, watch = null, research = null, limit = Infinity, wait = ms => sleep(ms), log = console.log}) {
  let connection, completed = 0, failures = 0, paused = false, fresh = true
  let memory = vault.load()
  let view
  function show(status, observation, choice = null) {
    vault.show(memory, status, observation, choice)
    watch?.publish(memory, status, observation, choice)
  }
  try {
    while (!signal.aborted && completed < limit) {
      const {mode, focus} = vault.intention()
      if (mode === 'stop') break
      if (mode === 'pause') {
        connection?.close()
        connection = undefined
        if (!paused) show('Paused · ' + focus, view)
        paused = true
        await wait(1000)
        continue
      }
      paused = false
      memory = vault.load()
      let before, choice, after, result, deciding = false, researching = false
      try {
        if (!connection) {
          connection = join()
          await connection.ready()
          fresh = true
          continue // Check for edits made while connecting.
        }
        before = connection.observe()
        deciding = true
        sunrise(memory, before, focus)
        if (research && focus === 'balanced' && !memory.lab?.active && !warning(memory, before) && !attention(before.contact)) {
          researching = await research(memory, before, signal)
          const settings = vault.intention()
          if (signal.aborted || settings.mode !== 'run' || settings.focus !== focus) continue
          // My pose may have changed while the local language model ran.
          deciding = false
          before = connection.observe()
          deciding = true
        }
        if (fresh) {
          breakWorld(memory)
          breakReach(memory)
          breakProjects(memory, true)
          if (memory.purpose?.active?.drive === 'survival') memory.purpose.active.progress = 0
          if (memory.purpose) memory.purpose.safe = 0
          fresh = false
        }
        choice = choose(memory, before, focus)
        if (researching && !choice.study && !choice.goal && !choice.decision.safety && !choice.decision.encounter) choice.decision.researching = true
        show('Exploring · ' + (choice.decision.safety ? 'recovering' : focus), before, choice)
        deciding = false
        connection.takeDeferred?.()
        const started = performance.now()
        result = await connection.act(choice.action)
        choice.elapsedMs = Math.round(performance.now() - started)
        // During the post-action rest, a noise can still wake Pip but
        // cannot have interrupted a control that already finished.
        const deferred = connection.takeDeferred?.()
        await connection.settle?.(choice.decision.safety || choice.decision.encounter ? 0 : 500)
        after = connection.observe(true)
        if (deferred) after.deferredSounds = deferred
      } catch (error) {
        const final = connection?.vitals?.()
        connection?.close()
        connection = undefined
        if (deciding) throw error
        const death = error.message === 'death'
        const message = death ? 'I died. Rejoining' : 'Attempt interrupted. Reconnecting'
        if (choice) {
          const entry = learn(memory, before, choice, death ? 'death' : 'interrupted', null, final)
          vault.record(memory, before, choice, null)
          watch?.publish(memory, message, before, choice, entry)
          completed++
        }
        log(message, error.message)
        show(message, before)
        // A fresh spawn and inventory observation must precede any new action.
        if (!signal.aborted && completed < limit) await wait(Math.min(15000, 1000 * 2 ** Math.min(4, failures++)))
        continue
      }
      const entry = learn(memory, before, choice, result, after)
      vault.record(memory, before, choice, after)
      watch?.publish(memory, 'Exploring · ' + (memory.survival?.alert ? 'recovering' : focus), after, choice, entry)
      failures = 0
      view = after
      completed++
      log(entry.step, entry.key, entry.result, entry.changes.join(', '), after.pos.join(','))
      if (!connection.settle) await wait(memory.survival?.alert ? 0 : 500)
    }
    show('Stopped', view)
    return completed
  } finally {
    connection?.close()
  }
}

// Bootstrap once from actual recordings of this same notebook. Do not copy
// labels, predictions, or evidence from before online learning began.
export function priorSafety(root, memory) {
  if (memory.survival || !memory.model?.trained) return
  const dir = path.join(root, 'runs/explorer/recordings')
  if (!fs.existsSync(dir)) return
  const state = newSafety()
  for (const name of fs.readdirSync(dir).filter(n => /^Day \d+$/.test(n)).sort().slice(-12)) {
    const file = path.join(dir, name, 'events.jsonl')
    if (!fs.existsSync(file)) continue
    const events = []
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!/"type":"(reset|begin|end|pose)"/.test(line)) continue
      try { events.push(JSON.parse(line)) } catch { /* Ignore torn rows. */ }
    }
    recallSafety(state, events, memory.model.start, memory.steps)
  }
  state.importedThrough = memory.steps
  return state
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
  let watch
  try {
    const viewer = await startWatch().catch(error => {
      console.warn('Live viewer unavailable:', error.message)
      return null
    })
    if (viewer) console.log('Watch Pip at', viewer.origin)
    watch = audience(viewer, recorder(root, undefined, reflectAtDawn))
    console.log('Follow Pip in', path.join(dir, 'Thinking.md'))
    const vault = openVault(dir, memory => ({survival: priorSafety(root, memory), calendar: pastDays(root, memory),
      goals: previousGoals(memory, recordedSteps(root, memory)),
      inquiries: earlierRuns(memory, recordedSteps(root, memory, undefined, Infinity))}), true)
    await explore({vault, watch, research: backgroundResearch(), join: () => connect(port, watch), signal,
      limit: args.length ? Number(args[1]) : Infinity})
    if (failed) throw Error('Local Minecraft server exited unexpectedly')
  } finally {
    watch?.close()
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
