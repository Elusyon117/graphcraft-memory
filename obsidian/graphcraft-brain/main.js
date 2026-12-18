// graphcraft brain: the vault's memories as a galaxy. Written into the vault by graph/vault.py; plain JavaScript, no
// build step and no network. The User is the galaxy's bright core; each project is a star system on its spiral arms,
// sized by how many memories it holds. Click one and the view flies into its solar system: the project is the sun,
// decisions are planets, problems red planets (pulsing while open), files an asteroid belt, tools and concepts moons of
// what they belong to, preferences and people small icy bodies far out, and a project put inside it a ringed planet.
// Data comes from Obsidian itself: notes, their `kind`, `project` and `status`, and their links.
'use strict'
const { Plugin, ItemView, setIcon } = require('obsidian')

const VIEW = 'graphcraft-brain'
const STARS = 6000 // background stars of the spiral arms
const MAX_LABELS = 14
const FALLBACK = '#9aa0aa'
const KINDS = [ // what each kind of memory is in a solar system, for the legend and the filters
  { key: 'decisions', label: 'Decisions', body: 'planets', kinds: ['decision'] },
  { key: 'problems', label: 'Problems', body: 'red planets, pulsing while open', kinds: ['problem', 'crash_family'] },
  { key: 'files', label: 'Files', body: 'the asteroid belt', kinds: ['file', 'asset'] },
  { key: 'tools', label: 'Tools and concepts', body: 'moons of what they belong to', kinds: [] },
  { key: 'people', label: 'Preferences and people', body: 'icy bodies far out', kinds: ['preference', 'person'] },
  { key: 'projects', label: 'Projects inside it', body: 'ringed planets', kinds: ['project'] },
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

// ---- the galaxy: a bright core, two spiral arms of faint stars, and a star system per project on the arms.
function galaxyStars(n) {
  const r = rng(3), pts = []
  for (let i = 0; i < n; i++) {
    const core = r() < 0.18
    const rad = core ? Math.pow(r(), 2) * 0.9 : 0.6 + Math.pow(r(), 0.8) * 5.4
    const arm = r() < 0.5 ? 0 : Math.PI
    const a = core ? r() * Math.PI * 2 : arm + Math.log(rad) * 2.2 + (r() - 0.5) * (0.9 / Math.sqrt(rad))
    const warm = Math.max(0, 1 - rad / 2.5)
    pts.push({ r: rad, a, y: (r() - 0.5) * (core ? 0.35 : 0.12), size: 0.6 + r() * 1.3, warm, tw: r() * 6.28 })
  }
  return pts
}

// Systems on the arms, biggest nearest the core, alternating arms.
function placeSystems(systems) {
  systems.forEach((s, i) => {
    s.r = 1.25 + i * (4.4 / Math.max(1, systems.length))
    s.a = (i % 2 ? Math.PI : 0) + Math.log(s.r) * 2.2
    s.y = 0
  })
}

// ---- a solar system: orbits by kind round the sun; tools and concepts as moons of what they are linked to.
function placeSystem(sys, links) {
  const r = rng(hash(sys.name))
  const by = new Map(KINDS.map(k => [k.key, []]))
  for (const n of sys.members) by.get(groupOf(n.kind)).push(n)
  const sun = sys.sunR
  let orbit = sun * 2.2
  const ring = (list, lanes, step, size, look) => { // planets on a few orbits, evenly round each
    const per = Math.ceil(list.length / lanes)
    for (let l = 0; l < lanes; l++) {
      const lane = list.slice(l * per, (l + 1) * per)
      orbit += step
      lane.forEach((n, j) => {
        Object.assign(n, { orbit, a: (j / lane.length) * Math.PI * 2 + l * 0.7, y: 0, size: size(n), look, moons: [] })
      })
    }
  }
  const big = n => 0.055 + Math.min(n.deg, 14) * 0.008
  const lanes = (n, per) => Math.max(1, Math.ceil(n / per))
  ring(by.get('projects'), lanes(by.get('projects').length, 6), 0.42, n => 0.11 + Math.min(n.deg, 20) * 0.004, 'ringed')
  ring(by.get('decisions'), lanes(by.get('decisions').length, 26), 0.3, big, 'planet')
  ring(by.get('problems'), lanes(by.get('problems').length, 22), 0.3, big, 'problem')
  const belt = orbit + 0.45 // the asteroid belt
  for (const n of by.get('files')) Object.assign(n, { orbit: belt + (r() - 0.5) * 0.35, a: r() * Math.PI * 2, y: (r() - 0.5) * 0.06, size: 0.026, look: 'asteroid' })
  orbit = belt + 0.35
  // Moons: a tool or concept goes round the planet it is linked to (the busiest one), else out among the icy bodies.
  const planets = new Set([...by.get('projects'), ...by.get('decisions'), ...by.get('problems')])
  const loose = []
  for (const n of by.get('tools')) {
    const host = [...(links.get(n) || [])].filter(m => planets.has(m)).sort((a, b) => b.deg - a.deg)[0]
    if (host) { host.moons.push(n); Object.assign(n, { host, look: 'moon', size: 0.02 + Math.min(n.deg, 10) * 0.002 }) } else loose.push(n)
  }
  for (const p of planets) p.moons.forEach((m, k) => Object.assign(m, { lr: p.size * 1.6 + 0.03 * (k % 4 + 1), la: (k * 2.4) % 6.28, ly: (r() - 0.5) * 0.02 }))
  ring(loose, lanes(loose.length, 28), 0.28, n => 0.032 + Math.min(n.deg, 10) * 0.004, 'small')
  ring(by.get('people'), lanes(by.get('people').length, 28), 0.3, () => 0.03, 'icy')
  sys.reach = orbit + 0.2
}

// Kepler: inner orbits turn faster.
const speed = (r, unit) => 0.25 / Math.pow(Math.max(0.3, r / unit), 1.5)

function project(p, view) { // rotate (yaw, then pitch), perspective, pan
  const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch)
  const x1 = p.x * cy + p.z * sy, z1 = -p.x * sy + p.z * cy
  const y2 = p.y * cp - z1 * sp, z2 = p.y * sp + z1 * cp
  const f = view.dist / (view.dist - z2)
  return { sx: view.cx + view.px + x1 * f * view.scale, sy: view.cy + view.py - y2 * f * view.scale, depth: z2, f }
}
const polar = (r, a, y = 0) => ({ x: r * Math.cos(a), y, z: r * Math.sin(a) })

