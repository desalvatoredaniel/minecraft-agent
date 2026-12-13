// Pinned provider references and expected response shapes are in README.md.
// Never include request headers, signed URLs or raw provider errors in logs.
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import ffmpeg from '@ffmpeg-installer/ffmpeg'

export const voice = 'OZ0L6eISlOejga3XjDFt' // ElevenLabs Talia, Warm Soft Guide
const service = 'https://api.upload-post.com/api'
const auth = key => ({Authorization: 'Apikey ' + key})

async function call(request, url, options, provider) {
  let res
  try {
    res = await request(url, {...options, signal: AbortSignal.timeout(120000), redirect: 'error'})
  } catch { throw Error(provider + ' connection interrupted') }
  if (!res.ok) throw Error(provider + ' returned HTTP ' + res.status)
  try { return await res.json() }
  catch { throw Error(provider + ' returned an unreadable response') }
}

export async function profile(config, request = fetch) {
  const info = await call(request, service + '/uploadposts/users', {headers: auth(config.uploadKey)}, 'Upload-Post')
  const user = info.profiles?.find(p => p.username === config.profile)
  if (!user) throw Error('Upload-Post profile not found')
  if (['free', 'default'].includes(info.plan?.toLowerCase())) throw Error('Check Upload-Post plan access for TikTok')
  const accounts = user.social_accounts
  for (const network of ['tiktok', 'youtube']) {
    const linked = accounts?.[network]
    if (!linked?.username || linked.reauth_required) throw Error('Connect ' + network + ' to the selected Upload-Post profile')
    if (config.accounts && config.accounts[network] !== linked.username) throw Error('Connected account changed. Run npm run connect again.')
  }
  return {
    accounts: {tiktok: accounts.tiktok.username, youtube: accounts.youtube.username},
    labels: ['tiktok', 'youtube'].map(network => {
      const a = accounts[network]
      return network + ' ' + (a.handle || a.display_name || a.username)
    })
  }
}

export async function speak(lines, key, request = fetch) {
  const url = 'https://api.elevenlabs.io/v1/text-to-speech/' + voice + '/with-timestamps?output_format=mp3_44100_128'
  return call(request, url, {
    method: 'POST', headers: {'xi-api-key': key, 'Content-Type': 'application/json'},
    body: JSON.stringify({text: lines.join('\n'), model_id: 'eleven_multilingual_v2', language_code: 'en'})
  }, 'ElevenLabs')
}

// Align each narration line with its own four-second scene. Use the original
// alignment, which matches the submitted characters even for spoken numbers.
export function timings(lines, alignment) {
  const chars = alignment?.characters
  const starts = alignment?.character_start_times_seconds
  const ends = alignment?.character_end_times_seconds
  if (!chars || chars.join('') !== lines.join('\n') || starts?.length !== chars.length || ends?.length !== chars.length) {
    throw Error('Speech timing does not match the submitted script')
  }
  let offset = 0
  return lines.map(line => {
    const start = starts[offset]
    const end = ends[offset + [...line].length - 1]
    offset += [...line].length + 1
    if (![start, end].every(Number.isFinite) || start < 0 || end <= start || end - start > 7.2) {
      throw Error('Speech timing outside the scene budget')
    }
    return {start, end}
  })
}

export function mix(input, destination, lines, response) {
  const cuts = timings(lines, response.alignment)
  if (!response.audio_base64) throw Error('Missing speech data')
  const segments = cuts.map((_, i) => '[v' + i + ']')
  const graph = ['[0:a]volume=0.24[bed]', '[1:a]asplit=' + cuts.length + segments.join('')]
  cuts.forEach(({start, end}, i) => {
    const speed = Math.max(1, (end - start + .09) / 3.66)
    const delay = 4000 * i + 130
    graph.push(segments[i] + 'atrim=start=' + Math.max(0, start - .035) + ':end=' + (end + .055) +
      ',asetpts=PTS-STARTPTS,atempo=' + speed.toFixed(4) + ',adelay=' + delay + ':all=1[a' + i + ']')
  })
  graph.push('[bed]' + cuts.map((_, i) => '[a' + i + ']').join('') +
    'amix=inputs=' + (cuts.length + 1) + ':duration=first:normalize=0,alimiter=limit=0.93[sound]')
  const temp = destination + '.' + process.pid + '.mp4'
  try {
    const result = spawnSync(ffmpeg.path, ['-hide_banner', '-loglevel', 'error', '-y', '-i', input,
      '-f', 'mp3', '-i', 'pipe:0', '-filter_complex', graph.join(';'), '-map', '0:v', '-map', '[sound]',
      '-vcodec', 'copy', '-acodec', 'aac', '-b:a', '128k', '-movflags', '+faststart', temp],
    {input: Buffer.from(response.audio_base64, 'base64'), timeout: 120000})
    if (result.status !== 0) throw Error('Could not mix the cached narration')
    fs.renameSync(temp, destination)
  } finally { fs.rmSync(temp, {force: true}) }
}

export async function schedule(config, job, video, request = fetch) {
  const form = new FormData()
  const text = 'Minecraft with Pip · Day ' + job.day + (job.partial ? ' (partial)' : '') + ' — ' + job.hook
  form.set('user', config.profile)
  for (const platform of ['tiktok', 'youtube']) form.append('platform[]', platform)
  form.set('video', new Blob([video], {type: 'video/mp4'}), 'pip-day-' + job.day + '.mp4')
  form.set('title', text)
  form.set('tiktok_title', text + ' #Minecraft #Pip #AI')
  form.set('youtube_title', text.slice(0, 89).trim() + ' #Shorts')
  form.set('youtube_description', 'Pip learns from playing Minecraft. Recorded gameplay replay with AI narration. #Minecraft #Shorts')
  form.set('privacy_level', config.visibility === 'public' ? 'PUBLIC_TO_EVERYONE' : 'SELF_ONLY')
  form.set('privacyStatus', config.visibility === 'public' ? 'public' : 'private')
  form.set('post_mode', 'DIRECT_POST')
  form.set('disable_inbox_fallback', 'true')
  form.set('is_aigc', 'true')
  form.set('containsSyntheticMedia', 'true')
  form.set('selfDeclaredMadeForKids', String(config.madeForKids))
  form.set('scheduled_date', job.scheduled)
  form.set('request_id', job.id)
  form.set('external_id', job.id)
  const result = await call(request, service + '/upload', {
    method: 'POST', headers: {...auth(config.uploadKey), 'Idempotency-Key': job.id}, body: form
  }, 'Upload-Post')
  if (!result.success || !result.job_id) throw Error('Unconfirmed Upload-Post schedule')
  return result.job_id
}

export async function reconcile(config, job, request = fetch) {
  const query = new URLSearchParams(job.remote ? {job_id: job.remote} : {request_id: job.id})
  const res = await call(request, service + '/uploadposts/status?' + query, {headers: auth(config.uploadKey)}, 'Upload-Post')
  if (res.external_id && res.external_id !== job.id) throw Error('Upload-Post response did not match the episode')
  if (res.status === 'completed') {
    return ['tiktok', 'youtube'].every(network => res.results?.some(r => r.platform === network && r.success === true))
      ? 'published' : 'check both channels'
  }
  if (res.status === 'failed') return 'check both channels'
  return job.remote ? 'scheduled' : 'upload uncertain'
}
