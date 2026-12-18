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

// A solar system: every memory placed; a concept linked to a decision is its moon; files in one belt.
const n = (name, kind, deg = 1) => ({ name, kind, deg })
const dec = n('Linked layer', 'decision', 5), prob = n('Sit crash', 'problem', 3), sub = n('newmods', 'project', 4)
const moon = n('Zone Kit', 'concept'), lonely = n('Stray idea', 'concept')
const files = [n('a.py', 'file'), n('b.py', 'file')], pref = n('Short replies', 'preference')
const members = [dec, prob, sub, moon, lonely, ...files, pref]
const links = new Map([[moon, new Set([dec])], [dec, new Set([moon])]])
const sys = { name: 'Campfires', members, sunR: 0.3 }
placeSystem(sys, links)
assert.strictEqual(moon.host, dec, 'a concept linked to a decision orbits it as a moon')
assert(dec.moons.includes(moon))
assert.strictEqual(lonely.host, undefined, 'a concept linked to no planet is a small body of its own')
assert(members.every(m => m.host || Number.isFinite(m.orbit)), 'every memory placed')
assert.strictEqual(sub.look, 'ringed')
assert(files.every(f => f.look === 'asteroid' && Math.abs(f.orbit - files[0].orbit) < 0.4), 'files in one belt')
assert(pref.orbit > files[0].orbit && pref.orbit > dec.orbit, 'preferences far out')
assert(sys.reach > pref.orbit, 'the view fits the whole system')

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
