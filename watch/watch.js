import { createScene } from './scene.js'
import { gameSound } from './audio.js'
import { liveHud, respawnNotice, contactNotice, choiceLabel, thoughtLine, movementLine, movementChange,
  gazeLabel, motionLabel, peakLabel, forecastLine } from './hud.js'

const el = id => document.getElementById(id)
const clean = text => text.replaceAll('_', ' ')
const title = text => text.charAt(0).toUpperCase() + text.slice(1)
const icons = new Set(['walk', 'jump', 'turn', 'mine', 'pickup', 'place', 'craft', 'swim', 'use', 'attack'])
const art = (node, kind) => node.setAttribute('href', '#' + (icons.has(kind) ? kind : 'bubble'))
const stage = el('stage'), world = el('world')
const trail = /** @type {HTMLCanvasElement} */ (el('trail'))
/** @type {NodeListOf<HTMLButtonElement>} */
const cameras = document.querySelectorAll('[data-camera]')
let current, held, scene, pose, state, ready = false, offline = true, fallback = false
function streamLayout() {
  document.body.classList.toggle('broadcast', location.hash === '#broadcast')
}
streamLayout()
const listen = gameSound()
const hud = liveHud()
window.addEventListener('hashchange', streamLayout)

function actionName(step) {
  const control = gazeLabel(step) ?? motionLabel(step, true)
  if (control) return control
  if (step.kind === 'craft') {
    const inputs = [...new Set(step.grid?.filter(Boolean))]
    return inputs.length ? (step.grid.length === 9 ? '3×3 · ' : '') + 'Craft with ' + clean(inputs.join(' + ')) : 'Craft'
  }
  const label = clean(step.key.split(' · ')[0]).replace(/^pickup /, 'pick up ')
  return title(label)
}

function outcome(step) {
  if (step.interrupted) return step.result === 'death' ? 'Pip died' : 'Outcome unknown'
  const info = []
  if (step.kind === 'turn') info.push(step.effect ? 'Different kind of surface in sight' : 'No different kind of surface')
  else if (step.kind === 'pickup') info.push(step.effect ? 'Item collected' : 'No matching pickup')
  else if (['walk', 'jump', 'swim'].includes(step.kind)) {
    info.push(step.distance ? 'Moved ' + step.distance + ' blocks' : 'No horizontal movement')
    if (Math.abs(step.rise) >= .1) info.push((step.rise > 0 ? 'Up ' : 'Down ') + Math.abs(step.rise))
  } else info.push(title(clean(step.result)))
  const peak = peakLabel(step)
  if (peak) info.push(peak)
  if (step.changes?.length && step.kind !== 'craft') info.push(clean(step.changes.join(', ')))
  if (step.damage) info.push(step.damage + ' damage')
  else if (step.health < 0) info.push(+step.health.toFixed(2) + ' health')
  if (step.airChange) info.push('Air ' + step.air + '/20')
  if (step.recovered) info.push('Stable for ' + step.recovered + ' steps')
  if (step.survived) info.push('Survived night ' + step.survived)
  if (step.mobility) info.push(movementChange(step.mobility))
  if (step.stopCause) info.push('Stopped by ' + step.stopCause)
  if (step.feedback?.returnOf) info.push('Reversed step ' + step.feedback.returnOf)
  if (step.feedback?.cost) info.push('Time cost ' + step.feedback.cost)
  if (step.goal?.outcome) info.push(step.goal.outcome)
  for (const kill of step.kills ?? []) info.push('Confirmed ' + clean(kill.name) + ' kill at step ' + kill.step)
  if (step.first?.length) info.push('First sighting of ' + clean(step.first.join(', ')))
  return info.join(' · ')
}

