// The spectator and diary renderer share one layout. Item textures come from
// the existing local viewer. The health and food artwork is drawn here.
const width = 900, height = 166

const positive = n => Number.isSafeInteger(n) && n > 0

export function forecastLine(f) {
  if (!positive(f?.measured) || ![f.movement, f.discovery].every(p => Number.isFinite(p) && p >= 0 && p <= 1)) return ''
  const sample = f.measured === 1 ? 'only one similar attempt' : f.measured + ' similar attempts'
  return 'Based on ' + sample + ', the estimated chance of movement was ' + Math.round(100 * f.movement) +
    '% and the chance of discovery was ' + Math.round(100 * f.discovery) + '%.'
}

// Only these exact actions have a public direction. Never echo a journal key.
export function gazeLabel(step) {
  if (step.kind !== 'turn') return
  if (step.key === 'turn up') return 'Looking straight up'
  if (step.key === 'turn down') return 'Looking straight down'
  if (step.key === 'turn level') return 'Looking level'
}

// The broadcast describes the selected controls. A scheduled click alone
// cannot establish whether Pip was airborne or the interaction succeeded.
const directionKey = /^(walk|jump) (left|right|back|forward|still) · (?:wet|dry), (?:open view|close surface)$/
const timedKey = /^(use [a-z][a-z0-9_]{0,63}|place [a-z][a-z0-9_]{0,63} against [a-z][a-z0-9_]{0,63}) · (walk|jump) (left|right|back|forward|still) ([258]) ticks$/
export function motionLabel(step, showItems = false) {
  if (typeof step?.key !== 'string') return
  const move = directionKey.exec(step.key)
  if (move && move[1] === step.kind) {
    if (move[2] === 'still') return step.kind === 'jump' ? 'Jumping in place' : undefined
    return (step.kind === 'walk' ? 'Walking ' : 'Jumping ') + move[2]
  }
  if (step.kind !== 'use' && step.kind !== 'place') return
  const timed = timedKey.exec(step.key)
  if (!timed || !timed[1].startsWith(step.kind + ' ')) return
  const [, target, control, direction, ticks] = timed
  if (direction === 'still' && control !== 'jump') return
  const movement = (control === 'walk' ? 'Walk ' : 'Jump ') + (direction === 'still' ? 'in place' : direction)
  const verb = step.kind === 'use' ? 'Use' : 'Place'
  const item = showItems === true ? target.slice(verb.length).replaceAll('_', ' ') : ''
  return movement + ' · ' + verb + item + ' after ' + ticks + ' ticks'
}

export function peakLabel(step) {
  if (!Number.isFinite(step?.peak) || step.peak <= 0) return
  return 'Peak rise ' + step.peak + (step.peak === 1 ? ' block' : ' blocks')
}

// A free step can still be chosen by the trained model. Keep the action
// selection method separate from whether a goal is currently active.
export function choiceLabel(d) {
  if (!d) return ''
  if (d.safety) return 'Recovering'
  if (d.encounter) return 'Checking surroundings'
  if (d.testing && d.choices === 1) return 'Study trial'
  if (d.uncertain) return 'Testing uncertainty'
  return d.exploring ? 'Random trial' : 'Model pick'
}

// An ordinary action has an observation, not a new study. Preserve the
// punctuation and the decimal point in measured distances.
export function thoughtLine(step) {
  if (step?.goal?.pursuit === 'pursue') return step.goal.question
  if (step?.study?.question) return step.study.question
  const reason = (step?.reason ?? '').replaceAll('_', ' ')
  const boundary = reason.search(/[.?!](?=\s|$)/)
  return boundary < 0 ? reason : reason.slice(0, boundary + 1)
}

export function movementLine(m) {
  if (!m) return ''
  return 'I moved at least 0.6 blocks on ' + m.moved + ' of ' + m.attempts + (m.attempts === 1 ? ' try.' : ' tries.') +
    ' The farthest two positions were ' + m.span + (m.span === 1 ? ' block apart.' : ' blocks apart.')
}

export function movementChange(m) {
  if (!m) return ''
  return (m.status === 'mobile' ? 'I can move farther again.' : 'My movement has narrowed.') +
    ' My last ' + m.attempts + ' moves spanned ' + m.span + (m.span === 1 ? ' block.' : ' blocks.')
}

