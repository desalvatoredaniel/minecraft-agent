// Optional end-to-end test in a disposable Chrome profile. Only the test
// page's signal is analyzed. This never opens a system input or recorder.
/* global AudioNode, document, window */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Vec3 } from 'vec3'
import { chromium } from 'playwright-core'
import { startWatch } from './watch.mjs'

const bot = Object.assign(new EventEmitter(), {
  time: {timeOfDay: 1500, day: 3}, health: 20,
  entity: {position: new Vec3(0, 64, 0), yaw: 0, pitch: 0, onGround: true},
  world: {getColumnAt: async () => null}
})
const browser = await chromium.launch({channel: 'chrome', headless: true})
const watch = await startWatch(0)
const errors = []
try {
  watch.attach(bot)
  const page = await browser.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    const readings = {peak: 0, connected: false}
    Reflect.set(window, 'readings', readings)
    const connect = AudioNode.prototype.connect
    AudioNode.prototype.connect = function (...args) {
      if (args[0] === this.context.destination && !readings.connected) {
        const meter = this.context.createAnalyser()
        meter.fftSize = 8192
        const samples = new Float32Array(meter.fftSize)
        connect.call(this, meter)
        readings.connected = true
        setInterval(() => {
          meter.getFloatTimeDomainData(samples)
          for (const x of samples) readings.peak = Math.max(readings.peak, Math.abs(x))
        }, 15)
      }
      return connect.apply(this, args)
    }
  })
  for (const hash of ['', '#broadcast']) {
    await page.goto(watch.origin + '/' + hash)
    if (hash) await page.reload()
    await page.waitForFunction(() => document.getElementById('day').textContent === 'Day 4')
    const button = page.getByRole('button', {name: 'Game sound'})
    const volume = page.getByRole('slider', {name: 'Game volume'})
    const report = () => page.evaluate(() => Reflect.get(window, 'readings'))
    const waitForSignal = () => page.waitForFunction(() => Reflect.get(window, 'readings').peak > .01, null, {timeout: 5000})
    assert.equal(await button.getAttribute('aria-pressed'), 'false')
    assert.equal((await report()).connected, false)
    if (hash) await page.keyboard.press('m')
    else await button.click()
    assert.equal(await button.getAttribute('aria-pressed'), 'true')
    assert.equal(await volume.inputValue(), '55')
    await volume.press('ArrowLeft')
    assert.equal(await volume.inputValue(), '54')
    bot.emit('soundEffectHeard', 'entity.player.splash', bot.entity.position, 1, 1)
    await waitForSignal()
    const packet = await report()
    await page.keyboard.press('m')
    assert.equal(await volume.inputValue(), '0')
    // Allow the compressor and analyser window to drain after muting.
    await page.waitForTimeout(550)
    await page.evaluate(() => { Reflect.get(window, 'readings').peak = 0 })
    bot.emit('playerCollect', bot.entity)
    await page.waitForTimeout(340)
    assert.ok((await report()).peak < .001, 'silence while muted')
    await page.keyboard.press('m')
    assert.equal(await volume.inputValue(), '54')
    bot.emit('move')
    bot.entity.position.x += 1.5
    bot.emit('move')
    await waitForSignal()
    console.log(hash || 'dashboard', 'splash peak', packet.peak.toFixed(3), 'step peak', (await report()).peak.toFixed(3), 'mute and level restored')
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
  watch.close()
}
