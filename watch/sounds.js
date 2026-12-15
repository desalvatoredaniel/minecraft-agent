// Original procedural foley. The same event interpreter and PCM renderer run
// in the live viewer and offline for the selected scenes in a diary episode.
const clamp = (x, min, max) => Math.min(max, Math.max(min, x))
const tau = 2 * Math.PI

export function material(name = '') {
  if (/leaves|grass|fern|flower|vine|bush|crop|sapling|hay|moss/.test(name)) return 'grass'
  if (/log|wood|planks|oak|birch|spruce|bamboo|ladder|chest|stem/.test(name)) return 'wood'
  if (/stone|rock|ore|brick|metal|slate|basalt|iron|anvil|granite/.test(name)) return 'stone'
  if (/sand|snow|wool|gravel|clay/.test(name)) return 'sand'
  if (/glass|ice/.test(name)) return 'glass'
  return 'earth'
}

// Convert server packets to a small, fixed vocabulary. Distance is in blocks,
// and stereo position is relative to Pip's heading. Never forward custom names.
export function heard(name, position, volume, pitch, listener) {
  if (!position || typeof name !== 'string' || ![volume, pitch, listener.yaw].every(Number.isFinite) || volume <= 0) return
  const dx = position.x - listener.position.x, dz = position.z - listener.position.z
  const distance = Math.hypot(dx, position.y - listener.position.y, dz)
  if (!Number.isFinite(distance) || distance > 24) return
  const key = name.replace(/^(?:minecraft:)+/, '').replaceAll('.', '_')
  const block = /^block_([a-z_]+)_(break|place|step|hit|fall)$/.exec(key)
  const creature = /^entity_(chicken|cow|sheep|pig)_ambient$/.exec(key)
  const kind = block ? (block[2] === 'fall' ? 'land' : block[2]) : creature?.[1] ??
    (/^entity_(player|generic)_swim$/.test(key) ? 'swim' :
      /^entity_(player|generic)_splash/.test(key) ? 'splash' :
      /^entity_player_(hurt|death)/.test(key) ? 'hurt' :
      /^entity_player_(big|small)_fall$/.test(key) ? 'land' :
      key === 'entity_item_pickup' ? 'pickup' :
      key === 'block_water_ambient' ? 'water' :
      key === 'ambient_cave' ? 'cave' : null)
  if (!kind) return
  const pan = (dx * Math.cos(listener.yaw) - dz * Math.sin(listener.yaw)) / Math.max(3, Math.hypot(dx, dz))
  return {kind, material: material(block?.[1]), pitch: clamp(pitch, .6, 1.7),
    gain: clamp(Math.sqrt(volume), .18, 1) / (1 + (distance / 7) ** 2), pan: .78 * pan}
}

const cooldown = {hit: 160, break: 520, place: 500, pickup: 680, land: 210, step: 125,
  hurt: 390, swim: 260, splash: 400, water: 900, cave: 2500}

