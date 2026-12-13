import { historyReader } from './timeline.mjs'
import { root } from './site.mjs'

const stop = new AbortController()
process.once('SIGINT', () => stop.abort())
process.once('SIGTERM', () => stop.abort())
const reader = historyReader(root)
await reader.reflect(stop.signal)
const {diary} = reader.update()
if (!stop.signal.aborted) console.log('Diary checked through ' + (diary.length ? 'Day ' + diary[0].day : 'the first recorded day'))
