// Binary, single-use transport between our isolated Chrome page and FFmpeg.
// The stream credential never enters either process. Backpressure from the
// encoder pauses the socket. A stalled receiver cannot grow an unbounded queue.
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'

export async function cameraPipe(origin, destination, heartbeat = () => {}) {
  const path = '/frames/' + randomBytes(24).toString('hex')
  let connected = false
  const server = new WebSocketServer({host: '127.0.0.1', port: 0, path,
    perMessageDeflate: false, maxPayload: 8 * 1024 * 1024,
    verifyClient: info => !connected && info.origin === origin && info.req.url === path &&
      info.req.headers.host === host && info.req.socket.remoteAddress === '127.0.0.1'})
  let host
  await once(server, 'listening')
  const address = server.address()
  if (typeof address === 'string' || !address) { server.close(); throw Error('Missing local camera address') }
  host = '127.0.0.1:' + address.port
  let finish, failed
  const done = new Promise((resolve, reject) => { finish = resolve; failed = reject })
  done.catch(() => {})
  const failure = () => failed(Error('Local camera transport interrupted'))
  server.on('error', failure)
  destination.on('error', failure)
  server.on('connection', client => {
    if (connected) { client.terminate(); return }
    connected = true
    let media = false
    const resume = () => client.resume()
    client.on('message', (bytes, binary) => {
      if (!binary || !Buffer.isBuffer(bytes) || !bytes.length) {
        failure()
        client.terminate()
        return
      }
      media = true
      heartbeat()
      if (!destination.write(bytes) && !client.isPaused) {
        client.pause()
        destination.once('drain', resume)
      }
    })
    client.once('error', failure)
    client.once('close', code => {
      destination.off('drain', resume)
      if (media && code === 1000) finish()
      else failure()
    })
  })
  return {url: 'ws://' + host + path, done, close() {
    for (const client of server.clients) client.terminate()
    server.close()
    destination.off('error', failure)
    failure()
  }}
}