export function makeTrack(emit) {
  let last, stride, apex, dig, nextHit, serial = 0
  const recent = new Map()
  function play(t, kind, surface = 'earth', gain = 1, pitch = 1, pan = 0) {
    if (t - (recent.get(kind) ?? -Infinity) < (cooldown[kind] ?? 100)) return
    recent.set(kind, t)
    const seed = Math.imul(++serial, 2654435761) >>> 0
    emit({kind, material: surface, gain, pitch: pitch * (.94 + .12 * (seed / 2 ** 32)), pan, seed}, t)
  }
  // While mining, stationary players may have no movement packets for seconds.
  // Place intermediate taps on the same clock used for the video frames.
  function advance(ms) {
    while (dig && nextHit <= ms && nextHit <= dig.until) {
      play(nextHit, 'hit', dig.surface, .8)
      nextHit += 370
    }
  }
  function feed(type, data, ms) {
    if (type === 'reset') {
      last = dig = null
      stride = serial = 0
      recent.clear()
      return
    }
    advance(ms)
    if (type === 'sound') {
      play(ms, data.kind, data.material, data.gain, data.pitch, data.pan)
      if (data.kind === 'break' && data.gain > .45) dig = null
    } else if (type === 'begin') {
      dig = null
      if (data.kind === 'mine') {
        dig = {surface: material(data.key), until: ms + 7000}
        nextHit = ms + 140
      }
      if (data.kind === 'craft') play(ms, 'craft', 'wood')
      if (data.kind === 'place') play(ms, 'tap', material(data.key.split(' against ')[0]), .55)
    } else if (type === 'end') {
      dig = null
      if (data.interrupted) {
        if (data.result === 'death') play(ms, 'hurt')
        return
      }
      if (data.effect && data.kind === 'mine') play(ms, 'break', material(data.key))
      if (data.effect && data.kind === 'place') play(ms, 'place', material(data.key.split(' against ')[0]))
      if (data.effect && data.kind === 'craft') play(ms, 'made')
      else if (data.changes?.some(s => s.startsWith('+'))) play(ms, 'pickup')
    } else if (type === 'pose') {
      const [x, y, z] = data.pos
      const delta = last && Math.hypot(x - last.pos[0], z - last.pos[2])
      if (!last || delta > 4 || Math.abs(y - last.pos[1]) > 5) {
        stride = 0
        apex = y
      } else {
        if (data.health < last.health) play(ms, 'hurt')
        apex = Math.max(apex, y)
        if (data.wet !== last.wet) {
          play(ms, 'splash', 'water', data.wet ? 1 : .65)
          stride = 0
        } else if (data.wet) {
          stride += Math.hypot(delta, y - last.pos[1])
          if (stride >= .85) { play(ms, 'swim'); stride %= .85 }
        } else if (data.onGround) {
          if (!last.onGround && apex - y > .23) {
            play(ms, 'land', data.surface, Math.min(1, .6 + (apex - y) * .23))
            stride = 0
          } else {
            stride += delta
            if (stride >= 1.05) { play(ms, 'step', data.surface); stride %= 1.05 }
          }
        } else if (last.onGround && y > last.pos[1] + .1) {
          play(ms, 'step', last.surface, .68, 1.12)
          stride = 0
        }
        if (data.onGround || data.wet) apex = y
      }
      last = data
    }
  }
  return {feed, advance}
}

const lengths = {craft: .2, made: .53, pickup: .29, hurt: .35, swim: .49, splash: .76, water: 1.27,
  cave: 2.6, chicken: .45, sheep: .72, pig: .54, cow: 1, break: .41}
const textures = {
  // Noise cutoff, body frequency, grain count, body resonance.
  earth: [1450, 122, 17, .55], sand: [2600, 108, 26, .27], grass: [3800, 139, 34, .38],
  wood: [2000, 285, 8, .92], stone: [3200, 435, 11, .63], glass: [4700, 1150, 13, .48]
}

