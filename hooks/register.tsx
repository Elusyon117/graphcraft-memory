import { atom, read, update } from 'claude-code'
import type { EngineInterface as Engine, Register } from 'claude-code'

import type { Clawd, Dupes, DupePair, Fixing, PaneFact, PaneView, Project, Projects, Searched, Tab, Used } from '../types'

// graphcraft-memory, the mod side. Python (graph/) owns the graph; this module only decides when things run:
// - prompt.submit: recall the facts linked to the prompt and attach them as context (never blocks a prompt); recall
//   runs in one Python process kept warm for the session (graph/serve.py), else in a fresh recall.py
// - turn.complete: keep a draft of the conversation; every `captureEvery` messages of yours, read the new part now,
//   so what is settled mid-session is recalled in this session too; session.end marks the draft finished;
//   session.compact queues it
// - session.start: read other mods' feeder files (graph/feeders.py), then extract queued conversations in the
//   background with a small model, and tell the user
// - Read, Edit and Write calls: the paths a session works in; session.start learns each code file's outline
//   (graph/files.py, no model): opening comment, exports and imports, as FILE facts
// - session.start also reads the project's docs (graph/docs.py): graphcraft: front-matter in any .md at once, and
//   CLAUDE.md and docs/*.md through the small model when they changed (setting learnDocs)
// - /graph-memory, /graph-memory-undo, /graph-view: see what was learned, take a session back out, open the map
// - /graph-merge (and Duplicates in the pane): join a node saved twice under two names, or mark the pair distinct;
//   graph/dupes.py suggests, the person decides, Undo puts it back
// - /graph-rename (and Rename in the pane): give a session your own name; a later capture never replaces it
// - /graph-export, /graph-import: carry memory to another PC as one file; import merges (graph/sync.py)
// - /graph-compact: graph compact by hand (save, resume note, clear, continue fresh), at any size.
// - /graph-vault <folder>: write memory as Obsidian notes (graph/vault.py) after each capture and at session start.
// - /graph-sync <folder>: keep PCs in step through a synced folder (OneDrive); merged at session start, written after
//   each capture
// - the Memory pane (/graph-pane): search memory, facts used for the prompt, facts learned last session, open
//   problems; Forget or Fix any fact (Fix: pick the right link, or tell Claude what is true);
//   and a brief band above the prompt until the first message

const CANDIDATES: readonly (readonly string[])[] = [['py', '-3'], ['python3'], ['python']]
const RECALL_TIMEOUT_MS = 5000
const CAPTURE_TIMEOUT_MS = 30000
const MAX_PROMPT_CHARS = 8000
const EXTRACT_MAX_TOKENS = 4096
const FIX_JSON_SYSTEM =
  'The text below was meant to be one JSON object but does not parse. Return it as one valid JSON object: keep every ' +
  'node, edge and field as it is, escape quotes inside strings, add missing commas or brackets. Return only the JSON.'

type Json = Record<string, unknown>
type Turn = { role: string; text: string }

const PANE = 'memory'
// The terminal seats the pane inline in about a third of the screen: keep it short enough that the buttons show.
const PANE_ROWS = 22
const SHOW_USED = 8
const SHOW_LEARNED = 10
const SHOW_PROJECT = 12
// Clawd's size in the pane, the same in every mode (graph/clawd.py FRAME at half scale).
const CLAWD_W = 96
const CLAWD_H = 64
// Change a tag when that value's fields change: it declines what an earlier version stored, which outlives a reload.
const used = atom({ plugin: 'graphcraft-memory', key: 'used' } as const, null, { shape: 'used-2' })
const view = atom({ plugin: 'graphcraft-memory', key: 'view' } as const, null, { shape: 'view-2' })
const clawd = atom({ plugin: 'graphcraft-memory', key: 'clawd' } as const, null, { shape: 'clawd-3' })
const briefShown = atom({ plugin: 'graphcraft-memory', key: 'briefShown' } as const, true, { shape: 'brief-1' })
// True while the pane shows the field that renames the last session.
const renaming = atom({ plugin: 'graphcraft-memory', key: 'renaming' } as const, false, { shape: 'renaming-1' })
// The pane's search results, and the fact being corrected.
const searched = atom({ plugin: 'graphcraft-memory', key: 'searched' } as const, null as Searched | null, { shape: 'searched-1' })
const fixing = atom({ plugin: 'graphcraft-memory', key: 'fixing' } as const, null as Fixing | null, { shape: 'fixing-1' })
const SHOW_SEARCH = 6
// Nodes likely saved twice under two names (graph/dupes.py), for the pane's Duplicates section.
const dupes = atom({ plugin: 'graphcraft-memory', key: 'dupes' } as const, null as Dupes | null, { shape: 'dupes-1' })
const SHOW_DUPES = 8
// The pane's open tab; every project and the one opened (graph/pane.py projects); true while memory is being saved.
const tab = atom({ plugin: 'graphcraft-memory', key: 'tab' } as const, 'now' as Tab, { shape: 'tab-1' })
const projects = atom({ plugin: 'graphcraft-memory', key: 'projects' } as const, null as Projects | null, { shape: 'projects-2' })
// The one list row shown open ("pr:<id>" a project, "pb:<name>" a problem), and the project whose tag is being edited.
const expanded = atom({ plugin: 'graphcraft-memory', key: 'expanded' } as const, null as string | null, { shape: 'expanded-1' })
const TAG_COLORS = [
  { value: '#4A90D9', label: 'Blue' }, { value: '#57AB5A', label: 'Green' }, { value: '#E8892E', label: 'Orange' },
  { value: '#E5534B', label: 'Red' }, { value: '#986EE2', label: 'Purple' }, { value: '#D461A6', label: 'Pink' },
  { value: '#39B8B0', label: 'Teal' }, { value: '#D9B23A', label: 'Yellow' }, { value: '#8A8A90', label: 'Gray' },
]
const busy = atom({ plugin: 'graphcraft-memory', key: 'busy' } as const, false, { shape: 'busy-1' })
// The pane scrolls its own list under a pinned header and tabs: the first row shown, and how many rows the list had.
const scrollAt = atom({ plugin: 'graphcraft-memory', key: 'scrollAt' } as const, 0, { shape: 'scroll-1' })
let listRows = 0

// The warm recall process (graph/serve.py): its port and this session's token once it has said its port.
let warm: { port: number; token: string } | undefined
let warmStarting = false
const WARM_TIMEOUT_MS = 2000

type Recalled = {
  facts: number
  summary: string
  context: string
  db: string
  prompt_chars: number
  triples?: PaneFact[]
  matched?: string[]
  more?: number
}

/** Starts graph/serve.py for the session's life (the spawn loop ends with the module); never throws. */
function startWarm($: Engine, py: readonly string[]): void {
  if (warm || warmStarting) return
  warmStarting = true
  const token = crypto.randomUUID()
  void (async () => {
    try {
      const child = $.process.spawn({ argv: [...py, '-I', `${slash($.plugin.root)}/graph/serve.py`], env: { GRAPHCRAFT_TOKEN: token } })
      let said = ''
      for await (const { stream, text } of child) {
        if (stream === 'stderr') $.ui.log(`graphcraft-memory: serve.py: ${text.slice(0, 300)}`, { to: 'debug' })
        else if (!warm) {
          said += text
          const port = /"port":\s*(\d+)/.exec(said)
          if (port) {
            warm = { port: Number(port[1]), token }
            warmStarting = false
          }
        }
      }
    } catch (err) {
      $.ui.log(`graphcraft-memory: warm recall did not start: ${String(err).slice(0, 200)}`, { to: 'debug' })
    } finally {
      warm = undefined
      warmStarting = false
    }
  })()
}

/** Recall through the warm process; undefined when it is not there or does not answer in time. */
async function recallWarm($: Engine, prompt: string, cwd: string, session: string): Promise<Recalled | undefined> {
  const w = warm
  if (!w) return undefined
  try {
    const late = new Promise<undefined>(done => setTimeout(() => done(undefined), WARM_TIMEOUT_MS))
    const r = await Promise.race([
      $.http.fetch(`http://127.0.0.1:${w.port}/recall`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Token': w.token },
        body: JSON.stringify({ prompt, cwd, session }),
      }),
      late,
    ])
    if (r?.ok) return JSON.parse(r.text) as Recalled
  } catch {
    // not answering: below
  }
  if (warm === w) warm = undefined // a fresh one starts with this prompt's fallback
  return undefined
}

// Found once per load; undefined = not looked yet, null = no Python 3 on this machine.
let python: readonly string[] | null | undefined
// One extraction pass at a time in this process (claims in Python keep two sessions apart).
let draining = false

// Graph compact (graph/resume.py): past the limit, wait for the reply to end, save to memory, write a resume note,
// /clear, and seed the fresh session with it. Module variables, because they must survive /clear.
const COMPACT_HEADROOM = 40000 // a fresh session hands off no sooner than this past its own starting size
const COMPACT_MAX_IN_ROW = 2 // handoffs with no message from the person in between, then it waits for one
const SEED_PREFIX = '[graph compact]'
let compacting = false
let compactPending: { from: string; note: string; tokens: number } | undefined
let compactSeeded: string | undefined
let compactFloor: number | undefined
let compactInRow = 0
let compactStopTurn = false
let compactWarned = false
const kTokens = (n: number) => `${Math.round(n / 1000)}k`
let compactCfg = { isOn: false, at: 450000, isCapturing: true, model: 'haiku' }

const slash = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
const parent = (p: string) => slash(p).replace(/\/[^/]*$/, '')
const plural = (n: number, word: string) => `${n} ${n === 1 ? word : word.endsWith('y') ? `${word.slice(0, -1)}ies` : `${word}s`}`

async function findPython($: Engine): Promise<readonly string[] | null> {
  if (python !== undefined) return python
  for (const argv of CANDIDATES) {
    try {
      const r = await $.process.run([...argv, '--version'], { timeoutMs: 5000 })
      if (r.exitCode === 0 && /Python 3\./.test(r.stdout + r.stderr)) return (python = argv)
    } catch {
      // not installed under this name
    }
  }
  $.ui.log('graphcraft-memory: no Python 3 found (tried py -3, python3, python); memory is off.', { to: 'debug' })
  return (python = null)
}

/** Runs graph/<script> and parses its one JSON line; undefined (and a debug line) on any failure. */
async function runPy($: Engine, script: string, args: readonly string[], timeoutMs: number): Promise<Json | undefined> {
  const py = await findPython($)
  if (!py) return undefined
  const r = await $.process.run([...py, '-I', `${slash($.plugin.root)}/graph/${script}`, ...args], { timeoutMs })
  if (r.exitCode !== 0) {
    $.ui.log(`graphcraft-memory: ${script} ${args[0] ?? ''} failed: ${r.stderr.slice(0, 300)}`, { to: 'debug' })
    return undefined
  }
  try {
    const out = JSON.parse(r.stdout) as Json
    if (typeof out.error === 'string') $.ui.log(`graphcraft-memory: ${script} ${args[0] ?? ''}: ${out.error}`, { to: 'debug' })
    return out
  } catch {
    $.ui.log(`graphcraft-memory: ${script} ${args[0] ?? ''} printed no JSON`, { to: 'debug' })
    return undefined
  }
}

/** Where the graph and its queue live; mirrors store.db_path() so both sides agree. */
async function dataDir($: Engine): Promise<string> {
  const db = await $.env.get('GRAPHCRAFT_DB')
  if (db) return parent(db)
  const config = await $.env.get('CLAUDE_CONFIG_DIR')
  if (config) return `${slash(config)}/graphcraft-memory`
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? '~'
  return `${slash(home)}/.claude/graphcraft-memory`
}

const safeId = (sessionId: string) => sessionId.replace(/[^\w-]/g, '_')

/**
 * Writes the conversation as a capture job. `pending/` queues it now (before a compaction); `drafts/` keeps the
 * session's running copy, rewritten after every reply, which capture.py queues once the session has ended.
 * Only role and text: tool calls and results are left out here.
 */
