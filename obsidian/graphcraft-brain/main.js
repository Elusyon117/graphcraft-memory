// graphcraft brain: the vault's memories as a black hole with planets. Written into the vault by graph/vault.py; plain
// JavaScript, no build step and no network. A black hole with a glowing accretion disk; each project is a planet
// circling it, sized and styled by how many memories it holds, and its memories are moons around it, in their kind's
// colour, their links as lines. The User sits at the centre of the hole. The far side of the disk shows arched over
// the hole, a drawn stand-in for the bending of light. Data comes from Obsidian itself: notes, their `kind` and
// `project`, and links.
'use strict'
const { Plugin, ItemView } = require('obsidian')

const VIEW = 'graphcraft-brain'
const DISK = 7000 // particles of the accretion disk
const HOLE = 0.34 // event horizon radius
const DISK_IN = 0.52, DISK_OUT = 2.0
const ORBIT_IN = 0.78 // the innermost planet's orbit starts here
const GAP = 0.035 // between neighbouring planets' moon clouds
const MAX_PER_LANE = 4 // planets sharing one orbit
const ORBIT = 0.16 // angular speed at radius 1, radians a second; Kepler: faster inward (r^-1.5)
const MOON_SPIN = 0.3 // moons round their planet, radians a second
const MAX_LABELS = 12
const HUB = 40 // a memory with more links than this shows them only when pointed at
const FALLBACK = '#9aa0aa'

function rng(seed) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
}

