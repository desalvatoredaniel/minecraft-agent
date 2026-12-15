// Keep every Obsidian heading and make the full, byte-exact journal reversible.
// Only sealed, generated pages with all 100 recorded steps are eligible.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'

export const digest = b => createHash('sha256').update(b).digest('hex')
const archive = root => path.join(root, 'runs/explorer/journal-archive')
const journal = root => path.join(root, 'Minecraft Field Notes/First Contact/Journal')
const name = page => 'Journal ' + String(page).padStart(5, '0')
const full = (root, page) => path.join(journal(root), name(page) + '.md')
const frozen = (root, page, hash) => path.join(archive(root), name(page) + '-' + hash + '.md.gz')
const marker = /^<!-- Pip journal v1 ([a-f0-9]{64}) -->\n/
const read = file => {
  if (!fs.lstatSync(file).isFile()) throw Error('Expected an ordinary journal file')
  return fs.readFileSync(file)
}

export function atomic(file, bytes, prior = undefined) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, {recursive: true, mode: 0o700})
  const temporary = file + '.' + randomBytes(8).toString('hex') + '.tmp'
  try {
    fs.writeFileSync(temporary, bytes, {mode: 0o600, flag: 'wx', flush: true})
    if (prior && !read(file).equals(prior)) throw Error('Page changed during save')
    fs.renameSync(temporary, file)
  } finally { fs.rmSync(temporary, {force: true}) }
}

function original(root, page, hash) {
  const bytes = gunzipSync(read(frozen(root, page, hash)), {maxOutputLength: 8 * 1024 * 1024})
  if (digest(bytes) !== hash) throw Error('Archive checksum mismatch')
  return bytes
}

export function sections(bytes, page) {
  const header = '# ' + name(page) + '\n\n[[Thinking]] · [[Discoveries]]' +
    (page > 1 ? ' · [[' + name(page - 1) + '|Earlier]]' : '') + '\n\n'
  const text = bytes.toString('utf8')
  if (!text.startsWith(header)) return
  const rows = text.slice(header.length).split(/(?=^## Step \d+\n)/m)
  if (rows.length !== 100 || rows.some((s, i) => !s.startsWith('## Step ' + ((page - 1) * 100 + i + 1) + '\n\n'))) return
  return rows
}

function compactText(bytes, page, cutoff) {
  const rows = sections(bytes, page)
  if (!rows) return
  let day
  const lines = ['<!-- Pip journal v1 ' + digest(bytes) + ' -->', '# ' + name(page), '',
    '[[Short-term memory]] · [[Long-term memory]] · [[Thinking]]', '',
    'Original text is archived locally. Read any full step with ' + String.fromCharCode(96) +
    'node explorer/consolidate.mjs --step ' + (page * 100) + String.fromCharCode(96) + '.', '']
  for (const [index, row] of rows.entries()) {
    const step = (page - 1) * 100 + index + 1
    const parts = row.trimEnd().split(/\n\n+/)
    const stamp = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC · Day (\d+) · tick \d+ · \*\*([^\n]+)\*\*$/.exec(parts[1])
    if (!stamp || Number(stamp[1]) >= cutoff || Number(stamp[1]) < 1 || !/^I started at /.test(parts[4])) return
    // Unknown sections, user annotations and incomplete entries stay in place.
    if (!/^(?:Model selection|Single available test|Random exploration|Sampling by past results) · /.test(parts[2]) ||
        !/^(?:I |My |Can |What |Where |Will |How |Does |Which |Did )/.test(parts[3]) ||
        parts.slice(1).some(p => p.includes('\n') || p.includes('<!--')) ||
        parts.slice(5).some(p => !/^(?:\*\*|\[\[Goals\|Goal\]\]|Local |qwen3:|Day \d+ review |My guess is |Afterward I was at |Carrying |I died during this attempt\.|I lost contact before I could verify the result\.|.+ · horizontal travel )/.test(p))) return
    const ended = parts.find(p => p.includes(' · horizontal travel '))?.split(' · ')[0] ??
      parts.find(p => /^I (?:died during|lost contact)/.test(p))
    if (!ended) return
    if (day !== stamp[1]) {
      day = stamp[1]
      lines.push('### [[Briefs/Day ' + day.padStart(5, '0') + '|Day ' + day + ']]', '')
    }
    const label = stamp[2].split(' at ')[0].replaceAll('[', '(').replaceAll(']', ')')
    lines.push('## Step ' + step, label + ' — ' + ended, '')
  }
  return Buffer.from(lines.join('\n'))
}

export function compactPage(root, page, cutoff, dryRun = false) {
  if (![page, cutoff].every(n => Number.isSafeInteger(n) && n > 0)) throw Error('Invalid archive boundary')
  const file = full(root, page)
  const bytes = read(file)
  if (marker.test(bytes.toString('utf8', 0, 120))) return
  const compact = compactText(bytes, page, cutoff)
  if (!compact || compact.length >= bytes.length) return
  const hash = digest(bytes)
  const copy = frozen(root, page, hash)
  if (!dryRun) {
    if (!fs.existsSync(copy)) atomic(copy, gzipSync(bytes, {level: 9}))
    if (!original(root, page, hash).equals(bytes)) throw Error('Archive verification failed')
    atomic(file, compact, bytes)
  }
  return {original: bytes.length, compact: compact.length}
}

export function readStep(root, step) {
  if (!Number.isSafeInteger(step) || step <= 0) throw Error('Expected a positive step number')
  const page = Math.ceil(step / 100)
  const current = read(full(root, page))
  const hash = marker.exec(current.toString('utf8', 0, 120))?.[1]
  const raw = hash ? original(root, page, hash) : current
  const part = raw.toString('utf8').split(/(?=^## Step \d+\n)/m).find(p => p.startsWith('## Step ' + step + '\n'))
  if (!part) throw Error('Step unavailable')
  return part
}

export function restorePage(root, page) {
  if (!Number.isSafeInteger(page) || page < 1) throw Error('Expected a positive page number')
  const file = full(root, page)
  const current = read(file)
  const hash = marker.exec(current.toString('utf8', 0, 120))?.[1]
  if (!hash) return false
  const bytes = original(root, page, hash)
  if (!current.equals(compactText(bytes, page, Infinity) ?? Buffer.alloc(0))) throw Error('Edited page left intact')
  atomic(file, bytes, current)
  return true
}

export function pageNumbers(root) {
  const folder = journal(root)
  if (!fs.existsSync(folder)) return []
  if (!fs.lstatSync(folder).isDirectory()) throw Error('Expected a local journal directory')
  return fs.readdirSync(folder).flatMap(file => {
    const n = Number(/^Journal (\d+)\.md$/.exec(file)?.[1])
    return n && name(n) + '.md' === file ? [n] : []
  }).sort((a, b) => a - b)
}
