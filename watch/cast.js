// Dedicated encoder source. Only the spectator scene and synthesized game
// audio enter this stream. There is no microphone, webcam or desktop capture.
import { createScene } from './scene.js'
import { drawHud, loadIcons, respawnNotice, sunriseNotice, contactNotice, choiceLabel, thoughtLine, movementChange,
  gazeLabel, motionLabel } from './hud.js'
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
let ready = false, pose, hud, current, track, recorder, live, lastFrame = 0, lastMessage = 0
let respawn, recap, recapUntil = 0, paused = false, notice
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
    respawn = respawnNotice(data)
    notice = contactNotice(data.contact)
    paused = data.status.startsWith('Paused')
    current = data.current
    const review = sunriseNotice(current?.result)
    if (review && review.day !== recap?.day) {
      recap = review
      recapUntil = performance.now() + 12000
    }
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
events.onerror = () => { live = paused = false; respawn = null; track?.feed('reset', {}, 0) }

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
function overlay(now) {
  const minutes = (Math.floor(pose.ticks * 60 / 1000) + 360) % 1440
  const clock = [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, '0')).join(':')
  box(32, 28, 245, 58)
  if (logo.naturalWidth) pen.drawImage(logo, 46, 37, 38, 38)
  caption('Pip', 96, 65, 22, '#fcfff8', 750)
  caption('Day ' + (pose.day + 1), 145, 64, 17, '#c5edbd')
  caption(clock, 211, 64, 17, '#fcfff8')
  if (notice) {
    pen.font = '650 21px system-ui, sans-serif'
    const width = Math.min(675, Math.ceil(pen.measureText(notice).width) + 44)
    box(W - 32 - width, 28, width, 58)
    pen.fillStyle = '#ffd597'
    pen.fillText(notice, W - 10 - width, 65, width - 44)
  } else if (recap && now < recapUntil && pose.day === recap.day) {
    box(W - 413, 28, 381, 119)
    caption(recap.heading, W - 390, 62, 23, '#f8d39a', 750)
    caption(recap.tests, W - 390, 93, 18, '#fcfff8')
    caption(recap.practice, W - 390, 120, 17, '#c5edbd')
  }
  const q = current?.study
  const pursuing = current?.goal?.pursuit === 'pursue'
  const text = movementChange(current?.result?.mobility) || thoughtLine(current)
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
    const action = gazeLabel(current) ?? motionLabel(current) ?? {turn: 'Looking around', craft: 'Crafting', walk: 'Walking', jump: 'Jumping', swim: 'Swimming',
      mine: 'Mining', pickup: 'Collecting', place: 'Placing', use: 'Interacting', attack: 'Facing a creature'}[current.kind]
    const progress = pursuing ? '   /   Working toward my goal' :
      q ? '   /   ' + q.count + ' of ' + q.limit + ' trials' : current.decision ? '   /   ' + choiceLabel(current.decision) : ''
    pen.font = '650 16px system-ui, sans-serif'
    pen.fillStyle = '#bcefb6'
    pen.fillText('Step ' + current.step + '   /   ' + action + progress, 55, top + 31, 544)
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
    const death = respawn && now - lastMessage <= 12000
    const message = death ? 'Pip died and is respawning' : paused ? 'Pip is taking a break' :
      live && now - lastMessage <= 12000 ? 'Loading the landscape' : 'Waiting for Pip to reconnect'
    caption(message, W / 2, 408, 34, '#ebf6e8')
    if (death) caption(respawn, W / 2, 449, 21, '#c5edbd')
    // Show that the camera is still running while the world reloads.
    if (!paused) for (let i = 0; i < 3; i++) {
      pen.fillStyle = Math.floor(now / 380) % 3 === i ? '#ffb453' : '#487052'
      pen.fillRect(W / 2 - 34 + i * 28, 484, 12, 12)
    }
    pen.textAlign = 'left'
    return
  }
  game.frame(now)
  pen.drawImage(world, 0, 0)
  overlay(now)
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

// Send binary WebM on a private loopback connection. USB, system input,
// browser profile and desktop streams are never requested.
start.onclick = () => {
  const source = screen.captureStream(30)
  source.addTrack(audioFeed())
  const pipe = new WebSocket(Reflect.get(window, 'frameURL'))
  recorder = new MediaRecorder(source, {mimeType: 'video/webm;codecs=vp8,opus', videoBitsPerSecond: 5200000})
  let complete = false
  const stop = () => { if (recorder.state !== 'inactive') recorder.stop() }
  pipe.onopen = () => {
    if (complete) pipe.close(1000)
    else recorder.start(500)
  }
  pipe.onclose = stop
  pipe.onerror = () => { throw Error('Local video connection failed') }
  recorder.ondataavailable = event => {
    if (!event.data.size || pipe.readyState !== WebSocket.OPEN) return
    if (pipe.bufferedAmount + event.data.size > 8 * 1024 * 1024) {
      pipe.close(4001)
      stop()
      return
    }
    pipe.send(event.data)
  }
  recorder.onstop = () => {
    if (pipe.readyState === WebSocket.OPEN) pipe.close(complete ? 1000 : 4002)
  }
  start.hidden = true
  Reflect.set(window, 'endCapture', () => { complete = true; stop() })
}