async function saveJob($: Engine, where: 'pending' | 'drafts', trigger: string, messages: readonly Turn[]): Promise<void> {
  const turns = messages
    .filter(m => (m.role === 'user' || m.role === 'assistant') && m.text.trim() !== '')
    .map(m => ({ role: m.role, text: m.text }))
  if (!turns.some(m => m.role === 'user')) return
  const sessionId = await $.session.id()
  const name = where === 'pending' ? `${safeId(sessionId)}-${Date.now()}.json` : `${safeId(sessionId)}.json`
  const file = `${await dataDir($)}/${where}/${name}`
  const job = { version: 1, sessionId, project: await $.session.cwd(), trigger, at: Date.now(), messages: turns }
  await $.fs.write(file, JSON.stringify(job))
  $.ui.log(`graphcraft-memory: saved ${plural(turns.length, 'message')} (${trigger}) to ${file}`, { to: 'debug' })
}

/** Extracts every queued conversation: claim, prepare, one model call, apply. Never throws. */
async function drain($: Engine, model: string, from = 'earlier conversation'): Promise<void> {
  if (draining) return
  draining = true
  await update($, busy, () => true)
  let facts = 0
  let sessions = 0
  try {
    const queued = await runPy($, 'capture.py', ['pending'], CAPTURE_TIMEOUT_MS)
    const files = Array.isArray(queued?.files) ? (queued.files as string[]) : []
    for (const queuedFile of files) {
      const claimed = await runPy($, 'capture.py', ['claim', queuedFile], CAPTURE_TIMEOUT_MS)
      const file = typeof claimed?.claimed === 'string' ? claimed.claimed : undefined
      if (!file) continue

      const prep = await runPy($, 'capture.py', ['prepare', file], CAPTURE_TIMEOUT_MS)
      if (!prep || typeof prep.error === 'string') {
        await runPy($, 'capture.py', ['fail', file, String(prep?.error ?? 'prepare failed')], CAPTURE_TIMEOUT_MS)
        continue
      }
      if (typeof prep.skip === 'string') {
        await runPy($, 'capture.py', ['discard', file, prep.skip], CAPTURE_TIMEOUT_MS)
        continue
      }

      const reply = await $.model.complete({
        model,
        system: String(prep.system),
        prompt: String(prep.prompt),
        maxTokens: EXTRACT_MAX_TOKENS,
      })
      if (!reply.isAnswered) {
        await runPy($, 'capture.py', ['fail', file, `model: ${reply.reason}`], CAPTURE_TIMEOUT_MS)
        continue
      }
      const replyFile = file.replace(/\.json$/, '.reply.txt')
      await $.fs.write(replyFile, reply.text)
      let applied = await runPy($, 'capture.py', ['apply', file, replyFile], CAPTURE_TIMEOUT_MS)
      if (typeof applied?.error === 'string' && /JSON|no JSON object/.test(applied.error)) {
        const fixed = await $.model.complete({ model, system: FIX_JSON_SYSTEM, prompt: `Parse error: ${applied.error}\n\n${reply.text}`, maxTokens: EXTRACT_MAX_TOKENS })
        if (fixed.isAnswered) {
          await $.fs.write(replyFile, fixed.text)
          applied = await runPy($, 'capture.py', ['apply', file, replyFile], CAPTURE_TIMEOUT_MS)
        }
      }
      if (!applied || typeof applied.error === 'string') {
        await runPy($, 'capture.py', ['fail', file, String(applied?.error ?? 'apply failed')], CAPTURE_TIMEOUT_MS)
        continue
      }
      facts += Number(applied.facts ?? 0)
      sessions += 1
    }
  } catch (err) {
    $.ui.log(`graphcraft-memory: capture stopped: ${String(err).slice(0, 300)}`, { to: 'debug' })
  } finally {
    draining = false
    await update($, busy, () => false)
  }
  if (facts > 0) $.ui.toast(`memory: +${plural(facts, 'fact')} from ${from === 'this conversation' ? from : plural(sessions, from)}`)
  if (facts > 0) await syncNow($) // the other PC sees this at its next session start
  if (facts > 0) await vaultNow($)
}

/** Merges the other PCs' memory from the sync folder and writes this PC's (graph/sync.py run). Never throws. */
async function syncNow($: Engine): Promise<Json | undefined> {
  const out = await runPy($, 'sync.py', ['run'], CAPTURE_TIMEOUT_MS)
  for (const p of Array.isArray(out?.problems) ? (out.problems as string[]) : []) $.ui.log(`graphcraft-memory: sync: ${p}`, { to: 'debug' })
  return out
}

/** Writes memory into the Obsidian vault (graph/vault.py run; off until /graph-vault). Never throws. */
async function vaultNow($: Engine): Promise<Json | undefined> {
  const out = await runPy($, 'vault.py', ['run'], CAPTURE_TIMEOUT_MS)
  if (typeof out?.error === 'string') $.ui.log(`graphcraft-memory: vault: ${out.error}`, { to: 'debug' })
  return out
}

function vaultText(out: Json | undefined): string {
  if (!out) return 'The vault was not written (is Python 3 installed?).'
  if (typeof out.error === 'string') return `The vault was not written: ${out.error}`
  if (out.vault === 'off') return 'The Obsidian vault is off. Turn it on with /graph-vault <folder>, e.g. /graph-vault %OneDrive%/graphcraft-vault'
  return `Memory is in ${slash(String(out.vault))}/graphcraft-memory: ${plural(Number(out.notes), 'note')}, ` +
    `${Number(out.written)} written, ${Number(out.removed)} removed. In Obsidian: Open folder as vault, then pick ${slash(String(out.vault))}.`
}

function syncText(out: Json | undefined): string {
  if (!out) return 'Sync failed (is Python 3 installed?).'
  if (typeof out.error === 'string') return `Sync failed: ${out.error}`
  if (out.sync === 'off') return 'Sync is off. Turn it on with /graph-sync <folder>, e.g. /graph-sync %OneDrive%/graphcraft-memory-sync'
  const merged = Array.isArray(out.merged) ? (out.merged as Json[]) : []
  const lines = [`Syncing through ${slash(String(out.sync))} as ${String(out.pc)}.`]
  for (const m of merged) lines.push(`  from ${String(m.pc)}: +${plural(Number(m.facts), 'fact')}, +${plural(Number(m.nodes), 'node')}, ${Number(m.retired)} retired`)
  if (merged.length === 0) lines.push('  nothing new from other PCs')
  lines.push(`  wrote ${plural(Number(out.exported ?? 0), 'fact')} for the other PCs`)
  for (const p of Array.isArray(out.problems) ? (out.problems as string[]) : []) lines.push(`  problem: ${p}`)
  return lines.join('\n')
}

/** Reads the project's docs (graph/docs.py): front-matter at once, changed key docs through the model. Never throws. */
async function learnDocs($: Engine, model: string, useModel: boolean, vault = false): Promise<void> {
  // vault: the person's own notes in the Obsidian vault (docs.py --vault) instead of this project's docs
  const where = vault ? ['--vault'] : ['--cwd', await $.session.cwd()]
  let facts = 0
  let read = 0
  const failed: string[] = []
  const name = (file: string) => file.split(/[\\/]/).pop() ?? file
  try {
    const scan = await runPy($, 'docs.py', ['scan', ...where], CAPTURE_TIMEOUT_MS)
    if (!scan || typeof scan.error === 'string') {
      $.ui.log(`graphcraft-memory: docs: ${String(scan?.error ?? 'no answer')}`, { to: 'debug' })
      return
    }
    for (const p of Array.isArray(scan.problems) ? (scan.problems as string[]) : []) $.ui.log(`graphcraft-memory: docs: ${p}`, { to: 'debug' })
    facts += Number(scan.facts ?? 0)
    read += Number(scan.docs ?? 0)
    const jobs = useModel && Array.isArray(scan.jobs) ? (scan.jobs as string[]) : []
    for (const file of jobs) {
      const prep = await runPy($, 'docs.py', ['prepare', file, ...where], CAPTURE_TIMEOUT_MS)
      if (!prep || typeof prep.error === 'string') {
        failed.push(`${name(file)}: ${String(prep?.error ?? 'prepare gave no answer')}`)
        continue
      }
      const reply = await $.model.complete({ model, system: String(prep.system), prompt: String(prep.prompt), maxTokens: EXTRACT_MAX_TOKENS })
      if (!reply.isAnswered) {
        failed.push(`${name(file)}: model ${reply.reason}`) // the doc stays unread and is tried at the next session start
        continue
      }
      const replyFile = `${await dataDir($)}/tmp/doc-${Date.now()}.reply.txt`
      await $.fs.write(replyFile, reply.text)
      let applied = await runPy($, 'docs.py', ['apply', file, replyFile, ...where], CAPTURE_TIMEOUT_MS)
      // A reply that does not parse gets one repair call, as a conversation's does (it failed 9 times by 2026-12-18).
      if (typeof applied?.error === 'string' && /JSON|no JSON object/.test(applied.error)) {
        const fixed = await $.model.complete({ model, system: FIX_JSON_SYSTEM, prompt: `Parse error: ${applied.error}\n\n${reply.text}`, maxTokens: EXTRACT_MAX_TOKENS })
        if (fixed.isAnswered) {
          await $.fs.write(replyFile, fixed.text)
          applied = await runPy($, 'docs.py', ['apply', file, replyFile, ...where], CAPTURE_TIMEOUT_MS)
        }
      }
      if (!applied || typeof applied.error === 'string') {
        failed.push(`${name(file)}: ${String(applied?.error ?? 'apply gave no answer')}`)
        continue
      }
      facts += Number(applied.facts ?? 0)
      read += 1
    }
  } catch (err) {
    $.ui.log(`graphcraft-memory: docs stopped: ${String(err).slice(0, 300)}`, { to: 'debug' })
  }
  if (facts > 0) $.ui.toast(`memory: +${plural(facts, 'fact')} from ${plural(read, vault ? 'vault note' : 'project doc')}`)
  for (const f of failed) $.ui.log(`graphcraft-memory: docs: ${f}`, { to: 'debug' })
  if (failed.length > 0) $.ui.toast(`memory: could not read ${failed[0].slice(0, 160)}${failed.length > 1 ? ` (+${failed.length - 1} more)` : ''}; tried again next session`)
}

async function memoryReport($: Engine): Promise<string> {
  const stats = await runPy($, 'store.py', ['stats'], CAPTURE_TIMEOUT_MS)
  const recent = await runPy($, 'capture.py', ['recent', '5'], CAPTURE_TIMEOUT_MS)
  const queued = await runPy($, 'capture.py', ['pending'], CAPTURE_TIMEOUT_MS)
  if (!stats) return 'Could not read the graph (is Python 3 installed?).'
  const lines = [
    `${plural(Number(stats.entities ?? 0), 'node')}, ${plural(Number(stats.relations ?? 0), 'fact')}` +
      ` from ${plural(Number(stats.origins ?? 0), 'source')}`,
    `graph: ${slash(String(stats.path ?? ''))}`, // forward slashes: a terminal's markdown eats "\."
  ]
  if (draining) lines.push('Reading earlier conversations right now: run /graph-memory again in a few seconds.')
  const waiting = Array.isArray(queued?.files) ? queued.files.length : 0
  if (waiting > 0) lines.push(`${plural(waiting, 'conversation')} waiting to be read`)
  const failedJobs = Number(queued?.failed ?? 0)
  if (failedJobs > 0) lines.push(`${plural(failedJobs, 'conversation')} could not be read yet; each is tried again once a day`)
  const captures = Array.isArray(recent?.captures) ? (recent.captures as Json[]) : []
  if (captures.length > 0) lines.push('', 'Recent:')
  for (const c of captures) {
    const when = new Date(Number(c.at ?? 0) * 1000).toLocaleString()
    const sid = String(c.sessionId ?? '').slice(0, 8)
    const name = typeof c.title === 'string' && c.title ? `  "${c.title}"` : ''
    if (c.event === 'applied' || c.event === 'remembered')
      lines.push(
        `  ${when}  +${plural(Number(c.facts ?? 0), 'fact')}${c.event === 'remembered' ? ' remembered' : ''}` +
          `  session ${sid}${name}  ${String(c.project ?? '')}`,
      )
    else lines.push(`  ${when}  ${String(c.event)}  session ${sid}${name}  ${String(c.reason ?? '')}`)
  }
  lines.push('', 'Take a session back out with /graph-memory-undo (the last one) or /graph-memory-undo <session id>.')
  lines.push('Name a session with /graph-rename <session id or last> <name>.')
  return lines.join('\n')
}

