// Online predictions from audible directions and subsequent observations.
// No creature identities, sound source positions, block data or action names.
const interval = 10000
const capacity = 8

// One prior observation of each outcome. Below one chance in five of a
// sighting or injury, a sound can remain audible without demanding a turn.
export function familiar(contact) {
  const {checks, warnings} = contact ?? {}
  return contact?.source === 'heard' && Number.isInteger(checks) && checks > 0 && checks <= capacity &&
    Number.isInteger(warnings) && warnings >= 0 && warnings <= checks && (warnings + 1) / (checks + 2) < .2
}

export function hearing() {
  const directions = new Map()
  let anchor, last, alertUntil = -Infinity

  // A gap in observation tells us nothing about what followed a sound.
  // Start over on a move away, a stalled clock or a long absence.
  function here(time, point) {
    const {x, y, z} = point ?? {}
    const valid = [time, x, y, z].every(Number.isFinite)
    if (!valid || !anchor || time < last || time - last > 2000 ||
        Math.hypot(x - anchor.x, y - anchor.y, z - anchor.z) >= 4) {
      directions.clear()
      anchor = valid ? {x, y, z} : undefined
      last = time
    }
    for (const [key, row] of directions) if (time - row.heard >= 60000) directions.delete(key)
    return valid
  }

  function finish(row, warning) {
    row.outcomes = [...row.outcomes.slice(1 - capacity), Number(warning)]
    delete row.start
  }

  const sector = d => (Math.round(d / 45) % 8 + 8) % 8
  function evidence(time, point, direction) {
    if (!here(time, point) || time < alertUntil) return
    const outcomes = directions.get(sector(direction))?.outcomes
    if (outcomes?.length) return {checks: outcomes.length, warnings: outcomes.reduce((a, b) => a + b, 0)}
  }

  return {
    evidence,
    // Only actual, continuous scans can complete a quiet observation.
    scan(time, point) {
      if (!here(time, point)) return
      last = time
      for (const row of directions.values()) {
        if (time - row.start >= interval) finish(row, false)
      }
    },
    warning(time, air = false) {
      alertUntil = time + 6000
      for (const row of directions.values()) {
        if (row.start == null) continue
        // A breathing emergency interrupts the observation. Only a
        // sighting or a hit is evidence for the prediction being tested.
        if (air) delete row.start
        else finish(row, true)
      }
    },
    hear(time, point, direction) {
      if (!here(time, point) || time < alertUntil || !Number.isFinite(direction)) return
      const key = sector(direction)
      const row = directions.get(key) ?? {outcomes: []}
      directions.set(key, row)
      row.heard = time
      // A burst of footsteps counts as one opportunity to observe what
      // follows. Repetitions neither complete nor extend the open interval.
      row.start ??= time
      return evidence(time, point, direction)
    }
  }
}
