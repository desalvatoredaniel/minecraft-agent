import { historyReader } from './timeline.mjs'
import { root } from './site.mjs'
import { consolidate } from './consolidate.mjs'

const stop = new AbortController()
process.once('SIGINT', () => stop.abort())
process.once('SIGTERM', () => stop.abort())
try {
  const reader = historyReader(root)
  await reader.reflect(stop.signal)
  const {diary} = reader.update()
  if (!stop.signal.aborted) console.log('Diary checked through ' + (diary.length ? 'Day ' + diary[0].day : 'the first recorded day'))
} finally {
  if (!stop.signal.aborted && process.argv.includes('--memory')) {
    try {
      const result = await consolidate(root, stop.signal)
      if (result.skipped) console.warn('Some memory notes were left intact for review.')
    } catch { console.warn('Daily memory could not finish. Retry with node explorer/consolidate.mjs --sunrise.') }
  }
}
