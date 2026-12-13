import path from 'node:path'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { historyReader, exportFeed } from './timeline.mjs'

export const root = path.resolve(import.meta.dirname, '..')
export const releaseFiles = ['index.html', 'app.js', 'app.css', 'pip.svg', 'dm-sans.woff2', 'pixelify-sans.woff2',
  'dm-sans-LICENSE.txt', 'pixelify-sans-LICENSE.txt', 'replay.mp4']

// Copy individual static assets only. Neither the spectator HTTP server nor
// any part of the working tree is reachable through the website.
export function buildSite(base = root) {
  const dist = path.join(base, 'dist'), out = path.join(dist, 'pip')
  fs.mkdirSync(dist, {recursive: true})
  const stage = fs.mkdtempSync(path.join(dist, '.build-'))
  function copy(src, name) {
    const file = path.join(base, src)
    if (!releaseFiles.includes(name) || !fs.lstatSync(file).isFile()) throw Error('Unexpected source for ' + name)
    fs.copyFileSync(file, path.join(stage, name))
  }
  try {
    for (const name of ['index.html', 'app.js', 'app.css']) copy('site/' + name, name)
    copy('watch/pip.svg', 'pip.svg')
    for (const name of ['dm-sans', 'pixelify-sans']) {
      const src = 'node_modules/@fontsource-variable/' + name + '/'
      copy(src + 'files/' + name + '-latin-wght-normal.woff2', name + '.woff2')
      copy(src + 'LICENSE', name + '-LICENSE.txt')
    }
    copy('runs/explorer/broadcast/replay.mp4', 'replay.mp4')
    const files = exportFeed(historyReader(base), path.join(stage, 'data'))
    if (fs.existsSync(out)) {
      if (!fs.lstatSync(out).isDirectory() || !fs.readdirSync(out).every(f => releaseFiles.includes(f) || f === 'data')) {
        throw Error('Refusing to replace an unrelated directory')
      }
      const previous = path.join(dist, '.previous-' + Date.now())
      fs.renameSync(out, previous)
      try { fs.renameSync(stage, out) } catch (error) { fs.renameSync(previous, out); throw error }
      fs.rmSync(previous, {recursive: true, force: true})
    } else fs.renameSync(stage, out)
    return [...releaseFiles, ...files.map(f => 'data/' + f)]
  } finally { fs.rmSync(stage, {recursive: true, force: true}) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log('Assembled dist/pip with ' + buildSite().length + ' public files')
}
