// graphcraft brain: the vault's memories as a black hole. Written into the vault by graph/vault.py; plain JavaScript,
// no build step and no network. A black hole with a glowing accretion disk; each project is a ring of the disk and
// each memory a lit point orbiting in it, in its kind's colour, its links as lines. The far side of the disk shows
// arched over the hole, a drawn stand-in for the bending of light. Data comes from Obsidian itself: notes, their
// `kind` and `project`, and links.
'use strict'
const { Plugin, ItemView } = require('obsidian')

const VIEW = 'graphcraft-brain'
const DISK = 7000 // particles of the accretion disk
const HOLE = 0.34 // event horizon radius
const DISK_IN = 0.52, DISK_OUT = 2.0
const RING_IN = 0.72, RING_OUT = 1.85 // where the projects' rings sit
const ORBIT = 0.16 // angular speed at radius 1, radians a second; Kepler: faster inward (r^-1.5)
const MAX_LABELS = 12
const HUB = 40 // a memory with more links than this shows them only when pointed at
const FALLBACK = '#9aa0aa'

function rng(seed) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}

const omega = r => ORBIT / Math.pow(r, 1.5)

// The disk: denser and hotter inward. Each particle keeps its radius, height and angle; the angle turns with time.
function diskCloud(n) {
  const r = rng(11), pts = []
  for (let i = 0; i < n; i++) {
    const rad = DISK_IN + (DISK_OUT - DISK_IN) * Math.pow(r(), 1.7)
    const t = (rad - DISK_IN) / (DISK_OUT - DISK_IN) // 0 hot inner edge, 1 cool outer edge
    pts.push({ r: rad, a: r() * Math.PI * 2, y: (r() + r() + r() - 1.5) * 0.02 * (0.4 + rad), t, size: 0.8 + r() * 1.1 })
  }
  return pts
}

// Inner white-gold, through orange, to deep red outside.
function heat(t, a) {
  const stops = [[255, 244, 214], [255, 186, 92], [235, 110, 45], [150, 42, 26]]
  const x = Math.min(0.999, Math.max(0, t)) * (stops.length - 1), i = Math.floor(x), f = x - i
  const c = stops[i].map((v, k) => Math.round(v + (stops[i + 1][k] - v) * f))
  return `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(3)})`
}

// Each project a ring of the disk, biggest nearest the hole; its memories spread round it.
function place(nodes) {
  const groups = new Map()
  for (const n of nodes) {
    if (n.center) { n.r = 0; n.a = 0; n.y = 0; continue } // the User: the centre of the hole, not a ring
    if (!groups.has(n.project)) groups.set(n.project, [])
    groups.get(n.project).push(n)
  }
  const order = [...groups.keys()].sort((a, b) => groups.get(b).length - groups.get(a).length || a.localeCompare(b))
  const rings = new Map(), step = (RING_OUT - RING_IN) / Math.max(1, order.length)
  const r = rng(5)
  order.forEach((proj, i) => {
    const mid = RING_IN + step * (i + 0.5)
    rings.set(proj, mid)
    const m = groups.get(proj)
    m.forEach((n, j) => {
      n.r = mid + (r() - 0.5) * step * 0.7
      n.a = (j / m.length) * Math.PI * 2 + (r() - 0.5) * 0.4
      n.y = (r() - 0.5) * 0.03
    })
  })
  return rings
}

const at = (p) => ({ x: p.r * Math.cos(p.a), y: p.y, z: p.r * Math.sin(p.a) })

// Rotate (yaw, then pitch) and project to the screen.
function project(p, view) {
  const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch)
  const x1 = p.x * cy + p.z * sy, z1 = -p.x * sy + p.z * cy
  const y2 = p.y * cp - z1 * sp, z2 = p.y * sp + z1 * cp
  const f = view.dist / (view.dist - z2)
  return { sx: view.cx + x1 * f * view.scale, sy: view.cy - y2 * f * view.scale, depth: z2, f, side: z1 }
}

