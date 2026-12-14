import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { streamKey } from './ingest.mjs'

// Share only a public video ID for the encoder session currently receiving
// YouTube acknowledgements. Stopping the process or losing the network
// automatically returns the journal to its labeled replay.
export function broadcastStatus(root, clock = Date.now) {
  const dir = path.join(root, 'runs/explorer/broadcast')
  const health = path.join(dir, 'sender.json')
  const selected = path.join(dir, 'public-video.json')
  const read = name => {
    try { return JSON.parse(fs.readFileSync(name, 'utf8')) }
    catch { return null }
  }
  const save = (name, data) => {
    fs.mkdirSync(dir, {recursive: true, mode: 0o700})
    const tmp = name + '.' + process.pid + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(data), {mode: 0o600})
    fs.renameSync(tmp, name)
  }
  const id = randomBytes(16).toString('hex')
  const active = () => {
    const value = read(health)
    if (typeof value?.id === 'string' && /^[a-f0-9]{32}$/.test(value.id) && Number.isSafeInteger(value.at) &&
        value.at <= clock() && clock() - value.at < 45000) return value.id
  }
  return {
    received() { save(health, {at: clock(), id}) },
    end() { if (read(health)?.id === id) fs.rmSync(health, {force: true}) },
    clear() { fs.rmSync(selected, {force: true}) },
    select(video) {
      if (typeof video !== 'string' || !/^[a-zA-Z0-9_-]{11}$/.test(video)) throw Error('Expected a public video ID.')
      const current = active()
      if (!current) throw Error('Waiting for the local encoder to receive a YouTube acknowledgement.')
      save(selected, {id: current, video})
    },
    video() {
      const current = active()
      const bound = read(selected)
      if (current && bound?.id === current) return bound.video
      return null
    }
  }
}

function page(content) {
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>52 Agents · Pip’s live camera</title>' +
    '<style>body{margin:0;background:#f6f7ef;color:#1b3327;font:17px/1.55 system-ui,sans-serif}main{max-width:29em;margin:10vh auto;padding:24px}' +
    'h1{font-size:34px;letter-spacing:-.035em;line-height:1.15}input,button{font:inherit;border-radius:10px;padding:12px 15px}' +
    'input{display:block;border:1px solid #c8d1bf;width:100%;box-sizing:border-box;margin:6px 0 15px}button{background:#214c35;color:white;border:0;cursor:pointer}' +
    'small{display:block;color:#4d6858;margin:16px 0;font-size:14px}b{font-size:13px;letter-spacing:.08em}</style>' +
    '<main><b>52 AGENTS · LOCAL CAMERA</b><h1>Pip on YouTube Live</h1>' + content + '</main></html>'
}

// Only a local, deliberate form submission can start the encoder. No disk
// copy, shell command, browser storage, third-party client code or telemetry.
export async function controlRoom(signal, port = 3079) {
  signal.throwIfAborted()
  const token = randomBytes(24).toString('hex')
  let origin, host, submit, sent = false
  const key = new Promise(resolve => { submit = resolve })
  const server = createServer(async (req, res) => {
    const reply = (status, text = '') => {
      res.writeHead(status, {'Cache-Control': 'no-store', 'Content-Type': 'text/html; charset=utf-8',
        // Browser form POSTs must retain the local Origin. No referrer is
        // sent to a different origin, and the URL never includes a key.
        'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"})
      res.end(text)
    }
    if (!origin || req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin) ||
        !['none', 'same-origin', undefined].includes(req.headers['sec-fetch-site'])) return reply(403)
    if (req.method === 'GET' && req.url === '/') {
      return reply(200, page(sent ? '<p>The key has been accepted locally. Check stream health and visibility in YouTube Studio.</p>' :
        '<p>Check the 52 Agents channel, audience and visibility in Studio, then paste the HLS stream key below.</p>' +
        '<form method="post" action="/start" autocomplete="off"><input type="hidden" name="nonce" value="' + token + '">' +
        '<label>YouTube HLS stream key<input name="stream" type="password" required autocomplete="off" spellcheck="false" maxlength="128"></label>' +
        '<button>Send gameplay to YouTube</button></form><small>Only Pip’s game camera and game audio are sent. ' +
        'This key stays in memory until the encoder stops. The website will keep showing the replay until you link the public video.</small>'))
    }
    if (req.method !== 'POST' || req.url !== '/start') return reply(404)
    if (sent || signal.aborted) return reply(409)
    if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/x-www-form-urlencoded') return reply(403)
    const length = Number(req.headers['content-length'])
    if (!Number.isSafeInteger(length) || length <= 0 || length > 512) return reply(413)
    let text = ''
    try {
      for await (const chunk of req) {
        text += chunk
        if (text.length > 512) return reply(413)
      }
    } catch { return reply(400) }
    const fields = new URLSearchParams(text)
    if (fields.get('nonce') !== token || fields.getAll('stream').length !== 1) return reply(403)
    const value = fields.get('stream')?.trim()
    if (!streamKey(value)) return reply(400, page('<p>Check the HLS stream key in Studio. Reload the setup page and try again.</p>'))
    if (sent || signal.aborted) return reply(409)
    sent = true
    submit(value)
    res.writeHead(303, {Location: '/', 'Cache-Control': 'no-store'})
    res.end()
  })
  server.requestTimeout = 10000
  server.headersTimeout = 8000
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Unable to open the camera setup page.')
  host = '127.0.0.1:' + address.port
  origin = 'http://' + host
  function close() {
    signal.removeEventListener('abort', close)
    server.close()
    server.closeAllConnections()
    if (!sent) submit(null)
  }
  signal.addEventListener('abort', close, {once: true})
  if (signal.aborted) close()
  return {key, origin, close}
}