// Positions are relative to Pip's gaze. The free camera can face elsewhere.
export function contactNotice(c) {
  if (!Number.isFinite(c?.offset) || Math.abs(c.offset) > 180) return null
  const direction = Math.abs(c.offset) <= 22 ? 'ahead' : Math.abs(c.offset) >= 135 ? 'behind' : c.offset > 0 ? 'left' : 'right'
  if (c.source === 'heard') {
    if (Number.isInteger(c.checks) && c.checks > 0 && c.checks <= 8 &&
        Number.isInteger(c.warnings) && c.warnings >= 0 && c.warnings <= c.checks) {
      return 'Heard ' + direction + '  ·  ' + c.warnings + ' warnings in ' + c.checks + (c.checks === 1 ? ' check' : ' checks')
    }
    return 'Pip heard movement  ·  ' + direction
  }
  if (!/^[a-z][a-z0-9_]{0,63}$/.test(c.name) || !Number.isFinite(c.distance)) return null
  const name = c.name.replaceAll('_', ' ')
  if (c.source === 'memory' && Number.isInteger(c.age) && c.age >= 0 && c.age < 6) {
    return 'Last seen  ·  ' + name + '  ·  ' + (c.age ? c.age + 's ago' : 'just now')
  }
  if (c.source !== 'sight') return null
  const distance = Math.round(c.distance * 10) / 10
  return 'Pip sees ' + name + (c.count > 1 ? ' +' + (c.count - 1) : '') + '  ·  ' +
    distance + (distance === 1 ? ' block ' : ' blocks ') + direction + (c.movement === 'closer' ? '  ·  closer' : '')
}

// The camera receives an interrupted action and then a state with no
// current action. A reconnect alone says nothing about whether Pip died.
export function respawnNotice(state) {
  if (state?.status !== 'I died. Rejoining') return null
  const row = state.current?.result ?? state.recent?.at(-1)
  if (!row?.interrupted || row.result !== 'death' || !positive(row.day) || !positive(row.step) ||
      row.step !== state.steps) return null
  return 'Day ' + row.day + '   /   Step ' + row.step.toLocaleString('en-US')
}

export function sunriseNotice(entry) {
  const review = entry?.review
  if (!positive(review?.day) || review.day + 1 !== entry.day || !positive(entry.step) ||
      ![review.questions, review.surprises, review.practiced].every(n => Number.isSafeInteger(n) && n >= 0) ||
      review.practiced > 32 || review.surprises > review.questions || review.questions > entry.step) return null
  const total = (n, word) => n.toLocaleString('en-US') + ' ' + word + (n === 1 ? '' : 's')
  return {day: review.day, heading: 'Day ' + review.day + ' in review',
    tests: total(review.questions, 'experiment') + '   ·   ' + total(review.surprises, 'surprise'),
    practice: total(review.practiced, 'outcome') + ' rehearsed'}
}
const heart = [
  '.###..###.',
  '#+++##+++#',
  '#++*+++++#',
  '#+*++++++#',
  '#+++++++-#',
  '.#+++++-#.',
  '..#+++-#..',
  '...#+-#...',
  '....##....'
]
const food = [
  '.####.....',
  '#+++-#....',
  '#+*++-#...',
  '#*+++-#...',
  '#+++-#....',
  '.#--#o#...',
  '..##.#o##.',
  '......#oo#',
  '......#o#.',
  '.......#..'
]
const red = {'#': '#4b1b24', '+': '#ff5159', '-': '#ca303b', '*': '#ffd9bd'}
const amber = {'#': '#4c2718', '+': '#ff9a43', '-': '#cc5924', '*': '#ffe7a8', o: '#fff4cc'}
const dim = {'#': '#0a100e', '+': '#505751', '-': '#3e4741', '*': '#697068', o: '#6d7570'}

function box(ctx, x, y, w, h, radius, color) {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, radius)
  ctx.fill()
}

export function fillAt(value, index) {
  if (value == null) return 0
  return Math.max(0, Math.min(1, (value - 2 * index) / 2))
}

function meter(ctx, value, left) {
  const shape = left ? heart : food
  const ink = left ? red : amber
  for (let i = 0; i < 10; i++) {
    const x = left ? 18 + i * 36 : 852 - i * 36
    const amount = fillAt(value, i)
    shape.forEach((row, j) => {
      for (let col = 0; col < row.length; col++) {
        const c = row[col]
        if (c === '.') continue
        const full = (left ? col : 9 - col) < 10 * amount
        ctx.fillStyle = (full ? ink : dim)[c]
        ctx.fillRect(x + 3 * col, 15 + j * 3, 3.2, 3.2)
      }
    })
  }
  ctx.fillStyle = value === null ? '#afbbb4' : '#fcfff8'
  ctx.textAlign = 'center'
  ctx.font = 'bold 30px system-ui, sans-serif'
  ctx.fillText(value == null ? '–' : String(Math.ceil(value)), left ? 408 : 492, 41)
}

