// graphcraft brain: the vault's memories as a galaxy. Written into the vault by graph/vault.py; plain JavaScript, no
// build step and no network. The User is the galaxy's bright core; each project is a star system on its spiral arms,
// sized by how many memories it holds. Click one and the view flies into its solar system: the project is the sun,
// decisions are planets, problems red planets (pulsing while open), files an asteroid belt, tools and concepts moons of
// what they belong to, preferences and people small icy bodies far out, and a project put inside it a ringed planet.
// Data comes from Obsidian itself: notes, their `kind`, `project` and `status`, and their links.
'use strict'
const { Plugin, ItemView, setIcon } = require('obsidian')

const VIEW = 'graphcraft-brain'
const STARS = 22000 // dots of the galaxy's disk and bulge
const FIELD = 420 // foreground stars
const GALAXY_ROLL = -0.42 // the disk leans on the screen, as galaxies are seen
const MAX_LABELS = 14
const FALLBACK = '#9aa0aa'
const KINDS = [ // what each kind of memory is in a solar system, for the legend and the filters
  { key: 'decisions', label: 'Decisions', body: 'purple', kinds: ['decision'] },
  { key: 'problems', label: 'Problems', body: 'red while open (pulsing), green once fixed', kinds: ['problem', 'crash_family'] },
  { key: 'files', label: 'Files', body: 'grey', kinds: ['file', 'asset'] },
  { key: 'tools', label: 'Tools, mods and concepts', body: 'amber, grey, green', kinds: [] },
  { key: 'people', label: 'Preferences and people', body: 'pink, blue', kinds: ['preference', 'person'] },
  { key: 'projects', label: 'Projects inside it', body: 'a planet of their own', kinds: ['project'] },
]
const groupOf = kind => (KINDS.find(k => k.kinds.includes(kind)) || KINDS[3]).key

