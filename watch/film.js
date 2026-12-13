// A private, offline playback surface loaded only by the episode renderer.
import { createScene } from './scene.js'
import { drawHud, loadIcons } from './hud.js'

const canvas = document.createElement('canvas')
canvas.width = 720
canvas.height = 1280
document.body.append(canvas)
const film = document.createElement('canvas')
const W = film.width = 1080, H = film.height = 1920
const ctx = film.getContext('2d')
const items = new Map()
let ready, reject, shot, next, scene, book, index, failure, hud
const game = createScene(canvas, () => ready(), () => {
  failure = Error('Could not render the recorded terrain')
  reject(failure)
}, true)

async function load(data) {
  shot = data.shot
  book = data.book
  index = data.index
  scene = book.scenes[index]
  next = 0
  const waiting = new Promise((resolve, fail) => { ready = resolve; reject = fail })
  game.reset({version: shot.version})
  game.pose(shot.pose)
  hud = shot.hud
  game.experiment(shot.experiment)
  for (const c of shot.columns) game.column(c)
  for (const b of shot.blocks) game.block(b)
  loadIcons(scene.grid ?? [], items)
  for (const state of [hud, ...shot.updates.filter(r => r.type === 'hud').map(r => r.data)]) {
    if (state) loadIcons(state.slots.map(item => item?.name), items)
  }
  await Promise.all([waiting, ...[...items.values()].map(icon => icon.decode().catch(() => {}))])
  // Allow adjacent sections to finish meshing before the opening frame.
  await new Promise(resolve => setTimeout(resolve, 220))
  game.frame(400)
}

function font(size, weight = 650) {
  ctx.font = weight + ' ' + size + 'px -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif'
}
function label(text, x, y, width, size, weight, color) {
  font(size, weight)
  while (size > 22 && ctx.measureText(text).width > width) font(--size, weight)
  ctx.fillStyle = color
  ctx.fillText(text, x, y)
}
function wrap(text, width, size, weight) {
  font(size, weight)
  const lines = []
  let current = ''
  for (const word of text.split(' ')) {
    if (current && ctx.measureText(current + ' ' + word).width > width) {
      lines.push(current)
      current = word
    } else current += (current ? ' ' : '') + word
  }
  return [...lines, current]
}

function captions(progress) {
  const gradient = ctx.createLinearGradient(0, 0, 0, H)
  gradient.addColorStop(0, '#07120fba')
  gradient.addColorStop(.24, '#07120f00')
  gradient.addColorStop(.42, '#07120f00')
  gradient.addColorStop(.69, '#081310c9')
  gradient.addColorStop(1, '#081310fc')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, W, H)
  const n = book.scenes.length
  const unit = 895 / n
  for (let i = 0; i < n; i++) {
    ctx.fillStyle = '#ffffff66'
    ctx.fillRect(72 + i * unit, 128, unit - 9, 7)
    ctx.fillStyle = '#c6ffad'
    ctx.fillRect(72 + i * unit, 128, (unit - 9) * (i < index ? 1 : i === index ? progress : 0), 7)
  }
  label('PIP  /  DAY ' + String(book.day).padStart(2, '0'), 72, 206, 600, 46, 800, '#ffffff')
  const replay = (book.partial ? 'PARTIAL DAY  ·  ' : '') + 'GAMEPLAY REPLAY'
  label(hud ? replay + '  ·  STEP ' + scene.step : replay, 72, 246, 587, 26, 650, '#ddf1dc')
  if (scene.grid && index > 0) {
    ctx.save()
    ctx.imageSmoothingEnabled = false
    const side = Math.sqrt(scene.grid.length), spacing = 228 / side
    scene.grid.forEach((name, i) => {
      const x = 684 + i % side * spacing, y = 180 + Math.floor(i / side) * spacing
      ctx.fillStyle = '#122119db'
      ctx.beginPath()
      ctx.roundRect(x, y, spacing - 8, spacing - 8, 12)
      ctx.fill()
      const item = items.get(name)
      if (item?.naturalWidth) ctx.drawImage(item, x + 11, y + 11, spacing - 30, spacing - 30)
    })
    ctx.restore()
  }
  ctx.save()
  const reveal = Math.min(1, progress * 16)
  ctx.globalAlpha = .32 + .68 * reveal
  ctx.translate(0, 22 * (1 - reveal) ** 2)
  const lines = wrap(scene.headline, 845, 86, 800)
  const sub = wrap(scene.detail, 835, 49, 550)
  const top = 1450 - sub.length * 61 - lines.length * 94
  ctx.fillStyle = '#ffbb65'
  ctx.fillRect(75, top - 28, 7, 38)
  label(scene.tag.toUpperCase(), 104, top + 3, 790, 32, 750, '#ffd99d')
  lines.forEach((line, i) => label(line, 70, top + 103 + i * 94, 845, 86, 800, '#fffdf5'))
  sub.forEach((line, i) => label(line, 74, top + 95 + lines.length * 94 + i * 61, 840, 49, 550, '#deeddf'))
  if (!hud) label('STEP  ' + String(scene.step).padStart(4, '0'), 75, 1570, 500, 30, 700, '#bdedac')
  ctx.restore()
  drawHud(ctx, hud, items, 72, 1504, 822)
}

function frame(progress) {
  if (failure) throw failure
  while (next < shot.updates.length && shot.updates[next].at <= progress) {
    const {type, data} = shot.updates[next++]
    if (type === 'pose') game.pose(data)
    if (type === 'hud') hud = data
    if (type === 'begin') game.experiment(data)
    if (type === 'end') game.experiment(null)
    if (type === 'block') game.block(data)
    if (type === 'column') game.column(data)
    if (type === 'removeColumn') game.unload(data)
  }
  game.frame(450 + progress * 4000)
  ctx.drawImage(canvas, 0, 0, W, H)
  captions(progress)
  return film.toDataURL('image/jpeg', .93).split(',')[1]
}

Object.assign(window, {pipFilm: {load, frame}})