const SEARCH_TOOL = 'mcp__graphcraft-memory__memory_search'
const REMEMBER_TOOL = 'mcp__graphcraft-memory__memory_remember'
type Vocab = { types: Record<string, string>; predicates: Record<string, string> }

async function registerRemember($: Engine, vocab: Vocab): Promise<void> {
  const types = Object.entries(vocab.types).map(([k, v]) => `${k}: ${v}`).join('\n')
  const predicates = Object.values(vocab.predicates).join('\n')
  const node = {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Full name, without the type word ("Linked layer", not "Linked layer decision")' },
      type: { type: 'string', enum: Object.keys(vocab.types) },
      description: { type: 'string', description: 'One short sentence: conditions, numbers, dates, the reason' },
      scope: { type: 'string', enum: ['global'], description: 'Only when it holds in every project (most preferences)' },
    },
    required: ['name', 'type'],
    additionalProperties: false,
  }
  const edge = {
    type: 'object',
    properties: {
      source: { type: 'string' },
      predicate: { type: 'string', enum: Object.keys(vocab.predicates) },
      target: { type: 'string' },
    },
    required: ['source', 'predicate', 'target'],
    additionalProperties: false,
  }
  await $.tool.register({
    name: 'memory_remember',
    description:
      "Save facts to the user's knowledge-graph memory the moment they are settled, so later sessions know them: " +
      'a decision and its reason, a problem and what fixed it (or that it is still open), a preference about how ' +
      'to work, what a project uses or is made of. Not for chores (commits, releases, test runs), plans that will ' +
      'change, or what memory already holds. Link the current project by its folder name as a PROJECT node; call ' +
      'the person "User" (PERSON). Every edge must read as a true sentence "source predicate target" with the types ' +
      'the predicate allows; anything else is dropped and reported back. Use retire for facts that are no longer ' +
      `true. At most 15 edges.\n\nTypes:\n${types}\n\nPredicates (source predicate target):\n${predicates}`,
    inputSchema: {
      type: 'object',
      properties: {
        nodes: { type: 'array', items: node, description: 'Every node an edge names, unless memory already has it' },
        edges: { type: 'array', items: edge, maxItems: 15 },
        retire: { type: 'array', items: edge, description: 'Facts that are no longer true' },
      },
      required: ['nodes', 'edges'],
      additionalProperties: false,
    },
    isDeferred: false,
  })
}

/** A new round of recall's "already sent" list for this session (after a compaction or a rewind). */
async function bumpRound($: Engine, sid: string): Promise<void> {
  await $.store.set(`compactions:${sid}`, Number((await $.store.get(`compactions:${sid}`)) ?? 0) + 1)
}

const factKey = (f: PaneFact) => `${f.source_id}|${f.predicate}|${f.target_id}`

/** Facts the person pressed Keep on, for the session they came from: they leave the Learned list. */
async function keptKeys($: Engine, sessionId: string): Promise<string[]> {
  const kept = (await $.store.get('kept')) as { sessionId?: string; keys?: string[] } | undefined
  return kept?.sessionId === sessionId && Array.isArray(kept.keys) ? kept.keys : []
}

async function keep($: Engine, sessionId: string, keys: readonly string[]): Promise<void> {
  const all = [...new Set([...(await keptKeys($, sessionId)), ...keys])]
  await $.store.set('kept', { sessionId, keys: all })
  await update($, view, v =>
    v?.learned ? { ...v, learned: { ...v.learned, facts: v.learned.facts.filter(f => !all.includes(factKey(f))) } } : v,
  )
}

/** Reads graph/pane.py state into the pane's value; leaves the old value on a failure. */
async function refreshView($: Engine): Promise<void> {
  const out = await runPy($, 'pane.py', ['state', '--cwd', await $.session.cwd()], CAPTURE_TIMEOUT_MS)
  if (!out || typeof out.error === 'string') return
  const next = out as unknown as PaneView
  if (next.learned) {
    const kept = await keptKeys($, next.learned.sessionId)
    next.learned = { ...next.learned, facts: next.learned.facts.filter(f => !kept.includes(factKey(f))) }
  }
  await update($, view, () => next)
}

/** Names a session ("last", an id or its first characters) through store.py; the reply line for the person. */
async function renameSession($: Engine, which: string, title: string): Promise<string> {
  const out = await runPy($, 'store.py', ['rename', which, '--', title], CAPTURE_TIMEOUT_MS)
  if (!out || typeof out.renamed !== 'string')
    return `Not renamed (${String(out?.reason ?? out?.error ?? 'memory could not be reached')}).`
  await refreshView($)
  return `Session ${out.renamed.slice(0, 8)} is now "${String(out.title)}".`
}

/** Swaps one fact in the pane's lists (`to` undefined: drops it). */
async function replaceFact($: Engine, from: PaneFact, to?: PaneFact): Promise<void> {
  const k = factKey(from)
  const swap = (facts: PaneFact[]) => facts.flatMap(x => (factKey(x) === k ? (to ? [to] : []) : [x]))
  await update($, used, u => (u ? { ...u, facts: swap(u.facts) } : u))
  await update($, searched, s => (s ? { ...s, facts: swap(s.facts) } : s))
}

async function forgetFact($: Engine, f: PaneFact): Promise<void> {
  await runPy($, 'pane.py', ['forget', f.source_id, f.predicate, f.target_id], CAPTURE_TIMEOUT_MS)
  await replaceFact($, f)
  const k = factKey(f)
  await update($, projects, p =>
    p?.open ? { ...p, open: { ...p.open, facts: p.open.facts.filter(x => factKey(x) !== k), total: p.open.total - 1 } } : p,
  )
  await refreshView($)
}

async function searchMemory($: Engine, query: string): Promise<void> {
  await update($, fixing, () => null)
  if (!query.trim()) return void (await update($, searched, () => null))
  const out = await runPy($, 'tools.py', ['search', '--cwd', await $.session.cwd(), '--', query.trim().slice(0, 500)], CAPTURE_TIMEOUT_MS)
  const facts = Array.isArray(out?.triples) ? (out.triples as PaneFact[]) : []
  await update($, searched, () => ({ query: query.trim(), facts: facts.slice(0, SHOW_SEARCH), more: Math.max(0, facts.length - SHOW_SEARCH) }))
}

/** Opens the Fix box under one row: `where` is the list ("u" used, "s" search), since one fact can be in both and
 * two boxes would draw two elements with the same key, which the pane refuses to draw at all. */
async function openFix($: Engine, f: PaneFact, where: string): Promise<void> {
  const out = await runPy($, 'pane.py', ['links', f.source_id, f.target_id], CAPTURE_TIMEOUT_MS)
  const links = Array.isArray(out?.links) ? (out.links as Fixing['links']) : []
  await update($, fixing, () => ({ key: `${where}:${factKey(f)}`, links }))
}

async function relinkFact($: Engine, f: PaneFact, link: string): Promise<void> {
  if (link === f.predicate) return
  const args = ['relink', f.source_id, f.predicate, f.target_id, link, '--session', await $.session.id(), '--project', await $.session.cwd()]
  const out = await runPy($, 'pane.py', args, CAPTURE_TIMEOUT_MS)
  const fixed = out?.fact as PaneFact | undefined
  if (!fixed) return void $.ui.toast(`memory: not changed (${String(out?.error ?? 'no answer')})`)
  await replaceFact($, f, fixed)
  await update($, fixing, () => null)
  $.ui.toast(`memory: now "${fixed.source} ${fixed.predicate.replace(/_/g, ' ')} ${fixed.target}"`)
  await refreshView($)
}

const dupeKey = (p: DupePair) => `${p.from.id}|${p.into.id}`

/** Re-reads the likely duplicates; keeps the last merge so its Undo stays. */
async function loadDupes($: Engine): Promise<void> {
  const out = await runPy($, 'dupes.py', ['suggest', '--limit', '10'], CAPTURE_TIMEOUT_MS)
  if (!Array.isArray(out?.pairs)) return
  const located = await runPy($, 'locate.py', ['list'], CAPTURE_TIMEOUT_MS)
  const notFiles = (Array.isArray(located?.files) ? (located.files as { id: string; name: string; status: string }[]) : [])
    .filter(f => f.status === 'notfile').map(f => ({ id: f.id, name: f.name }))
  await update($, dupes, d => ({ pairs: out.pairs as DupePair[], last: d?.last ?? null, notFiles }))
}

/** "Not a file": re-type it (locate.py retype, a merge Undo can take back), or keep it a file for good. */
async function retypeFile($: Engine, f: { id: string; name: string }, to: 'CONCEPT' | 'ASSET' | 'FILE'): Promise<void> {
  const out = await runPy($, 'locate.py', to === 'FILE' ? ['keep', f.id] : ['retype', f.id, to], CAPTURE_TIMEOUT_MS)
  if (!out || typeof out.error === 'string') return void $.ui.toast(`memory: not changed (${String(out?.error ?? 'no answer')})`)
  if (to !== 'FILE') {
    const text = `"${f.name}" is now ${to === 'ASSET' ? 'an asset' : 'a concept'}.`
    await update($, dupes, d => (d ? { ...d, last: { merge: Number(out.merge), text } } : d))
  }
  await update($, dupes, d => (d ? { ...d, notFiles: (d.notFiles ?? []).filter(x => x.id !== f.id) } : d))
  await refreshView($)
}

/** Joins one pair the way dupes.py suggested; the reply line for the person. */
async function mergeNodes($: Engine, from: string, into: string): Promise<string> {
  const out = await runPy($, 'dupes.py', ['merge', from, into], CAPTURE_TIMEOUT_MS)
  if (!out || typeof out.merged !== 'string') return `Not merged (${String(out?.error ?? 'memory could not be reached')}).`
  const text = `Merged "${out.merged}" into "${String(out.into)}" (${plural(Number(out.facts ?? 0), 'fact')} moved).`
  await update($, dupes, d => ({ pairs: d?.pairs ?? [], last: { merge: Number(out.merge), text } }))
  await loadDupes($)
  await refreshView($)
  return text
}

async function undoMerge($: Engine, which = 'last'): Promise<string> {
  const out = await runPy($, 'dupes.py', ['undo', which], CAPTURE_TIMEOUT_MS)
  if (!out || out.undone === undefined) return `Nothing undone (${String(out?.error ?? 'memory could not be reached')}).`
  await update($, dupes, d => ({ pairs: d?.pairs ?? [], last: null }))
  await loadDupes($)
  await refreshView($)
  return `Undone: "${String(out.restored)}" is its own node again.`
}

async function markDistinct($: Engine, p: DupePair): Promise<void> {
  await runPy($, 'dupes.py', ['distinct', p.from.id, p.into.id], CAPTURE_TIMEOUT_MS)
  await update($, dupes, d => (d ? { ...d, pairs: d.pairs.filter(x => dupeKey(x) !== dupeKey(p)) } : d))
}

/** Clawd and his memory bubble (graph/clawd.py): the clawd-pet mod's frames when installed, else a stand-in. */
async function loadClawd($: Engine): Promise<void> {
  const art = await runPy($, 'clawd.py', ['svg'], CAPTURE_TIMEOUT_MS)
  if (art?.lit && art.idle) await update($, clawd, () => art as unknown as Clawd)
  else $.ui.log('graphcraft-memory: clawd.py gave no art', { to: 'debug' })
}

/** Every project with memories (graph/pane.py projects); keeps the opened one and the last drop. */
async function loadProjects($: Engine): Promise<void> {
  const out = await runPy($, 'pane.py', ['projects'], CAPTURE_TIMEOUT_MS)
  if (!Array.isArray(out?.projects)) return
  await update($, projects, p => ({ list: out.projects as Project[], open: p?.open ?? null, confirm: null, dropped: p?.dropped ?? null }))
}

async function openProject($: Engine, pr: Project | null): Promise<void> {
  if (!pr) return void (await update($, projects, p => (p ? { ...p, open: null, confirm: null } : p)))
  const out = await runPy($, 'pane.py', ['project', pr.id], CAPTURE_TIMEOUT_MS)
  const facts = Array.isArray(out?.facts) ? (out.facts as PaneFact[]) : []
  await update($, projects, p => (p ? { ...p, open: { id: pr.id, name: pr.name, facts, total: Number(out?.total ?? facts.length) }, confirm: null } : p))
}

