// The memory black hole's geometry, outside Obsidian. Run: node tests/test_brain.js
'use strict'
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, '..', 'obsidian', 'graphcraft-brain', 'main.js'), 'utf8')
const mod = { exports: {} }
new Function('require', 'module', src)(() => ({ Plugin: class {}, ItemView: class {} }), mod)
const { diskCloud, place, project, at } = mod.exports

const disk = diskCloud(3000)
assert.strictEqual(disk.length, 3000)
assert.deepStrictEqual(diskCloud(50), diskCloud(50), 'the same disk every time')
assert(disk.every(p => p.r >= 0.5 && p.r <= 2.01 && Math.abs(p.y) < 0.2), 'a flat disk outside the hole')
assert(disk.filter(p => p.r < 1).length > disk.filter(p => p.r > 1.5).length, 'denser toward the hole')

const nodes = []
const sizes = [['big', 300], ['mid', 60], ['rock', 12], ['a', 2], ['b', 2], ['c', 1], ['d', 1], ['e', 1]]
for (const [proj, count] of sizes) for (let i = 0; i < count; i++) nodes.push({ project: proj })
const user = { project: 'big', center: true }
nodes.push(user)
const planets = place(nodes)
assert.deepStrictEqual([...planets.keys()], sizes.map(s => s[0]), 'one planet per project, biggest first')
assert(nodes.every(n => n.center || [n.lr, n.la, n.ly].every(Number.isFinite)), 'every memory a moon of its planet')
assert(nodes.filter(n => !n.center).every(n => planets.get(n.project) === n.planet), 'moons go round their own planet')
assert.strictEqual(at(user).x + at(user).y + at(user).z, 0, 'the User at the centre of the hole')
const ps = [...planets.values()]
assert(ps.every((p, i) => i === 0 || p.size <= ps[i - 1].size), 'a bigger project makes a bigger planet')
assert.deepStrictEqual(ps.map(p => mod.exports.planetLook(p.count, p.name).type),
  ['ringed', 'gas', 'rocky', 'icy', 'icy', 'icy', 'icy', 'icy'], 'the kind of planet follows its size')
// Planets never touch: on different orbits their clouds stay apart; on one orbit they keep their spacing.
for (const p of ps) for (const q of ps) {
  if (p === q) continue
  if (p.r === q.r) {
    const apart = 2 * p.r * Math.abs(Math.sin((p.a - q.a) / 2))
    assert(apart > p.cloud + q.cloud, `${p.name} and ${q.name} share an orbit too closely`)
  } else assert(Math.abs(p.r - q.r) > p.cloud + q.cloud, `${p.name} and ${q.name} orbits overlap`)
}
assert(ps.some((p, i) => ps.some((q, j) => i !== j && p.r === q.r)), 'small planets share orbits')

const view = { yaw: 0, pitch: 0, dist: 6, scale: 200, cx: 100, cy: 50 }
const s = project({ x: 0, y: 0, z: 0 }, view)
assert.deepStrictEqual([s.sx, s.sy], [100, 50], 'the centre projects to the middle')

// Obsidian calls these on every view itself; a method of ours with one of these names breaks the view (load() did).
const OBSIDIAN = ['load', 'unload', 'onload', 'onunload', 'onOpen', 'onClose', 'open', 'close', 'setState', 'getState',
  'onResize', 'onPaneMenu', 'getEphemeralState', 'setEphemeralState', 'register', 'registerEvent', 'registerDomEvent',
  'registerInterval', 'addChild', 'removeChild', 'addAction', 'focus']
const mine = Object.getOwnPropertyNames(mod.exports.BrainView.prototype).filter(m => OBSIDIAN.includes(m))
assert.deepStrictEqual(mine.sort(), ['onClose', 'onOpen'], `the view must not replace Obsidian's ${mine}`)
console.log('OK')