export function synthesize(cue, rate = 44100) {
  const {kind, pitch = 1, gain = 1} = cue
  let state = cue.seed || 1
  const random = () => ((state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32)
  const pcm = new Float32Array(Math.ceil((lengths[kind] ?? .25) * rate))
  function layer(start, duration, amplitude, attack, decay, sample) {
    const offset = Math.floor(start * rate)
    const n = Math.min(pcm.length - offset, Math.ceil(duration * rate))
    for (let i = 0; i < n; i++) {
      const t = i / rate
      const env = Math.min(1, t / attack, (n - i - 1) / (rate * .012)) * Math.exp(-decay * t)
      pcm[offset + i] += env * amplitude * sample(t)
    }
  }
  function tone(start, duration, a, frequency, slide = 0, decay = 18, attack = .003) {
    layer(start, duration, a, attack, decay, t => Math.sin(tau * pitch * t * (frequency + slide * t / 2)))
  }
  function noise(start, duration, a, cutoff, decay, attack = .003) {
    const alpha = 1 - Math.exp(-tau * cutoff * pitch / rate)
    let value = 0, low = 0
    layer(start, duration, a, attack, decay, () => {
      value += alpha * (random() * 2 - 1 - value)
      low += .014 * (value - low)
      return value - low
    })
  }

  if (kind === 'made' || kind === 'pickup') {
    const made = kind === 'made'
    for (const [i, hz] of (made ? [587.33, 880, 1174.66] : [529, 795]).entries()) {
      const t = (made ? .085 : 0) + i * (made ? .073 : .044)
      tone(t, .32, .16, hz, made ? 0 : 1450, 15)
      tone(t, .14, .049, hz * 2.03, 230, 33)
    }
  } else if (kind === 'splash' || kind === 'swim' || kind === 'water') {
    const length = pcm.length / rate
    const a = kind === 'water' ? .32 : kind === 'swim' ? .65 : 1
    noise(0, length, .85 * a, 520, 4 / length, .026)
    noise(.045, length, .28 * a, 3900, 5 / length, .072)
    for (let i = 0; i < 22; i++) {
      const t = random() * length * .9
      const f = 240 + random() ** 2 * 1300
      tone(t, .076, .064 * a * (1 - t / length), f, f * 20, 48)
      noise(t, .05, .12 * a, 4200, 89)
    }
  } else if (kind === 'cave') {
    for (const f of [92, 138.7, 182.9, 276]) tone(0, 2.6, .058, f, -2, 1.5, .4)
    noise(0, 2.6, .27, 390, 1.4, .38)
  } else if (['chicken', 'sheep', 'pig', 'cow'].includes(kind)) {
    const f = {chicken: 540, sheep: 285, pig: 145, cow: 121}[kind]
    const duration = pcm.length / rate
    const count = kind === 'chicken' ? 3 : kind === 'pig' ? 2 : 1
    for (let i = 0; i < count; i++) {
      const len = duration / count
      layer(i * len, len * .87, .15, len * .18, 2 / len, t => {
        const phase = tau * f * pitch * (1.08 * t - .1 * t * t / len) + .94 * Math.sin(44 * t)
        return Math.sin(phase) + .63 * Math.sin(phase * 2) + .48 * Math.sin(phase * 3)
      })
      noise(i * len, len, .17, 1700, 4 / len, .018)
    }
  } else if (kind === 'hurt') {
    noise(0, .29, .56, 1050, 14)
    tone(0, .26, .28, 207, -600, 12)
    tone(.046, .27, .19, 123, -243, 11)
  } else if (kind === 'craft') {
    for (const t of [0, .076]) {
      noise(t, .044, .33, 3900, 100, .001)
      tone(t, .087, .15, t ? 610 : 425, -420, 61)
    }
  } else {
    const [cutoff, body, grains, ring] = textures[cue.material] ?? textures.earth
    const broken = kind === 'break', foot = kind === 'step' || kind === 'land'
    const power = {step: .72, land: 1.14, hit: .79, tap: .55, place: 1, break: 1.04}[kind] ?? .6
    const duration = broken ? .32 : foot ? .165 : .11
    const f = foot ? 100 : body
    noise(0, duration, .74 * power, cutoff * (foot ? .48 : 1), 4.3 / duration, foot ? .01 : .002)
    tone(.002, .16, power * .29, foot ? 124 : 162, -615, 27, .005)
    tone(.004, .2, power * ring * .28, f, -134, 24)
    tone(.004, .12, power * ring * .16, body * 1.61, -270, 39)
    for (let i = 0; i < grains * (broken ? 1.6 : 1); i++) {
      const t = random() ** 1.5 * duration
      const a = power * (.09 + random() * .23) * (1 - t / duration)
      noise(t, .04, a, cutoff * (1 + random()), 84, .001)
      if (broken || ring > .6) tone(t, .1, a * .42, body * (1.3 + random() * 2), -410, 64)
    }
  }
  for (let i = 0; i < pcm.length; i++) pcm[i] = .86 * Math.tanh(pcm[i] * gain * 1.28)
  return pcm
}
