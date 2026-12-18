// graphcraft brain: the vault's memories as a 3D brain. Written into the vault by graph/vault.py; plain JavaScript,
// no build step and no network. A cloud of points shaped like a brain, each project a region of it, each memory a
// lit point there, its links as lines. Data comes from Obsidian itself: notes, their `kind` and `project`, and links.
'use strict'
const { Plugin, ItemView } = require('obsidian')

const VIEW = 'graphcraft-brain'
const CLOUD = 9000 // points that draw the brain
const MAX_LABELS = 12
const HUB = 40 // a memory with more links than this shows them only when pointed at

// ---- the brain shape, built by code: two folded hemispheres, a cerebellum and a stem, in a unit-ish box.
// x: front (+) to back (-), y: up, z: left (-) to right (+).
function rng(seed) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}

// The folds: curvy grooves where a ripple field crosses zero. Points there are mostly dropped, so the sulci read
// as dark lines across the surface, the way a brain's folds do.
function groove(x, y, z) {
  return Math.sin(6.5 * x + 2.2 * Math.sin(4 * y + 1.3) + 1.6 * Math.sin(5 * z)) * Math.cos(5.5 * y + 1.8 * Math.sin(3.2 * x) + 0.9 * z)
}

function brainCloud(n) {
  const r = rng(7), pts = []
  while (pts.length < n) {
    const u = r() * 2 - 1, a = r() * Math.PI * 2, s = Math.sqrt(1 - u * u)
    const d = [s * Math.cos(a), u, s * Math.sin(a)] // a direction on the unit sphere
    const part = r()
    if (part < 0.82) { // cerebrum: two hemispheres side by side, a narrow gap between them
      const side = r() < 0.5 ? 1 : -1
      const x = d[0] * 1.28
      // Side profile: an arched top, lower at the front; a flat floor with the temporal lobe hanging below its middle.
      const top = 0.95 - 0.22 * Math.max(0, d[0]) ** 2 - 0.1 * Math.max(0, -d[0]) ** 3
      const temporal = Math.exp(-(((d[0] - 0.12) / 0.38) ** 2)) * Math.max(0, side * d[2])
      const bottom = 0.5 + 0.28 * temporal - 0.12 * Math.max(0, d[0] - 0.55)
      const y = d[1] * (d[1] > 0 ? top : bottom)
      const z = d[2] * (0.52 + 0.06 * Math.max(0, d[1])) + side * 0.55
      if (Math.abs(groove(x, y, z)) < 0.16 && r() < 0.85) continue // a sulcus
      const k = 1 + 0.025 * Math.sin(23 * x + 17 * y) * Math.sin(19 * z) // fine grain
      pts.push({ x: x * k, y: y * k + 0.12, z: z * k, part: 0, outer: side * d[2] > -0.15 }) // outer: not the inner wall
    } else if (part < 0.96) { // cerebellum: below the back, finely striped
      const x = d[0] * 0.45 - 0.86, y = d[1] * 0.3 - 0.5, z = d[2] * 0.75
      if (Math.abs(Math.sin(34 * d[1] + 3 * d[0])) < 0.3 && r() < 0.8) continue // its folia
      pts.push({ x, y, z, part: 1 })
    } else { // stem
      const t = r(), ang = r() * Math.PI * 2
      pts.push({ x: -0.42 - 0.16 * t + 0.12 * Math.cos(ang), y: -0.45 - 0.6 * t, z: 0.12 * Math.sin(ang), part: 2 })
    }
  }
  return pts
}

// Each project a region: its anchor spread over the cerebrum, its memories on the cloud points nearest to it.
function place(nodes, cloud) {
  const cortex = cloud.filter(p => p.part === 0 && p.outer) // memories sit on the outside, where they can be seen
  const groups = new Map()
  for (const n of nodes) {
    if (!groups.has(n.project)) groups.set(n.project, [])
    groups.get(n.project).push(n)
  }
  const order = [...groups.keys()].sort((a, b) => groups.get(b).length - groups.get(a).length)
  // Anchors as far from each other as they can be (farthest-point picking), on the sides and top, not underneath.
  const sides = cortex.filter(p => p.y > -0.25)
  const anchors = [sides.reduce((m, p) => (p.z > m.z ? p : m), sides[0])]
  while (anchors.length < order.length) {
    let far = sides[0], fd = -1
    for (const p of sides) {
      const d = Math.min(...anchors.map(q => (p.x - q.x) ** 2 + (p.y - q.y) ** 2 + (p.z - q.z) ** 2))
      if (d > fd) { fd = d; far = p }
    }
    anchors.push(far)
  }
  const used = new Set()
  order.forEach((proj, i) => {
    const anchor = anchors[i]
    const near = cortex.map((p, j) => [((p.x - anchor.x) ** 2 + (p.y - anchor.y) ** 2 + (p.z - anchor.z) ** 2), j])
      .sort((a, b) => a[0] - b[0])
    let k = 0
    for (const n of groups.get(proj)) {
      while (k < near.length && used.has(near[k][1])) k++
      const p = cortex[near[Math.min(k, near.length - 1)][1]]
      used.add(near[Math.min(k, near.length - 1)][1])
      n.x = p.x * 1.02; n.y = p.y * 1.02; n.z = p.z * 1.02 // just above the surface, so it reads as lit
    }
  })
}