const pct = n => Math.round(n * 100) + '%'
const model = /** @type {HTMLDialogElement} */ (el('model'))
el('inspect').onclick = () => {
  const step = held || current, d = step.decision
  const group = d.focus === 'balanced' ? '' : ' within the ' + d.focus + ' focus'
  el('example').textContent = 'Step ' + step.step + '  /  ' + d.trained + ' training examples'
  el('model-title').textContent = actionName(step)
  el('policy').textContent = (d.safety ? step.reason + ' Recovery scores include prior injuries and relief.' :
    step.goal?.pursuit === 'pursue' ? step.goal.why + ' ' + step.goal.note +
      (step.goal.evidence ? ' based on step ' + step.goal.evidence : '') + '.' :
    d.testing && d.choices === 1 ? 'This was the only matching test for the current question.' :
    !d.trained ? 'The network has no experience, so all its initial scores are equal.' :
    d.uncertain && d.effort ? 'Pip sampled a trial using past results. Slow or frequently tried actions had less weight.' +
      (d.effort.timed ? ' This one averaged ' + (d.effort.meanMs / 1000).toFixed(1) + 's across ' + d.effort.timed +
        (d.effort.timed === 1 ? ' recent try.' : ' recent tries.') : ' Pip had no recent timing for this action.') :
    d.uncertain ? 'Pip sampled a trial using past results. It gave unfamiliar actions and mixed results more chances.' :
    d.exploring ? 'Pip tried a random action' + group + ' to gather evidence.' :
      'Pip chose the highest score' + group + (d.testing ? ' among the matching tests.' : '.')) +
    (d.adjusted && !d.safety ? ' Scores account for past injuries.' : '') +
    (d.near && !d.safety ? ' It stayed near one spot for six steps, so it is sampling more often.' : '') +
    (d.reserved ? ' Pip kept this choice open for free exploration.' : '') +
    (d.forecast?.measured ? ' ' + forecastLine(d.forecast) : '') +
    (d.forecast?.skill ? ' This pair of actions led to ' + d.forecast.skill.outcome + ' on ' +
      d.forecast.skill.successes + ' of ' + d.forecast.skill.attempts + ' earlier tries.' : '')
  const rows = d.prediction ? [{...step, value: d.score ?? d.prediction.value}, ...d.alternatives] : []
  el('estimates').replaceChildren(...rows.map((item, i) => {
    const row = document.createElement('div'), score = document.createElement('b')
    score.textContent = item.value.toFixed(2)
    row.append((i ? '' : '✓ ') + actionName(item), score)
    return row
  }))
  el('confidence').textContent = d.prediction ? 'Predicted a ' + pct(d.prediction.effect) + ' chance of the intended effect and a ' +
    pct(d.prediction.gain) + ' chance of gaining an item.' : ''
  if (d.mobility) el('confidence').textContent += ' ' + movementLine(d.mobility)
  model.showModal()
}
model.onclick = event => { if (event.target === model) model.close() }

function itemImage(name) {
  const img = document.createElement('img')
  img.alt = ''
  img.src = '/item/' + encodeURIComponent(name) + '.png'
  return img
}

function experimentGrid(grid) {
  const box = el('grid')
  box.hidden = !grid
  box.classList.toggle('larger', grid?.length === 9)
  if (grid) box.replaceChildren(...grid.map((name, i) => {
    const cell = document.createElement('span')
    const side = Math.sqrt(grid.length)
    cell.title = 'Row ' + (Math.floor(i / side) + 1) + ', column ' + (i % side + 1) + ' · ' + (name ? clean(name) : 'empty')
    cell.setAttribute('aria-label', cell.title)
    if (name) cell.append(itemImage(name))
    return cell
  }))
}

