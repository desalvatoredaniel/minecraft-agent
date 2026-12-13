import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { refreshQueue, settings, save, studioDir } from './queue.mjs'
import { profile } from './providers.mjs'

const root = path.resolve(import.meta.dirname, '..')

async function connect() {
  if (!process.stdin.isTTY) throw Error('Run npm run connect in an interactive terminal.')
  let muted = false
  const output = new Writable({
    write(chunk, _, done) {
      if (!muted) process.stdout.write(chunk)
      done()
    }
  })
  const rl = createInterface({input: process.stdin, output, terminal: true, historySize: 0})
  rl.on('SIGINT', () => rl.close())
  async function ask(prompt, hidden = false) {
    process.stdout.write(prompt + ' ')
    muted = hidden
    try {
      const answer = (await rl.question('')).trim()
      if (!answer) throw Error('Setup stopped. Existing settings are unchanged.')
      return answer
    } finally {
      muted = false
      if (hidden) console.log()
    }
  }
  try {
    console.log('Connect TikTok and YouTube to the same Upload-Post profile first. Each key is stored locally and sent only to its provider.')
    const uploadKey = await ask('Upload-Post API key (hidden)', true)
    const name = await ask('Upload-Post profile username')
    const {accounts, labels} = await profile({uploadKey, profile: name})
    console.log('Linked accounts — ' + labels.join(' and '))
    const speechKey = await ask('ElevenLabs API key for Talia (hidden)', true)
    const visibility = await ask('Use public or private videos on both channels? Enter public or private.')
    const audience = await ask('Is this series made for kids on YouTube? Enter yes or no.')
    if (!['public', 'private'].includes(visibility) || !['yes', 'no'].includes(audience)) throw Error('Check visibility and audience. No settings changed.')
    console.log('Up to three finished episodes from the previous New York date will use ElevenLabs credits and be scheduled on both accounts. Every upload will disclose synthetic narration.')
    if (await ask('Type enable to activate this workflow.') !== 'enable') throw Error('No settings changed.')
    fs.mkdirSync(studioDir(root), {recursive: true, mode: 0o700})
    save(settings(root), {enabled: true, uploadKey, profile: name, accounts, speechKey, visibility, madeForKids: audience === 'yes'})
    console.log('Connected. The next finished day will refresh the queue.')
  } finally { rl.close() }
}

async function main(command) {
  if (command === 'connect') await connect()
  if (command === 'disconnect') {
    fs.rmSync(settings(root), {force: true})
    console.log('Local publishing credentials removed. This does not cancel jobs already accepted by Upload-Post.')
  }
  const {active, provisional, results} = await refreshQueue(root, {dispatch: command === 'publish'})
  console.log(active ? 'Publishing enabled.' : 'Local only. No external requests.')
  console.log('Today’s contenders', provisional.map(job => episode(job)).join(', ') || 'none yet')
  if (results.length) console.log('Previous day', results.join(', '))
}
const episode = job => 'Day ' + job.day + ' (' + job.score + ')'
main(process.argv[2]).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
