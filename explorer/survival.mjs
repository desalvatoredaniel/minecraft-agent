// Vital signs are generic feedback. No block names, recipes, enemies or
// mappings between a particular hazard and an escape action live here.
import { attention } from './perception.mjs'
import { bearings } from './controls.mjs'
const round = n => +n.toFixed(2)
const airLevel = n => Number.isFinite(n) ? Math.max(0, Math.min(20, n)) : null
const lowAir = n => Number.isFinite(n) && n <= 12
const cell = pos => pos.map(v => Math.floor(v / 4)).join(',')
const moving = kind => ['walk', 'jump', 'swim'].includes(kind)
// Compare actions under the same observable conditions. Ordinary walking
// should not swamp the evidence for walking during a close encounter.
function bucket(view, kind, contact = view.contact) {
  const key = [Number(!!view.wet), lowAir(view.air) ? 'short' : 'normal', kind].join('/')
  if (!contact) return key
  return key + (contact.source === 'sight' && contact.distance <= 3 ? '/in-reach' : '/noticed')
}

// Read all server updates, including hits followed by regeneration between
// action boundaries. Wake a resting agent and interrupt a long dig. Never
// abandon an inventory transaction with an item still on the cursor.
export function trackVitals(bot, warn = (cause = '') => void cause) {
  let prior = bot.health, loss = 0, hits = 0, wake, impulse, digStop
  function velocity(packet) {
    if (!bot.entity || bot.entity.id !== packet.entityId) return
    const {x, z} = packet.velocity
    if (!Number.isFinite(x) || !Number.isFinite(z) || Math.hypot(x, z) < 1) return
    impulse = {bearing: Math.round(Math.atan2(x, z) * 180 / Math.PI), time: Date.now()}
  }
  function alarm(cause = 'nearby movement') {
    if (bot.targetDigBlock) {
      digStop ??= cause
      bot.stopDigging()
    }
    wake?.()
    if (cause === 'injury' || cause === 'low air') warn(cause)
  }
  function health() {
    if (Number.isFinite(prior) && bot.health < prior) {
      loss += prior - bot.health
      hits++
      alarm('injury')
    }
    prior = bot.health
  }
  function breath() {
    if (lowAir(bot.oxygenLevel)) alarm('low air')
  }
  bot.on('health', health)
  bot.on('breath', breath)
  bot._client?.on('entity_velocity', velocity)
  return {
    wake: alarm,
    interrupted: () => hits > 0 || lowAir(bot.oxygenLevel),
    read(consume = false) {
      const observation = {damage: round(loss), hits, air: airLevel(bot.oxygenLevel)}
      if (hits && impulse && Date.now() - impulse.time < 1200) observation.bearing = impulse.bearing
      if (digStop) observation.digStop = digStop
      if (consume) { loss = 0; hits = 0; impulse = digStop = undefined }
      return observation
    },
    rest(ms) {
      if (hits || lowAir(bot.oxygenLevel) || !ms) return
      return new Promise(resolve => {
        const timer = setTimeout(done, ms)
        function done() { clearTimeout(timer); wake = undefined; resolve(undefined) }
        wake = done
      })
    },
    close() {
      wake?.()
      bot.off('health', health)
      bot.off('breath', breath)
      bot._client?.off('entity_velocity', velocity)
    }
  }
}

export function newSafety() {
  return {hits: 0, damage: 0, deaths: 0, recoveries: 0, history: [], areas: {}, outcomes: {}}
}

export function warning(memory, view) {
  if (view.damage > 0) return 'hurt'
  if (lowAir(view.air)) return 'air'
  if (memory.survival?.alert) return memory.survival.alert.cause
  if (view.health <= 6 && view.health < (memory.survival?.settled ?? 20)) return 'health'
}

