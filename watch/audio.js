import { makeTrack, synthesize } from './sounds.js'

// A user gesture starts Web Audio. Muting or returning from a sleeping tab
// discards elapsed taps instead of playing a long backlog at once.
export function gameSound() {
  const panel = document.getElementById('soundPanel')
  const button = /** @type {HTMLButtonElement} */ (document.getElementById('soundButton'))
  const slider = /** @type {HTMLInputElement} */ (document.getElementById('volume'))
  let context, output, timer, hide, active = false, lastVolume = 55
  const track = makeTrack((cue, ms) => {
    if (!active || context.state !== 'running' || performance.now() - ms > 230) return
    const samples = synthesize(cue, context.sampleRate)
    const buffer = context.createBuffer(1, samples.length, context.sampleRate)
    buffer.copyToChannel(samples, 0)
    const source = context.createBufferSource()
    source.buffer = buffer
    const pan = context.createStereoPanner()
    pan.pan.value = cue.pan
    source.connect(pan).connect(output)
    source.start()
  })
  function reveal() {
    clearTimeout(hide)
    panel.classList.remove('quiet')
    hide = setTimeout(() => panel.classList.add('quiet'), 2800)
  }
  function display() {
    button.setAttribute('aria-pressed', String(active))
    button.title = active ? 'Mute game sound (M)' : 'Turn on game sound (M)'
    button.querySelector('use').setAttribute('href', active ? '#audible' : '#silent')
    slider.value = String(active ? lastVolume : 0)
    reveal()
  }
  function setSound(volume) {
    const enable = volume > 0
    try {
      if (enable && !context) {
        context = new AudioContext()
        output = context.createGain()
        output.gain.value = 0
        const compressor = context.createDynamicsCompressor()
        compressor.threshold.value = -10
        compressor.ratio.value = 6
        output.connect(compressor).connect(context.destination)
      }
      if (enable) {
        lastVolume = volume
        if (context.state !== 'running') context.resume().catch(unavailable)
      }
      if (active !== enable) {
        clearInterval(timer)
        track.feed('reset', null, 0)
        if (enable) timer = setInterval(() => track.advance(performance.now()), 40)
      }
      active = enable
      output?.gain.setTargetAtTime(volume / 100, context.currentTime, .012)
      display()
    } catch { unavailable() }
  }
  function unavailable() {
    active = false
    clearInterval(timer)
    display()
    button.title = 'Game sound unavailable in this browser'
    button.disabled = slider.disabled = true
  }
  button.onclick = () => setSound(active ? 0 : lastVolume)
  slider.oninput = () => setSound(Number(slider.value))
  document.addEventListener('keydown', event => {
    if (event.key.toLowerCase() === 'm' && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey) {
      button.click()
    }
  })
  for (const event of ['pointermove', 'pointerdown', 'focusin']) {
    document.addEventListener(event, () => {
      if (document.body.classList.contains('broadcast')) reveal()
    }, {passive: true})
  }
  window.addEventListener('hashchange', reveal)
  display()
  return (type, data = null) => {
    if (active) track.feed(type, data, performance.now())
  }
}
