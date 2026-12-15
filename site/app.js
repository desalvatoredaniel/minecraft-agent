const el = id => document.getElementById(id)
const set = (id, s) => { if (el(id).textContent !== s) el(id).textContent = s }
const format = n => Number(n).toLocaleString('en-US')
const video = document.querySelector('video')
const replay = el('replay')
const days = /** @type {HTMLSelectElement} */ (el('days'))
const search = /** @type {HTMLInputElement} */ (el('search-box'))
const seek = /** @type {HTMLInputElement} */ (el('seek'))
const archive = new Map()
const filters = {finds: ['discovery', 'craft', 'pickup', 'explore'], study: ['study', 'review', 'goal'],
  life: ['health', 'night', 'recover', 'monster']}
const icons = {sunrise: 'sun', discovery: 'leaf', pickup: 'cube', study: 'flask', craft: 'cube', health: 'heart',
  night: 'moon', recover: 'leaf', explore: 'flag', monster: 'heart', review: 'sun', goal: 'flag'}
const labels = {sunrise: 'New day', discovery: 'Discovery', pickup: 'Item found', study: 'Experiment', craft: 'Crafting',
  health: 'Health', night: 'Survival', recover: 'Recovery', explore: 'Exploration', monster: 'Encounter', review: 'Daily review'}
let filter = 'all', report, library = [], known = '', activeVideo, idleTimer, requestId = 0, refreshing = false, shareTimer
function time(tick) {
  const minutes = (Math.floor(tick * 60 / 1000) + 360) % 1440
  return String(Math.floor(minutes / 60) % 12 || 12) +
    ':' + String(minutes % 60).padStart(2, '0') + (minutes >= 720 ? ' PM' : ' AM')
}
function make(tag, className, text = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}
function pixel(icon) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use')
  svg.classList.add('pixel')
  svg.setAttribute('aria-hidden', 'true')
  use.setAttribute('href', '#' + icon)
  svg.append(use)
  return svg
}
async function data(path) {
  const r = await fetch('./data/' + path + '.json', {cache: 'no-store', signal: AbortSignal.timeout(9000)})
  if (!r.ok) throw Error('Could not read the journal')
  return r.json()
}

function button(id, label, icon) {
  el(id).setAttribute('aria-label', label)
  el(id).title = label
  el(id).querySelector('use').setAttribute('href', '#' + icon)
}
function wake() {
  clearTimeout(idleTimer)
  replay.classList.remove('quiet')
  if (!video.paused) idleTimer = setTimeout(() => replay.classList.add('quiet'), 2600)
}
function media() {
  button('toggle', video.paused ? 'Play replay' : 'Pause replay', video.paused ? 'play' : 'pause')
  button('audio', video.muted ? 'Unmute game sound' : 'Mute game sound', video.muted ? 'mute' : 'sound')
  wake()
}
function play() { video.play().catch(media) }
function toggle() { if (video.paused) play(); else video.pause() }
video.onplay = media
video.onpause = media
video.onvolumechange = media
video.onclick = toggle
el('toggle').onclick = toggle
el('audio').onclick = () => { video.muted = !video.muted }
video.ontimeupdate = () => {
  if (!video.duration) return
  const stamp = n => Math.floor(n / 60) + ':' + String(Math.floor(n % 60)).padStart(2, '0')
  set('elapsed', stamp(video.currentTime) + ' / ' + stamp(video.duration))
  seek.value = String(Math.round(1000 * video.currentTime / video.duration))
  seek.setAttribute('aria-valuetext', stamp(video.currentTime))
}
seek.oninput = () => { if (video.duration) video.currentTime = video.duration * Number(seek.value) / 1000; wake() }
el('full').onclick = async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else if (replay.requestFullscreen) await replay.requestFullscreen()
    else Reflect.get(video, 'webkitEnterFullscreen')?.call(video)
  } catch { video.controls = true }
}
document.onfullscreenchange = () => button('full', document.fullscreenElement ? 'Exit full screen' : 'Full screen', 'expand')
replay.onpointermove = wake
replay.onpointerdown = wake
replay.addEventListener('focusin', wake)
replay.onpointerleave = () => { if (!video.paused) replay.classList.add('quiet') }
video.onerror = () => { set('source', 'Replay unavailable. The journal is still available below.') }
media()
if (matchMedia('(prefers-reduced-motion: reduce)').matches) { video.autoplay = false; video.pause() }