/** First press asks to confirm; the second retires every memory of the project, which Undo brings back. */
async function dropProject($: Engine, pr: Project): Promise<void> {
  const p = await read($, projects)
  if (p?.confirm !== pr.id) return void (await update($, projects, q => (q ? { ...q, confirm: pr.id } : q)))
  const out = await runPy($, 'pane.py', ['drop-project', pr.id], CAPTURE_TIMEOUT_MS)
  if (typeof out?.at !== 'string') return void $.ui.toast(`memory: not dropped (${String(out?.error ?? 'no answer')})`)
  await update($, projects, q => (q ? { ...q, open: null, confirm: null, dropped: { name: pr.name, at: String(out.at), retired: Number(out.retired) } } : q))
  await loadProjects($)
  await refreshView($)
}

async function undoDrop($: Engine): Promise<void> {
  const d = (await read($, projects))?.dropped
  if (!d) return
  const out = await runPy($, 'pane.py', ['restore', d.at], CAPTURE_TIMEOUT_MS)
  $.ui.toast(`memory: brought back ${plural(Number(out?.restored ?? 0), 'memory')} of ${d.name}`)
  await update($, projects, q => (q ? { ...q, dropped: null } : q))
  await loadProjects($)
  await refreshView($)
}

/** Saves a project's tag and color (graph/pane.py tag; an empty tag clears it), then lists the projects again. */
/** Puts a memory, or a whole project, in a project ("auto": memory decides again); the pane and Obsidian follow. */
async function moveInto($: Engine, nodeId: string, name: string, projectId: string): Promise<void> {
  const into = projectId === 'auto' ? '' : projectId
  const out = await runPy($, 'pane.py', ['move', nodeId, '--into', into], CAPTURE_TIMEOUT_MS)
  if (!out || typeof out.error === 'string') return void $.ui.toast(`Could not move ${name}: ${String(out?.error ?? 'no answer')}`)
  const before = await read($, projects)
  const target = before?.list.find(p => p.id === into)?.name
  await loadProjects($)
  const now = await read($, projects)
  if (now?.open) await openProject($, now.list.find(p => p.id === now.open?.id) ?? null)
  await refreshView($)
  $.ui.toast(into ? `${name} is now in ${target ?? 'that project'}` : `${name}: memory picks its project again`)
  void vaultNow($) // Obsidian and its black hole follow (a few seconds)
}

async function setTag($: Engine, pr: Project, tag: string, color: string): Promise<void> {
  await runPy($, 'pane.py', ['tag', pr.id, '--tag', tag, '--color', color], CAPTURE_TIMEOUT_MS)
  await loadProjects($)
}

/** Puts a prompt to fix one problem in the message box, for the person to edit or send. */
async function startFix($: Engine, p: { name: string; description?: string }, project: string): Promise<void> {
  const text = `Let's fix this open problem in ${project || 'this project'}: "${p.name}"` +
    (p.description ? ` (${p.description.replace(/\.$/, '')})` : '') +
    '. Find the cause and fix it. Once it is fixed, save what fixed it with memory_remember (fixed_by).'
  const out = await $.prompt.fill({ text, mode: 'replace' })
  if (!out.isFilled) $.ui.toast('memory: the message box is busy; the fix prompt was not added')
}

/** "saved 4d ago" from epoch seconds: when memory learned it, not when it was decided. */
function savedAgo(at?: number): string {
  if (!at) return ''
  const days = Math.floor((Date.now() / 1000 - at) / 86400)
  return days < 1 ? 'saved today' : days === 1 ? 'saved yesterday' : `saved ${days}d ago`
}

const typeLabel = (t?: string) => (t ? t.charAt(0) + t.slice(1).toLowerCase().replace(/_/g, ' ') : '')

/** A correction only Claude can make (a wrong name, a fact that should be two): a turn, as if the person typed it. */
async function tellClaude($: Engine, f: PaneFact, truth: string): Promise<void> {
  await update($, fixing, () => null)
  await $.prompt.submit({
    text: `Correct my memory: "${f.source} ${f.predicate} ${f.target}" is wrong. ${truth.trim()} ` +
      'Retire the wrong fact and save what is true with memory_remember.',
    asUser: true,
  })
}

const limitFor = (sid: string) => sid === compactSeeded && compactFloor !== undefined ? Math.max(compactCfg.at, compactFloor + COMPACT_HEADROOM) : compactCfg.at

/** Whether a handoff may start now; says once why not when auto-handoff (another mod doing the same) is loaded. */
async function mayCompact($: Engine, sid: string): Promise<boolean> {
  if (!compactCfg.isOn || compacting || compactPending || compactInRow >= COMPACT_MAX_IN_ROW) return false
  if ((await $.store.get(`compacted:${sid}`)) !== undefined) return false
  if (String((await $.env.get('CLAUDE_CODE_PLUGIN_DIRS')) ?? '').includes('auto-handoff')) {
    if (!compactWarned) $.ui.toast('graph compact is waiting: auto-handoff is loaded and does the same. Remove it to use graph compact.')
    compactWarned = true
    return false
  }
  return true
}

/** Save the conversation as facts, write the resume note, then /clear. Never throws: on failure the session goes on. */
async function graphCompact($: Engine, sid: string, tokens: number, edited: readonly string[]): Promise<void> {
  compacting = true
  compactInRow += 1
  await $.store.set(`compacted:${sid}`, 'started')
  $.ui.toast(`graph compact: ${kTokens(tokens)} reached. Saving to memory, then a fresh start.`)
  try {
    const messages = ((await $.session.messages()) as readonly Turn[])
      .filter(m => (m.role === 'user' || m.role === 'assistant') && m.text.trim() !== '')
      .map(m => ({ role: m.role, text: m.text }))
    if (compactCfg.isCapturing) {
      await saveJob($, 'pending', 'compact', messages)
      await drain($, compactCfg.model, 'this conversation')
    }
    const dir = await dataDir($)
    const job = `${dir}/tmp/resume-${safeId(sid)}.json`
    await $.fs.write(job, JSON.stringify({ sessionId: sid, project: await $.session.cwd(), tokens, messages, edited }))
    const prep = await runPy($, 'resume.py', ['prepare', job], CAPTURE_TIMEOUT_MS)
    let text = ''
    if (typeof prep?.prompt === 'string') {
      const reply = await $.model.complete({ model: compactCfg.model, system: String(prep.system), prompt: prep.prompt, maxTokens: 2000 })
      if (reply.isAnswered) text = reply.text
      else $.ui.log(`graphcraft-memory: resume note model ${reply.reason}; writing it from what code knows`, { to: 'debug' })
    }
    const replyFile = `${dir}/tmp/resume-${safeId(sid)}.reply.txt`
    await $.fs.write(replyFile, text)
    const saved = await runPy($, 'resume.py', ['save', job, replyFile], CAPTURE_TIMEOUT_MS)
    if (typeof saved?.path !== 'string') throw new Error(String(saved?.error ?? 'no resume note'))
    compactPending = { from: sid, note: slash(saved.path), tokens }
    $.command.run({ command: 'clear' } as never).catch((err: unknown) => {
      compactPending = undefined
      $.ui.toast(`graph compact: /clear was refused, so this session goes on. The note is at ${slash(String(saved.path))}`)
      $.ui.log(`graphcraft-memory: graph compact clear refused: ${String(err).slice(0, 200)}`, { to: 'debug' })
    })
  } catch (err) {
    compactPending = undefined
    $.ui.toast('graph compact failed, so this session goes on as it is.')
    $.ui.log(`graphcraft-memory: graph compact: ${String(err).slice(0, 300)}`, { to: 'debug' })
  } finally {
    compacting = false
  }
}

/** The usual trigger, at turn.complete: the reply has ended, so nothing is cut off mid-task. */
async function compactCheck($: Engine, editedIn: (sid: string) => string[]): Promise<void> {
  try {
    const tokens = (await $.session.usage()).context.tokens
    if (tokens === undefined) return
    const sid = await $.session.id()
    if (sid === compactSeeded && compactFloor === undefined) {
      compactFloor = tokens // the fresh session's own starting size
      return
    }
    if (tokens >= limitFor(sid) && await mayCompact($, sid)) void graphCompact($, sid, tokens, editedIn(sid))
  } catch (err) {
    $.ui.log(`graphcraft-memory: graph compact check: ${String(err).slice(0, 200)}`, { to: 'debug' })
  }
}