function hash(text) {
  let h = 2166136261
  for (const ch of String(text)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619)
  return h >>> 0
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

// What a project's planet is, by how many memories it holds: the biggest are ringed giants, then banded gas giants,
// then rocky worlds with craters, and the smallest are little icy moons. Its colour comes from its name.
function planetLook(count, name) {
  const h = hash(name)
  const type = count >= 150 ? 'ringed' : count >= 30 ? 'gas' : count >= 5 ? 'rocky' : 'icy'
  const hue = type === 'icy' ? 190 + (h % 40) : h % 360
  return { type, hue, bands: 4 + (h % 4), tilt: ((h >> 8) % 30 - 15) / 100, seed: h }
}

// Each project a planet on an orbit of its own, biggest nearest the hole, its memories a cloud of moons round it.
// Orbits are far enough apart that the clouds never touch, though inner planets go round faster.
function place(nodes) {
  const groups = new Map()
  for (const n of nodes) {
    if (n.center) { n.planet = null; continue } // the User: the centre of the hole, not a planet
    if (!groups.has(n.project)) groups.set(n.project, [])
    groups.get(n.project).push(n)
  }
  const order = [...groups.keys()].sort((a, b) => groups.get(b).length - groups.get(a).length || a.localeCompare(b))
  const most = order.length ? groups.get(order[0]).length : 1
  // Planets share an orbit (a lane) when there is room round it: on one orbit they move at one speed, so they never
  // meet, and the small ones do not each push the next orbit further out. The first planet in a lane is its biggest.
  const planets = new Map(), r = rng(5), lanes = []
  let edge = ORBIT_IN
  order.forEach((proj) => {
    const m = groups.get(proj)
    const size = 0.035 + 0.1 * Math.sqrt(m.length / most) // the planet's radius: bigger project, bigger planet
    const cloud = size * 1.6 + 0.005 * Math.sqrt(m.length) // how far its moons reach
    let lane = lanes.find(l => l.members.length < MAX_PER_LANE && (l.members.length + 1) * (2 * l.cloud + GAP) <= 2 * Math.PI * l.r * 0.55)
    if (!lane) {
      lane = { r: edge + cloud, cloud, members: [] }
      edge = lane.r + cloud + GAP
      lanes.push(lane)
    }
    const p = { name: proj, count: m.length, r: lane.r, a: 0, y: 0, size, cloud, look: planetLook(m.length, proj) }
    lane.members.push(p)
    planets.set(proj, p)
    for (const n of m) {
      n.planet = p
      n.lr = size * 1.45 + Math.sqrt(r()) * (cloud - size * 1.45) // even over the cloud's area, clear of the planet
      n.la = r() * Math.PI * 2
      n.ly = (r() - 0.5) * size * 0.7 // some above and below: a cloud, not a flat ring
    }
  })
  lanes.forEach((l, i) => l.members.forEach((p, j) => { p.a = i * 2.4 + (j / l.members.length) * Math.PI * 2 })) // evenly round
  planets.reach = edge // the outermost cloud's edge, for fitting the view
  return planets
}

const polar = p => ({ x: p.r * Math.cos(p.a), y: p.y, z: p.r * Math.sin(p.a) })
function at(n) { // a moon: its planet's place plus its own orbit round it; the User: the centre
  if (!n.planet) return { x: 0, y: 0, z: 0 }
  const c = polar(n.planet)
  return { x: c.x + n.lr * Math.cos(n.la), y: n.ly, z: c.z + n.lr * Math.sin(n.la) }
}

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
const hsl = (h, s, l, a = 1) => `hsla(${h},${s}%,${l}%,${a})`

// One planet on the canvas, lit from the hole's side.
function drawPlanet(g, p, s, v, dim) {
  const R = p.size * v.scale * s.f, L = p.look, x = s.sx, y = s.sy
  const lx = v.cx - x, ly = v.cy - y, ll = Math.hypot(lx, ly) || 1 // toward the light: the hot disk round the hole
  const ringRx = R * 2.1, ringRy = ringRx * Math.max(0.12, Math.abs(Math.sin(v.pitch)))
  const ring = (from, to) => {
    g.strokeStyle = hsl(L.hue + 30, 45, 72, dim ? 0.12 : 0.55)
    g.lineWidth = Math.max(1.5, R * 0.18)
    g.beginPath(); g.ellipse(x, y, ringRx, ringRy, L.tilt, from, to); g.stroke()
    g.lineWidth = 1
  }
  if (L.type === 'ringed') ring(Math.PI, Math.PI * 2) // the ring's far half, behind the planet
  g.save()
  g.globalAlpha = dim ? 0.25 : 1
  g.beginPath(); g.arc(x, y, R, 0, Math.PI * 2); g.clip()
  const base = L.type === 'icy' ? hsl(L.hue, 35, 78) : L.type === 'rocky' ? hsl(L.hue, 28, 46) : hsl(L.hue, 55, 52)
  g.fillStyle = base
  g.fillRect(x - R, y - R, R * 2, R * 2)
  if (L.type === 'ringed' || L.type === 'gas') { // bands
    const rr = rng(L.seed)
    for (let i = 0; i < L.bands * 2; i++) {
      const by = y - R + (i + rr() * 0.6) * (R * 2) / (L.bands * 2)
      g.fillStyle = hsl(L.hue + (rr() - 0.5) * 40, 50, 35 + rr() * 35, 0.45)
      g.fillRect(x - R, by, R * 2, R * (0.12 + rr() * 0.22))
    }
  } else { // craters, darker on rock, faint on ice
    const rr = rng(L.seed)
    for (let i = 0; i < (L.type === 'rocky' ? 6 : 3); i++) {
      const a = rr() * Math.PI * 2, d = rr() * R * 0.75, cr = R * (0.08 + rr() * 0.16)
      g.fillStyle = L.type === 'rocky' ? 'rgba(0,0,0,0.28)' : 'rgba(80,110,140,0.25)'
      g.beginPath(); g.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, cr, 0, Math.PI * 2); g.fill()
    }
  }
  // Day and night: bright toward the hole, dark away from it.
  const shade = g.createRadialGradient(x + lx / ll * R * 0.5, y + ly / ll * R * 0.5, R * 0.1, x, y, R * 1.15)
  shade.addColorStop(0, 'rgba(255,240,220,0.35)')
  shade.addColorStop(0.55, 'rgba(0,0,0,0)')
  shade.addColorStop(1, 'rgba(0,0,0,0.85)')
  g.fillStyle = shade
  g.fillRect(x - R, y - R, R * 2, R * 2)
  g.restore()
  if (L.type === 'ringed') ring(0, Math.PI) // the near half, in front
}