function broadcast(id) {
  const next = typeof id === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null
  if (next === activeVideo) return
  activeVideo = next
  el('player').querySelector('iframe')?.remove()
  replay.hidden = !!next
  if (!next) {
    set('source', 'Gameplay replay · Live video coming to YouTube')
    if (video.autoplay) play()
    return
  }
  video.pause()
  const player = document.createElement('iframe')
  player.src = 'https://www.youtube-nocookie.com/embed/' + next + '?playsinline=1'
  player.title = 'Watch Pip on YouTube'
  player.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen'
  player.allowFullscreen = true
  player.referrerPolicy = 'strict-origin-when-cross-origin'
  el('player').append(player)
  set('source', '52 Agents · YouTube')
}

function eventRow(event, proof = false) {
  const icon = icons[event.type] || 'flag'
  const li = make('li', event.type)
  li.dataset.id = [event.step, event.type, event.label].join('/')
  const badge = make('div', 'badge ' + icon)
  badge.append(pixel(icon))
  const details = document.createElement('details'), summary = document.createElement('summary')
  const meta = make('div', 'event-meta', event.topic ?? labels[event.type])
  meta.append(make('time', '', time(event.tick)))
  summary.append(meta, make('p', 'event-name', event.name), make('p', 'event-detail', event.detail))
  const info = ['Day ' + event.day, 'Step ' + format(event.step)]
  if (event.verdict) info.push(event.verdict)
  const extra = make('div', 'extra', info.join(' · '))
  if (event.grid) {
    const side = Math.sqrt(event.grid.length)
    for (let i = 0; i < side; i++) {
      const row = event.grid.slice(side * i, side * (i + 1)).map(item => item?.replaceAll('_', ' ') || '–')
      extra.append(make('p', '', row.join(' / ')))
    }
  }
  details.append(summary, extra)
  li.append(badge, details)
  if (proof) {
    meta.querySelector('time').prepend('Step ' + format(event.step) + ' · ')
  } else if (event.entry) {
    const link = make('a', 'read-entry', 'Read Pip’s diary for Day ' + event.day + ' →')
    link.href = '#diary/' + event.day
    li.append(link)
  }
  return li
}
function getDay() { return Number(days.value) || report?.current.day }
function paintEvents(reset = false) {
  const day = getDay()
  const entries = archive.get(day)
  if (!entries) return
  const visible = entries.filter(e => filter === 'all' || filters[filter].includes(e.type))
  const list = el('events')
  const scroll = list.parentElement
  const prevHeight = scroll.scrollHeight, prev = scroll.scrollTop
  const open = new Set([...list.querySelectorAll('details[open]')].map(d => d.parentElement.dataset.id))
  const focused = list.contains(document.activeElement) ? document.activeElement.closest('li')?.dataset.id : null
  const nodes = visible.map(event => eventRow(event))
  let focus
  for (const row of nodes) {
    if (open.has(row.dataset.id)) row.querySelector('details').open = true
    if (focused === row.dataset.id) focus = row.querySelector('summary')
  }
  list.replaceChildren(...nodes)
  el('empty').hidden = !!visible.length
  set('empty', 'No ' + (filter === 'all' ? 'events' : {life: 'survival events', study: 'experiments', finds: 'discoveries'}[filter]) + ' recorded on Day ' + day + ' yet.')
  const next = report.days[report.days.indexOf(day) + 1]
  el('older').hidden = !next
  set('older', next ? 'View Day ' + next : '')
  el('older').onclick = () => { days.value = String(next); showDay(true); status() }
  if (reset) scroll.scrollTop = 0
  else if (prev > 4) scroll.scrollTop = prev + scroll.scrollHeight - prevHeight
  focus?.focus({preventScroll: true})
}
async function showDay(reset = false) {
  const day = getDay(), request = ++requestId
  if (!report || !report.days.includes(day) || !Number.isSafeInteger(day)) return
  if (!reset && archive.has(day) && (day !== report.current.day || archive.get(day).length === report.latest)) return
  if (reset) {
    el('events').replaceChildren()
    el('empty').hidden = el('older').hidden = true
  }
  try {
    const list = await data('day-' + day)
    if (request !== requestId) return
    archive.set(day, list)
    paintEvents(reset)
  } catch {
    if (request !== requestId) return
    if (archive.has(day)) paintEvents(reset)
    else { el('empty').hidden = false; set('empty', 'Trying to reconnect to the journal…') }
  }
}
days.onchange = () => { showDay(true); status() }
const buttons = document.querySelectorAll('button[data-filter]')
for (const control of buttons) control.addEventListener('click', () => {
  filter = control.getAttribute('data-filter')
  for (const button of buttons) button.setAttribute('aria-pressed', String(control === button))
  paintEvents(true)
})

