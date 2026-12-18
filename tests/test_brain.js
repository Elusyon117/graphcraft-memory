// The memory brain's geometry, outside Obsidian. Run: node tests/test_brain.js
'use strict'
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, '..', 'obsidian', 'graphcraft-brain', 'main.js'), 'utf8')
const mod = { exports: {} }
new Function('require', 'module', src)(() => ({ Plugin: class {}, ItemView: class {} }), mod)
const { brainCloud, place, project } = mod.exports

const cloud = brainCloud(4000)
assert.strictEqual(cloud.length, 4000)
assert.deepStrictEqual(brainCloud(50), brainCloud(50), 'the same brain every time')
assert(cloud.every(p => Math.abs(p.x) < 2 && Math.abs(p.y) < 2 && Math.abs(p.z) < 2), 'inside its box')

const nodes = []
for (const [proj, count] of [['big', 300], ['mid', 60], ['small', 5]])
  for (let i = 0; i < count; i++) nodes.push({ project: proj })
place(nodes, cloud)
assert(nodes.every(n => Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.z)), 'every memory placed')
const spots = new Set(nodes.map(n => `${n.x},${n.y},${n.z}`))
assert.strictEqual(spots.size, nodes.length, 'no two memories on one point')
const centre = proj => {
  const m = nodes.filter(n => n.project === proj)
  return ['x', 'y', 'z'].map(k => m.reduce((s, n) => s + n[k], 0) / m.length)
}
const [a, b] = [centre('mid'), centre('small')]
assert(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) > 0.5, 'projects get regions of their own')

const view = { yaw: 0, pitch: 0, dist: 4, scale: 200, cx: 100, cy: 50 }
const s = project({ x: 0, y: 0, z: 0 }, view)
assert.deepStrictEqual([s.sx, s.sy], [100, 50], 'the centre projects to the middle')
// Obsidian calls these on every view itself; a method of ours with one of these names breaks the view (load() did).
const OBSIDIAN = ['load', 'unload', 'onload', 'onunload', 'onOpen', 'onClose', 'open', 'close', 'setState', 'getState',
  'onResize', 'onPaneMenu', 'getEphemeralState', 'setEphemeralState', 'register', 'registerEvent', 'registerDomEvent',
  'registerInterval', 'addChild', 'removeChild', 'addAction', 'focus']
const mine = Object.getOwnPropertyNames(mod.exports.BrainView.prototype).filter(m => OBSIDIAN.includes(m))
assert.deepStrictEqual(mine.sort(), ['onClose', 'onOpen'], `BrainView must not replace Obsidian's ${mine}`)
console.log('OK')