// ---- the view
class BrainView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf)
    this.plugin = plugin
    this.view = { yaw: 0, pitch: 0.28, dist: 7, scale: 175, cx: 0, cy: 0 }
    this.nodes = []
    this.links = []
    this.planets = new Map()
    this.hover = null
    this.hoverPlanet = null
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
      if (fm.generated && (f.basename === 'Home' || fm.kind === 'guide' || fm.kind === 'session')) continue // guides and sessions are not memories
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
    const old = this.planets // keep where planets were, so a rebuild does not make them jump
    this.nodes = [...byPath.values()]
    this.center = this.nodes.find(n => n.center) || null
    this.links = links
    this.planets = place(this.nodes)
    for (const [name, p] of this.planets) if (old.has(name)) p.a = old.get(name).a
    this.neighbours = new Map(this.nodes.map(n => [n, new Set()]))
    for (const [a, b] of links) { this.neighbours.get(a).add(b); this.neighbours.get(b).add(a) }
    this.info.setText(`${this.nodes.length} memories · ${links.length} links · drag to tilt · scroll to zoom`)
    this.drawList()
  }

  /** The projects on the left, biggest first: click one to bring its planet to the front; again to let go. */
  drawList() {
    if (this.picked && !this.planets.has(this.picked)) this.picked = null
    this.list.empty()
    this.list.createDiv({ cls: 'gcb-projects-head', text: 'Projects' })
    for (const p of this.planets.values()) {
      const row = this.list.createEl('button', { cls: 'gcb-project' + (p.name === this.picked ? ' is-on' : '') })
      const dot = row.createSpan({ cls: 'gcb-project-dot' })
      dot.style.background = `hsl(${p.look.hue},${p.look.type === 'icy' ? 35 : 55}%,${p.look.type === 'icy' ? 78 : 55}%)`
      row.createSpan({ cls: 'gcb-project-name', text: p.name })
      row.createSpan({ cls: 'gcb-project-count', text: String(p.count) })
      row.addEventListener('click', () => this.pickProject(p.name === this.picked ? null : p.name))
    }
  }

  pickProject(proj) {
    this.picked = proj
    this.found = null
    this.search.value = ''
    const p = proj && this.planets.get(proj)
    // Its planet comes round to the front, the view a little from above; letting go returns to the side view.
    this.target = p ? { yaw: Math.atan2(-Math.cos(p.a), Math.sin(p.a)), pitch: 0.45 } : { yaw: this.view.yaw, pitch: 0.28 }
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
      } else {
        const x = e.clientX - r.left, y = e.clientY - r.top
        this.hover = this.pick(x, y)
        this.hoverPlanet = this.hover ? null : this.pickPlanet(x, y)
      }
    })
    this.registerDomEvent(c, 'pointerup', e => {
      c.removeClass('gcb-drag')
      const was = drag
      drag = null
      if (was && !was.moved) {
        const r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top
        const n = this.pick(x, y)
        if (n) this.app.workspace.openLinkText(n.path, '', true)
        else {
          const p = this.pickPlanet(x, y) // a click on a planet picks its project, as the list does
          if (p) this.pickProject(p.name === this.picked ? null : p.name)
        }
      }
    })
    this.registerDomEvent(c, 'pointerleave', () => { this.hover = null; this.hoverPlanet = null })
    this.registerDomEvent(c, 'wheel', e => {
      e.preventDefault()
      this.zoomed = true
      this.view.scale = Math.max(60, Math.min(1400, this.view.scale * (e.deltaY < 0 ? 1.1 : 0.9)))
    }, { passive: false })
    this.registerDomEvent(this.search, 'keydown', e => {
      if (e.key !== 'Enter') return
      const q = this.search.value.trim().toLowerCase()
      const n = q && (this.nodes.find(m => m.name.toLowerCase() === q) || this.nodes.find(m => m.name.toLowerCase().includes(q)))
      this.found = n || null
      if (n) { // turn so it sits on the near side, in front of the hole
        const p = at(n)
        this.target = { yaw: Math.atan2(-p.x, p.z), pitch: 0.35 }
      }
    })
  }

  pick(x, y) {
    let best = null, bd = 64 // within 8 px
    for (const n of this.nodes) {
      if (!n.s || n.hidden) continue
      const d = (n.s.sx - x) ** 2 + (n.s.sy - y) ** 2
      if (d < bd) { bd = d; best = n }
    }
    return best
  }

  pickPlanet(x, y) {
    let best = null, bd = Infinity
    for (const p of this.planets.values()) {
      if (!p.s || p.hidden) continue
      const R = p.size * this.view.scale * p.s.f, d = (p.s.sx - x) ** 2 + (p.s.sy - y) ** 2
      if (d < (R + 4) ** 2 && d < bd) { bd = d; best = p }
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
    if (!this.zoomed) v.scale = Math.max(60, Math.min((w - 260) / 2, h * 0.8) / ((this.planets.reach || 2) * 1.04)) // every orbit fits
    if (this.target) { // glide there, the short way round
      const dy = Math.atan2(Math.sin(this.target.yaw - v.yaw), Math.cos(this.target.yaw - v.yaw))
      v.yaw += dy * 0.1
      v.pitch += (this.target.pitch - v.pitch) * 0.1
      if (Math.abs(dy) < 0.002 && Math.abs(this.target.pitch - v.pitch) < 0.002) this.target = null
    }

    // Orbits: the disk always turns; planets and moons hold still while something is pointed at, found or picked.
    const lit = this.hover || this.found
    if (!this.paused) {
      for (const p of this.disk) p.a += omega(p.r) * dt
      if (!lit && !this.picked && !this.hoverPlanet) {
        for (const p of this.planets.values()) p.a += omega(p.r) * dt
        for (const n of this.nodes) if (n.planet) n.la += MOON_SPIN * dt
      }
    }

    const holeR = HOLE * v.scale, ring = holeR * 1.08
    const behind = s => s.side < 0 && (s.sx - v.cx) ** 2 + (s.sy - v.cy) ** 2 < holeR * holeR
    const lens = Math.max(0, Math.cos(v.pitch)) // light bent over the top shows most edge-on
    const front = [], back = []
    for (const p of this.disk) {
      const s = project(polar(p), v)
      ;(s.side > 0 ? front : back).push([p, s])
    }
    const dot = (p, s, a) => {
      g.fillStyle = heat(p.t, a)
      g.fillRect(s.sx, s.sy, p.size * s.f, p.size * s.f)
    }
    for (const p of this.planets.values()) { p.s = project(polar(p), v); p.hidden = behind(p.s) }
    for (const n of this.nodes) { n.s = project(at(n), v); n.hidden = !!n.planet && behind(n.s) }
    const near = lit ? this.neighbours.get(lit) : null
    const focusProj = this.picked || this.hoverPlanet?.name
    const inPick = n => n.project === focusProj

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
    const lines = (bright) => { // links behind the hole, except those of the memory pointed at or found
      g.lineWidth = 1
      for (const [a, b] of this.links) {
        const on = lit ? a === lit || b === lit : focusProj && inPick(a) && inPick(b)
        if (lit || focusProj ? !on : a.deg > HUB || b.deg > HUB) continue // a hub's hundreds of lines would hide the rest
        if (bright !== !!(lit && on)) continue // only a pointed-at memory's links go over the hole
        g.strokeStyle = lit ? hexA(a === lit ? b.color : a.color, 0.85) : on ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.035)'
        g.beginPath(); g.moveTo(a.s.sx, a.s.sy); g.lineTo(b.s.sx, b.s.sy); g.stroke()
      }
    }
    lines(false)

    // Planets with their moons, far ones first; those behind the hole go before it, so it covers them.
    const moons = new Map([...this.planets.values()].map(p => [p, []]))
    for (const n of this.nodes) if (n.planet) moons.get(n.planet).push(n)
    const system = (p) => {
      if (p.hidden) return
      const dimP = (lit && lit.planet !== p && !(near && [...near].some(m => m.planet === p))) || (focusProj && focusProj !== p.name)
      const ms = moons.get(p)
      const moon = n => {
        if (n.hidden) return
        const size = (1.7 + Math.min(n.deg, 12) * 0.16) * n.s.f
        const dim = lit ? n !== lit && !near.has(n) : focusProj && !inPick(n)
        g.fillStyle = hexA(n.color, dim ? 0.15 : n.s.side > 0 ? 1 : 0.75)
        g.fillRect(n.s.sx - size / 2, n.s.sy - size / 2, size, size)
        if (n === lit) { g.strokeStyle = '#ffffff'; g.strokeRect(n.s.sx - size, n.s.sy - size, size * 2, size * 2) }
      }
      for (const n of ms) if (n.s.depth < p.s.depth) moon(n) // moons behind the planet
      drawPlanet(g, p, p.s, v, dimP)
      if (p.name === focusProj) {
        const R = p.size * v.scale * p.s.f
        g.strokeStyle = 'rgba(255,255,255,0.7)'
        g.beginPath(); g.arc(p.s.sx, p.s.sy, R + 5, 0, Math.PI * 2); g.stroke()
      }
      for (const n of ms) if (n.s.depth >= p.s.depth) moon(n) // and in front of it
    }
    const ordered = [...this.planets.values()].sort((a, b) => a.s.depth - b.s.depth)
    for (const p of ordered) if (p.s.side < 0) system(p)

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
    for (const p of ordered) if (p.s.side >= 0) system(p)

    lines(true)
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

    g.font = '10px ' + getComputedStyle(document.body).getPropertyValue('--font-monospace')
    const boxes = []
    // Every visible planet is named; then the memory in focus and its neighbours, or a picked project's busiest.
    for (const p of [...this.planets.values()].sort((a, b) => b.count - a.count)) {
      if (p.hidden) continue
      const box = this.planetLabel(g, p, boxes, p.name === focusProj)
      if (box) boxes.push(box)
    }
    const tagged = lit ? [lit, ...[...near].sort((a, b) => b.deg - a.deg)] : [this.center].filter(Boolean).concat(
      focusProj ? this.nodes.filter(n => !n.hidden && inPick(n)).sort((a, b) => b.deg - a.deg) : [])
    let shown = 0
    for (const n of tagged) {
      if (shown >= MAX_LABELS) break
      if (n.hidden) continue
      const box = this.label(g, n, n === lit, boxes)
      if (box) { boxes.push(box); shown++ }
    }
  }

  /** A planet's name over it, in its own colour, with how many memories it holds. */
  planetLabel(g, p, boxes, main) {
    const R = p.size * this.view.scale * p.s.f
    const name = p.name.length > 26 ? p.name.slice(0, 25) + '…' : p.name
    const text = `${name.toUpperCase()} · ${p.count}`
    const wd = g.measureText(text).width + 10, x = p.s.sx - wd / 2, y = p.s.sy - R - 10
    const box = [x, y - 12, x + wd, y + 4]
    if (!main && boxes.some(b => box[0] < b[2] && b[0] < box[2] && box[1] < b[3] && b[1] < box[3])) return null
    g.fillStyle = main ? 'rgba(255,255,255,0.95)' : 'rgba(0,0,0,0.7)'
    g.fillRect(x, y - 12, wd, 16)
    g.fillStyle = main ? '#000000' : hsl(p.look.hue, 60, 78)
    g.fillText(text, x + 5, y)
    return box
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
module.exports.planetLook = planetLook
module.exports.project = project
module.exports.at = at
module.exports.BrainView = BrainView