export function recoveryOptions(pools, last, view = undefined) {
  // Break a run of ineffective movements by testing a different direction.
  // Never spend two consecutive emergency decisions only looking around.
  const stuck = last?.kind !== 'turn' && (last?.result === 'death' || last?.damage || Number.isFinite(view?.bearing) ||
    Math.abs(view?.contact?.offset) > 30 ||
    (moving(last?.kind) && last.distance < .3 && Math.abs(last.rise) < .2))
  return pools.filter(([{action}]) => moving(action.kind) || action.kind === 'attack' || (stuck && action.kind === 'turn'))
}

// Estimate risk from actual adverse outcomes, discounted after many steps
// without another incident in that area. A bad experience is never a ban.
export function assess(memory, view, action, alert) {
  const {kind, degrees = 0} = action
  const state = memory.survival
  const record = state?.outcomes[bucket(view, kind)]
  const [x, y, z] = view.pos
  const yaw = (view.yaw + (bearings[action.direction] ?? degrees)) * Math.PI / 180
  const steering = kind === 'turn' && action.pitch === undefined
  const area = (moving(kind) && action.direction !== 'still') || steering ?
    cell([x - 3 * Math.sin(yaw), y, z - 3 * Math.cos(yaw)]) : cell(view.pos)
  const place = state?.areas[area]
  const local = place ? Math.min(1, place.cost / 4) * .5 ** ((memory.steps - place.step) / 350) : 0
  const observed = record ? (record.hurt + 3 * record.deaths) / (record.count + 4) : 0
  const risk = round(Math.min(1.5, .65 * local + 2 * observed))
  const tries = record?.tries ?? 0, relief = record?.relief ?? 0
  const help = alert && state ? round((2 * relief - (record?.worse ?? 0)) / (tries + 2) + .35 / Math.sqrt(tries + 1)) : 0
  // A felt push is not evidence of an attacker. Give looking back toward
  // its origin information value when that area is outside the current view.
  const contact = view.contact
  const bearing = view.bearing ?? state?.alert?.bearing
  const angle = n => Math.abs(((n - bearing + 900) % 360) - 180)
  const seek = attention(contact, !!alert) && contact.source !== 'sight' && !view.creatures?.length &&
    Math.abs(contact.offset) > 30 && Math.abs(((contact.offset - degrees + 540) % 360) - 180) <= 23
  const inspect = steering && !lowAir(view.air) && (seek || (!!alert && !contact && Number.isFinite(bearing) &&
    !view.creatures?.length && angle(view.yaw) > 48 && angle(view.yaw + degrees) <= 45))
  return {risk, help, tries, relief, inspect}
}

export function safetyQuestion(cause, view) {
  if (lowAir(view.air)) return 'My air is at ' + view.air + '/20. How can I get it back?'
  if (cause === 'death') return 'I died. Can I find a safer way through?'
  if (cause === 'air') return 'My air is coming back. Can I keep it steady?'
  if (cause === 'health') return 'My health is low. Where can I recover?'
  return 'I got hurt. Can I move without taking another hit?'
}

function remember(state, step, kind, pos, damage, hits, death, recent) {
  state.hits += hits
  state.damage = round(state.damage + damage)
  state.deaths += Number(death)
  const key = cell(pos), prior = state.areas[key]
  const cost = (death ? 4 : Math.max(.5, damage / 2)) + (prior ? prior.cost * .5 ** ((step - prior.step) / 350) : 0)
  state.areas[key] = {step, cost: Math.min(8, cost)}
  const areas = Object.keys(state.areas)
  if (areas.length > 128) delete state.areas[areas.sort((a, b) => state.areas[a].step - state.areas[b].step)[0]]
  const trail = []
  for (const row of recent.slice(-8).reverse()) {
    if (row.interrupted) break
    trail.unshift({step: row.step, kind: row.kind})
  }
  state.history = [...state.history.slice(-11), {step, kind, damage, hits, death, pos, trail}]
}

