// Relative inputs, independent of what is in sight or in the inventory.
export const bearings = {forward: 0, left: 90, right: -90, back: 180}
export const delays = [2, 5, 8]

export function validDirection(kind, direction) {
  return (kind === 'walk' || kind === 'jump') && (direction === undefined ||
    (typeof direction === 'string' && Object.hasOwn(bearings, direction)) ||
    (kind === 'jump' && direction === 'still'))
}

export function validMotion(motion) {
  return typeof motion?.jump === 'boolean' && motion.direction !== undefined &&
    validDirection(motion.jump ? 'jump' : 'walk', motion.direction) && delays.includes(motion.ticks)
}

export const movements = ['walk', 'jump'].flatMap(kind =>
  [...Object.keys(bearings), 'still'].filter(d => validDirection(kind, d)).map(direction => ({kind, direction})))

export const timingGroups = movements.map(({kind, direction}) =>
  delays.map(ticks => ({direction, jump: kind === 'jump', ticks})))
export const motions = timingGroups.flat()

export function motionKey(key, motion) {
  return key + ' · ' + (motion.jump ? 'jump ' : 'walk ') + motion.direction + ' ' + motion.ticks + ' ticks'
}

// Keep trial histories separate. Novelty, on the other hand, belongs
// to the same basic action even when a different input is held.
export function basicKey(key) {
  if (typeof key !== 'string') return key
  if (/^(use|place) /.test(key)) return key.split(' · ')[0]
  return key.replace(/^(walk|jump) (left|right|back|still) · /, '$1 · ')
}

export function variants(key) {
  const base = basicKey(key)
  if (/^(use|place) /.test(base)) return [base, ...motions.map(m => motionKey(base, m))]
  const [kind, scene] = base.split(' · ')
  if (scene && ['walk', 'jump'].includes(kind)) {
    return movements.filter(m => m.kind === kind).map(m => movementKey(m, scene))
  }
  return [base]
}

export function movementKey({kind, direction}, scene) {
  return kind + (direction === 'forward' ? '' : ' ' + direction) + ' · ' + scene
}