function status() {
  if (!report) return
  const {current} = report
  const recent = Date.now() - current.at < 90000 && Date.now() >= current.at - 60000
  const latest = getDay() === current.day
  set('status', !latest ? 'Day ' + getDay() + ' archive' : recent ? 'Journal updating' : 'Last recorded events')
  el('status').classList.toggle('recent', recent && latest)
  set('steps', latest ? 'Step ' + format(current.step) : 'In-game time')
}
function render(s) {
  const {current, thought: q, counts, goal} = s
  if (!reading()) broadcast(s.video)
  updateArchive(s.diary || [])
  set('day', 'Day ' + current.day)
  set('clock', time(current.tick))
  el('sky').setAttribute('href', current.tick >= 13000 ? '#moon' : '#sun')
  document.querySelector('.clock').removeAttribute('hidden')
  document.querySelector('.metrics').removeAttribute('hidden')
  set('found', format(counts.discoveries)); set('trials', format(counts.experiments))
  set('layouts', format(counts.layouts)); set('nights', format(counts.nights))
  set('thought-title', q?.topic === 'Recovery' ? 'Recovering' : q?.verdict ? 'Latest finding' : q ? 'Pip’s question' : 'Pip’s notebook')
  set('question', q?.question || current.action)
  set('progress', q?.limit ? q.count + ' of ' + q.limit + ' trials' : q?.topic ?? 'Latest action')
  set('evidence', q?.findings || current.action + ' · Step ' + format(current.step))
  const objective = el('objective')
  if (objective) {
    objective.hidden = !goal
    if (goal) {
      set('goal-label', 'Pip’s goal · Since step ' + format(goal.start))
      set('goal', goal.question)
      set('approach', goal.detail)
    }
  }
  if (s.days.join() !== days.dataset.days) {
    const old = days.value
    days.replaceChildren(new Option('Day ' + current.day + ' · Now', ''), ...s.days.slice(1).map(n => new Option('Day ' + n, String(n))))
    days.dataset.days = s.days.join()
    days.value = s.days.includes(Number(old)) ? old : ''
  }
  status()
}
async function refresh() {
  if (refreshing) return
  refreshing = true
  try {
    const s = await data('now')
    if (!Number.isSafeInteger(s?.current?.day) || !s.days.includes(s.current.day)) throw Error()
    const changed = !report || report.current.day !== s.current.day
    if (changed && report) archive.delete(report.current.day)
    report = s
    render(s)
    if (reading()) await openEntry()
    else await showDay(changed && !days.value)
    if (known !== s.version) {
      library = await data('discoveries')
      known = s.version
      drawLibrary()
      if (findEntry.value) drawEntries()
    }
  } catch {
    status()
    if (!report) {
      set('waiting', 'Waiting for the diary. This page will try again automatically.')
      set('status', 'Waiting for the journal')
      set('question', 'No experiments to show yet.')
      set('empty', 'The journal will refresh automatically.')
    }
  } finally { refreshing = false }
}

function drawLibrary() {
  const term = search.value.trim().toLowerCase()
  const matches = library.filter(item => item.label.replaceAll('_', ' ').includes(term))
  const nodes = matches.map(({label, day, step, tick}) => {
    const row = make('div', '')
    const text = label.replaceAll('_', ' ')
    row.append(pixel('leaf'), document.createTextNode(text[0].toUpperCase() + text.slice(1)),
      make('small', '', (day ? 'Day ' + day + ' · ' + time(tick) : 'Early journal') + ' · Step ' + format(step)))
    return row
  })
  el('library').replaceChildren(...nodes)
  set('library-count', matches.length ? format(matches.length) + (matches.length === 1 ? ' discovery' : ' discoveries') + ' · Most recent first' : 'No matching discoveries.')
}
search.oninput = drawLibrary
for (const control of document.querySelectorAll('button[data-modal]')) {
  control.addEventListener('click', () => {
    const dialog = /** @type {HTMLDialogElement} */ (el(control.getAttribute('data-modal')))
    dialog.showModal()
    if (dialog.id === 'discoveries') { search.value = ''; drawLibrary(); search.focus() }
  })
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('.close').addEventListener('click', () => dialog.close())
  dialog.onclick = e => { if (e.target === dialog && !dialog.matches(':hover')) dialog.close() }
}
const picker = /** @type {HTMLSelectElement} */ (el('diary-day'))
const findEntry = /** @type {HTMLInputElement} */ (el('find-entry'))
const reading = () => /^#diary(?:\/|$)/.test(location.hash)
const homeTitle = document.title
let activeEntry, loadingEntry, entries = [], entryVersion = '', resumeReplay = false
let earlierEvidence