export function noteSafety(memory, before, after, entry, fatal = null) {
  const state = memory.survival ??= newSafety()
  const death = entry.result === 'death'
  const end = after ?? fatal
  const damage = round(Math.max(0, end?.damage ?? 0, after ? before.health - after.health : 0))
  const hits = Math.max(end?.hits ?? 0, +!!damage)
  const air = end?.air
  const delta = Number.isFinite(air) && Number.isFinite(before.air) ? air - before.air : 0
  const alert = entry.decision?.safety?.cause || warning(memory, before)
  const hurt = damage > 0 || death
  const low = lowAir(air)
  const location = after?.pos ?? before.pos
  const row = state.outcomes[bucket(before, entry.kind, entry.decision?.contact)] ??= {count: 0, hurt: 0, deaths: 0, tries: 0, relief: 0, worse: 0}
  row.count++
  row.hurt += Number(damage > 0)
  row.deaths += Number(death)
  entry.damage = damage
  entry.hits = hits
  entry.air = air ?? null
  entry.airChange = delta
  if (hurt) remember(state, entry.step, entry.kind, location, damage, hits, death, memory.recent)
  if (before.damage > 0) {
    // A hit while waiting for a decision belongs to the interval before
    // this action. Preserve it without punishing the attempted recovery.
    entry.beforeDamage = before.damage
    remember(state, entry.step, 'waiting', before.pos, before.damage, before.hits || 1, false, memory.recent)
  }
  const relief = !hurt && (delta > 0 || (!low && after?.health > before.health))
  if (alert) {
    row.tries++
    row.relief += Number(relief)
    row.worse += Number(hurt || delta < 0)
  }
  if (death || damage || low || alert || after?.health <= 6 && after.health < (state.settled ?? 20)) {
    const cause = death ? 'death' : low ? 'air' : damage ? 'hurt' : alert ?? 'health'
    const stable = hurt || low || delta < 0 || attention(after?.contact, true) ? 0 : 1 + (state.alert?.stable ?? 0)
    state.alert = {cause, stable, since: hurt ? entry.step : state.alert?.since ?? entry.step,
      bearing: damage && !death ? after?.bearing : undefined}
    state.lastAlarm = entry.step
    if (stable >= (after?.health <= 6 ? 6 : 3)) {
      entry.recovered = stable
      state.recoveries++
      state.settled = after.health
      delete state.alert
    }
  }
  if (after?.health > 6) delete state.settled
  if (death) return -5
  if (damage) return -Math.min(3.5, 1.25 + .25 * damage)
  if (alert) {
    if (delta < 0) return -.7
    if (relief) return 1
    if (low) return -.35
    return entry.recovered ? .7 : entry.distance > .4 ? .18 : 0
  }
  if (low) return -.65
  return null
}

// Upgrade an existing notebook once using its own completed observations.
// Unknown oxygen stays unknown. Historic data never creates synthetic training
// examples, estimates missing hits or changes the current network weights.
export function recallSafety(state, rows, start, limit) {
  let prior, pose, active, damage = 0, hits = 0, recent = [], last
  for (const {type, data} of rows) {
    if (type === 'reset') { prior = pose = active = last = undefined; recent = [] }
    if (type === 'pose') {
      if (prior > data.health && Number.isFinite(data.health)) {
        if (active) { damage += prior - data.health; hits++ }
        else if (last) remember(state, last, 'waiting', data.pos, round(prior - data.health), 1, false, recent)
      }
      prior = data.health
      pose = data
    }
    if (type === 'begin') {
      active = data.step >= start && data.step <= limit && pose ? {step: data.step, wet: pose.wet} : undefined
      damage = hits = 0
    }
    if (type !== 'end' || !active || active.step !== data.step) continue
    const death = data.result === 'death'
    if (!data.interrupted || death) {
      const row = state.outcomes[bucket(active, data.kind, data.decision?.contact)] ??= {count: 0, hurt: 0, deaths: 0, tries: 0, relief: 0, worse: 0}
      row.count++
      row.hurt += Number(hits > 0)
      row.deaths += Number(death)
      if (hits || death) remember(state, data.step, data.kind, data.pos, round(damage), hits, death, recent)
    }
    recent = data.interrupted ? [] : [...recent.slice(-7), {step: data.step, kind: data.kind}]
    last = data.interrupted ? undefined : data.step
    active = undefined
  }
}
