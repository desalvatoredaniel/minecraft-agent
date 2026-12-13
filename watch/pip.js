import * as T from './three.js'

// A viewer-only marker. All translations and turns come from the player.
// Strides are derived from observed travel, not from a requested action.
export function makePip() {
  const root = new T.Group()
  const cube = new T.BoxGeometry()
  const paints = new Map()
  function part(parent, color, x, y, z, w, h, d) {
    if (!paints.has(color)) paints.set(color, new T.MeshLambertMaterial({color}))
    const box = new T.Mesh(cube, paints.get(color))
    box.scale.set(w, h, d)
    box.position.set(x, y, z)
    parent.add(box)
    return box
  }
  function pivot(x, y) {
    const group = new T.Group()
    group.position.set(x, y, 0)
    root.add(group)
    return group
  }
  const amber = 0xffad44, clay = 0xe27130, cream = 0xffedbf, dark = 0x263732, sage = 0x60887a
  const head = pivot(0, 1.44)
  part(head, amber, 0, 0, 0, .63, .55, .57)
  part(head, clay, 0, -.24, 0, .64, .09, .58)
  part(head, cream, 0, 0, -.29, .57, .37, .055)
  part(head, 0x152522, 0, 0, -.32, .53, .31, .04)
  part(head, 0x4f8a54, 0, .34, 0, .05, .16, .055)
  part(root, clay, 0, .89, 0, .48, .55, .32)
  part(root, cream, 0, 1.15, 0, .54, .12, .36)
  part(root, dark, 0, .65, 0, .49, .085, .34)
  part(root, dark, 0, .89, .21, .45, .49, .22)
  part(root, sage, 0, .87, .245, .4, .41, .2)
  part(root, 0x89af87, 0, 1, .34, .4, .14, .05)
  part(root, cream, 0, .93, .38, .1, .1, .035)
  const limbs = [-1, 1].map(side => {
    part(head, 0xd5ffa6, side * .135, 0, -.347, .077, .15, .021)
    part(head, clay, side * .33, -.026, 0, .08, .24, .24)
    part(head, side > 0 ? 0x97d75e : 0x6ebb54, side * .095, .42, 0, .2, .088, .105).rotation.z = .48 * side
    part(root, dark, side * .17, .915, -.17, .065, .42, .035)
    const leg = pivot(.125 * side, .61)
    const arm = pivot(.345 * side, 1.1)
    part(leg, dark, 0, -.255, 0, .216, .51, .235)
    part(leg, 0x56392c, 0, -.51, -.034, .223, .2, .32)
    part(leg, cream, 0, -.568, -.036, .225, .056, .325)
    part(arm, amber, 0, -.176, 0, .204, .46, .25)
    part(arm, cream, 0, -.37, 0, .21, .084, .26)
    part(arm, dark, 0, -.498, 0, .18, .174, .205)
    return {leg, arm, side}
  })
  let stride = 0, energy = 0
  function animate(pose, distance, seconds, action) {
    stride += distance * 4
    energy += (Math.min(1, distance * 14) - energy) * .34
    head.rotation.x = pose.pitch * .65
    for (const {leg, arm, side} of limbs) {
      const swing = Math.sin(stride) * .68 * energy * side
      leg.rotation.x = swing
      arm.rotation.x = -swing
      if (side === -1 && ['mine', 'place', 'attack', 'use'].includes(action)) arm.rotation.x = 1.1 + Math.sin(seconds * 14) * .48
      if (action === 'swim') arm.rotation.x += .65
    }
  }
  return {root, animate}
}