export const register: Register = (on, options) => {
  const model = typeof options.extractModel === 'string' && options.extractModel ? options.extractModel : 'haiku'
  const isCapturing = options.capture !== false
  const every = typeof options.captureEvery === 'number' ? Math.max(0, Math.round(options.captureEvery)) : 8
  const isWarm = options.warmRecall !== false
  const isLearningDocs = options.learnDocs !== false
  // The rest of the tuning is read by Python (graph/store.py settings), which cleans it; the hook only passes it on.
  const tuning = JSON.stringify({
    recallFacts: options.recallFacts,
    recallHops: options.recallDepth,
    otherProjects: options.otherProjects,
    skipTypes: options.skipTypes,
    mapLayout: typeof options.mapLayout === 'string' ? options.mapLayout.toLowerCase() : undefined,
  })
  // Per session: how many of the person's messages had been queued for reading when it last happened.
  const queuedAt = new Map<string, number>()
  // Per session: the files read and edited (graph/files.py learns their outlines at the next session start).
  const worked = new Map<string, Map<string, 'read' | 'edit'>>()

  // ---- Graph compact: replaces the engine's auto-compact when the setting is on (functions above register).
  compactCfg = {
    isOn: options.graphCompact === true,
    at: typeof options.graphCompactAt === 'number' ? Math.max(20000, Math.round(options.graphCompactAt)) : 450000,
    isCapturing, model,
  }
  const isGraphCompact = compactCfg.isOn
  const editedIn = (sid: string) => [...(worked.get(sid) ?? new Map<string, string>())].filter(([, how]) => how === 'edit').map(([f]) => f)


  on('prompt.submit', async ($, e, next) => {
    if (!e.text.startsWith(SEED_PREFIX)) compactInRow = 0 // a message of the person's: graph compact may hand off again
    if (e.command || e.isMeta || !e.text.trim()) return next(e)
    const py = await findPython($)
    if (!py) return next(e)

    // The prompt goes as an argument, not stdin: in interactive sessions stdin arrived empty. Seeding only needs the
    // words, so a long paste is cut to stay under Windows' command-line limit.
    const prompt = e.text.slice(0, MAX_PROMPT_CHARS)
    const cwd = await $.session.cwd()
    // Facts this session was already given are not sent again (recall.py keeps the list). A compaction summarizes
    // them away and a rewind cuts them off, so either starts a new list: a new round of the same session.
    const sid = await $.session.id()
    try {
      const count = ((await $.session.messages()) as readonly Turn[]).length
      const before = Number((await $.store.get(`messages:${sid}`)) ?? 0)
      if (count < before) await bumpRound($, sid) // rewound: what was sent after this point is gone
      await $.store.set(`messages:${sid}`, count)
    } catch {
      // no message list here: compactions still start new rounds
    }
    const round = Number((await $.store.get(`compactions:${sid}`)) ?? 0)
    const session = `${sid}.${round}`
    let out = isWarm ? await recallWarm($, prompt, cwd, session) : undefined
    const how = out ? 'warm' : 'cold'
    if (!out) {
      if (isWarm) startWarm($, py) // for the next prompt
      const r = await $.process.run(
        [...py, '-I', `${slash($.plugin.root)}/graph/recall.py`, '--json', '--cwd', cwd, '--session', session, '--', prompt],
        { timeoutMs: RECALL_TIMEOUT_MS },
      )
      if (r.exitCode !== 0) {
        $.ui.log(`graphcraft-memory: recall failed: ${r.stderr.slice(0, 300)}`, { to: 'debug' })
        return next(e)
      }
      out = JSON.parse(r.stdout) as Recalled
    }
    $.ui.log(`graphcraft-memory: ${out.facts} facts from ${out.db} (prompt ${out.prompt_chars} chars, ${how})`, { to: 'debug' })
    $.ui.status(out.facts > 0 ? out.summary : undefined)
    await update($, used, () => ({ matched: out.matched ?? [], more: out.more ?? 0, facts: out.triples ?? [] }))
    await update($, briefShown, () => false)
    if (!out.context) return next(e) // a first prompt naming nothing may still carry the project brief
    return next({ ...e, context: [...(e.context ?? []), out.context] })
  })
  // No .catch: the engine lets a prompt through when a prompt.submit hook throws, which is what memory should do.

  // The session's first prompt names the session after its project tag ("# Gaming · <prompt>"), so tagged projects
  // stand out in the sidebar. Only the first: a later prompt never renames what the person or the app chose.
  const titled = new Set<string>()
  on('classic.UserPromptSubmit', async ($, e, next) => {
    const done = await next(e)
    const sid = String(e.session_id ?? '')
    if (done.sessionTitle || !sid || titled.has(sid)) return done
    titled.add(sid)
    const tag = (await read($, view))?.tag
    const words = String(e.prompt ?? '').replace(/\s+/g, ' ').trim().slice(0, 48)
    return tag && words ? { ...done, sessionTitle: `# ${tag} · ${words}` } : done
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'graph-memory', description: 'graphcraft-memory: what is remembered and recent captures' })
    await $.command.register({
      name: 'graph-memory-undo',
      description: 'graphcraft-memory: remove the facts one session added (default: the last one)',
    })
    await $.command.register({
      name: 'graph-view',
      description: 'graphcraft-memory: open the memory map in your browser (optionally: a project name)',
    })
    await $.command.register({ name: 'graph-pane', description: 'graphcraft-memory: open the Memory pane' })
    await $.command.register({
      name: 'graph-export',
      description: 'graphcraft-memory: save all memory to one file to take to another PC (default: Downloads)',
    })
    await $.command.register({
      name: 'graph-import',
      description: 'graphcraft-memory: merge a /graph-export file from another PC into this one',
    })
    await $.command.register({
      name: 'graph-sync',
      description: 'graphcraft-memory: sync memory between PCs: /graph-sync <folder> to start, /graph-sync now, /graph-sync off',
    })
    await $.command.register({
      name: 'graph-compact',
      description: 'graphcraft-memory: hand off now: save this session to memory, write a resume note, clear, and continue fresh',
    })
    await $.command.register({
      name: 'graph-vault',
      description: 'graphcraft-memory: write memory as an Obsidian vault: /graph-vault <folder> to start, /graph-vault now, /graph-vault off',
    })
    await $.command.register({
      name: 'graph-rename',
      description: 'graphcraft-memory: name a session: /graph-rename <session id or last> <name>',
    })
    await $.command.register({
      name: 'graph-merge',
      description: 'graphcraft-memory: list likely duplicate nodes, or /graph-merge <name> into <name>, or /graph-merge undo',
    })
    await $.tool.register({
      name: 'memory_search',
      description:
        "Search the user's knowledge-graph memory (facts from earlier sessions and installed mods: projects, " +
        'decisions and their reasons, problems and their fixes, preferences, tools). Facts linked to each prompt ' +
        'already arrive as context; call this to dig further: something the user refers to from before, a name ' +
        'that context did not cover, or more links around one thing. Returns "source --[predicate]--> target" ' +
        'lines with where each came from, and short descriptions. With impact: true and a file name as the query, ' +
        'what a change to that file would hit instead: the files that import it (directly or through others) and ' +
        'the decisions and problems linked to them; call it before changing what a file exports.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Names or words to look for, e.g. "post-process swap crash"' },
          hops: { type: 'integer', minimum: 1, maximum: 3, description: 'How many links out to walk (default 2)' },
          impact: { type: 'boolean', description: 'The query is a file (graph/store.py or store.py): list what uses it' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      isDeferred: false,
    })
    const started = await next(e)
    const py = await findPython($)
    void (async () => {
      // The person's tuning first, so recall (warm or not), capture and the map all read it.
      await runPy($, 'store.py', ['settings', '--set', tuning], CAPTURE_TIMEOUT_MS)
      if (py && isWarm) startWarm($, py)
      await refreshView($)
      // memory_remember names the types and predicates in force (core plus feeders'), so it waits for Python.
      const vocab = await runPy($, 'tools.py', ['vocab'], CAPTURE_TIMEOUT_MS)
      if (vocab?.types && vocab.predicates) await registerRemember($, vocab as unknown as Vocab)
      await loadClawd($).catch(() => undefined)
      // The pane opens by itself until the person closes it; /graph-pane brings it back.
      if ((await $.store.get('paneClosed')) !== true) await $.ui.open({ id: PANE, title: 'Memory', rows: PANE_ROWS })
      // The other PCs' memory first, so this session recalls their work too (graph/sync.py; off until /graph-sync).
      const synced = await syncNow($)
      const fromOthers = (Array.isArray(synced?.merged) ? (synced.merged as Json[]) : []).reduce((n, m) => n + Number(m.facts ?? 0), 0)
      if (fromOthers > 0) {
        $.ui.toast(`memory: +${plural(fromOthers, 'fact')} from your other PC`)
        await refreshView($)
      }
      // Other mods' facts (graph/feeders.py): only files that changed since the last session start are read.
      const fed = await runPy($, 'feeders.py', ['run'], CAPTURE_TIMEOUT_MS)
      for (const p of Array.isArray(fed?.problems) ? (fed.problems as string[]) : [])
        $.ui.log(`graphcraft-memory: feeder: ${p}`, { to: 'debug' })
      if (Number(fed?.facts ?? 0) > 0) {
        const names = (fed?.loaded as { source: string }[]).map(l => l.source.split(':')[0])
        $.ui.toast(`memory: ${plural(Number(fed?.facts), 'fact')} from ${[...new Set(names)].join(', ')}`)
        await refreshView($)
      }
      if (isCapturing) {
        await drain($, model)
        await refreshView($)
      }
      // The project's own docs: front-matter always, changed key docs through the model when learning is on.
      if (isLearningDocs) {
        await learnDocs($, model, isCapturing)
        await learnDocs($, model, isCapturing, true) // your own notes in the Obsidian vault, when it is on
        await refreshView($)
      }
      // The code files earlier sessions worked in: their opening comment and exports, read by code (graph/files.py).
      if (isLearningDocs) {
        const learned = await runPy($, 'files.py', ['learn'], CAPTURE_TIMEOUT_MS)
        if (Number(learned?.files ?? 0) > 0) {
          $.ui.log(`graphcraft-memory: learned ${plural(Number(learned?.files), 'file')} worked in earlier`, { to: 'debug' })
          await refreshView($)
        }
      }
      // Where each remembered file really is (graph/locate.py): moved, gone, or under another project.
      if (isLearningDocs) {
        const located = await runPy($, 'locate.py', ['run'], CAPTURE_TIMEOUT_MS)
        const parts = [
          Number(located?.refiled ?? 0) > 0 ? `${plural(Number(located?.refiled), 'file')} filed under the right project` : '',
          Number(located?.moved ?? 0) > 0 ? `${plural(Number(located?.moved), 'file')} moved` : '',
          Number(located?.gone ?? 0) > 0 && Number(located?.retired ?? 0) > 0 ? `${plural(Number(located?.gone), 'file')} gone` : '',
        ].filter(Boolean)
        for (const c of Array.isArray(located?.changes) ? (located.changes as string[]) : []) $.ui.log(`graphcraft-memory: files: ${c}`, { to: 'debug' })
        if (parts.length > 0) {
          $.ui.toast(`memory: ${parts.join(', ')}`)
          await refreshView($)
        }
      }
      // One thing saved twice under different types splits its facts: join them (graph/store.py merge_duplicates).
      const merged = await runPy($, 'store.py', ['merge'], CAPTURE_TIMEOUT_MS)
      if (Array.isArray(merged?.merged) && merged.merged.length > 0)
        $.ui.log(`graphcraft-memory: joined duplicate nodes: ${(merged.merged as string[]).join(', ')}`, { to: 'debug' })
      // Names that differ but likely mean one thing: offered in the pane, joined only when the person says so.
      // A new session starts without the last merge's Undo line (it outlives a restart; /graph-merge undo still works).
      await update($, dupes, () => null)
      await loadDupes($)
      await loadProjects($)
      await vaultNow($) // last: after everything this start learned
    })().catch(err => $.ui.log(`graphcraft-memory: session start: ${String(err).slice(0, 200)}`, { to: 'debug' }))
    return started
  })

  on('tool.call', { tool: SEARCH_TOOL }, async ($, e) => {
    const input = e as unknown as { query?: unknown; hops?: unknown; impact?: unknown } // an MCP tool's arguments sit on e itself
    const query = typeof input.query === 'string' ? input.query.trim().slice(0, MAX_PROMPT_CHARS) : ''
    if (!query) return { result: 'Give a query: the names or words to look for.' }
    const hops = typeof input.hops === 'number' ? String(Math.round(input.hops)) : '2'
    const out = await runPy($, 'tools.py', ['search', '--cwd', await $.session.cwd(), '--hops', hops, ...(input.impact === true ? ['--impact'] : []), '--', query], CAPTURE_TIMEOUT_MS)
    if (!out) return { result: 'Memory could not be searched (is Python 3 installed?).' }
    return { result: String(out.text ?? out.error ?? 'No answer from memory.') }
  }).catch(() => ({ result: 'Memory could not be searched just now.' }))

  on('tool.call', { tool: REMEMBER_TOOL }, async ($, e) => {
    const input = e as unknown as { nodes?: unknown; edges?: unknown; retire?: unknown }
    const batch = { nodes: input.nodes ?? [], edges: input.edges ?? [], retire: input.retire ?? [] }
    const file = `${await dataDir($)}/tmp/remember-${Date.now()}.json`
    await $.fs.write(file, JSON.stringify(batch))
    const args = ['remember', file, '--session', await $.session.id(), '--project', await $.session.cwd()]
    const out = await runPy($, 'tools.py', args, CAPTURE_TIMEOUT_MS)
    if (!out || typeof out.error === 'string') return { result: `Nothing saved: ${String(out?.error ?? 'memory could not be reached')}.` }
    const facts = Number(out.facts ?? 0)
    const dropped = Array.isArray(out.dropped) ? (out.dropped as string[]) : []
    const retired = Number(out.retired ?? 0)
    if (facts > 0) $.ui.toast(`memory: +${plural(facts, 'fact')} remembered`)
    void refreshView($).catch(() => undefined)
    const lines = [`Saved ${plural(facts, 'fact')} (${plural(Number(out.nodes ?? 0), 'node')} added or updated).`]
    if (retired > 0) lines.push(`Retired ${plural(retired, 'old fact')}.`)
    if (dropped.length > 0) lines.push('Not saved:', ...dropped.map(d => `- ${d}`))
    lines.push('The user can take them back out with /graph-memory-undo or the Memory pane.')
    return { result: lines.join('\n') }
  }).catch(() => ({ result: 'Nothing saved: memory could not be reached just now.' }))

  on('command.run', { command: 'graph-pane' }, async $ => {
    await $.store.delete('paneClosed')
    await refreshView($)
    await loadDupes($)
    await loadProjects($)
    if (!(await read($, clawd))) await loadClawd($) // a session start that stopped early never drew him
    const opened = await $.ui.open({ id: PANE, title: 'Memory', rows: PANE_ROWS })
    return {
      text: opened.isPlaced
        ? 'Memory pane opened.'
        : `The Memory pane is waiting for room (${opened.reason}). /graph-memory shows the same in text.`,
    }
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin === 'person') await $.store.set('paneClosed', true).catch(() => undefined)
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const v = await read($, view)
    if (!(await read($, briefShown)) || !v?.brief) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    return (
      <Box flexDirection="row" gap={1}>
        <Text dimColor>memory</Text>
        <Text>{v.brief}</Text>
        <Button role="dismiss" label="Hide" dimColor onPress={() => void update($, briefShown, () => false)} />
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const el = $.ui.resolve(e)
    const { Box, Text, Button } = el
    try {
      const u = await read($, used)
      const v = await read($, view)
      const pet = await read($, clawd)
      const learned = v?.learned
      const isRenaming = await read($, renaming)
      const found = await read($, searched)
      const fix = await read($, fixing)
      const dup = await read($, dupes)
      const current = await read($, tab)
      const proj = await read($, projects)
      const isBusy = await read($, busy)
      const shown = await read($, expanded)
      const toggle = (id: string) => () => void update($, expanded, x => (x === id || x === `tag:${id}` ? null : id))
      // A list row: an arrow and its title, pressed to open it, with a chip and a count beside.
      const listRow = (id: string, title: string, chip: unknown, aside: string, body: unknown, sub?: string) => {
        const isOpen = shown === id || shown === `tag:${id}`
        return (
          <Box key={`row:${id}`} flexDirection="column" rowGap="xs" paddingY="sm" marginBottom="xs">
            <Box flexDirection="row" justifyContent="space-between" alignItems="center" columnGap="md">
              <Box flexDirection="row" alignItems="center" columnGap="sm" flexShrink={1} flexWrap="wrap">
                {/* The title one step larger and heavier than the rest, so rows read apart; the label names the button. */}
                <Button key={`open:${id}`} plain label={`${isOpen ? '▾' : '▸'} ${title}`} onPress={toggle(id)}>
                  <Text size="body" weight="medium">{`${isOpen ? '▾' : '▸'} ${title}`}</Text>
                </Button>
                {chip}
              </Box>
              {note(aside)}
            </Box>
            {sub ? <Box paddingLeft="md"><Text size="footnote" dimColor={isOpen} wrap={isOpen ? 'wrap' : 'truncate'}>{sub}</Text></Box> : null}
            {isOpen && <Box flexDirection="column" rowGap="xs" paddingLeft="md">{body}</Box>}
          </Box>
        )
      }

      const note = (text: string) => (
        <Text dimColor size="footnote" wrap="wrap">
          {text}
        </Text>
      )
      const empty = (text: string) => <Box paddingY="sm">{note(text)}</Box>

      // A project's tag in its color, else the project's name; nothing for a memory shared by several projects.
      const projectChip = (key: string, f: PaneFact) =>
        f.tag ? <Text key={`tag:${key}`} size="caption" weight="semibold" color={f.color || 'accent'}>{`# ${f.tag}`}</Text>
        : f.project ? <Text key={`tag:${key}`} size="caption" dimColor>{f.project}</Text> : null
      const field = (label: string, value?: string) => (value ? note(`${label}: ${value}`) : null)

      // One memory as a list row: its name, kind and project; under it what it is; opened, everything memory knows
      // of it and its actions (`extra` under those: the Fix box).
      const memory = (id: string, f: PaneFact, actions: unknown, extra?: unknown) => {
        const sentence = `${f.source} ${f.predicate.replace(/_/g, ' ')} ${f.target}`
        return listRow(id, f.target,
          [f.target_type ? <Text key={`kind:${id}`} size="caption" color="accent">{typeLabel(f.target_type)}</Text> : null, projectChip(id, f)],
          savedAgo(f.at),
          <Box flexDirection="column" rowGap="xs">
            {f.target_desc ? <Text size="footnote" wrap="wrap">{sentence}</Text> : null}
            {field('Project', f.project ? `${f.project}${f.tag ? ` (# ${f.tag})` : ''}` : 'shared, or not tied to one project')}
            {field('Linked from', `${f.source}${f.source_type ? ` (${typeLabel(f.source_type)})` : ''}${f.source_desc ? `: ${f.source_desc}` : ''}`)}
            {field('Learned from', f.from)}
            {field('Saved', f.at ? new Date(f.at * 1000).toLocaleString() : '')}
            <Box flexDirection="row" columnGap="xs" flexWrap="wrap">{actions}</Box>
            {extra}
          </Box>,
          f.target_desc || sentence)
      }

      // Fix and Forget on a memory; under it, while open, the Fix box: the right link, or words for Claude.
      // Which project a memory is in: the person can move it; "memory decides" lets the rule pick again.
      const moveSelect = (prefix: string, f: PaneFact) => {
        const list = proj?.list ?? []
        if (list.length === 0) return null
        const current = list.find(p => p.name === f.project)?.id ?? 'auto'
        return (
          <el.Select key={`move:${prefix}:${factKey(f)}`} label="Project" value={current}
            options={[{ value: 'auto', label: 'memory decides' }, ...list.map(p => ({ value: p.id, label: p.name }))]}
            onSelect={value => void (value !== current ? moveInto($, f.target_id, f.target, value) : undefined)} />
        )
      }
      const fixable = (prefix: string, f: PaneFact) => {
        const k = factKey(f)
        const isOpen = fix?.key === `${prefix}:${k}`
        return memory(`${prefix}:${k}`, f,
          [<Button key={`fix:${prefix}:${k}`} label={isOpen ? 'Close' : 'Fix'} variant="secondary"
            onPress={() => void (isOpen ? update($, fixing, () => null) : openFix($, f, prefix))} />,
          <Button key={`forget:${prefix === 'u' ? '' : `${prefix}:`}${k}`} label="Forget" variant="secondary" onPress={() => void forgetFact($, f)} />,
          moveSelect(prefix, f)],
          isOpen && (
              <Box flexDirection="column" rowGap="xs">
                {fix.links.length > 0 && (
                  <el.Select
                    key={`fix-link:${prefix}`}
                    label="Link"
                    value={fix.links.some(l => l.value === f.predicate) ? f.predicate : fix.links[0]!.value}
                    options={fix.links}
                    onSelect={value => void relinkFact($, f, value)}
                  />
                )}
                <el.Input
                  key={`fix-tell:${prefix}`}
                  placeholder="Or tell Claude what is true"
                  submitLabel="tell Claude"
                  onSubmit={value => void (value.trim() ? tellClaude($, f, value) : undefined)}
                />
              </Box>
          ))
      }
      const heading = (title: string, count: string) => (
        <Box flexDirection="row" justifyContent="space-between" alignItems="center" columnGap="md">
          <Text weight="semibold">{title}</Text>
          {note(count)}
        </Box>
      )

      const usedFacts = u?.facts ?? []
      const hidden = u ? usedFacts.length - SHOW_USED + u.more : 0
      const open = v?.problems.filter(p => !p.fixed).length ?? 0
      const toReview = learned?.facts.length ?? 0
      const notFiles = dup?.notFiles ?? []
      const pairs = (dup?.pairs.length ?? 0) + notFiles.length

      // Clawd's mode follows what the pane is showing.
      const mode =
        isBusy ? 'rocket'
        : current === 'review' ? 'reading'
        : current === 'problems' ? 'gym'
        : current === 'projects' ? 'explorer'
        : current === 'duplicates' ? 'chef'
        : found ? 'detective'
        : usedFacts.length > 0 ? 'lit'
        : !u ? 'sleeping'
        : 'chill'
      const art = pet ? (mode === 'lit' ? { ...pet.lit, alt: 'Clawd thinking: a memory graph builds in his bubble' } : pet.modes?.[mode] ?? pet.idle) : null

      const tabs: { id: Tab; label: string; count: number }[] = [
        { id: 'now', label: 'Now', count: usedFacts.length },
        { id: 'review', label: 'Review', count: toReview },
        { id: 'problems', label: 'Problems', count: open },
        { id: 'projects', label: 'Projects', count: proj?.list.length ?? 0 },
        { id: 'duplicates', label: 'Duplicates', count: pairs },
      ]

      // Each tab: what stays put under the tabs (head), and the rows that scroll beneath it.
      type TabBody = { head?: unknown; rows: unknown[] }
      const only = (x: unknown): TabBody => ({ rows: [x] })

      const nowTab: TabBody = {
        head: (
          <el.Input
            key="search"
            placeholder="Search memory: names or words"
            value={found?.query ?? ''}
            submitLabel="🔍"
            onSubmit={value => void searchMemory($, value)}
          />
        ),
        rows: [
          ...(found ? [
            <Box key="search-head" flexDirection="row" justifyContent="space-between" alignItems="center" columnGap="md">
              <Text weight="semibold">{`Search: ${found.query}`}</Text>
              <Box flexDirection="row" alignItems="center" columnGap="sm">
                {note(found.facts.length === 0 ? 'nothing found' : plural(found.facts.length + found.more, 'memory'))}
                <Button key="search-clear" label="Clear" variant="secondary" onPress={() => void searchMemory($, '')} />
              </Box>
            </Box>,
            found.facts.length === 0 ? <Box key="search-none">{empty('Nothing in memory matches. Try other words, or a name.')}</Box> : null,
            ...found.facts.map(f => fixable('s', f)),
            found.more > 0 ? <Box key="search-more">{note(`+${found.more} more · ask Claude to search memory for the rest`)}</Box> : null,
          ] : []),
          <Box key="used-head">{heading('Used for your last message', u && u.matched.length > 0 ? `matched ${u.matched.map(m => `"${m}"`).join(', ')}` : '')}</Box>,
          !u ? <Box key="used-none">{empty('Send a message: the memories recalled for it show here.')}</Box> : null,
          u && usedFacts.length === 0 ? <Box key="used-none">{empty('Nothing in memory is linked to the last message.')}</Box> : null,
          ...usedFacts.slice(0, SHOW_USED).map(f => fixable('u', f)),
          hidden > 0 ? <Box key="used-more">{note(`+${hidden} more · all in the map`)}</Box> : null,
        ].filter(Boolean),
      }

      const reviewTab: TabBody = !learned ? only(empty('Nothing new to review yet. What Claude learns from a conversation shows here.')) : {
        head: isRenaming ? (
          <Box flexDirection="row" columnGap="sm" alignItems="center">
            <el.Input
              key="rename"
              label="Name"
              value={learned.title}
              placeholder="What this session was about"
              submitLabel="rename"
              autoFocus
              onSubmit={value =>
                void (async () => {
                  if (value.trim()) $.ui.toast(`memory: ${await renameSession($, learned.sessionId, value.trim())}`)
                  await update($, renaming, () => false)
                })()
              }
            />
            <Button key="rename-cancel" label="Cancel" variant="secondary" onPress={() => void update($, renaming, () => false)} />
          </Box>
        ) : (
          <Box flexDirection="column" rowGap="xs">
            <Box flexDirection="row" justifyContent="space-between" alignItems="center" columnGap="md">
              <Box flexDirection="column" flexShrink={1}>
                <Text wrap="wrap" weight="semibold" dimColor={learned.titleIsAuto || !learned.title}>
                  {learned.title || `Session ${learned.sessionId.slice(0, 8)}`}
                </Text>
                {note(`${plural(learned.total, 'memory')} from this session · ${savedAgo(learned.at)} · mark what is right as reviewed, drop what is not`)}
              </Box>
              <Button key="rename-start" label="Rename" variant="secondary" onPress={() => void update($, renaming, () => true)} />
            </Box>
            {learned.facts.length > 0 && (
              <Box flexDirection="row" columnGap="sm">
                <Button key="keep-all" label="All reviewed" variant="primary" onPress={() => void keep($, learned.sessionId, learned.facts.map(factKey))} />
                <Button
                  label="Undo session"
                  variant="secondary"
                  onPress={() =>
                    void (async () => {
                      const out = await runPy($, 'capture.py', ['undo', learned.sessionId], CAPTURE_TIMEOUT_MS)
                      $.ui.toast(`memory: removed ${plural(Number(out?.relations ?? 0), 'memory')} from that session`)
                      await refreshView($)
                    })()
                  }
                />
              </Box>
            )}
          </Box>
        ),
        rows: [
          learned.facts.length === 0 ? <Box key="all-reviewed">{empty('All reviewed.')}</Box> : null,
          ...learned.facts.slice(0, SHOW_LEARNED).map(f =>
            memory(`l:${factKey(f)}`, f, [
              <Button key={`keep:${factKey(f)}`} label="Reviewed" variant="secondary" onPress={() => void keep($, learned.sessionId, [factKey(f)])} />,
              <Button key={`drop:${factKey(f)}`} label="Drop" variant="secondary" onPress={() => void forgetFact($, f)} />,
            ])),
          learned.facts.length > SHOW_LEARNED ? <Box key="review-more">{note(`+${learned.facts.length - SHOW_LEARNED} more to review`)}</Box> : null,
        ].filter(Boolean),
      }

      const problemsTab: TabBody = !v || v.problems.length === 0 ? only(empty(v?.project ? `No problems recorded for ${v.project}.` : 'Open a project folder to see its problems.')) : {
        head: note(open > 0 ? `${plural(open, 'open problem')} in ${v.project} · open one to start a fix` : `Every problem in ${v.project} is fixed`),
        rows: v.problems.map(p =>
          listRow(`pb:${p.name}`, p.name,
            <Text size="caption" color={p.fixed ? 'success' : 'warning'}>{p.fixed ? 'Fixed' : 'Open'}</Text>, '',
            <Box flexDirection="column" rowGap="xs">
              {p.description ? <Text size="footnote" wrap="wrap">{p.description}</Text> : null}
              {p.fixed && p.fixedBy ? note(`Fixed by ${p.fixedBy}`) : null}
              {!p.fixed && (
                <Box flexDirection="row">
                  <Button key={`fixit:${p.name}`} label="Start a fix" variant="secondary" onPress={() => void startFix($, p, v.project)} />
                </Box>
              )}
            </Box>)),
      }

      const opened = proj?.open
      const projectsTab: TabBody = !proj ? only(empty('Reading your projects…')) : opened ? {
        head: (
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" columnGap="md">
            <Box flexDirection="column" flexShrink={1}>
              <Text weight="semibold" wrap="wrap">{opened.name}</Text>
              {note(`${plural(opened.total, 'memory')} · newest first · drop any that are wrong or no longer matter`)}
            </Box>
            <Button key="project-back" label="All projects" variant="secondary" onPress={() => void openProject($, null)} />
          </Box>
        ),
        rows: [
          opened.facts.length === 0 ? <Box key="project-none">{empty('No memories left in this project.')}</Box> : null,
          ...opened.facts.slice(0, SHOW_PROJECT).map(f =>
            memory(`pf:${factKey(f)}`, f, [<Button key={`pdrop:${factKey(f)}`} label="Drop" variant="secondary" onPress={() => void forgetFact($, f)} />])),
          opened.total > SHOW_PROJECT ? <Box key="project-more">{note(`+${opened.total - SHOW_PROJECT} more · all in the map`)}</Box> : null,
        ].filter(Boolean),
      } : {
        head: (
          <Box flexDirection="column" rowGap="xs">
            {proj.dropped && (
              <Box flexDirection="row" justifyContent="space-between" alignItems="center" columnGap="md">
                <Text wrap="wrap" color="success" size="footnote">{`Dropped ${proj.dropped.name} (${plural(proj.dropped.retired, 'memory')}).`}</Text>
                <Button key="drop-undo" label="Undo" variant="secondary" onPress={() => void undoDrop($)} />
              </Box>
            )}
            {note('Every project memory knows. Open one to see what it is, tag it, or drop it.')}
          </Box>
        ),
        rows: proj.list.length === 0 ? [<Box key="projects-none">{empty('No projects in memory yet.')}</Box>] : proj.list.map(pr =>
          listRow(`pr:${pr.id}`, pr.name,
            pr.tag ? <Text size="caption" weight="semibold" color={pr.color || 'accent'}>{`# ${pr.tag}`}</Text> : null,
            `${plural(pr.facts, 'memory')} · ${savedAgo(pr.at)}`,
            <Box flexDirection="column" rowGap="xs">
              {pr.description ? <Text size="footnote" wrap="wrap">{pr.description}</Text> : null}
              <Text size="caption" dimColor wrap="wrap">
                {pr.folder ? `Folder: ${slash(pr.folder)}${pr.folderHere ? '' : ' (not on this PC)'}` : 'Folder: none known (only talked about, never opened)'}
              </Text>
              {(pr.includes ?? []).map(sub => (
                <Box key={`inc:${sub.id}`} flexDirection="row" alignItems="center" columnGap="sm">
                  <Text size="footnote">{`Includes ${sub.name}`}</Text>
                  <Button key={`out:${sub.id}`} label="Take out" variant="secondary" onPress={() => void moveInto($, sub.id, sub.name, 'auto')} />
                </Box>
              ))}
              <el.Select key={`ppart:${pr.id}`} label="Part of" value="auto"
                options={[{ value: 'auto', label: 'its own project' }, ...proj.list.filter(x => x.id !== pr.id).map(x => ({ value: x.id, label: x.name }))]}
                onSelect={value => void (value !== 'auto' ? moveInto($, pr.id, pr.name, value) : undefined)} />
              {shown === `tag:pr:${pr.id}` && (
                <Box flexDirection="column" rowGap="xs">
                  <el.Input key="tag-input" label="Tag" value={pr.tag ?? ''} placeholder="Tag, e.g. gaming" submitLabel="save"
                    autoFocus onSubmit={value => void setTag($, pr, value, pr.color || TAG_COLORS[0]!.value)} />
                  <el.Select key="tag-color" label="Color" value={pr.color || TAG_COLORS[0]!.value} options={TAG_COLORS}
                    onSelect={value => void setTag($, pr, pr.tag || 'tag', value)} />
                </Box>
              )}
              <Box flexDirection="row" columnGap="xs" flexWrap="wrap">
                <Button key={`popen:${pr.id}`} label="Memories" variant="secondary" onPress={() => void openProject($, pr)} />
                {pr.folderHere && <Button key={`pfolder:${pr.id}`} label="Open folder" variant="secondary"
                  onPress={() => void runPy($, 'pane.py', ['open-folder', pr.id], CAPTURE_TIMEOUT_MS).then(out => {
                    if (typeof out?.error === 'string') $.ui.toast(`Could not open the folder: ${out.error}`)
                  })} />}
                <Button key={`ptag:${pr.id}`} label={shown === `tag:pr:${pr.id}` ? 'Done' : pr.tag ? 'Edit tag' : 'Add tag'} variant="secondary"
                  onPress={() => void update($, expanded, x => (x === `tag:pr:${pr.id}` ? `pr:${pr.id}` : `tag:pr:${pr.id}`))} />
                {pr.tag && <Button key={`puntag:${pr.id}`} label="Remove tag" variant="secondary" onPress={() => void setTag($, pr, '', '')} />}
                <Button key={`pdrop:${pr.id}`} label={proj.confirm === pr.id ? 'Confirm drop' : 'Drop'} variant="secondary"
                  onPress={() => void dropProject($, pr)} />
              </Box>
            </Box>)),
      }

      const duplicatesTab: TabBody = !dup || (pairs === 0 && !dup.last) ? only(empty('No likely duplicates, and every file is a file.')) : {
        head: (
          <Box flexDirection="column" rowGap="xs">
            {dup.last && (
              <Box flexDirection="row" justifyContent="space-between" alignItems="center" columnGap="md">
                <Text wrap="wrap" color="success" size="footnote">{dup.last.text}</Text>
                <Button key="merge-undo" label="Undo" variant="secondary"
                  onPress={() => void undoMerge($, String(dup.last!.merge)).then(t => $.ui.toast(`memory: ${t}`))} />
              </Box>
            )}
            {dup.pairs.length > 0 && note('One thing saved under two names? Merge keeps every memory and its source.')}
          </Box>
        ),
        rows: [
          ...dup.pairs.slice(0, SHOW_DUPES).map(p => (
            <Box key={`d:${dupeKey(p)}`} flexDirection="row" justifyContent="space-between" alignItems="flex-start" columnGap="md" paddingY="xs">
              <Box flexDirection="column" flexShrink={1} rowGap="xs">
                <Text weight="semibold" wrap="wrap">{p.into.name}</Text>
                <Text size="footnote" wrap="wrap">{`Also saved as "${p.from.name}"`}</Text>
                {note(`${typeLabel(p.from.type)}, ${plural(p.from.facts, 'memory')} → ${typeLabel(p.into.type)}, ${plural(p.into.facts, 'memory')}`)}
              </Box>
              <Box flexDirection="row" columnGap="xs" flexShrink={0}>
                <Button key={`merge:${dupeKey(p)}`} label="Merge" variant="secondary"
                  onPress={() => void mergeNodes($, p.from.id, p.into.id).then(t => $.ui.toast(`memory: ${t}`))} />
                <Button key={`distinct:${dupeKey(p)}`} label="Not the same" variant="secondary" onPress={() => void markDistinct($, p)} />
              </Box>
            </Box>
          )),
          dup.pairs.length > SHOW_DUPES ? <Box key="dupes-more">{note(`+${dup.pairs.length - SHOW_DUPES} more · /graph-merge lists them all`)}</Box> : null,
          notFiles.length > 0 ? <Box key="nf-head" paddingTop="sm">{heading('Not files?', plural(notFiles.length, 'name'))}</Box> : null,
          notFiles.length > 0 ? <Box key="nf-note">{note('Saved as files, but no file has these names. Say what each one is.')}</Box> : null,
          ...notFiles.map(f => (
            <Box key={`nf:${f.id}`} flexDirection="row" justifyContent="space-between" alignItems="center" columnGap="md" paddingY="xs">
              <Text weight="semibold" wrap="wrap">{f.name}</Text>
              <Box flexDirection="row" columnGap="xs" flexShrink={0}>
                <Button key={`nf-asset:${f.id}`} label="Asset" variant="secondary" onPress={() => void retypeFile($, f, 'ASSET')} />
                <Button key={`nf-concept:${f.id}`} label="Concept" variant="secondary" onPress={() => void retypeFile($, f, 'CONCEPT')} />
                <Button key={`nf-file:${f.id}`} label="It is a file" variant="secondary" onPress={() => void retypeFile($, f, 'FILE')} />
              </Box>
            </Box>
          )),
        ].filter(Boolean),
      }

      const subtitle = [
        u ? `${plural(usedFacts.length, 'memory')} recalled` : 'waiting for a message',
        toReview > 0 ? `${toReview} to review` : '',
        open > 0 ? plural(open, 'open problem') : '',
      ].filter(Boolean).join(' · ')

      const body = current === 'review' ? reviewTab
        : current === 'problems' ? problemsTab
        : current === 'projects' ? projectsTab
        : current === 'duplicates' ? duplicatesTab
        : nowTab
      listRows = body.rows.length
      const at = Math.min(await read($, scrollAt), Math.max(0, listRows - 1))

      // As tall as the pane's room on every tab, so the tabs never jump; the list scrolls inside (ui.scroll below).
      return (
        <Box flexDirection="column" rowGap="md" height={e.props.scroll.bodyRows}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" columnGap="md" flexShrink={0}>
            <Box flexDirection="row" alignItems="center" columnGap="sm" flexShrink={1}>
              {/* One size in every mode (Svg sizes are pixels; a Box's would be rows, so no Box around him). */}
              {'Svg' in el && art && <el.Svg source={art.svg} alt={art.alt ?? 'Clawd'} width={CLAWD_W} height={CLAWD_H} />}
              <Box flexDirection="column" flexShrink={1}>
                <Text weight="semibold" size="heading">
                  {v?.project || 'Memory'}
                </Text>
                {note(subtitle)}
              </Box>
            </Box>
            <Button label="Open map" variant="secondary" onPress={() => void runPy($, 'view.py', ['build', '--open'], CAPTURE_TIMEOUT_MS)} />
          </Box>
          <Box flexDirection="row" columnGap="xs" rowGap="sm" flexWrap="wrap" flexShrink={0}>
            {tabs.map((t, i) => (
              <Button key={`tab:${t.id}`} hotkey={String(i + 1)} label={t.count > 0 ? `${t.label} ${t.count}` : t.label}
                variant={current === t.id ? 'primary' : 'secondary'}
                onPress={() => void (async () => {
                  await update($, tab, () => t.id)
                  await update($, scrollAt, () => 0)
                  if (t.id === 'projects') await loadProjects($)
                  if (t.id === 'duplicates') await loadDupes($)
                })()} />
            ))}
          </Box>
          {body.head ? <Box flexDirection="column" flexShrink={0}>{body.head}</Box> : null}
          <Box flexDirection="column" flexGrow={1} flexShrink={1} minHeight={0} overflow="hidden">
            {at > 0 && note(`↑ ${plural(at, 'row')} above · scroll up`)}
            {body.rows.slice(at)}
          </Box>
        </Box>
      )
    } catch (err) {
      // Logged and shown, so a pane that draws nothing can be told from one with nothing to show.
      $.ui.log(`graphcraft-memory: pane failed to draw: ${String(err).slice(0, 300)}`, { to: 'debug' })
      return <Text color="error">Memory pane could not draw: {String(err).slice(0, 200)}</Text>
    }
  })

  // The pane moves its own list a row at a time and keeps the header and tabs in place: the window never moves.
  on('ui.scroll', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const step = Math.sign(e.by) * Math.max(1, Math.round(Math.abs(e.by) / 2))
    await update($, scrollAt, n => Math.max(0, Math.min(Math.max(0, listRows - 1), n + step)))
    return {}
  })

  on('command.run', { command: 'graph-memory' }, async $ => ({ text: await memoryReport($) }))

  const pathArg = (args: string) => args.trim().replace(/^(["'])(.*)\1$/, '$2')

  on('command.run', { command: 'graph-sync' }, async ($, e) => {
    const arg = pathArg(e.args)
    if (arg === 'off') return { text: (await runPy($, 'sync.py', ['off'], CAPTURE_TIMEOUT_MS)) ? 'Sync is off. The files in the folder stay.' : 'Could not turn sync off.' }
    if (arg === '' || arg === 'now') return { text: syncText(await syncNow($)) }
    return { text: syncText(await runPy($, 'sync.py', ['setup', arg], CAPTURE_TIMEOUT_MS)) }
  })

  // Graph compact by hand, whatever the limit and the setting: the same handoff, started now.
  on('command.run', { command: 'graph-compact' }, async $ => {
    if (compacting || compactPending) return { text: 'Graph compact is already handing off.' }
    const sid = await $.session.id()
    const tokens = (await $.session.usage()).context.tokens ?? 0
    void graphCompact($, sid, tokens, editedIn(sid))
    return { text: `Graph compact: saving this session (${kTokens(tokens)}) to memory and writing a resume note; the chat then clears and a fresh session carries on from it.` }
  })

  on('command.run', { command: 'graph-vault' }, async ($, e) => {
    const arg = pathArg(e.args)
    if (arg === 'off') return { text: (await runPy($, 'vault.py', ['off'], CAPTURE_TIMEOUT_MS)) ? 'The vault is off. Its notes stay.' : 'Could not turn the vault off.' }
    if (arg === '' || arg === 'now') return { text: vaultText(await vaultNow($)) }
    return { text: vaultText(await runPy($, 'vault.py', ['setup', arg], CAPTURE_TIMEOUT_MS)) }
  })

  on('command.run', { command: 'graph-export' }, async ($, e) => {
    const out = await runPy($, 'sync.py', ['export', ...(pathArg(e.args) ? [pathArg(e.args)] : [])], CAPTURE_TIMEOUT_MS)
    if (!out || typeof out.exported !== 'string') return { text: `Nothing exported (${String(out?.error ?? 'is Python 3 installed?')}).` }
    return {
      text: `Saved ${plural(Number(out.facts), 'fact')} and ${plural(Number(out.nodes), 'node')} from ` +
        `${plural(Number(out.sources), 'source')} to:\n${slash(out.exported)}\n` +
        'Copy it to the other PC (USB stick, cloud folder, email to yourself) and run /graph-import <that file> there.',
    }
  })

  on('command.run', { command: 'graph-import' }, async ($, e) => {
    const file = pathArg(e.args)
    if (!file) return { text: 'Usage: /graph-import <file from /graph-export>' }
    const out = await runPy($, 'sync.py', ['import', file], CAPTURE_TIMEOUT_MS)
    if (!out || typeof out.imported !== 'string') return { text: `Nothing imported (${String(out?.error ?? 'is Python 3 installed?')}).` }
    await refreshView($)
    const lines = [`Merged: +${plural(Number(out.facts), 'fact')}, +${plural(Number(out.nodes), 'node')}, ` +
      `+${plural(Number(out.sources), 'source')}` + (Number(out.retired) ? `, ${plural(Number(out.retired), 'fact')} retired as on the other PC` : '') + '.']
    if (out.backup) lines.push(`This PC's memory before the import is kept at ${slash(String(out.backup))}`)
    return { text: lines.join('\n') }
  })

  on('command.run', { command: 'graph-rename' }, async ($, e) => {
    const m = /^(\S+)\s+([\s\S]+)$/.exec(e.args.trim())
    if (!m) return { text: 'Usage: /graph-rename <session id, its first characters, or last> <name>' }
    return { text: await renameSession($, m[1], m[2].trim()) }
  })

  on('command.run', { command: 'graph-view' }, async ($, e) => {
    const args = ['build', '--open']
    if (e.args.trim()) args.push('--project', e.args.trim())
    const out = await runPy($, 'view.py', args, CAPTURE_TIMEOUT_MS)
    if (!out || typeof out.path !== 'string')
      return { text: `Could not build the map (${String(out?.error ?? 'is Python 3 installed?')}).` }
    const where = slash(out.path)
    const counts = `${plural(Number(out.nodes ?? 0), 'node')}, ${plural(Number(out.edges ?? 0), 'fact')}`
    return {
      text: out.opened
        ? `Map opened in your browser (${counts}).\nFile: ${where}`
        : `Map written (${counts}). Open it in your browser: ${String(out.url)}`,
    }
  })

  on('command.run', { command: 'graph-merge' }, async ($, e) => {
    const args = e.args.trim()
    if (/^undo\b/i.test(args)) return { text: await undoMerge($, args.slice(4).trim() || 'last') }
    const m = /^(.+?)\s+(?:into|->|→)\s+(.+)$/i.exec(args)
    if (m) return { text: await mergeNodes($, pathArg(m[1]), pathArg(m[2])) }
    if (args) return { text: 'Usage: /graph-merge (list) · /graph-merge <name> into <name> · /graph-merge undo [id]' }
    await loadDupes($)
    const pairs = (await read($, dupes))?.pairs ?? []
    if (pairs.length === 0) return { text: 'No likely duplicates in memory.' }
    return {
      text: ['Likely duplicates (first name would merge into the second):',
        ...pairs.map(p => `- ${p.from.name} (${p.from.type.toLowerCase()}) into ${p.into.name} (${p.into.type.toLowerCase()})`),
        'Merge one with /graph-merge <name> into <name>, or in the Memory pane.'].join('\n'),
    }
  })

  on('command.run', { command: 'graph-memory-undo' }, async ($, e) => {
    const out = await runPy($, 'capture.py', ['undo', e.args.trim() || 'last'], CAPTURE_TIMEOUT_MS)
    if (!out || typeof out.undone !== 'string')
      return { text: `Nothing undone (${String(out?.reason ?? out?.error ?? 'no answer')}).` }
    return {
      text: `Removed ${plural(Number(out.relations ?? 0), 'fact')} and ${plural(Number(out.entities ?? 0), 'node')} from session ${out.undone}.`,
    }
  })

  // Which files the session reads and edits: only the path and which of the two, never the content.
  on('tool.call', { tool: /^(Read|Edit|Write)$/ }, async ($, e, next) => {
    const done = await next(e)
    const path = (e as unknown as { file_path?: unknown }).file_path
    if (isLearningDocs && typeof path === 'string' && path && !done.deny && !done.isError) {
      const sid = await $.session.id()
      const files = worked.get(sid) ?? new Map<string, 'read' | 'edit'>()
      const abs = /^([a-zA-Z]:)?[\\/]/.test(path) ? path : `${slash(await $.session.cwd())}/${path}`
      if (files.get(abs) !== 'edit') files.set(abs, e.tool === 'Read' ? 'read' : 'edit')
      worked.set(sid, files)
    }
    return done
  })

  // After each reply of the main conversation: rewrite this session's draft. The session is fully alive here, which
  // it no longer is at session.end (reading messages there fails: the REPL has already unmounted).
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    if (isLearningDocs && e.agentId === undefined) {
      try {
        const sid = await $.session.id()
        const files = worked.get(sid)
        if (files?.size) await $.fs.write(`${await dataDir($)}/worked/${safeId(sid)}.json`, JSON.stringify({ sessionId: sid, files: Object.fromEntries(files) }))
      } catch (err) {
        $.ui.log(`graphcraft-memory: could not save the worked files: ${String(err).slice(0, 200)}`, { to: 'debug' })
      }
    }
    if (isCapturing && e.agentId === undefined) {
      void (async () => {
        try {
          const messages = (await $.session.messages()) as readonly Turn[]
          await saveJob($, 'drafts', 'turn', messages)
          // Every `every` messages of the person's: read the new part now (capture.py skips what was read before).
          const sid = await $.session.id()
          const users = messages.filter(m => m.role === 'user' && m.text.trim() !== '').length
          if (every > 0 && users - (queuedAt.get(sid) ?? 0) >= every) {
            queuedAt.set(sid, users)
            await saveJob($, 'pending', 'turns', messages)
            await drain($, model, 'this conversation')
            await refreshView($)
          }
        } catch (err) {
          $.ui.log(`graphcraft-memory: could not save the draft: ${String(err).slice(0, 200)}`, { to: 'debug' })
        }
      })()
    }
    if (isGraphCompact && e.agentId === undefined) await compactCheck($, editedIn)
    return done
  })

  // The safety net: one reply ran into the engine's own auto-compact. Hand off in its place, and end the turn there.
  on('turn.step', async function* ($, e, next) {
    if (compactStopTurn && e.agentId === undefined && e.index > 0) {
      compactStopTurn = false
      yield { kind: 'text', index: 0, text: `${SEED_PREFIX} The context is full: stopping here to continue in a fresh session.` }
      yield { kind: 'stop', stopReason: 'end_turn', usage: null }
      return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage: null }
    }
    return yield* next(e)
  })

  on('classic.SessionStart', async ($, e, next) => {
    const done = await next(e)
    if (e.source !== 'clear' || !compactPending) return done
    const p = compactPending
    compactPending = undefined
    compactSeeded = await $.session.id()
    compactFloor = undefined
    await $.store.set(`compacted:${p.from}`, `continued:${compactSeeded}`)
    const text = `${SEED_PREFIX} Continuing session ${p.from.slice(0, 8)}: its context reached ${kTokens(p.tokens)}, so its work was ` +
      `saved to memory and the chat was cleared. Read the resume note at ${p.note} first, then carry on from its Next step. ` +
      `Open your reply with the line "↪ Continued from session ${p.from.slice(0, 8)}".`
    $.prompt.submit({ text }).catch((err: unknown) => {
      $.ui.toast(`graph compact: the fresh session could not start by itself. Paste this to carry on: read ${p.note}`)
      $.ui.log(`graphcraft-memory: graph compact seed refused: ${String(err).slice(0, 200)}`, { to: 'debug' })
    })
    return done
  })

  on('session.compact', async ($, e, next) => {
    if (isGraphCompact && e.trigger === 'auto' && e.agentId === undefined) {
      if (compacting || compactPending) return { skip: 'graph compact is already handing off' }
      const sid = await $.session.id()
      if (await mayCompact($, sid)) {
        compactStopTurn = true
        void graphCompact($, sid, (await $.session.usage()).context.tokens ?? 0, editedIn(sid))
        return { skip: 'graph compact: continuing in a fresh session instead of compacting' }
      }
    }
    if (e.agentId === undefined && e.trigger !== 'precompute') {
      await bumpRound($, await $.session.id())
    }
    if (isCapturing && e.agentId === undefined && e.trigger !== 'precompute') {
      try {
        await saveJob($, 'pending', 'compact', e.messages)
        void drain($, model)
      } catch (err) {
        $.ui.log(`graphcraft-memory: could not queue before compaction: ${String(err).slice(0, 200)}`, { to: 'debug' })
      }
    }
    return next(e)
  })

  // Only a marker: the draft is already on disk. capture.py queues a draft that has one at once, and any other draft
  // after it has sat unchanged for a while (a crash or a closed window raises no session.end).
  on('session.end', async ($, e, next) => {
    if (isCapturing) {
      try {
        await $.fs.write(`${await dataDir($)}/drafts/${safeId(e.sessionId)}.ended`, String(Date.now()))
      } catch (err) {
        $.ui.log(`graphcraft-memory: could not mark the session ended: ${String(err).slice(0, 200)}`, { to: 'debug' })
      }
    }
    return next(e)
  })
}