function displayThought() {
  const step = held || current
  el('hold').toggleAttribute('disabled', !step)
  el('hold').setAttribute('aria-pressed', String(!!held))
  el('hold').querySelector('span').textContent = held ? 'Back to live' : 'Hold'
  el('hold').title = held ? 'Return to Pip’s current thought' : 'Keep this thought on screen while Pip continues'
  el('step').textContent = step ? 'Step ' + step.step : ''
  experimentGrid(step?.grid)
  const decision = step?.decision
  el('inspect').hidden = !decision
  if (decision) {
    el('method').textContent = step.goal?.pursuit === 'pursue' ? 'Pursuing a goal' : choiceLabel(decision)
    el('forecast').textContent = decision.prediction ? pct(decision.prediction.effect) + ' expected effect' : 'First trial'
  }
  art(el('verb'), step?.kind)
  el('action').textContent = step ? actionName(step) : state?.status || 'Waiting for Pip'
  const text = clean(step?.reason || '')
  const lead = thoughtLine(step)
  const study = step?.study
  const goal = step?.result?.goal || step?.goal
  el('purpose').hidden = !goal
  if (goal) {
    const label = goal.outcome ? goal.success ? 'Goal reached' : 'Goal set aside' :
      goal.pursuit === 'paused' ? 'Goal paused' : 'My goal'
    el('goalStatus').textContent = label + '  /  ' + (goal.target ? goal.progress + ' of ' + goal.target : 'Since step ' + goal.start)
    el('goalName').textContent = goal.question
    el('goalNext').textContent = goal.outcome || (goal.pursuit === 'pursue' ? goal.why : goal.note)
  }
  el('study').hidden = !study && !decision?.researching
  if (study) {
    const source = study.source === 'qwen3:8b' ? 'Qwen3 8B · local' : study.source
    el('study').textContent = source + '  /  ' + study.count + ' of ' + study.limit + ' trials'
  } else if (decision?.researching) el('study').textContent = 'Exploring while I choose a question'
  const working = goal?.pursuit === 'pursue'
  el('question').textContent = working ? goal.note : lead || (step ? actionName(step) : 'Waiting for a decision')
  const guess = study?.expect == null ? '' : (study.expect ? 'I think ' : 'I doubt ') +
    study.prediction.replace(/^(The|An|At) /, s => s.toLowerCase()) + '. '
  const past = decision?.observed ?? decision
  const evidence = study && decision ? ((decision.matching ?? decision.testing) ? '' : 'Exploring beyond this test. ') + (past.attempts
    ? 'This action had an effect on ' + past.effects + ' of ' + past.attempts + ' tries.' : 'I have no completed trials for this action.') : ''
  el('reason').textContent = working && goal.hits ? 'I saw this on ' + goal.hits + ' of ' + goal.attempts +
    ' changes to this surface. Last seen at step ' + goal.evidence + '.' :
    working && goal.evidence ? 'I observed this at step ' + goal.evidence + '.' :
    working && goal.stage !== 'endure' ? 'I’m trying a step toward this goal.' :
      study ? guess + evidence : step ? text.slice(lead.length).trim() : 'The next experiment will appear here.'
  el('outcome').hidden = !held || !step?.result
  if (!el('outcome').hidden) el('outcome').textContent = outcome(step.result)
  for (const row of el('history').querySelectorAll('button')) {
    row.setAttribute('aria-pressed', String(Number(row.value) === held?.step))
  }
  el('caption').textContent = current ? actionName(current) + ' · ' + thoughtLine(current) : state?.status
}

el('hold').onclick = () => {
  held = held ? null : current
  displayThought()
}

function historyEntry(entry) {
  const li = document.createElement('li')
  if (entry.first?.length || entry.changes?.some(item => item.startsWith('+'))) li.className = 'new'
  const button = document.createElement('button')
  button.value = entry.step
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const use = document.createElementNS(svg.namespaceURI, 'use')
  art(use, entry.kind)
  svg.append(use)
  const label = document.createElement('span')
  const name = document.createElement('strong'), effect = document.createElement('small')
  name.textContent = actionName(entry)
  effect.textContent = outcome(entry)
  label.append(name, effect)
  const number = document.createElement('span')
  number.className = 'num'
  number.textContent = '#' + entry.step
  button.append(svg, label, number)
  button.onclick = () => {
    held = held?.step === entry.step ? null : {...entry, result: entry}
    displayThought()
  }
  li.append(button)
  return li
}

let inventoryKey
function inventory(items) {
  const key = JSON.stringify(items)
  if (key === inventoryKey) return
  inventoryKey = key
  const entries = Object.entries(items || {})
  el('count').textContent = entries.length ? String(entries.reduce((n, [, count]) => n + count, 0)) : ''
  el('items').replaceChildren(...entries.map(([name, n]) => {
    const li = document.createElement('li'), img = itemImage(name), count = document.createElement('b')
    count.textContent = '×' + n
    li.append(img, title(clean(name)), count)
    return li
  }))
}

