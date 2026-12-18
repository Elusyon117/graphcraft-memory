// The memory galaxy's layout, outside Obsidian. Run: node tests/test_brain.js
'use strict'
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, '..', 'obsidian', 'graphcraft-brain', 'main.js'), 'utf8')
const mod = { exports: {} }
new Function('require', 'module', src)(() => ({ Plugin: class {}, ItemView: class {}, setIcon: () => {} }), mod)
const { galaxyStars, placeSystems, placeSystem, groupOf, project } = mod.exports

const stars = galaxyStars(2000)
assert.strictEqual(stars.length, 2000)
assert.deepStrictEqual(galaxyStars(40), galaxyStars(40), 'the same galaxy every time')
assert(stars.filter(s => s.r < 1).length > 200, 'a bright core')

// Systems: biggest nearest the core, on the arms.
const systems = [{ name: 'big' }, { name: 'mid' }, { name: 'small' }]
placeSystems(systems)
assert(systems.every((s, i) => i === 0 || s.r > systems[i - 1].r), 'biggest project nearest the core')

// Kinds to bodies.
assert.deepStrictEqual(['decision', 'problem', 'file', 'concept', 'tool', 'preference', 'person', 'project'].map(groupOf),
  ['decisions', 'problems', 'files', 'tools', 'tools', 'people', 'people', 'projects'])

// A solar system, uncluttered: the most linked memory is a planet with its links as moons; the rest bundled by kind;
// only files and strays in the belt.
const n = (name, kind) => ({ name, kind, deg: 0 })
const hub = n('Book of Dragons', 'mod'), sub = n('newmods', 'project')
const moons = [n('Dragon perks', 'decision'), n('Savage dragons', 'decision'), n('Steering', 'problem')]
const others = [n('d1', 'decision'), n('d2', 'decision'), n('d3', 'decision')]
const files = [n('a.py', 'file'), n('b.py', 'file')]
const members = [hub, sub, ...moons, ...others, ...files]
const links = new Map()
const link = (a, b) => { for (const [x, y] of [[a, b], [b, a]]) { if (!links.has(x)) links.set(x, new Set()); links.get(x).add(y); x.deg++ } }
for (const m of moons) link(hub, m)
const sys = { name: 'Minecraft', members, sunR: 0.3 }
placeSystem(sys, links)
const planetNames = sys.planets.map(p => p.name)
assert(planetNames.includes('Book of Dragons') && planetNames.includes('newmods'), 'a topic and a project inside it are planets')
assert.deepStrictEqual(hub.moons.map(m => m.name).sort(), moons.map(m => m.name).sort(), 'its links are its moons')
assert(moons.every(m => m.host === hub))
const bundle = sys.planets.find(p => p.virtual)
assert.strictEqual(bundle.name, 'Other decisions', 'unlinked memories are bundled by kind')
assert.deepStrictEqual(bundle.moons.map(m => m.name), ['d1', 'd2', 'd3'])
assert(files.every(f => f.belt), 'files float in the belt')
assert(sys.planets.every((p, i) => i === 0 || p.orbit > sys.planets[i - 1].orbit), 'each planet its own orbit')
assert(sys.reach > Math.max(...sys.planets.map(p => p.orbit)), 'the view fits the whole system')

const view = { yaw: 0, pitch: 0, dist: 14, scale: 80, cx: 100, cy: 50, px: 7, py: -3 }
const s = project({ x: 0, y: 0, z: 0 }, view)
assert.deepStrictEqual([s.sx, s.sy], [107, 47], 'the centre projects to the middle, moved by the pan')

// Obsidian calls these on every view itself; a method of ours with one of these names breaks the view (load() did).
const OBSIDIAN = ['load', 'unload', 'onload', 'onunload', 'onOpen', 'onClose', 'open', 'close', 'setState', 'getState',
  'onResize', 'onPaneMenu', 'getEphemeralState', 'setEphemeralState', 'register', 'registerEvent', 'registerDomEvent',
  'registerInterval', 'addChild', 'removeChild', 'addAction', 'focus']
const mine = Object.getOwnPropertyNames(mod.exports.BrainView.prototype).filter(m => OBSIDIAN.includes(m))
assert.deepStrictEqual(mine.sort(), ['onClose', 'onOpen'], `the view must not replace Obsidian's ${mine}`)
console.log('OK')
