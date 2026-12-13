// Dedicated encoder source. Only the spectator scene and synthesized game
// audio enter this stream. There is no microphone, webcam or desktop capture.
import { createScene } from './scene.js'
import { drawHud, loadIcons } from './hud.js'
import { makeTrack, synthesize } from './sounds.js'

const W = 1280, H = 720
const canvas = () => {
  const node = document.createElement('canvas')
  node.width = W
  node.height = H
  document.body.append(node)
  return node
}
const world = canvas(), screen = canvas(), pen = screen.getContext('2d')
const start = document.querySelector('button')
const images = new Map()
const logo = new Image()
logo.src = '/pip.svg'
let ready = false, pose, hud, current, track, recorder, live, lastFrame = 0, lastMessage = 0, inFlight = 0
const game = createScene(world, () => { ready = true }, () => { ready = false }, true)
const events = new EventSource('/events')
const handlers = {
  reset(data) {
    ready = false
    pose = hud = null
    track?.feed('reset', {}, 0)
    game.reset(data)
  },
  pose(data) {
    pose = data
    game.pose(data)
    track?.feed('pose', data, performance.now())
  },
  hud(data) {
    hud = data
    loadIcons(data.slots.map(slot => slot?.name), images)
  },
  sound: cue => track?.feed('sound', cue, performance.now()),
  state(data) {
    live = data.status.startsWith('Exploring') || data.status === 'Choosing a question'
    current = data.current
    if (current) track?.feed(current.result ? 'end' : 'begin', current.result || current, performance.now())
    game.experiment(current)
  },
  column: data => game.column(data), block: data => game.block(data),
  removeColumn: data => game.unload(data), heartbeat() {}
}
for (const [type, handle] of Object.entries(handlers)) {
  events.addEventListener(type, event => {
    lastMessage = performance.now()
    handle(JSON.parse(event.data))
  })
}
events.onerror = () => { live = false; track?.feed('reset', {}, 0) }

function box(x, y, w, h) {
  pen.beginPath()
  pen.roundRect(x, y, w, h, 14)
  pen.fillStyle = '#091611e6'
  pen.fill()
}
function caption(message, x, y, size, color, weight = 650) {
  pen.font = weight + ' ' + size + 'px system-ui, sans-serif'
  pen.fillStyle = color
  pen.fillText(message, x, y)
}
function overlay() {
  const minutes = (Math.floor(pose.ticks * 60 / 1000) + 360) % 1440
  const clock = [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, '0')).join(':')
  box(32, 28, 245, 58)
  if (logo.naturalWidth) pen.drawImage(logo, 46, 37, 38, 38)
  caption('Pip', 96, 65, 22, '#fcfff8', 750)
  caption('Day ' + (pose.day + 1), 145, 64, 17, '#c5edbd')
  caption(clock, 211, 64, 17, '#fcfff8')
  const q = current?.study
  const pursuing = current?.goal?.pursuit === 'pursue'
  const text = pursuing ? current.goal.question : q?.question || current?.reason?.split('?')[0].replaceAll('_', ' ') + '?'
  if (current && text) {
    const lines = ['']
    pen.font = '650 23px system-ui, sans-serif'
    for (const word of text.split(' ')) {
      const next = (lines.at(-1) + ' ' + word).trim()
      if (pen.measureText(next).width > 540) lines.push(word)
      else lines[lines.length - 1] = next
    }
    const h = 61 + lines.length * 30, top = H - 32 - h
    box(32, top, 590, h)
    const action = {turn: 'Looking around', craft: 'Crafting', walk: 'Walking', jump: 'Jumping', swim: 'Swimming',
      mine: 'Mining', pickup: 'Collecting', place: 'Placing', use: 'Interacting', attack: 'Facing a creature'}[current.kind]
    const progress = pursuing ? '   /   Working toward my goal' :
      q ? '   /   ' + q.count + ' of ' + q.limit + ' trials' : current.decision?.safety ? '   /   Recovering' : ''
    caption('Step ' + current.step + '   /   ' + action + progress, 55, top + 31, 16, '#bcefb6')
    lines.forEach((line, i) => caption(line, 55, top + 64 + i * 30, 23, '#fcfff8'))
  }
  drawHud(pen, hud, images, W - 550, H - 128, 518)
}

function frame(now) {
  requestAnimationFrame(frame)
  if (now - lastFrame < 31) return
  lastFrame = now
  if (!live || !pose || !ready || now - lastMessage > 12000) {
    pen.fillStyle = '#13251f'
    pen.fillRect(0, 0, W, H)
    if (logo.naturalWidth) pen.drawImage(logo, 580, 228, 120, 120)
    pen.textAlign = 'center'
    caption('Waiting for Pip to reconnect', W / 2, 420, 34, '#ebf6e8')
    pen.textAlign = 'left'
    return
  }
  game.frame(now)
  pen.drawImage(world, 0, 0)
  overlay()
  start.disabled = false
}
requestAnimationFrame(frame)

function audioFeed() {
  const context = new AudioContext({sampleRate: 44100})
  const stream = context.createMediaStreamDestination()
  const mix = context.createDynamicsCompressor()
  mix.threshold.value = -10
  mix.ratio.value = 6
  mix.connect(stream)
  track = makeTrack((cue, ms) => {
    if (performance.now() - ms > 230) return
    const samples = synthesize(cue, context.sampleRate)
    const buffer = context.createBuffer(1, samples.length, context.sampleRate)
    buffer.copyToChannel(samples, 0)
    const src = context.createBufferSource()
    src.buffer = buffer
    const pan = context.createStereoPanner()
    pan.pan.value = cue.pan
    src.connect(pan).connect(mix)
    src.start()
  })
  setInterval(() => track.advance(performance.now()), 40)
  void context.resume()
  return stream.stream.getAudioTracks()[0]
}

// Bound the queue if the encoder slows down. A broken stream is restarted
// from live state. Old frames never accumulate for hours.
start.onclick = () => {
  const source = screen.captureStream(30)
  source.addTrack(audioFeed())
  recorder = new MediaRecorder(source, {mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 5200000})
  let sending = Promise.resolve()
  recorder.ondataavailable = event => {
    if (!event.data.size) return
    if (++inFlight > 12) { recorder.stop(); return }
    sending = sending.then(async () => {
      const url = await new Promise(resolve => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.readAsDataURL(event.data)
      })
      // The MIME type itself contains a comma between the two codec names.
      await Reflect.get(window, 'writePacket')(url.slice(url.lastIndexOf(',') + 1))
      inFlight--
    })
  }
  recorder.onstop = () => { void sending.finally(() => Reflect.get(window, 'finished')()) }
  recorder.start(500)
  start.hidden = true
  Reflect.set(window, 'endCapture', () => recorder.stop())
}