function rng(seed) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}
function hash(text) {
  let h = 2166136261
  for (const ch of String(text)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  return h >>> 0
}
const hsl = (h, s, l, a = 1) => `hsla(${h},${s}%,${l}%,${a})`
function hexA(hex, a) {
  const v = parseInt((hex || FALLBACK).slice(1), 16)
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a.toFixed(3)})`
}

// ---- the galaxy, drawn as dots like a real spiral seen at an angle: a warm bulge, two arms of blue-white stars with
// dark dust lanes between them, and a field of yellow and blue foreground stars. Each project is a star system on an arm.
function galaxyStars(n) {
  const r = rng(3), pts = []
  const gauss = () => (r() + r() + r() + r() - 2) / 2
  while (pts.length < n) {
    const kind = r()
    if (kind < 0.24) { // the bulge: dense, warm, round
      const rad = Math.abs(gauss()) * 1.3, a = r() * Math.PI * 2
      pts.push({ r: rad, a, y: gauss() * 0.4 * Math.max(0.2, 1 - rad / 1.3), size: 0.7 + r() * 0.9, col: [255, 226 - rad * 25, 170 - rad * 35], al: 0.18 + 0.3 * (1 - Math.min(1, rad / 1.3)), tw: r() * 6.28 })
      continue
    }
    // The disk: exponential in radius, crowded round two log-spiral arms.
    const rad = 0.9 + Math.pow(r(), 0.85) * 5.3 // spread over the whole disk, thinning a little outward
    const arm = r() < 0.5 ? 0 : Math.PI
    const between = r() < 0.38 // the disk between the arms is full of stars too, only fainter
    const spread = gauss() * (0.6 + 0.05 * rad) / Math.max(0.8, rad * 0.3)
    const a = between ? r() * Math.PI * 2 : arm + Math.log(rad) * 2.4 + spread
    const lane = Math.abs(Math.sin((a - Math.log(rad) * 2.4 - 0.55) )) // trailing each arm, a darker dust lane
    if (rad > 1 && lane < 0.18 && r() < 0.75) continue
    const dim = between ? 0.55 : 1
    const t = Math.min(1, rad / 5), blue = r() < 0.6 + 0.3 * t
    const col = blue ? [175 + 40 * r(), 195 + 40 * r(), 255] : [255, 215 + 30 * r(), 160 + 40 * r()]
    pts.push({ r: rad, a, y: gauss() * 0.06, size: 0.6 + r() * (blue ? 1.2 : 0.8), col, al: dim * (0.1 + 0.32 * Math.min(1, rad / 2.5) * (1 - t * 0.5)) * (0.4 + r() * 0.6), tw: r() * 6.28 })
  }
  return pts
}

// Foreground stars, fixed on the screen: mostly small yellow dots, a few blue ones, now and then a bright one with a halo.
function fieldStars(n) {
  const r = rng(9), out = []
  for (let i = 0; i < n; i++) {
    const blue = r() < 0.18
    out.push({ x: r(), y: r(), size: 0.8 + r() * (blue ? 1.6 : 1.2), col: blue ? [150, 185, 255] : [255, 200, 90], bright: r() < 0.02, tw: r() * 6.28 })
  }
  return out
}

// Systems on the arms, biggest nearest the core, alternating arms.
function placeSystems(systems) {
  systems.forEach((s, i) => {
    s.r = 1.3 + i * (4.2 / Math.max(1, systems.length))
    s.a = (i % 2 ? Math.PI : 0) + Math.log(s.r) * 2.4
    s.y = 0
  })
}

// ---- a solar system, uncluttered: its memories bundled by topic. The most linked memories become planets and take
// the memories linked to them as moons; what is linked to no planet floats in the asteroid belt.
const MAX_PLANETS = 10 // topics; the kind bundles come on top
const MIN_MOONS = 2 // a memory needs this many of its own to be a planet
function planetLook(moons, name) {
  const h = hash(name)
  const type = moons >= 20 ? 'ringed' : moons >= 8 ? 'gas' : moons >= 3 ? 'rocky' : 'icy'
  return { type, hue: type === 'icy' ? 190 + (h % 40) : h % 360, bands: 4 + (h % 4), tilt: ((h >> 8) % 30 - 15) / 100, seed: h }
}

function placeSystem(sys, links) {
  const r = rng(hash(sys.name))
  const inSys = new Set(sys.members)
  const near = n => [...(links.get(n) || [])].filter(m => inSys.has(m))
  const deg = new Map(sys.members.map(n => [n, near(n).length]))
  const planets = [], moonOf = new Map()
  const order = [...sys.members].sort((a, b) => (b.kind === 'project') - (a.kind === 'project') || deg.get(b) - deg.get(a) || a.name.localeCompare(b.name))
  for (const c of order) { // a project put inside this one is always a planet; then topics, busiest first
    if (planets.length >= MAX_PLANETS || moonOf.has(c)) continue
    const free = near(c).filter(m => !moonOf.has(m) && !planets.includes(m))
    if (c.kind !== 'project' && free.length < MIN_MOONS) continue
    planets.push(c)
    for (const m of free) moonOf.set(m, c)
  }
  for (const n of sys.members) { // a memory still loose joins a planet it is linked to
    if (planets.includes(n) || moonOf.has(n)) continue
    const host = near(n).find(m => planets.includes(m))
    if (host) moonOf.set(n, host)
  }
  for (const n of sys.members) { delete n.host; delete n.belt; n.isPlanet = false; n.moons = [] }
  for (const [m, host] of moonOf) host.moons.push(m)
  // What links to no topic is bundled by kind ("Other decisions", ...), so the belt keeps only files and a few strays.
  const loose = sys.members.filter(n => !planets.includes(n) && !moonOf.has(n))
  for (const k of KINDS) {
    if (k.key === 'files' || k.key === 'projects') continue
    const these = loose.filter(n => groupOf(n.kind) === k.key)
    if (these.length < 3) continue
    const group = { name: `Other ${k.label.toLowerCase()}`, kind: k.kinds[0] || 'concept', virtual: true, deg: 0, color: these[0].color,
      project: sys.name, system: sys, moons: these, status: '' }
    planets.push(group)
    for (const m of these) moonOf.set(m, group)
  }
  planets.sort((a, b) => b.moons.length - a.moons.length)
  const most = Math.max(1, ...planets.map(p => p.moons.length))
  const belt = sys.members.filter(n => !planets.includes(n) && !moonOf.has(n))
  sys.groups = planets.filter(p => p.virtual)
  // Orbits from the sun out, far enough apart that moon clouds never touch; the belt halfway out.
  let edge = sys.sunR * 2.4
  const half = Math.ceil(planets.length / 2)
  planets.forEach((p, i) => {
    if (i === half) { sys.belt = { from: edge + 0.15, to: edge + 0.55 + 0.006 * belt.length }; edge = sys.belt.to + 0.15 }
    const size = 0.1 + 0.11 * Math.sqrt(p.moons.length / most)
    const cloud = size * 1.5 + 0.05 + 0.012 * Math.sqrt(p.moons.length)
    Object.assign(p, { isPlanet: true, size, cloud, orbit: edge + cloud, a: i * 2.39996 + r(), y: 0, look: planetLook(p.moons.length, p.name) })
    edge = p.orbit + cloud + 0.12
    p.moons.forEach(m => Object.assign(m, { host: p, lr: size * 1.35 + Math.sqrt(r()) * (cloud - size * 1.35), la: r() * Math.PI * 2, ly: (r() - 0.5) * size * 0.6 }))
  })
  if (!sys.belt) { sys.belt = { from: edge + 0.15, to: edge + 0.55 + 0.006 * belt.length }; edge = sys.belt.to + 0.15 }
  for (const n of belt) Object.assign(n, { belt: true, orbit: sys.belt.from + r() * (sys.belt.to - sys.belt.from), a: r() * Math.PI * 2, y: (r() - 0.5) * 0.05 })
  sys.planets = planets
  sys.dust = Array.from({ length: 700 }, () => ({ orbit: sys.belt.from + r() * (sys.belt.to - sys.belt.from), a: r() * Math.PI * 2, y: (r() - 0.5) * 0.06, size: 0.6 + r() * 1.1 }))
  sys.reach = edge + 0.1
}

// Kepler: inner orbits turn faster.
const speed = (r, unit) => 0.25 / Math.pow(Math.max(0.3, r / unit), 1.5)

function project(p, view) { // rotate (yaw, then pitch), perspective, roll on the screen, pan
  const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch)
  const x1 = p.x * cy + p.z * sy, z1 = -p.x * sy + p.z * cy
  const y2 = p.y * cp - z1 * sp, z2 = p.y * sp + z1 * cp
  const f = view.dist / (view.dist - z2)
  let dx = x1 * f * view.scale, dy = -y2 * f * view.scale
  if (view.roll) { const c = Math.cos(view.roll), s = Math.sin(view.roll); [dx, dy] = [dx * c - dy * s, dx * s + dy * c] }
  return { sx: view.cx + view.px + dx, sy: view.cy + view.py + dy, depth: z2, f }
}
const polar = (r, a, y = 0) => ({ x: r * Math.cos(a), y, z: r * Math.sin(a) })

// A planet the way the black hole drew them: bands on giants, craters on rock, ice; lit from its sun.
function drawPlanet(g, x, y, R, L, light, pitch, dim) {
  const lx = light.sx - x, ly = light.sy - y, ll = Math.hypot(lx, ly) || 1
  const ringRx = R * 2.1, ringRy = ringRx * Math.max(0.12, Math.abs(Math.sin(pitch)))
  const ring = (from, to) => {
    g.strokeStyle = hsl(L.hue + 30, 45, 72, dim ? 0.12 : 0.55)
    g.lineWidth = Math.max(1.5, R * 0.18)
    g.beginPath(); g.ellipse(x, y, ringRx, ringRy, L.tilt, from, to); g.stroke()
    g.lineWidth = 1
  }
  if (L.type === 'ringed') ring(Math.PI, Math.PI * 2)
  g.save()
  g.globalAlpha *= dim ? 0.3 : 1
  g.beginPath(); g.arc(x, y, R, 0, Math.PI * 2); g.clip()
  g.fillStyle = L.type === 'icy' ? hsl(L.hue, 35, 78) : L.type === 'rocky' ? hsl(L.hue, 28, 46) : hsl(L.hue, 55, 52)
  g.fillRect(x - R, y - R, R * 2, R * 2)
  const rr = rng(L.seed)
  if (L.type === 'ringed' || L.type === 'gas') {
    for (let i = 0; i < L.bands * 2; i++) {
      const by = y - R + (i + rr() * 0.6) * (R * 2) / (L.bands * 2)
      g.fillStyle = hsl(L.hue + (rr() - 0.5) * 40, 50, 35 + rr() * 35, 0.45)
      g.fillRect(x - R, by, R * 2, R * (0.12 + rr() * 0.22))
    }
  } else {
    for (let i = 0; i < (L.type === 'rocky' ? 6 : 3); i++) {
      const a = rr() * Math.PI * 2, d = rr() * R * 0.75, cr = R * (0.08 + rr() * 0.16)
      g.fillStyle = L.type === 'rocky' ? 'rgba(0,0,0,0.28)' : 'rgba(80,110,140,0.25)'
      g.beginPath(); g.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, cr, 0, Math.PI * 2); g.fill()
    }
  }
  const shade = g.createRadialGradient(x + lx / ll * R * 0.5, y + ly / ll * R * 0.5, R * 0.1, x, y, R * 1.15)
  shade.addColorStop(0, 'rgba(255,240,220,0.35)')
  shade.addColorStop(0.55, 'rgba(0,0,0,0)')
  shade.addColorStop(1, 'rgba(0,0,0,0.85)')
  g.fillStyle = shade
  g.fillRect(x - R, y - R, R * 2, R * 2)
  g.restore()
  if (L.type === 'ringed') ring(0, Math.PI)
}

// ---- the view
class BrainView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf)
    this.plugin = plugin
    this.view = { yaw: 0, pitch: 0.34, dist: 14, scale: 80, cx: 0, cy: 0, px: 0, py: 0 }
    this.nodes = []
    this.systems = []
    this.sys = null // the solar system shown, or null for the galaxy
    this.hover = null
    this.selected = null
    this.hidden = new Set()
    this.onlyOpen = false
    this.last = 0
    this.t = 0
    this.trans = null // a flight between the galaxy and a system
  }
  getViewType() { return VIEW }
  getDisplayText() { return 'Memory galaxy' }
  getIcon() { return 'sparkles' }

  async onOpen() {
    const root = this.contentEl
    root.empty()
    root.addClass('gcb-root')
    this.canvas = root.createEl('canvas')
    // Top: the trail (Galaxy › project) and the search, which suggests names as you type.
    const top = root.createDiv({ cls: 'gcb-top' })
    this.trail = top.createDiv({ cls: 'gcb-trail' })
    this.search = top.createEl('input', { cls: 'gcb-search', attr: { type: 'search', placeholder: 'Find a memory', list: 'gcb-names' } })
    this.names = top.createEl('datalist', { attr: { id: 'gcb-names' } })
    // Right: what is selected; bottom left: the legend and filters; top right: pause, speed, reset.
    this.panel = root.createDiv({ cls: 'gcb-panel' })
    this.panel.hide()
    this.list = root.createDiv({ cls: 'gcb-projects' })
    this.legend = root.createDiv({ cls: 'gcb-legend' })
    const ctl = root.createDiv({ cls: 'gcb-controls' })
    this.paused = this.app.loadLocalStorage('graphcraft-brain-paused') === 'yes'
    this.pauseBtn = ctl.createEl('button', { cls: 'gcb-btn' })
    this.registerDomEvent(this.pauseBtn, 'click', () => {
      this.paused = !this.paused
      this.app.saveLocalStorage('graphcraft-brain-paused', this.paused ? 'yes' : null) // remembered per vault
      this.showPause()
    })
    this.showPause()
    this.speed = Number(this.app.loadLocalStorage('graphcraft-brain-speed') || 1)
    const sp = ctl.createEl('input', { cls: 'gcb-speed', attr: { type: 'range', min: '0.2', max: '4', step: '0.1', 'aria-label': 'Orbit speed', title: 'Orbit speed' } })
    sp.value = String(this.speed)
    this.registerDomEvent(sp, 'input', () => { this.speed = Number(sp.value); this.app.saveLocalStorage('graphcraft-brain-speed', sp.value) })
    const reset = ctl.createEl('button', { cls: 'gcb-btn', text: 'Reset view' })
    this.registerDomEvent(reset, 'click', () => this.resetView())
    this.info = root.createDiv({ cls: 'gcb-info' })
    this.stars = galaxyStars(STARS)
    this.field = fieldStars(FIELD)
    this.rebuild()
    this.registerEvent(this.app.metadataCache.on('resolved', () => this.rebuildSoon()))
    this.wire()
    const tick = (now) => {
      this.raf = requestAnimationFrame(tick)
      const dt = this.last ? Math.min(0.05, (now - this.last) / 1000) : 0
      this.last = now
      if (this.canvas.isShown()) this.draw(dt)
    }
    this.raf = requestAnimationFrame(tick)
  }

  showPause() {
    this.pauseBtn.setText(this.paused ? '▶ Spin' : '❚❚ Pause')
    this.pauseBtn.setAttr('aria-label', this.paused ? 'Start the orbits again' : 'Stop the orbits')
  }

  async onClose() { cancelAnimationFrame(this.raf); clearTimeout(this.pending) }

  // Not load/reload: Obsidian's views have their own load(), which it calls before onOpen.
  rebuildSoon() {
    clearTimeout(this.pending)
    this.pending = setTimeout(() => this.rebuild(), 800) // many notes change at once after an export
  }

  rebuild() {
    const colors = this.plugin.colors || {}
    const byPath = new Map()
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter || {}
      if (fm.generated && (f.basename === 'Home' || fm.kind === 'guide' || fm.kind === 'session')) continue // not memories
      const kind = String(fm.kind || 'note').toLowerCase()
      byPath.set(f.path, {
        path: f.path, name: f.basename, kind, deg: 0, status: String(fm.status || ''),
        project: fm.generated ? String(fm.project || 'Shared') : 'Your notes',
        color: colors[kind] || (fm.generated ? FALLBACK : '#e8e8ea'),
        center: !!fm.generated && kind === 'person' && f.basename === 'User', // the galaxy's core
      })
    }
    const links = new Map()
    let count = 0
    for (const [src, dsts] of Object.entries(this.app.metadataCache.resolvedLinks)) {
      const a = byPath.get(src)
      if (!a) continue
      for (const dst of Object.keys(dsts)) {
        const b = byPath.get(dst)
        if (!b || b === a) continue
        if (!links.has(a)) links.set(a, new Set())
        if (!links.has(b)) links.set(b, new Set())
        if (!links.get(a).has(b)) { links.get(a).add(b); links.get(b).add(a); a.deg++; b.deg++; count++ }
      }
    }
    this.links = links
    this.nodes = [...byPath.values()]
    this.center = this.nodes.find(n => n.center) || null
    // A system per project; its sun is the project's own note (when it has one).
    const groups = new Map()
    for (const n of this.nodes) {
      if (n.center) continue
      if (!groups.has(n.project)) groups.set(n.project, [])
      groups.get(n.project).push(n)
    }
    const old = new Map(this.systems.map(s => [s.name, s]))
    this.systems = [...groups].map(([name, all]) => {
      const sun = all.find(n => n.kind === 'project' && n.name === name) || null
      const members = all.filter(n => n !== sun)
      const h = hash(name)
      return { name, sun, members, count: members.length, hue: h % 360, sunR: 0.26 + 0.18 * Math.sqrt(members.length / 400) }
    }).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    placeSystems(this.systems)
    for (const s of this.systems) {
      if (old.has(s.name)) s.a = old.get(s.name).a // keep where it was: no jump on a rebuild
      placeSystem(s, links)
      if (s.sun) s.sun.system = s
      for (const n of s.members) n.system = s
    }
    if (this.sys) this.sys = this.systems.find(s => s.name === this.sys.name) || null
    if (this.selected && !this.nodes.includes(this.selected)) this.selected = null
    this.names.empty()
    for (const n of [...this.nodes].sort((a, b) => a.name.localeCompare(b.name))) this.names.createEl('option', { attr: { value: n.name } })
    this.info.setText(`${this.nodes.length} memories · ${count} links · left-drag to tilt · right-drag to move · wheel to zoom · Esc to go back`)
    this.drawList()
    this.drawLegend()
    this.drawTrail()
  }

  // ---- the panels
  drawList() {
    this.list.empty()
    this.list.createDiv({ cls: 'gcb-projects-head', text: 'Projects' })
    const row = (label, count, on, click, hue) => {
      const b = this.list.createEl('button', { cls: 'gcb-project' + (on ? ' is-on' : '') })
      const dot = b.createSpan({ cls: 'gcb-project-dot' })
      dot.style.background = hue === undefined ? '#fff3c4' : `hsl(${hue},70%,62%)`
      b.createSpan({ cls: 'gcb-project-name', text: label })
      if (count !== '') b.createSpan({ cls: 'gcb-project-count', text: String(count) })
      b.addEventListener('click', click)
    }
    row('The galaxy', '', !this.sys, () => this.goGalaxy())
    for (const s of this.systems) row(s.name, s.count, this.sys === s, () => this.goSystem(s), s.hue)
  }

  drawLegend() {
    this.legend.empty()
    this.legend.createDiv({ cls: 'gcb-legend-head', text: this.sys ? 'In a solar system' : 'The galaxy' })
    if (!this.sys) {
      this.legend.createDiv({ cls: 'gcb-legend-row', text: 'The bright core is you. Each star is a project, brighter with more memories: click one to fly into its solar system.' })
      return
    }
    this.legend.createDiv({ cls: 'gcb-legend-row', text: 'Planets are topics: a memory, with the memories linked to it as its moons. The dotted belt holds memories on their own. Dots take their kind\'s colour:' })
    for (const k of KINDS) {
      const r = this.legend.createEl('label', { cls: 'gcb-legend-row' })
      const box = r.createEl('input', { attr: { type: 'checkbox' } })
      box.checked = !this.hidden.has(k.key)
      box.addEventListener('change', () => { box.checked ? this.hidden.delete(k.key) : this.hidden.add(k.key) })
      r.createSpan({ cls: `gcb-swatch gcb-swatch-${k.key}` })
      r.createSpan({ text: `${k.label}: ${k.body}` })
    }
    const r = this.legend.createEl('label', { cls: 'gcb-legend-row' })
    const box = r.createEl('input', { attr: { type: 'checkbox' } })
    box.checked = this.onlyOpen
    box.addEventListener('change', () => { this.onlyOpen = box.checked })
    r.createSpan({ text: 'Only open problems' })
  }

  drawTrail() {
    this.trail.empty()
    const a = this.trail.createEl('button', { cls: 'gcb-crumb', text: 'Galaxy' })
    a.addEventListener('click', () => this.goGalaxy())
    if (this.sys) {
      this.trail.createSpan({ text: ' › ' })
      this.trail.createSpan({ cls: 'gcb-crumb-here', text: this.sys.name })
    }
  }

  /** What is selected, from its note: kind, project, what it is, and its links (click one to fly to it). */
  async showPanel(n) {
    this.selected = n
    this.panel.empty()
    if (!n) return this.panel.hide()
    this.panel.show()
    const head = this.panel.createDiv({ cls: 'gcb-panel-head' })
    head.createDiv({ cls: 'gcb-panel-kind', text: `${n.kind}${n.status ? ' · ' + n.status : ''} · ${n.center ? 'you' : n.project}` })
    const close = head.createEl('button', { cls: 'gcb-btn gcb-close', attr: { 'aria-label': 'Close' } })
    setIcon(close, 'x')
    close.addEventListener('click', () => this.showPanel(null))
    this.panel.createDiv({ cls: 'gcb-panel-name', text: n.name })
    const what = this.panel.createDiv({ cls: 'gcb-panel-desc' })
    if (n.path) {
      const open = this.panel.createEl('button', { cls: 'gcb-btn', text: 'Open note' })
      open.addEventListener('click', () => this.app.workspace.openLinkText(n.path, '', true))
    } else what.setText(`${n.moons.length} memories of this kind that link to no topic planet here.`)
    const near = [...(n.virtual ? n.moons : this.links.get(n) || [])].sort((a, b) => b.deg - a.deg)
    if (near.length) {
      this.panel.createDiv({ cls: 'gcb-panel-sub', text: `Linked (${near.length})` })
      const ul = this.panel.createDiv({ cls: 'gcb-panel-links' })
      for (const m of near.slice(0, 60)) {
        const b = ul.createEl('button', { cls: 'gcb-link', text: m.name })
        b.addEventListener('click', () => this.goTo(m))
      }
    }
    if (!n.path) return
    try { // the description: the note's first paragraph after its title and trail
      const file = this.app.vault.getAbstractFileByPath(n.path)
      const text = file ? await this.app.vault.cachedRead(file) : ''
      const body = text.replace(/^---[\s\S]*?---\s*/, '').split(/\n\s*\n/).map(t => t.trim())
        .filter(t => t && !t.startsWith('#') && !t.startsWith('[[') && !t.startsWith('*This'))
      if (this.selected === n) what.setText(body[0] && !body[0].startsWith('- ') ? body[0].replace(/\\\[/g, '[') : '')
    } catch { /* the note may be mid-write: the panel shows the rest */ }
  }

  // ---- moving between the galaxy and a system
  goSystem(s) {
    if (!s) return
    this.trans = { from: this.sys, to: s, t: 0 }
    this.sys = s
    Object.assign(this.view, { pitch: 0.55, px: 0, py: 0 }); this.zoomed = false // a system is seen from a little above
    this.drawList(); this.drawLegend(); this.drawTrail()
  }
  goGalaxy() {
    if (!this.sys) return this.resetView()
    this.trans = { from: this.sys, to: null, t: 0 }
    this.sys = null
    Object.assign(this.view, { pitch: 0.34, px: 0, py: 0 }); this.zoomed = false // the galaxy, leaning, as galaxies are seen
    this.drawList(); this.drawLegend(); this.drawTrail()
  }
  goTo(n) { // a memory anywhere: into its system if need be, then select it
    if (n.center) { this.goGalaxy(); return this.showPanel(n) }
    if (n.system && n.system !== this.sys) this.goSystem(n.system)
    this.view.px = 0; this.view.py = 0
    this.showPanel(n)
  }
  resetView() {
    Object.assign(this.view, { yaw: 0, pitch: this.sys ? 0.55 : 0.34, px: 0, py: 0 })
    this.zoomed = false
  }

  wire() {
    const c = this.canvas
    let drag = null
    this.registerDomEvent(c, 'contextmenu', e => e.preventDefault()) // right-drag moves; no menu
    this.registerDomEvent(c, 'pointerdown', e => {
      drag = { x: e.clientX, y: e.clientY, button: e.button, moved: false }
      c.addClass('gcb-drag')
      try { c.setPointerCapture(e.pointerId) } catch { /* a synthetic pointer */ }
    })
    this.registerDomEvent(c, 'pointermove', e => {
      const r = c.getBoundingClientRect()
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true
        if (drag.button === 2 || e.shiftKey) { this.view.px += dx; this.view.py += dy } // right-drag (or shift): move
        else { // left-drag: tilt and turn
          this.view.yaw += dx * 0.007
          this.view.pitch = Math.max(-1.5, Math.min(1.5, this.view.pitch + dy * 0.007))
        }
        drag.x = e.clientX; drag.y = e.clientY
      } else this.hover = this.pick(e.clientX - r.left, e.clientY - r.top)
    })
    this.registerDomEvent(c, 'pointerup', e => {
      c.removeClass('gcb-drag')
      const was = drag
      drag = null
      if (!was || was.moved || was.button !== 0) return
      const r = c.getBoundingClientRect(), hit = this.pick(e.clientX - r.left, e.clientY - r.top)
      if (!hit) return
      if (hit.kind === 'system') this.goSystem(hit.system)
      else this.showPanel(hit)
    })
    this.registerDomEvent(c, 'dblclick', e => {
      const r = c.getBoundingClientRect(), hit = this.pick(e.clientX - r.left, e.clientY - r.top)
      if (hit && hit.path) this.app.workspace.openLinkText(hit.path, '', true) // a double-click opens the note
      else this.goGalaxy()
    })
    this.registerDomEvent(c, 'pointerleave', () => { this.hover = null })
    this.registerDomEvent(c, 'wheel', e => {
      e.preventDefault()
      this.zoomed = true
      this.view.scale = Math.max(10, Math.min(4000, this.view.scale * (e.deltaY < 0 ? 1.12 : 0.89)))
    }, { passive: false })
    this.registerDomEvent(this.contentEl, 'keydown', e => {
      if (e.target === this.search) return
      if (e.key === 'Escape') { this.selected ? this.showPanel(null) : this.goGalaxy() }
      if (e.key === ' ') { this.paused = !this.paused; this.showPause(); e.preventDefault() }
      if (e.key === 'r' || e.key === '0') this.resetView()
      const step = 0.08
      if (e.key === 'ArrowLeft') this.view.yaw -= step
      if (e.key === 'ArrowRight') this.view.yaw += step
      if (e.key === 'ArrowUp') this.view.pitch = Math.max(-1.5, this.view.pitch - step)
      if (e.key === 'ArrowDown') this.view.pitch = Math.min(1.5, this.view.pitch + step)
    })
    this.contentEl.tabIndex = 0
    this.registerDomEvent(this.search, 'change', () => this.find())
    this.registerDomEvent(this.search, 'keydown', e => { if (e.key === 'Enter') this.find() })
  }

  find() {
    const q = this.search.value.trim().toLowerCase()
    const n = q && (this.nodes.find(m => m.name.toLowerCase() === q) || this.nodes.find(m => m.name.toLowerCase().includes(q)))
    if (n) this.goTo(n)
    else if (q) {
      const s = this.systems.find(x => x.name.toLowerCase().includes(q)) // a project's name flies into it
      if (s) this.goSystem(s)
    }
  }

  pick(x, y) { // the nearest drawn thing under the pointer: within its own size, or 10 px for small ones
    let best = null, bd = Infinity
    for (const it of this.drawn || []) {
      const d = (it.sx - x) ** 2 + (it.sy - y) ** 2
      if (d <= Math.max(10, (it.r || 0) + 4) ** 2 && d < bd) { bd = d; best = it.ref }
    }
    return best
  }

  // ---- drawing
  draw(dt) {
    const c = this.canvas, dpr = window.devicePixelRatio || 1
    const w = c.clientWidth, h = c.clientHeight
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
    const g = c.getContext('2d')
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.fillStyle = '#02030a'
    g.fillRect(0, 0, w, h)
    const v = this.view
    v.cx = w / 2 + 110 - (this.selected ? 150 : 0); v.cy = h / 2 + 10 // the project list takes the left, the panel the right
    const step = this.paused ? 0 : dt * this.speed
    this.t += step
    const hold = this.hover || this.selected // orbits hold still while something is pointed at or selected
    // Everything orbits: stars and systems round the core, planets round their sun, moons round their planet.
    for (const p of this.stars) p.a += step * 0.05 / Math.pow(Math.max(0.4, p.r), 1.2)
    if (!hold) {
      for (const s of this.systems) s.a += step * 0.03 / Math.pow(s.r, 1.2)
      if (this.sys) {
        for (const n of this.sys.members) {
          if (n.host) n.la += step * 1.2
          else if (!n.isPlanet) n.a += step * speed(n.orbit, this.sys.sunR * 3)
        }
        for (const p of this.sys.planets) p.a += step * speed(p.orbit, this.sys.sunR * 3)
      }
    }
    if (this.trans) this.trans.t = Math.min(1, this.trans.t + dt / 0.7)
    const tr = this.trans, ease = tr ? 1 - Math.pow(1 - tr.t, 3) : 1
    if (tr && tr.t >= 1) this.trans = null
    const fit = s => Math.min((w - 280) / 2, h * 0.45) / (s ? s.reach : 5.4)
    // Galaxy scale, or system scale; a flight goes between them through the chosen system.
    this.drawn = []
    if (tr) {
      this.baseScale = fit(null)
      const s = tr.to || tr.from, goingIn = !!tr.to
      const k = goingIn ? ease : 1 - ease // 0: galaxy, 1: system
      this.drawGalaxy(g, w, h, fit(null) * (1 + k * 14), s, (1 - k) * (1 - k))
      if (k > 0.05) this.drawSystem(g, s, fit(s) * (0.2 + 0.8 * k), k)
      return
    }
    this.baseScale = fit(null)
    if (!this.zoomed) v.scale = fit(this.sys)
    if (this.sys) this.drawSystem(g, this.sys, v.scale, 1)
    else this.drawGalaxy(g, w, h, v.scale, null, 1)
    this.drawLabels(g)
  }

  /** The galaxy; `toward` and a big scale make the flight into one system. */
  drawGalaxy(g, w, h, scale, toward, alpha) {
    if (alpha <= 0.01) return
    const v = { ...this.view, scale, roll: GALAXY_ROLL }
    if (toward) { // the flight: the chosen system slides to the middle as the view closes in
      const p = project(polar(toward.r, toward.a), { ...v, px: 0, py: 0 })
      const k = scale / this.view.scale - 1
      v.px = (v.cx - p.sx) * Math.min(1, k / 3)
      v.py = (v.cy - p.sy) * Math.min(1, k / 3)
    }
    g.globalAlpha = alpha
    for (const s of this.field) { // the foreground stars, still
      const tw = 0.7 + 0.3 * Math.sin(this.t * 1.5 + s.tw)
      g.fillStyle = `rgba(${s.col[0]},${s.col[1]},${s.col[2]},${0.75 * tw})`
      g.fillRect(s.x * w, s.y * h, s.size, s.size)
      if (s.bright) {
        const halo = g.createRadialGradient(s.x * w, s.y * h, 0, s.x * w, s.y * h, 9)
        halo.addColorStop(0, `rgba(${s.col[0]},${s.col[1]},${s.col[2]},0.8)`)
        halo.addColorStop(1, `rgba(${s.col[0]},${s.col[1]},${s.col[2]},0)`)
        g.fillStyle = halo
        g.fillRect(s.x * w - 9, s.y * h - 9, 18, 18)
      }
    }
    // The glow under the disk, then its dots, added up like light.
    const core = project({ x: 0, y: 0, z: 0 }, v)
    if (!toward) {
      const cr = 6.4 * scale // the whole disk's soft light, the core brightest
      const glow = g.createRadialGradient(core.sx, core.sy, 0, core.sx, core.sy, cr)
      glow.addColorStop(0, 'rgba(255,246,220,0.95)')
      glow.addColorStop(0.05, 'rgba(255,225,165,0.6)')
      glow.addColorStop(0.16, 'rgba(225,195,145,0.28)')
      glow.addColorStop(0.5, 'rgba(130,150,220,0.13)')
      glow.addColorStop(0.85, 'rgba(110,130,210,0.04)')
      glow.addColorStop(1, 'rgba(120,130,200,0)')
      g.fillStyle = glow
      g.save(); g.translate(core.sx, core.sy); g.rotate(GALAXY_ROLL); g.scale(1, Math.max(0.25, Math.abs(Math.sin(v.pitch)) * 0.6 + 0.15))
      g.beginPath(); g.arc(0, 0, cr, 0, Math.PI * 2); g.fill(); g.restore()
    }
    g.globalCompositeOperation = 'lighter'
    for (const p of this.stars) {
      const s = project(polar(p.r, p.a, p.y), v)
      if (s.sx < -5 || s.sy < -5 || s.sx > w + 5 || s.sy > h + 5) continue
      const tw = 0.8 + 0.2 * Math.sin(this.t * 2 + p.tw)
      g.fillStyle = `rgba(${p.col[0] | 0},${p.col[1] | 0},${p.col[2] | 0},${(p.al * tw).toFixed(3)})`
      g.fillRect(s.sx, s.sy, p.size * s.f, p.size * s.f)
    }
    g.globalCompositeOperation = 'source-over'
    if (this.center && !toward) {
      this.drawn.push({ sx: core.sx, sy: core.sy, r: 14, ref: this.center, label: 'YOU', hue: 45, big: 1e7 })
      this.center.s = core
    }
    // The systems: a bright star in the project's colour, sized by its memories.
    const sel = this.selected
    for (const s of this.systems) {
      const p = project(polar(s.r, s.a), v), R = Math.max(2.5, (2.2 + 5 * Math.sqrt(s.count / 400)) * (scale / this.baseScale))
      s.s = p
      const halo = g.createRadialGradient(p.sx, p.sy, 0, p.sx, p.sy, R * 5)
      halo.addColorStop(0, hsl(s.hue, 90, 75, 0.7))
      halo.addColorStop(1, hsl(s.hue, 90, 60, 0))
      g.fillStyle = halo
      g.beginPath(); g.arc(p.sx, p.sy, R * 5, 0, Math.PI * 2); g.fill()
      g.fillStyle = '#ffffff'
      g.fillRect(p.sx - R / 2, p.sy - R / 2, R, R)
      const on = (this.hover?.kind === 'system' && this.hover.system === s) || (sel && sel.system === s)
      if (on) { g.strokeStyle = '#ffffff'; g.beginPath(); g.arc(p.sx, p.sy, R * 2 + 4, 0, Math.PI * 2); g.stroke() }
      if (!toward) {
        const ref = { kind: 'system', system: s, name: s.name }
        if (this.hover?.kind === 'system' && this.hover.system === s) this.hover = ref
        this.drawn.push({ sx: p.sx, sy: p.sy, r: R * 2, ref, label: `${s.name.toUpperCase()} · ${s.count}`, hue: s.hue, big: s.count })
      }
    }
    g.globalAlpha = 1
  }

  /** One solar system: the sun, orbits, topic planets with their moons, the asteroid belt; links of the selected. */
  drawSystem(g, sys, scale, alpha) {
    const v = { ...this.view, scale }
    g.globalAlpha = alpha
    const shown = n => !this.hidden.has(groupOf(n.kind)) && !(this.onlyOpen && groupOf(n.kind) === 'problems' && n.status !== 'open')
    const where = n => n.host ? (() => { const h = polar(n.host.orbit, n.host.a); return { x: h.x + n.lr * Math.cos(n.la), y: n.ly, z: h.z + n.lr * Math.sin(n.la) } })()
      : polar(n.orbit, n.a, n.y)
    const ellipse = (o, style) => {
      g.strokeStyle = style
      g.beginPath()
      for (let i = 0; i <= 90; i++) {
        const s = project(polar(o, (i / 90) * Math.PI * 2), v)
        i ? g.lineTo(s.sx, s.sy) : g.moveTo(s.sx, s.sy)
      }
      g.stroke()
    }
    for (const p of sys.planets) ellipse(p.orbit, 'rgba(255,255,255,0.07)')
    // The sun.
    const sun = project({ x: 0, y: 0, z: 0 }, v), R = sys.sunR * scale * sun.f
    const glow = g.createRadialGradient(sun.sx, sun.sy, R * 0.5, sun.sx, sun.sy, R * 3.4)
    glow.addColorStop(0, hsl(sys.hue, 90, 72, 0.65))
    glow.addColorStop(1, hsl(sys.hue, 90, 55, 0))
    g.fillStyle = glow
    g.beginPath(); g.arc(sun.sx, sun.sy, R * 3.4, 0, Math.PI * 2); g.fill()
    g.fillStyle = hsl(sys.hue, 80, 88)
    g.beginPath(); g.arc(sun.sx, sun.sy, R, 0, Math.PI * 2); g.fill()
    if (sys.sun && alpha > 0.9) {
      sys.sun.s = sun
      this.drawn.push({ sx: sun.sx, sy: sun.sy, r: R, ref: sys.sun, label: `${sys.name.toUpperCase()} · ${sys.count}`, hue: sys.hue, big: 1e6 })
    }
    // The asteroid belt: dust, and the memories that belong to no topic.
    g.globalCompositeOperation = 'lighter'
    for (const d of sys.dust) {
      const s = project(polar(d.orbit, d.a, d.y), v)
      g.fillStyle = 'rgba(170,155,130,0.35)'
      g.fillRect(s.sx, s.sy, d.size * s.f, d.size * s.f)
    }
    g.globalCompositeOperation = 'source-over'
    const sel = this.selected, lit = this.hover && this.hover.path ? this.hover : sel
    const near = lit ? new Set(lit.virtual ? lit.moons : this.links.get(lit) || []) : null
    const dot = (n, size) => { // a memory as a dot in its kind's colour; problems red while open, green once fixed
      if (!shown(n)) return
      n.s = project(where(n), v)
      const dim = lit && n !== lit && !near.has(n)
      const open = groupOf(n.kind) === 'problems' && n.status === 'open'
      const col = groupOf(n.kind) === 'problems' ? (open ? '#ff5a3c' : '#5fbf72') : n.color
      const sz = size * n.s.f * (open ? 1 + 0.25 * Math.sin(this.t * 4 + (hash(n.name) % 10)) : 1)
      g.fillStyle = hexA(col, dim ? 0.2 : 0.95)
      g.fillRect(n.s.sx - sz / 2, n.s.sy - sz / 2, sz, sz)
      if (n === sel) { g.strokeStyle = '#ffffff'; g.strokeRect(n.s.sx - sz - 2, n.s.sy - sz - 2, sz * 2 + 4, sz * 2 + 4) }
      if (alpha > 0.9) this.drawn.push({ sx: n.s.sx, sy: n.s.sy, r: sz, ref: n, label: n.name, kindLabel: n.kind, color: col, big: n.deg, dim, small: true })
    }
    for (const n of sys.members) if (n.belt) dot(n, 2.6 + Math.min(n.deg, 8) * 0.2)
    // Links of the selected (or pointed at) memory.
    const placed = n => n.s && (n.belt || n.host || n.isPlanet) && n.system === sys
    if (lit && alpha > 0.9) {
      if (!lit.s) lit.s = project(where(lit), v)
      g.lineWidth = 1
      for (const m of near) {
        if (!placed(m) || !shown(m)) continue
        g.strokeStyle = hexA(m.color, 0.65)
        g.beginPath(); g.moveTo(lit.s.sx, lit.s.sy); g.lineTo(m.s.sx, m.s.sy); g.stroke()
      }
    }
    // Planets, far first, each with its moons: those behind it first, then the planet, then those in front.
    const ps = sys.planets.map(p => { p.s = project(polar(p.orbit, p.a), v); return p }).sort((a, b) => a.s.depth - b.s.depth)
    for (const p of ps) {
      const pr = Math.max(4, p.size * scale * p.s.f)
      const ms = p.moons.map(m => { m.s = project(where(m), v); return m })
      for (const m of ms) if (m.s.depth < p.s.depth) dot(m, 2.4 + Math.min(m.deg, 8) * 0.2)
      const dim = (lit && p !== lit && !near.has(p) && !ms.includes(lit)) || !shown(p)
      drawPlanet(g, p.s.sx, p.s.sy, pr, p.look, sun, v.pitch, dim)
      if (p === sel) { g.strokeStyle = '#ffffff'; g.beginPath(); g.arc(p.s.sx, p.s.sy, pr + 5, 0, Math.PI * 2); g.stroke() }
      for (const m of ms) if (m.s.depth >= p.s.depth) dot(m, 2.4 + Math.min(m.deg, 8) * 0.2)
      if (alpha > 0.9) this.drawn.push({ sx: p.s.sx, sy: p.s.sy, r: pr, ref: p, label: `${p.name} · ${p.moons.length}`, kindLabel: p.virtual ? 'bundle' : p.kind, color: p.color, big: 1e5 + p.moons.length })
    }
    g.globalAlpha = 1
  }

  /** Names: the pointed-at, the selected and its links first, then the biggest, never two on top of each other. */
  drawLabels(g) {
    g.font = '10px ' + getComputedStyle(document.body).getPropertyValue('--font-monospace')
    const w = this.canvas.clientWidth
    // A moon or belt dot is named only when it is pointed at, selected or linked to the selected: planets carry names.
    const want = this.drawn.filter(d => d.label && !d.dim)
    const sel = this.selected
    const first = new Set([this.hover, sel, ...(sel ? (sel.virtual ? sel.moons : this.links.get(sel) || []) : [])])
    for (let i = want.length - 1; i >= 0; i--) if (want[i].small && !first.has(want[i].ref)) want.splice(i, 1)
    want.sort((a, b) => (first.has(b.ref) - first.has(a.ref)) || (b.big || 0) - (a.big || 0))
    const boxes = []
    let n = 0
    for (const d of want) {
      if (n >= MAX_LABELS && !first.has(d.ref)) break
      const top = d.kindLabel ? d.kindLabel.toUpperCase() : ''
      // A long path keeps its end (it tells files apart); a long name its start.
      const name = d.label.length <= 34 ? d.label : /[\\/]|\.\w+$/.test(d.label) ? '…' + d.label.slice(-33) : d.label.slice(0, 33) + '…'
      const wd = Math.max(g.measureText(top).width, g.measureText(name).width) + 10, hgt = top ? 26 : 16
      const x = d.sx + 8 + wd > w - 6 ? d.sx - 8 - wd : d.sx + 8, y = d.sy - 8
      const box = [x, y - hgt + 4, x + wd, y + 4]
      if (boxes.some(b => box[0] < b[2] && b[0] < box[2] && box[1] < b[3] && b[1] < box[3])) continue
      boxes.push(box); n++
      const main = d.ref === this.selected || d.ref === this.hover
      g.fillStyle = main ? 'rgba(255,255,255,0.95)' : 'rgba(0,0,0,0.72)'
      g.fillRect(box[0], box[1], wd, hgt)
      if (top) {
        g.fillStyle = main ? '#333' : hexA(d.color, 1)
        g.fillText(top, x + 5, y - 11)
      }
      g.fillStyle = main ? '#000' : d.hue !== undefined ? hsl(d.hue, 70, 80) : '#f2f2f4'
      g.fillText(name, x + 5, y)
    }
  }
}

module.exports = class GraphcraftBrain extends Plugin {
  async onload() {
    const data = (await this.loadData()) || {}
    this.colors = data.colors || {} // written by graphcraft-memory: {kind: '#hex'}, the same as its map
    this.registerView(VIEW, leaf => new BrainView(leaf, this))
    this.addRibbonIcon('sparkles', 'Open memory galaxy', () => this.open())
    this.addCommand({ id: 'open', name: 'Open memory galaxy', callback: () => this.open() })
  }
  async open() {
    const have = this.app.workspace.getLeavesOfType(VIEW)
    const leaf = have[0] || this.app.workspace.getLeaf('tab')
    if (!have[0]) await leaf.setViewState({ type: VIEW, active: true })
    this.app.workspace.revealLeaf(leaf)
  }
}

module.exports.galaxyStars = galaxyStars // for the preview page and tests
module.exports.placeSystems = placeSystems
module.exports.placeSystem = placeSystem
module.exports.groupOf = groupOf
module.exports.project = project
module.exports.BrainView = BrainView
