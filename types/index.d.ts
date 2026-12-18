// graphcraft-memory's session values, read by the memory pane and the brief band.

/** One fact as the pane shows it; the ids are what Forget and Drop retire. */
export type PaneFact = {
  source: string; predicate: string; target: string; source_id: string; target_id: string
  /** store.enrich: both ends' type and description, and when it was saved (epoch seconds). */
  source_type?: string; source_desc?: string; target_type?: string; target_desc?: string; at?: number
  /** The one project it belongs to (empty when shared), that project's tag and color, and where it was learned. */
  project?: string; tag?: string; color?: string; from?: string
}

/** What recall handed Claude for the latest prompt. */
export type Used = { matched: string[]; more: number; facts: PaneFact[] }

/** graph/pane.py state, minus the facts kept in this session's Keep. */
export type PaneView = {
  project: string
  /** This folder's project tag, if the person gave it one. */
  tag?: string
  brief: string
  learned: { sessionId: string; at: number; total: number; facts: PaneFact[]; title: string; titleIsAuto: boolean } | null
  problems: { name: string; description?: string; fixed: boolean; fixedBy: string }[]
}

/** The pane's search: what was asked and the facts found (memory_search's triples). */
export type Searched = { query: string; facts: PaneFact[]; more: number }

/** The fact whose Fix box is open, and the links the vocabulary allows between its two nodes ("~p": reversed). */
export type Fixing = { key: string; links: { value: string; label: string }[] }

/** graph/dupes.py suggest: one node likely saved twice under two names, and the way round it would merge. */
export type DupeNode = { id: string; name: string; type: string; facts: number }
export type DupePair = { score: number; from: DupeNode; into: DupeNode }
/** The pane's Duplicates section: the pairs to review, and the last merge (for Undo). */
/** notFiles: FILE nodes graph/locate.py found no file for and whose names have no extension, to re-type. */
export type Dupes = { pairs: DupePair[]; last: { merge: number; text: string } | null; notFiles?: { id: string; name: string }[] }

/** graph/clawd.py svg: Clawd from the clawd-pet mod's frames, when that mod is installed. */
export type ClawdArt = { svg: string; width: number; height: number; alt?: string }
export type Clawd = { lit: ClawdArt; idle: ClawdArt; modes?: Record<string, ClawdArt>; source: string }

/** The pane's tabs. */
export type Tab = 'now' | 'review' | 'problems' | 'projects' | 'duplicates'
/** graph/pane.py projects, one project; and one opened, with its memories. */
/** facts: how many memories (nodes) the project holds, by store.project_owners; folder: where it is on this PC. */
export type Project = { id: string; name: string; description: string; facts: number; at: number; tag?: string; color?: string; folder?: string; folderHere?: boolean
  /** Projects the person put inside this one (Part of). */
  includes?: { id: string; name: string }[] }
export type Projects = {
  list: Project[]
  open: { id: string; name: string; facts: PaneFact[]; total: number } | null
  confirm: string | null
  dropped: { name: string; at: string; retired: number } | null
}

declare module 'claude-code' {
  interface PluginState {
    'graphcraft-memory': {
      clawd: Shaped<Clawd | null>
      used: Shaped<Used | null>
      view: Shaped<PaneView | null>
      briefShown: Shaped<boolean>
      renaming: Shaped<boolean>
      searched: Shaped<Searched | null>
      fixing: Shaped<Fixing | null>
      dupes: Shaped<Dupes | null>
      tab: Shaped<Tab>
      projects: Shaped<Projects | null>
      busy: Shaped<boolean>
      expanded: Shaped<string | null>
      scrollAt: Shaped<number>
    }
  }
}
