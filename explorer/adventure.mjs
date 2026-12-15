import { reinforce } from './brain.mjs'

// Count only whole uninterrupted nights in this connection. The local
// Mineflayer 1.16.5 clock marks day as ticks 0..12999. Check game age as
// well, so changing the clock, sleeping or skipping time cannot earn a night.
export function nightClock() {
  let prior, started, completed
  function time({time, age, doDaylightCycle}) {
    if (!Number.isSafeInteger(time) || !Number.isSafeInteger(age) || !doDaylightCycle) {
      prior = started = undefined
      return
    }
    const day = Math.floor(time / 24000) + 1
    const gap = prior ? time - prior.time : -1
    if (gap < 0 || gap > 60 || gap !== age - prior?.age) started = undefined
    else if (started && day === started + 1) {
      completed = started
      started = undefined
    }
    if (time % 24000 === 13000 || (gap > 0 && gap <= 60 && gap === age - prior?.age &&
        prior.time % 24000 < 13000 && time % 24000 >= 13000)) started = day
    prior = {time, age}
  }
  return {time, read(consume = false) {
    const result = {nightStarted: started, survived: completed}
    if (consume) completed = undefined
    return result
  }}
}

// The server sends changed statistics, with a cooldown. Index 6 is the
// 1.16.5 killed-entity category, verified against a real survival server.
// A missing entry is unchanged, never zero. No death animation is a kill.
export function trackAdventure(bot) {
  const clock = nightClock()
  const counters = /** @type {Record<string, number>} */ ({})
  let requested, ready = false
  function statistics({entries}) {
    for (const {categoryId, statisticId, value} of entries) {
      if (categoryId !== 6 || !Number.isSafeInteger(value) || value < 0) continue
      const mob = bot.registry.entities[statisticId]
      if (mob?.category === 'Hostile mobs') counters[mob.name] = Math.max(counters[mob.name] ?? 0, value)
    }
    ready = true
  }
  function time() {
    clock.time(bot.time)
    if (requested == null || bot.time.age - requested >= 320) {
      requested = bot.time.age
      bot._client.write('client_command', {actionId: 1})
    }
  }
  bot._client.on('statistics', statistics)
  bot.on('time', time)
  time()
  return {
    read(consume = false) { return {...clock.read(consume), counters: ready ? {...counters} : undefined} },
    close() { bot.off('time', time); bot._client.off('statistics', statistics) }
  }
}

export function awardSurvival(memory, before, entry, after) {
  const s = memory.survival
  if (!s || !after) return
  if (entry.kind === 'attack' && entry.effect) {
    const name = entry.key.slice(7)
    s.encounters = [...(s.encounters ?? []).slice(-31), {name, step: entry.step,
      ended: entry.result === 'Creature fell after contact'}]
  }
  if (after.counters) {
    // Baseline on first connection. Rejoins never reset the high-water mark.
    s.counters ??= {...(before.counters ?? after.counters)}
    for (const [name, count] of Object.entries(after.counters)) {
      const increase = count - (s.counters[name] ?? 0)
      if (!Number.isSafeInteger(increase) || increase <= 0) continue
      s.counters[name] = count
      const claims = (s.encounters ?? []).filter(r => !r.paid && r.name === name && entry.step - r.step <= 80)
        .sort((a, b) => Number(b.ended) - Number(a.ended) || b.step - a.step)
      for (const contact of claims.slice(0, increase)) {
        contact.paid = true
        const bonus = 2
        const credited = reinforce(memory.model, contact.step, bonus)
        if (!credited) continue
        s.kills = (s.kills ?? 0) + 1
        const kills = entry.kills ??= []
        kills.push({name, step: contact.step, bonus})
      }
    }
  }
  if (after.survived && after.survived > (s.lastNight ?? 0)) {
    s.lastNight = after.survived
    s.nights = (s.nights ?? 0) + 1
    entry.survived = after.survived
    // Associate the reward with safe late-night actions, never a possibly
    // unrelated or damaging dawn action. Preserve the raw action outcomes.
    const safe = memory.model.replay.filter(r => r.night === after.survived && r.step && !r.harm && !r.terminal)
    const subset = safe.filter((_, i) => i % Math.max(1, Math.ceil(safe.length / 12)) === 0)
    entry.nightBonus = subset.length ? 3 : 0
    entry.nightSteps = subset.map(r => r.step)
    for (const row of subset) reinforce(memory.model, row.step, 3 / subset.length)
  }
}