function report(next) {
  const previous = state
  state = next
  current = next.current
  if (current?.result) listen('end', current.result)
  else if (current && current.step !== previous?.current?.step) listen('begin', current)
  if (current?.result && current.step === held?.step) held = current
  if (previous?.steps !== state.steps) {
    const list = el('history')
    const rows = new Map([...list.children].map(li => [Number(li.querySelector('button').value), li]))
    const steps = new Set(state.recent.map(r => r.step))
    for (const [step, li] of rows) if (!steps.has(step)) li.remove()
    for (const entry of state.recent) if (!rows.has(entry.step)) list.prepend(historyEntry(entry))
  }
  inventory(state.inventory)
  const notice = contactNotice(state.contact)
  for (const id of ['contact', 'castContact']) {
    el(id).hidden = !notice
    el(id).textContent = notice || ''
  }
  const q = current?.study
  const goal = current?.goal
  el('castLabel').textContent = current ? (current.decision?.safety ? 'Recovering' : 'Step ' + current.step) + '   /   ' + actionName(current) :
    state.conclusion ? 'What I observed' : state.status
  el('castQuestion').textContent = movementChange(current?.result?.mobility) || thoughtLine(current) || state.conclusion?.question || state.status
  el('castResult').textContent = goal?.outcome || (goal?.pursuit === 'pursue' && goal.note) ||
    (q ? q.count + ' of ' + q.limit + ' trials   ·   ' + q.test :
    current?.result ? outcome(current.result) : current?.decision?.safety ? 'Experiment paused to recover' :
      current?.decision?.encounter ? 'Pausing to check my surroundings' :
      current?.decision?.researching ? 'Choosing a question  ·  ' + choiceLabel(current.decision) :
      current ? 'Exploring freely  ·  ' + choiceLabel(current.decision) : state.conclusion?.findings || '')
  el('finding').hidden = !state.conclusion
  if (state.conclusion) {
    el('findingQuestion').textContent = state.conclusion.question
    el('findingText').textContent = state.conclusion.verdict + ' · ' + state.conclusion.findings
  }
  displayThought()
  scene?.experiment(current)
  status()
  drawTrail()
}

function position(next) {
  pose = next
  listen('pose', next)
  scene?.pose(next)
  for (const [i, id] of ['x', 'y', 'z'].entries()) el(id).textContent = String(Math.floor(next.pos[i]))
  el('wet').hidden = !next.wet
  const minutes = (Math.floor(next.ticks * 60 / 1000) + 360) % 1440
  el('time').textContent = [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2, '0')).join(':')
  el('day').textContent = 'Day ' + (next.day + 1)
  el('castDay').textContent = el('day').textContent
  el('castTime').textContent = el('time').textContent
  el('sky').setAttribute('href', next.ticks < 13000 ? '#sun' : '#moon')
  drawTrail()
}

