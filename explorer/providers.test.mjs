import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import ffmpeg from '@ffmpeg-installer/ffmpeg'
import { mix, profile, schedule, speak, reconcile, voice, timings } from './providers.mjs'

const config = {profile: 'test-profile', accounts: {youtube: 'yt1', tiktok: 'tt1'}, visibility: 'private',
  madeForKids: false, speechKey: 'mock-speech', uploadKey: 'mock-upload'}
const job = {day: 8, hook: 'I learned about X', id: 'example-key', scheduled: '2030-01-01T17:00:00Z'}
const lines = ['test', 'more']
const chars = [...lines.join('\n')]
const alignment = {characters: chars, character_start_times_seconds: chars.map((_, i) => i * .1),
  character_end_times_seconds: chars.map((_, i) => i * .1 + .09)}

test('ElevenLabs receives only the script and a fixed local voice selection, and timestamps preserve line breaks', async () => {
  const mock = async (url, init) => {
    assert.equal(url, 'https://api.elevenlabs.io/v1/text-to-speech/' + voice + '/with-timestamps?output_format=mp3_44100_128')
    assert.equal(init.headers['xi-api-key'], config.speechKey)
    assert.deepEqual(JSON.parse(init.body), {model_id: 'eleven_multilingual_v2', text: 'test\nmore', language_code: 'en'})
    assert.equal(init.redirect, 'error')
    return Response.json({alignment})
  }
  const result = await speak(lines, config.speechKey, mock)
  assert.equal(timings(lines, result.alignment)[1].start, .5)
  assert.throws(() => timings(['x'], alignment), /does not match/)
  await assert.rejects(speak(lines, config.speechKey, async () => new Response(config.speechKey, {status: 401})),
    {message: 'ElevenLabs returned HTTP 401'})
})

test('Upload-Post preflight checks both exact linked accounts and refuses a disconnected account', async () => {
  const user = {username: config.profile, social_accounts: {youtube: {username: 'yt1'}, tiktok: {username: 'tt1'}}}
  const mock = async (url, opts) => {
    assert.equal(url, 'https://api.upload-post.com/api/uploadposts/users')
    assert.equal(opts.headers.Authorization, 'Apikey mock-upload')
    return Response.json({plan: 'basic', profiles: [user]})
  }
  assert.deepEqual((await profile(config, mock)).accounts, config.accounts)
  user.social_accounts.youtube.username = 'other'
  await assert.rejects(profile(config, mock), /changed/)
  Object.assign(user.social_accounts.youtube, {reauth_required: true})
  await assert.rejects(profile(config, mock), /Connect youtube/)
})

test('one scheduled multipart request covers both selected profiles and can reconcile even if the response is lost', async () => {
  const mock = async (url, init) => {
    assert.equal(url, 'https://api.upload-post.com/api/upload')
    assert.equal(init.headers['Idempotency-Key'], job.id)
    const data = init.body
    assert.deepEqual(data.getAll('platform[]'), ['tiktok', 'youtube'])
    assert.equal(data.get('user'), config.profile)
    assert.equal(data.get('scheduled_date'), job.scheduled)
    assert.equal(data.get('request_id'), job.id)
    assert.equal(data.get('video').type, 'video/mp4')
    assert.equal(data.get('privacyStatus'), 'private')
    assert.equal(data.get('privacy_level'), 'SELF_ONLY')
    assert.equal(data.get('is_aigc'), 'true')
    assert.equal(data.get('containsSyntheticMedia'), 'true')
    assert.equal(data.get('selfDeclaredMadeForKids'), 'false')
    assert.ok(data.get('youtube_title').endsWith('#Shorts'))
    return Response.json({success: true, job_id: 'abc'}, {status: 202})
  }
  assert.equal(await schedule(config, job, Buffer.from('example'), mock), 'abc')
  const results = [{platform: 'youtube', success: true}, {platform: 'tiktok', success: false}]
  assert.equal(await reconcile(config, job, async url => {
    assert.ok(String(url).endsWith('status?request_id=example-key'))
    return Response.json({status: 'completed', results})
  }), 'check both channels')
  results[1].success = true
  assert.equal(await reconcile(config, {...job, remote: 'abc'}, async url => {
    assert.ok(String(url).endsWith('status?job_id=abc'))
    return Response.json({status: 'completed', results})
  }), 'published')
})

test('the real offline encoder aligns a synthetic test tone to two scenes without replacing the video', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pip-sound-'))
  t.after(() => fs.rmSync(folder, {recursive: true, force: true}))
  const source = path.join(folder, 'original.mp4'), output = path.join(folder, 'mixed.mp4')
  function run(args) {
    const p = spawnSync(ffmpeg.path, ['-loglevel', 'error', ...args], {maxBuffer: 4000000})
    assert.equal(p.status, 0, p.stderr.toString())
    return p.stdout
  }
  run(['-f', 'lavfi', '-i', 'color=c=blue:s=90x160:d=8', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '8',
    '-c:v', 'libx264', '-c:a', 'aac', source])
  const tone = run(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-f', 'mp3', 'pipe:1'])
  mix(source, output, lines, {audio_base64: tone.toString('base64'), alignment})
  const pcm = run(['-i', output, '-vn', '-f', 's16le', '-ar', '8000', '-ac', '1', 'pipe:1'])
  const energy = n => pcm.subarray(n * 16000, (n + .5) * 16000).reduce((a, b) => a + b, 0)
  assert.ok(energy(0) > 10000 && energy(4) > 10000)
  assert.ok(energy(2) < energy(0) / 10)
  const video = file => run(['-i', file, '-an', '-c:v', 'copy', '-f', 'md5', 'pipe:1']).toString()
  assert.equal(video(output), video(source))
})
