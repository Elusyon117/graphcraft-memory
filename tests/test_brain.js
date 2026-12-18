// The memory black hole's geometry, outside Obsidian. Run: node tests/test_brain.js
'use strict'
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, '..', 'obsidian', 'graphcraft-brain', 'main.js'), 'utf8')
const mod = { exports: {} }
new Function('require', 'module', src)(() => ({ Plugin: class {}, ItemView: class {} }), mod)
const { diskCloud, place, project } = mod.exports

const disk = diskCloud(3000)
assert.strictEqual(disk.length, 3000)
assert.deepStrictEqual(diskCloud(50), diskCloud(50), 'the same disk every time')
assert(disk.every(p => p.r >= 0.5 && p.r <= 2.01 && Math.abs(p.y) < 0.2), 'a flat disk outside the hole')
assert(disk.filter(p => p.r < 1).length > disk.filter(p => p.r > 1.5).length, 'denser toward the hole')

const nodes = []
for (const [proj, count] of [['big', 300], ['mid', 60], ['small', 5]])
  for (let i = 0; i < count; i++) nodes.push({ project: proj })
const user = { project: 'big', center: true }
nodes.push(user)
const rings = place(nodes)
assert(nodes.every(n => Number.isFinite(n.r) && Number.isFinite(n.a) && Number.isFinite(n.y)), 'every memory placed')
assert.deepStrictEqual([...rings.keys()], ['big', 'mid', 'small'], 'biggest project nearest the hole')
assert.deepStrictEqual([user.r, user.y], [0, 0], 'the User at the centre of the hole, in no ring')
const band = proj => nodes.filter(n => n.project === proj && !n.center).map(n => n.r)
assert(Math.max(...band('big')) < Math.min(...band('mid')), 'each project its own ring, apart from the next')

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
