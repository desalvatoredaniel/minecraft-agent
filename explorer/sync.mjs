// Optional one-way publisher for public JSON only. The account, host and
// paths are local configuration. No part of the site can run game commands.
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { historyReader, exportFeed } from './timeline.mjs'
import { root } from './site.mjs'

const configPath = path.join(root, 'runs/explorer/site.json')
const destination = '/var/lib/pip-site/feed/'
const pattern = /^(now|discoveries|day-[1-9]\d*)\.json$/

export function settings(config) {
  if (!config?.enabled || !net.isIPv4(config.host) || !/^[a-z_][a-z_0-9-]{0,31}$/.test(config.user)) throw Error('Incomplete site authorization')
  for (const file of [config.identity, config.hosts]) {
    if (typeof file !== 'string' || !path.isAbsolute(file) || /[\r\n"%\\]/.test(file) || !fs.lstatSync(file).isFile()) {
      throw Error('Expected the existing deployment identity and pinned host file')
    }
  }
  return config
}

export function manifest(files) {
  const names = [...new Set(files)]
  if (names.some(name => typeof name !== 'string' || !pattern.test(name))) throw Error('Not a public projection')
  // Send the summary last, after the data giving it meaning. Each remote
  // file is replaced in one rename on the same filesystem.
  const commands = ['cd ' + destination]
  for (const name of names.sort((a, b) => Number(a === 'now.json') - Number(b === 'now.json'))) {
    const stage = '.next-' + name
    commands.push('put ' + name + ' ' + stage, 'chmod 644 ' + stage, 'rename ' + stage + ' ' + name)
  }
  return commands.join('\n') + '\n'
}

function transfer(config, directory, files, socket) {
  const batch = manifest(files)
  return new Promise((resolve, reject) => {
    const args = ['-C', '-b', '-', '-i', config.identity, '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', 'UserKnownHostsFile="' + config.hosts + '"', '-o', 'ForwardAgent=no', '-o', 'BatchMode=yes',
      '-o', 'ConnectTimeout=10', '-o', 'ControlMaster=auto', '-o', 'ControlPersist=35',
      '-o', 'ControlPath=' + socket, config.user + '@' + config.host]
    const child = spawn('sftp', args, {cwd: directory, stdio: ['pipe', 'ignore', 'pipe'], timeout: 30000})
    let diagnostic = ''
    child.stderr.on('data', bytes => { if (diagnostic.length < 1024) diagnostic += String(bytes) })
    child.once('error', () => reject(Error('Unable to start SFTP')))
    child.once('close', code => {
      if (code === 0) return resolve(undefined)
      const message = /host key/i.test(diagnostic) ? 'host verification failed' :
        /permission denied/i.test(diagnostic) ? 'access denied' : /no such file/i.test(diagnostic) ? 'path missing' : 'transfer interrupted'
      reject(Error('Timeline ' + message))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(batch)
  })
}

export async function sync(signal, once = false) {
  if (!fs.existsSync(configPath)) throw Error('Site publishing is not configured')
  const source = fs.readFileSync(configPath, 'utf8')
  const config = settings(JSON.parse(source))
  const tmp = fs.mkdtempSync('/tmp/pip-feed-')
  const socket = path.join(tmp, 'socket')
  const reader = historyReader(root)
  const queue = new Set()
  let sent = false, retry = 0
  try {
    while (!signal.aborted) {
      if (!fs.existsSync(configPath) || fs.readFileSync(configPath, 'utf8') !== source) break
      try {
        if (!await reader.reflect(signal)) {
          // The recorder may be composing this entry. Do not publish two
          // versions of the same article while the writer holds the lock.
          if (once) throw Error('Another process is preparing the diary')
          await delay(2000, undefined, {signal}).catch(() => {})
          continue
        }
        if (signal.aborted) break
        for (const file of exportFeed(reader, tmp)) queue.add(file)
        if (queue.size) {
          await transfer(config, tmp, queue, socket)
          if (!sent || retry) console.log('Public timeline updated with ' + queue.size + ' files')
          queue.clear()
          sent = true
        }
        retry = 0
      } catch (error) {
        if (once) throw error
        if (!retry) console.warn('Public journal paused. Retrying a complete update.', error.message)
        retry++
      }
      if (once) break
      await delay(Math.min(120000, 15000 * 2 ** retry), undefined, {signal}).catch(() => {})
    }
  } finally {
    fs.rmSync(tmp, {force: true, recursive: true})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const stop = new AbortController()
  process.once('SIGINT', () => stop.abort())
  process.once('SIGTERM', () => stop.abort())
  sync(stop.signal, process.argv.includes('--once')).catch(error => { console.error(error.message); process.exitCode = 1 })
}