function updateArchive(list) {
  const id = JSON.stringify(list)
  if (entryVersion === id) return
  entries = list
  entryVersion = id
  const latest = list[0]
  el('latest-entry').hidden = !latest
  document.querySelector('.pager').toggleAttribute('hidden', !latest)
  if (latest) {
    el('latest-entry').setAttribute('href', '#diary/' + latest.day)
    set('last-day', 'From Pip’s diary · Day ' + latest.day)
    set('last-title', latest.title)
  }
  picker.replaceChildren(...list.map(e => new Option('Day ' + e.day, String(e.day))))
  drawEntries()
}

// Use only the index and first sightings already downloaded. A search should
// not fetch every day of play or send a reader's search terms to a server.
function drawEntries() {
  const normalize = value => value.toLowerCase().replaceAll('_', ' ').replace(/[’']/g, '').replace(/\s+/g, ' ').trim()
  const query = normalize(findEntry.value)
  const dayNumber = /^(?:day\s*|#)?(\d+)$/.exec(query)
  const firsts = new Map()
  if (query && !dayNumber) for (const {day, label} of library) {
    if (day && normalize(label).includes(query) && !firsts.has(day)) firsts.set(day, label.replaceAll('_', ' '))
  }
  const list = entries.filter(e => dayNumber ? e.day === Number(dayNumber[1]) :
    normalize(e.title).includes(query) || firsts.has(e.day))
  set('entry-count', query ? format(list.length) + ' of ' + format(entries.length) :
    format(list.length) + (list.length === 1 ? ' day' : ' days'))
  const links = list.map(({day, title}) => {
    const link = make('a', '')
    link.href = '#diary/' + day
    link.dataset.day = String(day)
    link.append(make('span', '', 'Day ' + day), make('strong', '', title))
    if (firsts.has(day)) link.append(make('small', '', 'Discovered ' + firsts.get(day)))
    return link
  })
  const target = el('entry-list')
  target.replaceChildren(...links)
  if (!links.length && query) target.append(make('p', '', 'No matches. Try a day number, title or first discovery.'))
  if (activeEntry) highlight(activeEntry)
  if (query) target.scrollTop = 0
}
findEntry.oninput = drawEntries

function highlight(day) {
  const i = entries.findIndex(e => e.day === day)
  picker.value = String(day)
  for (const [id, index] of [['previous-entry', i + 1], ['next-entry', i - 1]]) {
    const step = entries[Number(index)]
    const control = /** @type {HTMLButtonElement} */ (el(String(id)))
    control.disabled = !step
    control.title = step ? 'Read Day ' + step.day : ''
    control.onclick = () => { if (step) location.hash = 'diary/' + step.day }
  }
  const list = el('entry-list')
  for (const link of list.querySelectorAll('a')) {
    if (Number(link.dataset.day) !== day) link.removeAttribute('aria-current')
    else {
      link.setAttribute('aria-current', 'page')
      if (link.offsetTop < list.scrollTop || link.offsetTop + link.offsetHeight > list.scrollTop + list.clientHeight) {
        list.scrollTop = link.offsetTop - 5
      }
    }
  }
}
picker.onchange = () => { location.hash = 'diary/' + picker.value }

function showEntry(entry, events) {
  const {day, title, lead, finding, question, next, evidence, model, partial, retrospective} = entry
  const review = events[0]
  document.title = 'Day ' + day + ' · ' + title + ' · Pip’s diary'
  set('entry-number', 'Day ' + day)
  set('when', (retrospective ? 'From earlier play' : 'At sunrise') + (partial ? ' · Partial day' : ''))
  set('entry-title', title)
  set('entry-lead', lead)
  set('entry-finding', finding)
  set('entry-question', question)
  set('entry-next', next)
  set('totals', review.detail)
  set('by-model', (retrospective ? 'Reconstructed from earlier gameplay. ' : 'Based on Pip’s recorded gameplay. ') +
    (model ? 'A local language model wrote the question about life.' : 'The question about life was selected from written prompts.'))
  el('record').removeAttribute('open')
  el('proof').replaceChildren(...evidence.map(i => eventRow(events[i], true)))
  function chooseTimeline(number, focus = undefined) {
    days.value = String(number)
    earlierEvidence = focus
    const all = /** @type {HTMLButtonElement} */ (document.querySelector('button[data-filter="all"]'))
    all.click()
    status()
  }
  el('day-log').onclick = () => chooseTimeline(day)
  const link = el('earlier-log')
  const {origin} = entry
  link.hidden = !origin || !report.days.includes(origin.day)
  if (!link.hidden) {
    link.textContent = (origin.type === 'study' ? 'Earlier test' : 'Original layout') +
      ' · Day ' + origin.day + ', step ' + format(origin.step) + ' →'
    link.onclick = () => chooseTimeline(origin.day, origin)
  }
  el('waiting').hidden = true
  el('letter').hidden = false
  activeEntry = day
  highlight(day)
}

async function openEntry() {
  if (!report || !reading()) return
  if (!entries.length) { set('waiting', 'The first entry will appear after a recorded day ends.'); return }
  const path = location.hash
  const day = path === '#diary' ? entries[0].day : Number(/^#diary\/(\d+)$/.exec(path)?.[1])
  if (path === '#diary') history.replaceState(null, '', '#diary/' + day)
  if (day === activeEntry || day === loadingEntry) return
  activeEntry = null
  el('letter').hidden = true
  el('waiting').hidden = false
  if (!entries.some(e => e.day === day)) {
    set('waiting', 'There’s no completed entry for this day. Choose a day from the archive.')
    highlight(null)
    return
  }
  loadingEntry = day
  set('waiting', 'Opening Day ' + day + '…')
  highlight(day)
  try {
    const saved = archive.get(day)
    const list = saved?.[0]?.entry ? saved : await data('day-' + day)
    if (location.hash !== '#diary/' + day) return
    const review = list[0]
    if (review?.type !== 'review' || review.entry?.day !== day) throw Error()
    archive.set(day, list)
    showEntry(review.entry, list)
  } catch {
    if (location.hash === '#diary/' + day) set('waiting', 'The diary is catching up. This page will try again automatically.')
  } finally { if (loadingEntry === day) loadingEntry = null }
}

function route() {
  const journal = reading()
  const wasReading = !el('journal').hidden
  el('watch').hidden = journal
  el('journal').hidden = !journal
  for (const link of document.querySelectorAll('nav a')) {
    if ((link.getAttribute('href') === '#diary') === journal) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  }
  if (journal) {
    if (!wasReading) {
      resumeReplay = !video.paused || (video.autoplay && video.readyState < 2)
      video.autoplay = false
      video.pause()
      el('player').querySelector('iframe')?.remove()
      activeVideo = undefined
    }
    openEntry()
  } else if (wasReading) {
    document.title = homeTitle
    if (report) {
      broadcast(report.video)
      const origin = earlierEvidence
      earlierEvidence = undefined
      showDay(true).then(() => {
        if (!Number.isSafeInteger(origin?.step) || reading() || getDay() !== origin.day) return
        const kind = origin.type === 'study' ? 'study' : 'craft'
        const item = el('events').querySelector('li.' + kind + '[data-id^="' + origin.step + '/"]')
        if (item) {
          item.querySelector('details').open = true
          item.scrollIntoView({block: 'center'})
        }
      })
    }
    if (!report?.video && resumeReplay) play()
  }
  if (location.hash === '#timeline') el('timeline').scrollIntoView()
  else window.scrollTo(0, 0)
}
window.addEventListener('hashchange', route)

function share(id, url) {
  const span = el(id).querySelector('span')
  el(id).onclick = async () => {
    const link = url()
    try {
      if (navigator.share) await navigator.share({title: document.title, url: link})
      else { await navigator.clipboard.writeText(link); span.textContent = 'Copied!' }
    } catch (error) {
      if (error.name !== 'AbortError') window.prompt('Copy this link', link)
    }
    clearTimeout(shareTimer)
    shareTimer = setTimeout(() => { span.textContent = 'Share' }, 2500)
  }
}
share('copy', () => location.origin + location.pathname)
share('share-entry', () => location.href)
route()
refresh()
setInterval(() => { if (!document.hidden) refresh() }, 15000)
document.onvisibilitychange = () => { if (!document.hidden) refresh() }