function itemArt(ctx, draw, name, x, y) {
  ctx.save()
  ctx.translate(x, y)
  const block = /(_log|_planks|_wood|_leaves|_block|_ore|_button|_pressure_plate|dirt|stone|gravel|sand|granite|andesite|diorite|cobblestone|clay|wool|_table)$/.test(name)
  if (!block) {
    ctx.drawImage(draw, 12, 12, 64, 64)
  } else {
    // The block, plate and button may have identical textures. Draw their
    // silhouettes at different heights so they are still distinguishable.
    const size = name.endsWith('_button') ? 20 : 32
    const h = name.endsWith('_button') ? 16 : name.endsWith('_pressure_plate') ? 8 : 34
    ctx.translate(44, 44 - h / 2)
    const face = (a, b, c, d, x, y, shade) => {
      ctx.save()
      ctx.transform(a, b, c, d, x, y)
      ctx.drawImage(draw, 0, 0, 1, 1)
      ctx.fillStyle = shade
      ctx.fillRect(0, 0, 1, 1)
      ctx.restore()
    }
    const k = size / 2
    face(size, k, -size, k, 0, -k, name === 'grass_block' ? '#579a3ad9' : '#ffffff10')
    face(size, k, 0, h, -size, 0, '#0000001a')
    face(size, -k, 0, h, 0, k, '#00000054')
  }
  ctx.restore()
}

export function drawHud(ctx, hud, images, x, y, w) {
  if (!hud) return
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(w / width, w / width)
  ctx.imageSmoothingEnabled = false
  box(ctx, 0, 0, width, height, 22, '#ffffff50')
  box(ctx, 2, 2, width - 4, height - 4, 20, '#0a1311f5')
  meter(ctx, hud.health, true)
  meter(ctx, hud.food, false)
  box(ctx, 449, 14, 2, 29, 1, '#ffffff38')
  if (Number.isFinite(hud.air) && hud.air < 20) {
    box(ctx, 18, 48, 864, 7, 3, '#556677')
    if (hud.air > 0) box(ctx, 18, 48, 864 * hud.air / 20, 7, 3, hud.air <= 6 ? '#ff8756' : '#73ddff')
  }
  hud.slots.forEach((item, i) => {
    const x = 14 + i * 98, y = 61
    const active = i === hud.selected
    box(ctx, x - 3, y - 3, 94, 94, 12, active ? '#ffe2a4' : '#556158')
    box(ctx, x, y, 88, 88, 9, active ? '#665533' : '#202c26')
    box(ctx, x + 2, y + 2, 84, 84, 8, active ? '#4a412c' : '#29342f')
    if (active) box(ctx, x + 23, y + 87, 42, 6, 3, '#ffba5f')
    const image = item && images.get(item.name)
    if (image?.naturalWidth) itemArt(ctx, image, item.name, x, y)
    else {
      ctx.fillStyle = active ? '#ffe2a4' : '#89988e'
      ctx.font = '600 28px system-ui, sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(item ? item.name.slice(0, 2).toUpperCase() : String(i + 1), x + 44, y + 54)
    }
    if (item?.count > 1) {
      const text = String(item.count)
      ctx.textAlign = 'right'
      ctx.font = '800 32px system-ui, sans-serif'
      ctx.lineJoin = 'round'
      ctx.lineWidth = 6
      ctx.strokeStyle = '#101612'
      ctx.strokeText(text, x + 82, y + 82)
      ctx.fillStyle = '#fffef1'
      ctx.fillText(text, x + 82, y + 82)
    }
  })
  ctx.restore()
}

export function loadIcons(items, images, repaint = () => {}) {
  for (const name of items) {
    if (!name || images.has(name)) continue
    const icon = new Image()
    images.set(name, icon)
    icon.onload = repaint
    icon.src = '/item/' + encodeURIComponent(name) + '.png'
  }
}

export function liveHud() {
  const panel = document.getElementById('playerHud')
  const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById('meters'))
  const ctx = canvas.getContext('2d')
  const images = new Map()
  let state
  function paint() {
    if (!state) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    drawHud(ctx, state, images, 0, 0, canvas.width)
  }
  const slots = Array.from({length: 9}, () => document.createElement('li'))
  document.getElementById('hotbar').replaceChildren(...slots)
  return next => {
    state = next
    panel.hidden = !state
    if (!state) return
    panel.title = next.air == null ? '' : 'Air · ' + next.air + ' / 20'
    for (const name of ['health', 'food']) {
      const meter = document.getElementById(name)
      const value = next[name]
      if (value == null) meter.removeAttribute('aria-valuenow')
      else meter.setAttribute('aria-valuenow', String(value))
      meter.title = (name === 'health' ? 'Health' : 'Food') + (value == null ? ' unknown' : ' · ' + value + ' / 20')
    }
    slots.forEach((slot, i) => {
      const item = next.slots[i]
      const text = item ? item.name.replaceAll('_', ' ') + ' ×' + item.count : 'Empty'
      slot.title = 'Slot ' + (i + 1) + ' · ' + text + (i === next.selected ? ' · selected' : '')
      slot.setAttribute('aria-label', slot.title)
      slot.setAttribute('aria-current', String(i === next.selected))
    })
    loadIcons(next.slots.map(item => item?.name), images, paint)
    paint()
  }
}