// ---- the view
class BrainView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf)
    this.plugin = plugin
    this.view = { yaw: 0, pitch: 0.55, dist: 14, scale: 80, cx: 0, cy: 0, px: 0, py: 0 }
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
      this.legend.createDiv({ cls: 'gcb-legend-row', text: 'Core: you · each star: a project, sized by its memories. Click one to fly in.' })
      return
    }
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
    const open = this.panel.createEl('button', { cls: 'gcb-btn', text: 'Open note' })
    open.addEventListener('click', () => this.app.workspace.openLinkText(n.path, '', true))
    const near = [...(this.links.get(n) || [])].sort((a, b) => b.deg - a.deg)
    if (near.length) {
      this.panel.createDiv({ cls: 'gcb-panel-sub', text: `Linked (${near.length})` })
      const ul = this.panel.createDiv({ cls: 'gcb-panel-links' })
      for (const m of near.slice(0, 60)) {
        const b = ul.createEl('button', { cls: 'gcb-link', text: m.name })
        b.addEventListener('click', () => this.goTo(m))
      }
    }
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
    this.drawList(); this.drawLegend(); this.drawTrail()
  }
  goGalaxy() {
    if (!this.sys) return this.resetView()
    this.trans = { from: this.sys, to: null, t: 0 }
    this.sys = null
    this.drawList(); this.drawLegend(); this.drawTrail()
  }
  goTo(n) { // a memory anywhere: into its system if need be, then select it
    if (n.center) { this.goGalaxy(); return this.showPanel(n) }
    if (n.system && n.system !== this.sys) this.goSystem(n.system)
    this.view.px = 0; this.view.py = 0
    this.showPanel(n)
  }
  resetView() {
    Object.assign(this.view, { yaw: 0, pitch: 0.55, px: 0, py: 0 })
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
      if (this.sys) for (const n of this.sys.members) {
        if (n.host) n.la += step * 1.2
        else n.a += step * speed(n.orbit, this.sys.sunR * 3)
      }
    }
    if (this.trans) this.trans.t = Math.min(1, this.trans.t + dt / 0.7)
    const tr = this.trans, ease = tr ? 1 - Math.pow(1 - tr.t, 3) : 1
    if (tr && tr.t >= 1) this.trans = null
    const fit = s => Math.min((w - 280) / 2, h * 0.45) / (s ? s.reach : 6.2)
    // Galaxy scale, or system scale; a flight goes between them through the chosen system.
    this.drawn = []
    if (tr) {
      const s = tr.to || tr.from, goingIn = !!tr.to
      const k = goingIn ? ease : 1 - ease // 0: galaxy, 1: system
      this.drawGalaxy(g, w, h, fit(null) * (1 + k * 14), s, (1 - k) * (1 - k))
      if (k > 0.05) this.drawSystem(g, s, fit(s) * (0.2 + 0.8 * k), k)
      return
    }
    if (!this.zoomed) v.scale = fit(this.sys)
    if (this.sys) this.drawSystem(g, this.sys, v.scale, 1)
    else this.drawGalaxy(g, w, h, v.scale, null, 1)
    this.drawLabels(g)
  }

  /** The galaxy; `toward` and a big scale make the flight into one system. */
  drawGalaxy(g, w, h, scale, toward, alpha) {
    if (alpha <= 0.01) return
    const v = { ...this.view, scale }
    if (toward) { // the flight: the chosen system slides to the middle as the view closes in
      const p = project(polar(toward.r, toward.a), { ...v, px: 0, py: 0 })
      const k = scale / this.view.scale - 1
      v.px = (v.cx - p.sx) * Math.min(1, k / 3)
      v.py = (v.cy - p.sy) * Math.min(1, k / 3)
    }
    g.globalAlpha = alpha
    for (const p of this.stars) { // the arms: warm near the core, blue-white out on the arms, twinkling
      const s = project(polar(p.r, p.a, p.y), v)
      if (s.sx < -5 || s.sy < -5 || s.sx > w + 5 || s.sy > h + 5) continue
      const tw = 0.75 + 0.25 * Math.sin(this.t * 2 + p.tw)
      g.fillStyle = p.warm > 0 ? `rgba(255,${Math.round(225 - 40 * p.warm)},${Math.round(190 - 80 * p.warm)},${(0.35 + 0.5 * p.warm) * tw})`
        : `rgba(190,205,255,${0.45 * tw})`
      g.fillRect(s.sx, s.sy, p.size * s.f, p.size * s.f)
    }
    // The core: you (left out of a flight, where it would fill the screen).
    const core = project({ x: 0, y: 0, z: 0 }, v), cr = 0.7 * scale
    if (!toward) {
    const glow = g.createRadialGradient(core.sx, core.sy, 0, core.sx, core.sy, cr)
    glow.addColorStop(0, 'rgba(255,250,235,0.95)')
    glow.addColorStop(0.25, 'rgba(255,214,150,0.45)')
    glow.addColorStop(1, 'rgba(255,170,90,0)')
    g.fillStyle = glow
    g.beginPath(); g.arc(core.sx, core.sy, cr, 0, Math.PI * 2); g.fill()
    }
    if (this.center && !toward) {
      this.drawn.push({ sx: core.sx, sy: core.sy, r: Math.max(10, cr * 0.25), ref: this.center })
      this.center.s = core
    }
    // The systems: a star in the project's colour with a soft halo, sized by its memories.
    const sel = this.selected
    for (const s of this.systems) {
      const p = project(polar(s.r, s.a), v), R = Math.max(3, s.sunR * scale * p.f * 0.9)
      s.s = p
      const on = this.hover?.system === s && this.hover.kind === 'system'
      const halo = g.createRadialGradient(p.sx, p.sy, 0, p.sx, p.sy, R * 4)
      halo.addColorStop(0, hsl(s.hue, 85, 75, 0.55))
      halo.addColorStop(1, hsl(s.hue, 85, 60, 0))
      g.fillStyle = halo
      g.beginPath(); g.arc(p.sx, p.sy, R * 4, 0, Math.PI * 2); g.fill()
      g.fillStyle = hsl(s.hue, 70, 82)
      g.beginPath(); g.arc(p.sx, p.sy, R, 0, Math.PI * 2); g.fill()
      if (on || (sel && sel.system === s)) { g.strokeStyle = '#ffffff'; g.beginPath(); g.arc(p.sx, p.sy, R + 5, 0, Math.PI * 2); g.stroke() }
      if (!toward) {
        const ref = { kind: 'system', system: s, name: s.name }
        if (this.hover?.kind === 'system' && this.hover.system === s) this.hover = ref
        this.drawn.push({ sx: p.sx, sy: p.sy, r: R * 1.5, ref, label: `${s.name.toUpperCase()} · ${s.count}`, hue: s.hue, big: s.count })
      }
    }
    g.globalAlpha = 1
  }

  /** One solar system: the sun, orbits, planets with moons, the asteroid belt, icy bodies; links of the selected. */
  drawSystem(g, sys, scale, alpha) {
    const v = { ...this.view, scale }
    g.globalAlpha = alpha
    const where = n => n.host ? (() => { const h = where(n.host); return { x: h.x + n.lr * Math.cos(n.la), y: n.ly, z: h.z + n.lr * Math.sin(n.la) } })()
      : polar(n.orbit, n.a, n.y)
    const shown = n => !this.hidden.has(groupOf(n.kind)) && !(this.onlyOpen && groupOf(n.kind) === 'problems' && n.status !== 'open')
    // Orbits: faint ellipses for the planets' lanes.
    const lanes = new Set(sys.members.filter(n => !n.host && n.look !== 'asteroid' && shown(n)).map(n => n.orbit))
    g.strokeStyle = 'rgba(255,255,255,0.06)'
    for (const o of lanes) {
      g.beginPath()
      for (let i = 0; i <= 72; i++) {
        const s = project(polar(o, (i / 72) * Math.PI * 2), v)
        i ? g.lineTo(s.sx, s.sy) : g.moveTo(s.sx, s.sy)
      }
      g.stroke()
    }
    // The sun.
    const sun = project({ x: 0, y: 0, z: 0 }, v), R = sys.sunR * scale * sun.f
    const glow = g.createRadialGradient(sun.sx, sun.sy, R * 0.6, sun.sx, sun.sy, R * 3.2)
    glow.addColorStop(0, hsl(sys.hue, 90, 72, 0.6))
    glow.addColorStop(1, hsl(sys.hue, 90, 55, 0))
    g.fillStyle = glow
    g.beginPath(); g.arc(sun.sx, sun.sy, R * 3.2, 0, Math.PI * 2); g.fill()
    const body = g.createRadialGradient(sun.sx - R * 0.3, sun.sy - R * 0.3, R * 0.1, sun.sx, sun.sy, R)
    body.addColorStop(0, hsl(sys.hue, 80, 92))
    body.addColorStop(1, hsl(sys.hue, 85, 62))
    g.fillStyle = body
    g.beginPath(); g.arc(sun.sx, sun.sy, R, 0, Math.PI * 2); g.fill()
    if (sys.sun && alpha > 0.9) {
      sys.sun.s = sun
      this.drawn.push({ sx: sun.sx, sy: sun.sy, r: R, ref: sys.sun, label: `${sys.name.toUpperCase()} · ${sys.count}`, hue: sys.hue, big: 1e6 })
    }
    // Bodies, far first.
    const items = sys.members.filter(shown).map(n => { n.s = project(where(n), v); return n }).sort((a, b) => a.s.depth - b.s.depth)
    const sel = this.selected, lit = this.hover && this.hover.path ? this.hover : sel
    const near = lit ? this.links.get(lit) || new Set() : null
    // Links of the selected (or pointed at) memory, under the bodies.
    if (lit && lit.s && alpha > 0.9) {
      g.lineWidth = 1
      for (const m of near) if (m.s && m.system === sys && shown(m)) {
        g.strokeStyle = hexA(m.color, 0.7)
        g.beginPath(); g.moveTo(lit.s.sx, lit.s.sy); g.lineTo(m.s.sx, m.s.sy); g.stroke()
      }
    }
    for (const n of items) {
      const r = Math.max(n.look === 'asteroid' ? 1.2 : 2, n.size * scale * n.s.f)
      const dim = lit && n !== lit && !near.has(n)
      this.body(g, n, n.s.sx, n.s.sy, r, dim ? 0.25 : 1, sun)
      if (n === sel) { g.strokeStyle = '#ffffff'; g.beginPath(); g.arc(n.s.sx, n.s.sy, r + 4, 0, Math.PI * 2); g.stroke() }
      if (alpha > 0.9) this.drawn.push({ sx: n.s.sx, sy: n.s.sy, r, ref: n, label: n.name, kindLabel: n.kind, color: n.color, big: n.deg, dim })
    }
    g.globalAlpha = 1
  }

  /** One body by what it is. */
  body(g, n, x, y, r, a, sun) {
    g.globalAlpha *= a
    const lx = sun.sx - x, ly = sun.sy - y, ll = Math.hypot(lx, ly) || 1
    if (n.look === 'asteroid') {
      g.fillStyle = 'rgba(170,160,145,0.9)'
      g.beginPath(); g.ellipse(x, y, r, r * 0.7, (hash(n.name) % 6) / 2, 0, Math.PI * 2); g.fill()
    } else {
      const open = n.look === 'problem' && n.status === 'open'
      const pulse = open ? 1 + 0.25 * Math.sin(this.t * 4 + (hash(n.name) % 10)) : 1
      const base = n.look === 'problem' ? (open ? '#e0533a' : '#5aa86a') : n.look === 'icy' ? '#cfe3f2'
        : n.look === 'moon' ? '#b9b4aa' : n.look === 'ringed' ? `hsl(${hash(n.name) % 360},55%,58%)` : n.color
      if (open) { // a soft red pulse round an open problem
        const halo = g.createRadialGradient(x, y, r, x, y, r * 2.6 * pulse)
        halo.addColorStop(0, 'rgba(255,80,60,0.45)')
        halo.addColorStop(1, 'rgba(255,80,60,0)')
        g.fillStyle = halo
        g.beginPath(); g.arc(x, y, r * 2.6 * pulse, 0, Math.PI * 2); g.fill()
      }
      if (n.look === 'ringed') {
        g.strokeStyle = 'rgba(230,220,190,0.6)'
        g.lineWidth = Math.max(1, r * 0.25)
        g.beginPath(); g.ellipse(x, y, r * 2.1, r * 2.1 * Math.max(0.15, Math.abs(Math.sin(this.view.pitch))), 0.2, 0, Math.PI * 2); g.stroke()
        g.lineWidth = 1
      }
      const grad = g.createRadialGradient(x + lx / ll * r * 0.45, y + ly / ll * r * 0.45, r * 0.1, x, y, r * 1.1)
      grad.addColorStop(0, '#ffffff')
      grad.addColorStop(0.25, base)
      grad.addColorStop(1, 'rgba(0,0,0,0.85)')
      g.fillStyle = grad
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill()
    }
    g.globalAlpha /= a
  }

  /** Names: the pointed-at, the selected and its links first, then the biggest, never two on top of each other. */
  drawLabels(g) {
    g.font = '10px ' + getComputedStyle(document.body).getPropertyValue('--font-monospace')
    const w = this.canvas.clientWidth
    const want = this.drawn.filter(d => d.label && !d.dim)
    const first = new Set([this.hover, this.selected, ...(this.selected ? this.links.get(this.selected) || [] : [])])
    want.sort((a, b) => (first.has(b.ref) - first.has(a.ref)) || (b.big || 0) - (a.big || 0))
    const boxes = []
    let n = 0
    for (const d of want) {
      if (n >= MAX_LABELS && !first.has(d.ref)) break
      const top = d.kindLabel ? d.kindLabel.toUpperCase() : ''
      const name = d.label.length > 34 ? '…' + d.label.slice(-33) : d.label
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
