/* global document, innerWidth, location, window */
import { chromium } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { root, buildSite } from './site.mjs'

const args = process.argv.slice(2)
const remote = args[0]
let url, server
const output = path.join(root, 'output/playwright')
fs.mkdirSync(output, {recursive: true})
if (remote) {
  if (remote !== 'https://danieldesalvatore.com/pip/') throw Error('Expected the approved website URL')
  url = remote
} else {
  const files = new Set(buildSite())
  const types = {'.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2',
    '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.json': 'application/json'}
  server = createServer((req, res) => {
    const name = req.url === '/pip/' ? 'index.html' : req.url.slice(5)
    if (!req.url.startsWith('/pip/') || !files.has(name)) { res.writeHead(404).end(); return }
    const file = path.join(root, 'dist/pip', name)
    const size = fs.statSync(file).size
    const offset = Number(/^bytes=(\d+)-/.exec(req.headers.range)?.[1] || 0)
    res.setHeader('Content-Type', types[path.extname(name)] || 'text/plain')
    res.setHeader('Content-Length', size - offset)
    res.setHeader('Accept-Ranges', 'bytes')
    if (req.headers.range) {
      res.statusCode = 206
      res.setHeader('Content-Range', 'bytes ' + offset + '-' + (size - 1) + '/' + size)
    }
    fs.createReadStream(file, {start: offset}).pipe(res)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Missing port')
  url = 'http://127.0.0.1:' + address.port + '/pip/'
}
let browser
try {
  browser = await chromium.launch({channel: 'chrome', headless: true})
  const page = await browser.newPage()
  const problems = []
  page.on('pageerror', e => problems.push(e.message.slice(0, 140)))
  page.on('response', response => { if (response.url().startsWith(url) && response.status() >= 400) problems.push(response.status()) })
  page.setDefaultTimeout(12000)
  await page.setViewportSize({width: 1440, height: 960})
  await page.goto(url, {waitUntil: 'domcontentloaded'})
  await page.locator('#events li').first().waitFor()
  await page.evaluate(() => document.fonts.ready)
  if (!await page.locator('iframe').count()) {
    await page.waitForFunction(() => document.querySelector('video').currentTime > .5)
    // A slow initial feed can leave the controls idle before the first click.
    // Exercise the normal pointer gesture that brings them back.
    await page.locator('#replay.quiet').waitFor()
    await page.locator('#replay video').hover()
    await page.locator('#replay:not(.quiet)').waitFor()
    await page.locator('#audio').click()
    assert.equal(await page.evaluate(() => document.querySelector('video').muted), false)
    await page.locator('#audio').click()
    await page.locator('#toggle').click()
    assert.ok(await page.evaluate(() => document.querySelector('video').paused))
    await page.locator('#toggle').click()
    await page.locator('#timeline-title').click()
    await page.locator('#replay.quiet').waitFor()
  }
  for (const [width, height] of [[1440, 960], [1024, 768], [720, 884], [390, 844], [320, 670]]) {
    await page.setViewportSize({width, height})
    const state = await page.evaluate(() => {
      const box = id => document.querySelector(id).getBoundingClientRect()
      return {width: document.documentElement.scrollWidth, height: box('.scroll').height,
        fits: box('#player').right <= innerWidth && box('#timeline').right <= innerWidth &&
          box('#player').width > 210 && box('#timeline').width > 240}
    })
    console.log(width, state, await page.locator('#status').innerText())
    await page.screenshot({path: path.join(output, (remote ? 'public-' : 'local-') + width + '.png'), fullPage: true})
    assert.ok(state.width <= width && state.height > 270 && state.height < 950 && state.fits, 'Responsive layout')
  }
  await page.locator('nav [data-modal="discoveries"]').click()
  await page.locator('#library div').first().waitFor()
  await page.locator('#search-box').fill('crafting table')
  assert.equal(await page.locator('#library div').count(), 1)
  await page.locator('#discoveries .close').click()
  await page.locator('nav [data-modal="about"]').click()
  assert.equal(await page.locator('#about').isVisible(), true)
  await page.locator('#about .close').click()
  await page.locator('#days').selectOption('5')
  await page.locator('#events li').first().waitFor()
  await page.locator('[data-filter="finds"]').click()
  await page.getByText('Discovered crafting table', {exact: true}).waitFor()
  await page.locator('[data-filter="life"]').click()
  await page.getByText('Pip died', {exact: true}).waitFor()
  await page.locator('[data-filter="study"]').click()
  await page.locator('#events .study summary').first().click()
  await page.locator('#events .study details[open] .extra').first().waitFor()
  await page.locator('#older').click()
  assert.equal(await page.locator('#days').inputValue(), '4')
  await page.locator('#latest-entry').click()
  await page.locator('#letter').waitFor()
  const latest = await page.locator('#diary-day').inputValue()
  assert.equal(new URL(page.url()).hash, '#diary/' + latest)
  assert.equal(await page.locator('#next-entry').isDisabled(), true)
  await page.locator('#previous-entry').click()
  await page.waitForFunction(n => location.hash !== '#diary/' + n, latest)
  await page.locator('#next-entry').click()
  await page.locator('#letter').waitFor()
  await page.locator('#diary-day').selectOption('5')
  await page.getByRole('heading', {name: 'I made it before I saw it'}).waitFor()
  assert.match(await page.locator('#entry-lead').innerText(), /3,303.*crafting table.*3,326/)
  await page.reload({waitUntil: 'domcontentloaded'})
  await page.locator('#letter').waitFor()
  assert.equal(await page.locator('#watch').isVisible(), false)
  assert.ok(await page.evaluate(() => document.querySelector('video').paused))
  assert.equal(await page.locator('#diary-day').inputValue(), '5')
  await page.locator('#record > summary').click()
  await page.locator('#proof .craft summary').first().click()
  assert.match(await page.locator('#proof .craft .extra').first().innerText(), /3,303.*birch planks/s)
  await page.evaluate(() => document.fonts.ready)
  for (const [width, height] of [[1440, 960], [1024, 768], [760, 884], [390, 844], [320, 670]]) {
    await page.setViewportSize({width, height})
    await page.evaluate(() => window.scrollTo(0, 0))
    const size = await page.evaluate(() => document.documentElement.scrollWidth)
    const readable = await page.evaluate(() => [...document.querySelectorAll('#proof summary')].every(summary => {
      const box = name => summary.querySelector(name).getBoundingClientRect()
      return box('.event-name').top >= box('.event-meta').bottom && box('.event-detail').top >= box('.event-name').bottom
    }))
    assert.ok(readable, 'Evidence should stack in reading order even when its title is long')
    assert.equal(await page.locator('header').count(), 1)
    if (width === 390) {
      await page.locator('#record').scrollIntoViewIfNeeded()
      await page.screenshot({path: path.join(output, (remote ? 'public-' : 'local-') + 'diary-record.png')})
      await page.evaluate(() => window.scrollTo(0, 0))
    }
    await page.evaluate(() => new Promise(resolve => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve))))
    await page.screenshot({path: path.join(output, (remote ? 'public-' : 'local-') + 'diary-' + width + '.png'), fullPage: true})
    assert.ok(size <= width, 'Diary width ' + size + ' at ' + width)
  }
  await page.locator('#day-log').click()
  await page.locator('#events .read-entry').first().waitFor()
  assert.equal(await page.locator('#days').inputValue(), '5')
  await page.locator('#events .read-entry').first().click()
  await page.locator('#letter').waitFor()
  await page.locator('#entry-list a[data-day="2"]').click()
  await page.getByText(/Partial day/).waitFor()
  assert.equal(await page.locator('#previous-entry').isDisabled(), true)
  const searchDiary = page.locator('#find-entry')
  await searchDiary.fill('zz-no-entries')
  await page.getByText(/No matches. Try/).waitFor()
  assert.equal(await page.locator('#diary-day').inputValue(), '2')
  await searchDiary.fill('crafting_table')
  await page.locator('#entry-list a[data-day="5"] small').waitFor()
  // A single first discovery can be followed by many diary titles.
  assert.equal(await page.locator('#entry-list a small').count(), 1)
  assert.ok((await page.locator('#entry-list a').allTextContents()).every(text => /crafting table/i.test(text)))
  if (Number(latest) >= 16) {
    assert.match(await page.locator('#entry-list a[data-day="16"] strong').innerText(), /crafting table/i)
  }
  await searchDiary.fill('day 5')
  assert.equal(await page.locator('#entry-list a').count(), 1)
  await searchDiary.fill('i MaDe iT')
  assert.equal(await page.locator('#entry-list a[data-day="5"]').getAttribute('href'), '#diary/5')
  assert.ok((await page.locator('#entry-list strong').allTextContents()).every(text => /i made it/i.test(text)))
  if (Number(latest) >= 12) {
    await searchDiary.fill('12')
    await page.locator('#entry-list a[data-day="12"]').click()
    await page.getByRole('heading', {name: 'One minute to dawn'}).waitFor()
    await searchDiary.clear()
    await page.locator('#record > summary').click()
    assert.match(await page.locator('#entry-lead').innerText(), /38 steps at night.*10,197.*5:59 AM.*10,591/)
    assert.equal(await page.locator('#proof li').count(), 3)
    for (const width of [320, 1280]) {
      await page.setViewportSize({width, height: 890})
      await page.evaluate(() => window.scrollTo(0, 0))
      await page.screenshot({path: path.join(output, (remote ? 'public-' : 'local-') + 'dawn-' + width + '.png'), fullPage: true})
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
    }
    await page.locator('#previous-entry').click()
    await page.getByRole('heading', {name: 'More room, same result'}).waitFor()
    await page.locator('#record > summary').click()
    await page.locator('#earlier-log').click()
    await page.locator('#events li.craft[data-id^="3137/"] details[open]').waitFor()
    assert.equal(await page.locator('#days').inputValue(), '4')
  }
  if (Number(latest) >= 15) {
    await page.locator('nav a[href="#diary"]').click()
    await page.locator('#diary-day').selectOption('15')
    await page.getByRole('heading', {name: 'What I dug back up'}).waitFor()
    await page.locator('#record > summary').click()
    const mining = page.locator('#proof li').filter({hasText: 'Mining during free exploration'})
    await mining.waitFor()
    assert.match(await mining.innerText(), /47 times in 404 free choices.*Model picks 25.*Random trials 19.*earlier results 3.*placements reversed 2/s)
    for (const width of [320, 1280]) {
      await page.setViewportSize({width, height: 890})
      await mining.scrollIntoViewIfNeeded()
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
      await page.screenshot({path: path.join(output, (remote ? 'public-' : 'local-') + 'mining-' + width + '.png')})
    }
  }
  await page.locator('nav a[href="#watch"]').click()
  await page.locator('#player').waitFor()
  assert.deepEqual(problems, [])
  console.log('PASS playback, filters, search, diary links, evidence, archive, dialogs and device layouts')
} finally {
  await browser?.close()
  server?.close()
}