function hexA(hex, a) {
  const v = parseInt((hex || FALLBACK).slice(1), 16)
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${a.toFixed(3)})`
}

// ---- the view
class BrainView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf)
    this.plugin = plugin
    this.view = { yaw: 0, pitch: 0.2, dist: 6, scale: 220, cx: 0, cy: 0 }
    this.nodes = []
    this.links = []
    this.hover = null
    this.found = null
    this.last = 0
  }
  getViewType() { return VIEW }
  getDisplayText() { return 'Memory black hole' }
  getIcon() { return 'orbit' }

  async onOpen() {
    const root = this.contentEl
    root.empty()
    root.addClass('gcb-root')
    this.canvas = root.createEl('canvas')
    this.search = root.createEl('input', { cls: 'gcb-search', attr: { type: 'search', placeholder: 'Find a memory' } })
    this.info = root.createDiv({ cls: 'gcb-info' })
    this.list = root.createDiv({ cls: 'gcb-projects' })
    this.paused = this.app.loadLocalStorage('graphcraft-brain-paused') === 'yes'
    this.pauseBtn = root.createEl('button', { cls: 'gcb-pause' })
    this.showPause()
    this.registerDomEvent(this.pauseBtn, 'click', () => {
      this.paused = !this.paused
      this.app.saveLocalStorage('graphcraft-brain-paused', this.paused ? 'yes' : null) // remembered per vault
      this.showPause()
    })
    this.disk = diskCloud(DISK)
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
      if (f.basename === 'Home' && fm.generated) continue
      const kind = String(fm.kind || 'note').toLowerCase()
      byPath.set(f.path, {
        path: f.path, name: f.basename, kind, deg: 0,
        project: fm.generated ? String(fm.project || 'Shared') : 'Your notes',
        color: colors[kind] || (fm.generated ? FALLBACK : '#e8e8ea'),
        center: !!fm.generated && kind === 'person' && f.basename === 'User', // everything turns round the User
      })
    }
    const links = []
    for (const [src, dsts] of Object.entries(this.app.metadataCache.resolvedLinks)) {
      const a = byPath.get(src)
      if (!a) continue
      for (const dst of Object.keys(dsts)) {
        const b = byPath.get(dst)
        if (b && b !== a) { links.push([a, b]); a.deg++; b.deg++ }
      }
    }
    this.nodes = [...byPath.values()]
    this.center = this.nodes.find(n => n.center) || null
    this.links = links
    this.rings = place(this.nodes)
    this.neighbours = new Map(this.nodes.map(n => [n, new Set()]))
    for (const [a, b] of links) { this.neighbours.get(a).add(b); this.neighbours.get(b).add(a) }
    this.info.setText(`${this.nodes.length} memories · ${links.length} links · drag to tilt · scroll to zoom`)
    this.drawList()
  }

  /** The projects on the left, biggest first: click one to tilt to its ring and light it; again to let go. */
  drawList() {
    const counts = new Map()
    for (const n of this.nodes) if (!n.center) counts.set(n.project, (counts.get(n.project) || 0) + 1)
    if (this.picked && !counts.has(this.picked)) this.picked = null
    this.list.empty()
    this.list.createDiv({ cls: 'gcb-projects-head', text: 'Projects' })
    for (const [proj, count] of [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
      const row = this.list.createEl('button', { cls: 'gcb-project' + (proj === this.picked ? ' is-on' : '') })
      row.createSpan({ cls: 'gcb-project-name', text: proj })
      row.createSpan({ cls: 'gcb-project-count', text: String(count) })
      row.addEventListener('click', () => this.pickProject(proj === this.picked ? null : proj))
    }
  }

  pickProject(proj) {
    this.picked = proj
    this.found = null
    this.search.value = ''
    // From above, a ring reads as a ring; letting go returns to the side view.
    this.target = { yaw: this.view.yaw, pitch: proj ? 0.95 : 0.2 }
    this.drawList()
  }

  wire() {
    const c = this.canvas
    let drag = null
    this.registerDomEvent(c, 'pointerdown', e => { drag = { x: e.clientX, y: e.clientY, moved: false }; c.addClass('gcb-drag'); c.setPointerCapture(e.pointerId) })
    this.registerDomEvent(c, 'pointermove', e => {
      const r = c.getBoundingClientRect()
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y
        if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true
        this.target = null
        this.view.yaw += dx * 0.008
        this.view.pitch = Math.max(-1.45, Math.min(1.45, this.view.pitch + dy * 0.008))
        drag.x = e.clientX; drag.y = e.clientY
      } else this.hover = this.pick(e.clientX - r.left, e.clientY - r.top)
    })
    this.registerDomEvent(c, 'pointerup', e => {
      c.removeClass('gcb-drag')
      const was = drag
      drag = null
      if (was && !was.moved) {
        const r = c.getBoundingClientRect(), n = this.pick(e.clientX - r.left, e.clientY - r.top)
        if (n) this.app.workspace.openLinkText(n.path, '', true)
      }
    })
    this.registerDomEvent(c, 'pointerleave', () => { this.hover = null })
    this.registerDomEvent(c, 'wheel', e => {
      e.preventDefault()
      this.view.scale = Math.max(80, Math.min(1400, this.view.scale * (e.deltaY < 0 ? 1.1 : 0.9)))
    }, { passive: false })
    this.registerDomEvent(this.search, 'keydown', e => {
      if (e.key !== 'Enter') return
      const q = this.search.value.trim().toLowerCase()
      const n = q && (this.nodes.find(m => m.name.toLowerCase() === q) || this.nodes.find(m => m.name.toLowerCase().includes(q)))
      this.found = n || null
      if (n) { // turn so it sits on the near side of the disk, in front of the hole
        const p = at(n)
        this.target = { yaw: Math.atan2(-p.x, p.z), pitch: 0.35 }
      }
    })
  }

  pick(x, y) {
    let best = null, bd = 100 // within 10 px
    for (const n of this.nodes) {
      if (!n.s || n.hidden) continue
      const d = (n.s.sx - x) ** 2 + (n.s.sy - y) ** 2
      if (d < bd) { bd = d; best = n }
    }
    return best
  }

  draw(dt) {
    const c = this.canvas, dpr = window.devicePixelRatio || 1
    const w = c.clientWidth, h = c.clientHeight
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
    const g = c.getContext('2d')
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.fillStyle = '#000000'
    g.fillRect(0, 0, w, h)
    const v = this.view
    v.cx = w / 2 + 110; v.cy = h / 2 + 10 // the project list takes the left
    if (this.target) { // glide there, the short way round
      const dy = Math.atan2(Math.sin(this.target.yaw - v.yaw), Math.cos(this.target.yaw - v.yaw))
      v.yaw += dy * 0.1
      v.pitch += (this.target.pitch - v.pitch) * 0.1
      if (Math.abs(dy) < 0.002 && Math.abs(this.target.pitch - v.pitch) < 0.002) this.target = null
    }

    // Orbits: the disk always turns; the memories hold still while one is pointed at or found, so it can be clicked.
    const lit = this.hover || this.found
    if (!this.paused) {
      for (const p of this.disk) p.a += omega(p.r) * dt
      if (!lit) for (const n of this.nodes) if (!n.center) n.a += omega(n.r) * dt
    }

    const holeR = HOLE * v.scale, ring = holeR * 1.08
    const lens = Math.max(0, Math.cos(v.pitch)) // light bent over the top shows most edge-on
    const front = [], back = []
    for (const p of this.disk) {
      const s = project(at(p), v)
      ;(s.side > 0 ? front : back).push([p, s])
    }
    const dot = (p, s, a) => {
      g.fillStyle = heat(p.t, a)
      g.fillRect(s.sx, s.sy, p.size * s.f, p.size * s.f)
    }
    for (const [p, s] of back) dot(p, s, 0.25 + 0.5 * (1 - p.t))
    // The far side of the disk, seen bent over the top of the hole (and faintly under it): a drawn stand-in.
    if (lens > 0.05) {
      for (const [p, s] of back) {
        const rel = Math.atan2((s.sx - v.cx) / (v.scale * s.f), -s.side) // where round the hole it is, seen from here
        if (Math.abs(rel) > Math.PI / 2) continue
        const rad = ring * (1.06 + 0.9 * p.t * p.t)
        const a = lens * (0.95 - 0.6 * p.t) * Math.cos(rel)
        g.fillStyle = heat(p.t * 0.7, a)
        g.fillRect(v.cx + rad * Math.sin(rel), v.cy - rad * Math.cos(rel) * (0.55 + 0.45 * lens), p.size * 1.3, p.size * 1.3)
        g.fillStyle = heat(p.t * 0.7, a * 0.35)
        g.fillRect(v.cx + rad * 0.95 * Math.sin(rel), v.cy + rad * 0.95 * Math.cos(rel) * (0.55 + 0.45 * lens), p.size * 0.8, p.size * 0.8)
      }
    }
    for (const n of this.nodes) {
      n.s = project(at(n), v)
      n.hidden = n.s.side < 0 && (n.s.sx - v.cx) ** 2 + (n.s.sy - v.cy) ** 2 < holeR * holeR // behind the hole
    }
    const near = lit ? this.neighbours.get(lit) : null
    const inPick = n => n.project === this.picked
    const lines = (bright) => { // links behind the hole, except those of the memory pointed at or found
      g.lineWidth = 1
      for (const [a, b] of this.links) {
        const on = lit ? a === lit || b === lit : this.picked && inPick(a) && inPick(b)
        if (lit || this.picked ? !on : a.deg > HUB || b.deg > HUB) continue // a hub's hundreds of lines would hide the rest
        if (bright !== !!(lit && on)) continue // only a pointed-at memory's links go over the hole
        g.strokeStyle = lit ? hexA(a === lit ? b.color : a.color, 0.85) : on ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.04)'
        g.beginPath(); g.moveTo(a.s.sx, a.s.sy); g.lineTo(b.s.sx, b.s.sy); g.stroke()
      }
    }
    lines(false)
    // The hole: black, with a thin ring of light at its edge.
    const glow = g.createRadialGradient(v.cx, v.cy, holeR * 0.98, v.cx, v.cy, ring * 1.35)
    glow.addColorStop(0, 'rgba(255,236,200,0.9)')
    glow.addColorStop(0.18, 'rgba(255,190,110,0.35)')
    glow.addColorStop(1, 'rgba(255,140,60,0)')
    g.fillStyle = glow
    g.beginPath(); g.arc(v.cx, v.cy, ring * 1.35, 0, Math.PI * 2); g.fill()
    g.fillStyle = '#000000'
    g.beginPath(); g.arc(v.cx, v.cy, holeR, 0, Math.PI * 2); g.fill()
    for (const [p, s] of front) dot(p, s, 0.35 + 0.6 * (1 - p.t))

    // The picked project's ring, drawn round the disk.
    if (this.picked && this.rings.has(this.picked)) {
      const rr = this.rings.get(this.picked)
      g.strokeStyle = 'rgba(255,255,255,0.35)'
      g.beginPath()
      for (let i = 0; i <= 96; i++) {
        const s = project(at({ r: rr, a: (i / 96) * Math.PI * 2, y: 0 }), v)
        i ? g.lineTo(s.sx, s.sy) : g.moveTo(s.sx, s.sy)
      }
      g.stroke()
    }

    lines(true)
    for (const n of this.nodes) { // memories: a lit square in their kind's colour, bigger with more links
      if (n.hidden || n.center) continue
      const size = (2.6 + Math.min(n.deg, 12) * 0.25) * n.s.f
      const dim = lit ? n !== lit && !near.has(n) : this.picked && !inPick(n)
      g.fillStyle = hexA(n.color, dim ? 0.15 : n.s.side > 0 ? 1 : 0.7)
      g.fillRect(n.s.sx - size / 2, n.s.sy - size / 2, size, size)
      if (n === lit) { g.strokeStyle = '#ffffff'; g.strokeRect(n.s.sx - size, n.s.sy - size, size * 2, size * 2) }
    }
    if (this.center) { // the User, at the heart of it all: a bright point with a halo in the dark
      const u = this.center, dim = lit && u !== lit && !near.has(u)
      const halo = g.createRadialGradient(u.s.sx, u.s.sy, 0, u.s.sx, u.s.sy, holeR * 0.45)
      halo.addColorStop(0, hexA(u.color, dim ? 0.15 : 0.55))
      halo.addColorStop(1, hexA(u.color, 0))
      g.fillStyle = halo
      g.beginPath(); g.arc(u.s.sx, u.s.sy, holeR * 0.45, 0, Math.PI * 2); g.fill()
      g.fillStyle = dim ? 'rgba(255,255,255,0.3)' : '#ffffff'
      g.beginPath(); g.arc(u.s.sx, u.s.sy, 4.5, 0, Math.PI * 2); g.fill()
      if (u === lit) { g.strokeStyle = '#ffffff'; g.beginPath(); g.arc(u.s.sx, u.s.sy, 9, 0, Math.PI * 2); g.stroke() }
    }
    // Labels: the memory in focus and its neighbours, else the picked project's busiest, else the busiest in front.
    const tagged = lit ? [lit, ...[...near].sort((a, b) => b.deg - a.deg)] : [this.center].filter(Boolean).concat(
      this.nodes.filter(n => !n.hidden && !n.center && n.s.side > 0 && (!this.picked || inPick(n))).sort((a, b) => b.deg - a.deg))
    g.font = '10px ' + getComputedStyle(document.body).getPropertyValue('--font-monospace')
    const boxes = []
    for (const n of tagged) {
      if (boxes.length >= MAX_LABELS) break
      if (n.hidden) continue
      const box = this.label(g, n, n === lit, boxes)
      if (box) boxes.push(box)
    }
  }

  /** A tag like "DECISION · 012 / its name"; skipped when it would cover one already drawn. */
  label(g, n, main, boxes) {
    const y = n.s.sy - 8
    const top = `${n.kind.toUpperCase()} · ${String(n.deg).padStart(3, '0')}`
    const name = n.name.length > 34 ? '…' + n.name.slice(-33) : n.name // a long path: its end tells files apart
    const wd = Math.max(g.measureText(top).width, g.measureText(name).width) + 10
    const x = n.s.sx + 8 + wd > this.canvas.clientWidth - 6 ? n.s.sx - 8 - wd : n.s.sx + 8 // near the right edge: on the left
    const box = [x, y - 22, x + wd, y + 4]
    if (!main && boxes.some(b => box[0] < b[2] && b[0] < box[2] && box[1] < b[3] && b[1] < box[3])) return null
    g.fillStyle = main ? 'rgba(20,22,28,0.95)' : 'rgba(0,0,0,0.8)'
    g.fillRect(x, y - 22, wd, 26)
    g.strokeStyle = main ? '#ffffff' : 'rgba(255,255,255,0.35)'
    g.strokeRect(x + 0.5, y - 21.5, wd - 1, 25)
    g.fillStyle = hexA(n.color, 1)
    g.fillText(top, x + 5, y - 11)
    g.fillStyle = '#f2f2f4'
    g.fillText(name, x + 5, y)
    return box
  }
}

module.exports = class GraphcraftBrain extends Plugin {
  async onload() {
    const data = (await this.loadData()) || {}
    this.colors = data.colors || {} // written by graphcraft-memory: {kind: '#hex'}, the same as its map
    this.registerView(VIEW, leaf => new BrainView(leaf, this))
    this.addRibbonIcon('orbit', 'Open memory black hole', () => this.open())
    this.addCommand({ id: 'open', name: 'Open memory black hole', callback: () => this.open() })
  }
  async open() {
    const have = this.app.workspace.getLeavesOfType(VIEW)
    const leaf = have[0] || this.app.workspace.getLeaf('tab')
    if (!have[0]) await leaf.setViewState({ type: VIEW, active: true })
    this.app.workspace.revealLeaf(leaf)
  }
}

module.exports.diskCloud = diskCloud // for the preview page and tests
module.exports.place = place
module.exports.project = project
module.exports.BrainView = BrainView