// Rotate (yaw, then pitch) and project to the screen.
function project(p, view) {
  const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw), cp = Math.cos(view.pitch), sp = Math.sin(view.pitch)
  const x1 = p.x * cy + p.z * sy, z1 = -p.x * sy + p.z * cy
  const y2 = p.y * cp - z1 * sp, z2 = p.y * sp + z1 * cp
  const f = view.dist / (view.dist - z2)
  return { sx: view.cx + x1 * f * view.scale, sy: view.cy - y2 * f * view.scale, depth: z2, f }
}

const white = a => `rgba(255,255,255,${a.toFixed(3)})` // black and white: brightness is the only colour

// ---- the view
class BrainView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf)
    this.plugin = plugin
    this.view = { yaw: 0.32, pitch: 0.12, dist: 4, scale: 200, cx: 0, cy: 0 }
    this.spin = 0.0012
    this.nodes = []
    this.links = []
    this.hover = null
    this.found = null
  }
  getViewType() { return VIEW }
  getDisplayText() { return 'Memory brain' }
  getIcon() { return 'brain' }

  async onOpen() {
    const root = this.contentEl
    root.empty()
    root.addClass('gcb-root')
    this.canvas = root.createEl('canvas')
    this.search = root.createEl('input', { cls: 'gcb-search', attr: { type: 'search', placeholder: 'Find a memory' } })
    this.info = root.createDiv({ cls: 'gcb-info' })
    this.list = root.createDiv({ cls: 'gcb-projects' })
    this.cloud = brainCloud(CLOUD)
    this.rebuild()
    this.registerEvent(this.app.metadataCache.on('resolved', () => this.rebuildSoon()))
    this.wire()
    const tick = () => {
      this.raf = requestAnimationFrame(tick)
      if (this.canvas.isShown()) this.draw()
    }
    tick()
  }

  async onClose() { cancelAnimationFrame(this.raf); clearTimeout(this.pending) }

  // Not load/reload: Obsidian's views have their own load(), which it calls before onOpen.
  rebuildSoon() {
    clearTimeout(this.pending)
    this.pending = setTimeout(() => this.rebuild(), 800) // many notes change at once after an export
  }

  rebuild() {
    const byPath = new Map()
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter || {}
      if (f.basename === 'Home' && fm.generated) continue
      const kind = String(fm.kind || 'note').toLowerCase()
      byPath.set(f.path, {
        path: f.path, name: f.basename, kind, deg: 0,
        project: fm.generated ? String(fm.project || 'Shared') : 'Your notes',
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
    this.links = links
    place(this.nodes, this.cloud)
    this.neighbours = new Map(this.nodes.map(n => [n, new Set()]))
    for (const [a, b] of links) { this.neighbours.get(a).add(b); this.neighbours.get(b).add(a) }
    this.info.setText(`${this.nodes.length} memories · ${links.length} links · drag to turn · scroll to zoom`)
    this.drawList()
  }

  /** The projects on the left, biggest first: click one to turn to its region and light it; again to let go. */
  drawList() {
    const counts = new Map()
    for (const n of this.nodes) counts.set(n.project, (counts.get(n.project) || 0) + 1)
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
    if (proj) { // face the middle of its region
      const m = this.nodes.filter(n => n.project === proj)
      const c = ['x', 'y', 'z'].map(k => m.reduce((t, n) => t + n[k], 0) / m.length)
      this.faceTo({ x: c[0], y: c[1], z: c[2] })
    }
    this.drawList()
  }

  faceTo(p) {
    this.target = { yaw: Math.atan2(-p.x, p.z), pitch: Math.max(-1.3, Math.min(1.3, Math.atan2(p.y, Math.hypot(p.x, p.z)))) }
    this.spin = 0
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
        this.view.pitch = Math.max(-1.3, Math.min(1.3, this.view.pitch + dy * 0.008))
        drag.x = e.clientX; drag.y = e.clientY
        this.spin = 0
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
      if (n) this.faceTo(n) // turn the brain so this memory faces the viewer
    })
  }

  pick(x, y) {
    let best = null, bd = 100 // within 10 px
    for (const n of this.nodes) {
      if (!n.s || n.s.depth < -0.2) continue // the far side does not take clicks
      const d = (n.s.sx - x) ** 2 + (n.s.sy - y) ** 2
      if (d < bd) { bd = d; best = n }
    }
    return best
  }

  draw() {
    const c = this.canvas, dpr = window.devicePixelRatio || 1
    const w = c.clientWidth, h = c.clientHeight
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
    const g = c.getContext('2d')
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.fillStyle = '#000000'
    g.fillRect(0, 0, w, h)
    const v = this.view
    v.cx = w / 2; v.cy = h / 2 + 10
    v.yaw += this.spin
    if (this.target) { // glide there, the short way round
      const dy = Math.atan2(Math.sin(this.target.yaw - v.yaw), Math.cos(this.target.yaw - v.yaw))
      v.yaw += dy * 0.12
      v.pitch += (this.target.pitch - v.pitch) * 0.12
      if (Math.abs(dy) < 0.002 && Math.abs(this.target.pitch - v.pitch) < 0.002) this.target = null
    }

    for (const p of this.cloud) { // the brain: brighter toward the viewer
      const s = project(p, v), a = 0.16 + 0.7 * Math.max(0, (s.depth + 1.3) / 2.6)
      g.fillStyle = white(a * 0.6) // dimmer than the memories, so they stand out
      g.fillRect(s.sx, s.sy, 1.4 * s.f, 1.4 * s.f)
    }
    for (const n of this.nodes) n.s = project(n, v)

    const lit = this.hover || this.found
    const near = lit ? this.neighbours.get(lit) : null
    const inPick = n => n.project === this.picked
    g.lineWidth = 1
    for (const [a, b] of this.links) { // links: faint, those of the memory or project in focus bright
      const on = lit ? a === lit || b === lit : this.picked && inPick(a) && inPick(b)
      if (lit || this.picked ? !on : a.deg > HUB || b.deg > HUB) continue // a hub's hundreds of lines would hide the rest
      g.strokeStyle = white(lit ? 0.85 : on ? 0.22 : 0.05)
      g.beginPath(); g.moveTo(a.s.sx, a.s.sy); g.lineTo(b.s.sx, b.s.sy); g.stroke()
    }
    for (const n of this.nodes) { // memories: a lit square, bigger with more links
      const front = (n.s.depth + 1.3) / 2.6, size = (2 + Math.min(n.deg, 12) * 0.25) * n.s.f
      const dim = lit ? n !== lit && !near.has(n) : this.picked && !inPick(n)
      g.fillStyle = white(dim ? 0.12 : 0.45 + 0.55 * front)
      g.fillRect(n.s.sx - size / 2, n.s.sy - size / 2, size, size)
      if (n === lit) { g.strokeStyle = '#ffffff'; g.strokeRect(n.s.sx - size, n.s.sy - size, size * 2, size * 2) }
    }
    // Labels: the memory in focus and its neighbours, else the picked project's busiest, else the busiest facing us.
    const tagged = lit ? [lit, ...[...near].sort((a, b) => b.deg - a.deg)] :
      this.nodes.filter(n => n.s.depth > 0.3 && (!this.picked || inPick(n))).sort((a, b) => b.deg - a.deg)
    g.font = '10px ' + getComputedStyle(document.body).getPropertyValue('--font-monospace')
    const boxes = []
    for (const n of tagged) {
      if (boxes.length >= MAX_LABELS) break
      const box = this.label(g, n, n === lit, boxes)
      if (box) boxes.push(box)
    }
  }

  /** A tag like "DECISION · 012 / its name"; skipped when it would cover one already drawn. */
  label(g, n, main, boxes) {
    const x = n.s.sx + 8, y = n.s.sy - 8
    const top = `${n.kind.toUpperCase()} · ${String(n.deg).padStart(3, '0')}`
    const name = n.name.length > 34 ? '…' + n.name.slice(-33) : n.name // a long path: its end tells files apart
    const wd = Math.max(g.measureText(top).width, g.measureText(name).width) + 10
    const box = [x, y - 22, x + wd, y + 4]
    if (!main && boxes.some(b => box[0] < b[2] && b[0] < box[2] && box[1] < b[3] && b[1] < box[3])) return null
    g.fillStyle = main ? '#ffffff' : 'rgba(0,0,0,0.85)' // the one in focus inverted: black on white
    g.fillRect(x, y - 22, wd, 26)
    g.strokeStyle = white(main ? 1 : 0.4)
    g.strokeRect(x + 0.5, y - 21.5, wd - 1, 25)
    g.fillStyle = main ? '#555555' : '#9a9a9a'
    g.fillText(top, x + 5, y - 11)
    g.fillStyle = main ? '#000000' : '#ffffff'
    g.fillText(name, x + 5, y)
    return box
  }
}

module.exports = class GraphcraftBrain extends Plugin {
  async onload() {
    this.registerView(VIEW, leaf => new BrainView(leaf, this))
    this.addRibbonIcon('brain', 'Open memory brain', () => this.open())
    this.addCommand({ id: 'open', name: 'Open memory brain', callback: () => this.open() })
  }
  async open() {
    const have = this.app.workspace.getLeavesOfType(VIEW)
    const leaf = have[0] || this.app.workspace.getLeaf('tab')
    if (!have[0]) await leaf.setViewState({ type: VIEW, active: true })
    this.app.workspace.revealLeaf(leaf)
  }
}

module.exports.brainCloud = brainCloud // for the preview page and tests
module.exports.place = place
module.exports.project = project
module.exports.BrainView = BrainView