function drawTrail() {
  if (trail.hidden || !state || !pose) return
  const w = trail.clientWidth, h = trail.clientHeight
  const ratio = Math.min(devicePixelRatio, 2)
  const ctx = trail.getContext('2d')
  if (trail.width !== Math.round(w * ratio) || trail.height !== Math.round(h * ratio)) {
    trail.width = Math.round(w * ratio)
    trail.height = Math.round(h * ratio)
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.fillStyle = '#18241e'
  ctx.fillRect(0, 0, w, h)
  const unit = Math.max(12, Math.min(w, h) / 22)
  const x = value => w / 2 + (value - pose.pos[0]) * unit / 4
  const z = value => h / 2 + (value - pose.pos[2]) * unit / 4
  ctx.fillStyle = '#26352f'
  for (let i = x(0) % unit; i < w; i += unit) {
    for (let j = z(0) % unit; j < h; j += unit) ctx.fillRect(i, j, 2, 2)
  }
  ctx.fillStyle = '#4d785b'
  for (const [a, , b] of state.trail) ctx.fillRect(x(4 * a), z(4 * b), unit - 1, unit - 1)
  ctx.beginPath()
  for (const entry of state.recent) ctx.lineTo(x(entry.pos[0]), z(entry.pos[2]))
  ctx.lineTo(w / 2, h / 2)
  ctx.lineWidth = 3
  ctx.strokeStyle = '#fff8d9'
  ctx.stroke()
  ctx.save()
  ctx.translate(w / 2, h / 2)
  ctx.rotate(-pose.yaw)
  ctx.beginPath()
  ctx.moveTo(0, -14)
  ctx.lineTo(10, 9)
  ctx.lineTo(0, 6)
  ctx.lineTo(-10, 9)
  ctx.closePath()
  ctx.fillStyle = '#ffb351'
  ctx.strokeStyle = '#14271e'
  ctx.fill()
  ctx.stroke()
  ctx.restore()
  ctx.font = '13px system-ui'
  ctx.fillStyle = '#d1e3d3'
  ctx.fillText('↑ North   ·   4 blocks per square', 18, h - el('playerHud').offsetHeight - 29)
}
new ResizeObserver(drawTrail).observe(trail)

function status() {
  const returning = !offline && respawnNotice(state)
  const live = !offline && !returning && (!!current || state?.status === 'Choosing a question')
  el('status').toggleAttribute('data-live', live)
  const label = offline ? (state ? 'Offline' : 'Connecting') : returning ? 'Respawning' : live ? 'Live' :
    state?.status.startsWith('Paused') ? 'Paused' : state?.status === 'Stopped' ? 'Stopped' : 'Connecting'
  el('status').textContent = label
  const loading = stage.dataset.mode === 'trail' ? !pose : !ready
  el('banner').hidden = live && !loading
  el('banner').querySelector('span').textContent = offline ? (state ? 'Reconnecting to Pip…' : 'Connecting to Pip…') :
    returning ? 'Pip died · ' + returning + ' · Respawning…' :
      !live ? state?.status || 'Connecting to Pip…' : 'Loading the landscape…'
}

function camera(mode) {
  stage.dataset.mode = mode
  world.hidden = mode === 'trail'
  trail.hidden = !world.hidden
  for (const button of cameras) button.setAttribute('aria-pressed', String(button.dataset.camera === mode))
  scene?.perspective(mode)
  drawTrail()
  status()
}
for (const button of cameras) button.onclick = () => camera(button.dataset.camera)
function unavailable() {
  if (fallback) return
  fallback = true
  el('fallback').hidden = false
  for (const button of cameras) button.disabled = button.dataset.camera !== 'trail'
  camera('trail')
}
const expand = el('expandButton')
function fullScreenLabel() {
  const full = document.fullscreenElement || stage.classList.contains('expanded')
  expand.setAttribute('aria-label', expand.title = full ? 'Exit full screen' : 'Full screen')
  expand.querySelector('use').setAttribute('href', full ? '#collapse' : '#expand')
}
document.addEventListener('fullscreenchange', fullScreenLabel)
expand.onclick = async () => {
  if (document.fullscreenElement) await document.exitFullscreen()
  else if (stage.classList.contains('expanded')) stage.classList.remove('expanded')
  else {
    try { await stage.requestFullscreen() } catch { stage.classList.add('expanded') }
  }
  fullScreenLabel()
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    stage.classList.remove('expanded')
    fullScreenLabel()
  }
})

try {
  scene = createScene(world, () => {
    if (!ready) { ready = true; status() }
  }, unavailable)
} catch (error) {
  console.error(error)
  unavailable()
}
const stream = new EventSource('/events')
let lastMessage = Date.now()
const handlers = {
  reset(data) { listen('reset'); hud(null); ready = false; pose = null; scene?.reset(data); status() },
  hud,
  sound: data => listen('sound', data),
  state: report, pose: position,
  column: data => scene?.column(data), block: data => scene?.block(data),
  removeColumn: data => scene?.unload(data), terrainError: unavailable, heartbeat() {}
}
for (const [name, handle] of Object.entries(handlers)) {
  stream.addEventListener(name, event => {
    lastMessage = Date.now()
    if (offline) { offline = false; status() }
    handle(JSON.parse(event.data))
  })
}
stream.onerror = () => { listen('reset'); offline = true; status() }
setInterval(() => {
  if (Date.now() - lastMessage > 12000) { offline = true; status() }
}, 5000)
