# graphcraft-memory: design

## Goal
Claude keeps context across sessions and projects without searching for it. Install the mod once on a machine; the
graph builds itself as you work; other mods (zonecraft first) add their own facts, and every mod added makes the
graph more connected.

## Principles
1. **Push, not pull.** Code finds the relevant facts and injects them before Claude reads the prompt. Claude does not
   decide when to remember.
2. **The model never walks the graph.** Recall is one SQLite query: deterministic, fast, no tokens spent on search.
3. **Small, closed vocabulary.** Extraction may only use declared types and predicates. That keeps the graph clean.
4. **Same name, same node.** IDs are content-addressed, so facts about one thing from different sessions and
   different mods merge automatically.
5. **Loose coupling.** Mods link through a shared database and a JSON contract, never through each other's code.

## The four parts

    capture ──writes──▶  store (graph.db)  ◀──writes── feeders (other mods)
                              │
                           recall ──injects──▶ Claude, before each prompt
                              │
                         panel (later): what was injected, fix or forget a fact

### 1. Store
One SQLite file per machine: `~/.claude/graphcraft-memory/graph.db` (under `CLAUDE_CONFIG_DIR` when set). Not
`%LOCALAPPDATA%`: Windows redirects a packaged app's AppData writes, so the Claude desktop app and a terminal Claude
Code would each see a different graph. Standard library only.

    entities  (id, name, type, description, scope, created, updated)
    relations (source_id, target_id, predicate, origin, created, retired)
    aliases   (entity_id, alias)
    origins   (id, kind session|file|feeder, ref, project, at)

- `id` = uuid5(type + normalised name). "Campfires" from a chat and from a zonecraft report is one node.
- `scope`: `global` (true everywhere) or a project path (true in one project). Recall prefers the current project.
- `origin` on every relation: where the fact came from. Removing a feeder or a session removes its facts.
- `retired`: facts are not deleted when they stop being true (a bug gets fixed); they are retired with a date, so
  recall can skip them and history stays readable.
- Upserts only. Nothing rebuilds the database from scratch (the reference starter did; a growing memory cannot).
- A relation's `created` is when the fact was last said: saying it again (or after it was retired) moves it to now.

**Moving between PCs** (`graph/sync.py`, `/graph-export` and `/graph-import`): the graph is per machine, so it travels
as one JSON file (default in Downloads, never in the repo). Import merges, never replaces, and keeps a copy of the
graph first (the newest three). Nodes match by their content-addressed id, sources by (kind, ref), so every fact keeps
its source and undo still works after a move. Where both PCs know a fact, the latest event wins (said, or retired);
a session name the user gave wins over the model's; the more recently updated description wins. Importing the same
file again changes nothing, so two PCs can swap files back and forth.

### 2. Recall (the `UserPromptSubmit` hook)
1. **Seed:** match words and phrases in the prompt against entity names and aliases. Add the current project's
   entity so project context always comes along.
2. **Walk:** recursive query, 2 hops by default (3 when the seeds are few), skipping retired relations.
3. **Rank and trim:** nearest first, current project before global, hub nodes (very many links) damped so one busy
   node cannot crowd out the rest. Budget about 400 tokens, up to 40% kept for the descriptions of what the facts
   name (each cut to 160 characters, what the prompt named first), so long file-to-file facts cannot crowd them out.
4. **Inject:** plain lines `A --[predicate]--> B (s:<first 8 of the session id>, saved <N>d ago)` plus short descriptions, as
   `additionalContext`. A short tag is enough to trace a fact (`/graph-memory-undo` takes an id's first characters);
   the full id cost ~25 tokens a line; a file's tag is its name alone, `(file:templatekit.ts)`. Within one session (and round: the hook passes `<session>.<n>` and starts a new
   round after a compaction, or a rewind, seen as the conversation getting shorter),
   facts and descriptions already given are left out, since they are still in the conversation; a closing line says
   how many still apply. The pane still lists them, marked `again`. The list lives in `<data>/sent/`, kept 3 days.
   One-line summary shown to the user ("memory: 9 facts, 4 ms").
5. **Project brief**, once a session (and round), before the facts, even when the prompt names nothing: the
   folder's project with its tag, up to 5 open problems and the 3 latest decisions (pane.py's project view, the same
   data as the band above the prompt), 1,200 characters at most. Sent key `p:<project id>`; only the first prompt
   builds it (~17 ms). `memory_search` never gets it.

Later: a meaning-based seed (local embeddings) for prompts that name nothing exactly ("that thing from yesterday").

**Memory tools** (`graph/tools.py`, still no model): `memory_search` runs the same walk with a bigger budget (40
facts), leaves the project node out so a targeted search stays targeted, and when no name or alias matches it seeds
from the nodes whose names (else descriptions) hold the most words of the query. `memory_remember` takes a
`{nodes, edges, retire}` batch Claude writes and applies capture's checks (vocabulary, link types, type words in
names) under `origin = session:<id>`, so undo treats it as part of that session.

### 3. Capture (session digest)
- **Draft and queue** (fast, no model): after every reply of the main conversation (`turn.complete`) the mod rewrites
  `<data>/drafts/<session>.json` with the user's and Claude's message text; tool calls and results never enter it.
  `session.end` only writes a `<session>.ended` marker: by then the REPL has unmounted and `$.session.messages()`
  fails ("no session is bound"), found in the first live test. `capture.py pending` queues a draft with a marker at
  once, and any draft unchanged for 30 minutes (a crash or a closed window raises no `session.end`). Before a
  compaction (manual, auto, plugin; not `precompute`) the messages about to be compacted are queued directly.
- **Extract** (background, at the next `session.start`, and right after a compaction): for each queued file,
  `capture.py claim` moves it to `working/` (atomic, so two open sessions never extract the same file), `prepare`
  drops messages already captured for that session, skips fewer than 3 new user messages, strips system tags and
  redacts secrets, keeps the newest 24,000 characters, and builds the prompt (`graph/extract_prompt.md`) with the
  vocabulary in force and up to 60 nodes already in memory, with their descriptions, so the model reuses them:
  first what this session already saved (by `memory_remember` or an earlier capture, which the digest does not
  show), then names said word for word, then nodes the conversation's words point at. The mod makes one
  `$.model.complete` call (`extractModel`, default `haiku`).
- **Check and store:** `apply` reads the JSON in the reply; unknown types or predicates, self-links, and links whose
  ends are not the types the predicate's description names ("DECISION because PROBLEM, ...") are dropped and
  logged, never stored. Facts are upserted with `origin = session:<id>` and the project folder; nodes marked
  `"scope": "global"` (most preferences) stay global, the rest belong to the project. `retire` entries mark old facts
  no longer true.
- **Failures:** a failed call goes back to the queue; the third failure moves the file to `failed/`. A claim left by
  a session that died is queued again after 15 minutes.
- **Tell and undo:** a toast after extraction ("memory: +14 facts from 1 earlier conversation"); `/graph-memory` shows
  counts and recent captures (`<data>/capture.jsonl`), `/graph-memory-undo [session|last]` removes one session's facts.
- Setting `capture` (default on) turns all of this off, leaving recall only.

### 4. Feeders (how other mods plug in)
A mod that wants to feed the graph ships `graphcraft/feeder.json` in its plugin folder:

    {
      "name": "zonecraft",
      "vocabulary": "graphcraft/vocabulary.json",
      "adapter": "graphcraft/adapter.py",
      "sources": [
        { "id": "conflicts", "file": "conflicts.json", "title": "Mod conflicts (zonecraft)" },
        { "id": "crashes",   "file": "crashes.json",   "title": "Game crashes (zonecraft)" }
      ]
    }

- **The mod writes, graphcraft-memory reads.** Whenever the mod has something new, it writes each source file into
  `<data>/feeds/<name>/` (`<data>` = `~/.claude/graphcraft-memory`, or under `CLAUDE_CONFIG_DIR`), and only when
  `<data>` exists, so a mod without graphcraft-memory installed writes nothing. graphcraft-memory never runs the
  mod's own commands: zonecraft's conflict scan can take minutes, and its crash watcher reports each crash once, so
  running them here would slow session start and take crashes away from zonecraft's own band.
- `graph/feeders.py run` (at session start, in the background) finds feeders in `plugins/installed_plugins.json`,
  copies each one's vocabulary to `<data>/vocab/feeder-<name>.json` (removed when the mod is uninstalled), and for
  each source file changed since the last run (size, date, mod version) runs `py -I <adapter> <id> <file>` as its
  own process (never imported, rule 4). The adapter prints one `{nodes, edges, aliases}` batch, checked against core
  plus the mod's vocabulary and loaded under the origin `feeder <name>:<id>`.
- A source is a **snapshot**: facts it gave before and no longer gives are retired, not deleted, and come back if it
  gives them again. Paths in `feeder.json` must stay inside the mod's folder; a broken adapter is logged, not fatal.
- No feeder file: nothing happens. No graphcraft-memory installed: the mod ignores its own `graphcraft/` folder.

### 5. Project docs (`graph/docs.py`)
At session start (setting `learnDocs`, on by default), after capture, the project's own documents are read. Each doc
is a **snapshot** under origin `file:<path>`, like a feeder source: facts it no longer gives are retired, and a deleted
doc's facts are retired with it. Only the doc's own record is retired; the same fact said in a session stays live.
- **Front-matter** (no model, any `.md` under the project, hidden folders and `node_modules`-style folders skipped,
  2,000 files at most): a `graphcraft:` block in the YAML header with `nodes` (`Name: TYPE | description`), `links`
  (`Source predicate Target`) and `aliases` (`Name: alias`). Read by a small parser (standard library, no YAML).
- **Key docs** (`CLAUDE.md`, `docs/**/*.md`, 20 at most): when the text's hash changed, capture's prompt worded for a
  document (no title, no retire) goes to the extraction model, 5 docs a session start at most; a reply that does not
  parse gets one repair call, as a conversation's does; a failed call leaves the doc for the next one. With capture off, only front-matter is read.
- Never the home folder or a drive root, so opening Claude in `~` reads nothing.

### 6. Worked files (`graph/files.py`)
So a later session knows which file holds what without re-reading the code to find its way (setting `learnDocs`).
- **Noted** (no model): a `tool.call` hook on Read, Edit and Write keeps each path the session touched and whether
  it was edited; after each reply it writes `<data>/worked/<session>.json`. Paths only, never content.
- **Learned** at the next session start: in each repo (the nearest folder with `.git`, never home or a drive root)
  where the session edited something, every code file it read or edited, edits first, 30 at most, 300 KB at most.
  Reading alone is only looking, so a repo with no edit is skipped.
- **Outline**, read by code: the opening comment's first sentence (140 characters) and the exported names (JS/TS
  `export`, Python top-level `def`/`class` without `_`), 240 characters in all, secrets redacted. The node is the
  repo-relative path (so two `model.ts` stay apart) with the file name as an alias; it is `part_of` the repo's
  PROJECT and `depends_on` every file inside the repo it imports by a relative path, worked or not
  (`OUTLINE_VERSION` in files.py: raising it reads every known outline once more).
- A snapshot under origin `file:<path>`, like a doc: an unchanged file (content hash, `<data>/files.json`) is not
  read again; a changed one replaces its description and retires the links it no longer has.
- Not seen: files read through Bash (`cat`, `grep`), and what the session learned about a file beyond its outline
  (that stays with capture).

### 7. File locations (`graph/locate.py`)
Memory must not be wrong about files: a deleted file's outline would still be recalled, and a session started in one
folder files what it touched in another under the first. At session start (after worked files, setting `learnDocs`),
by code, every FILE node in a live fact is looked for:
- First where memory last saw it (its outline's path, or the path found last time), then by the end of its path
  (`store.py` matches `graph/store.py`) in the folders its sessions ran in, then in every project folder memory knows.
  Folders are walked once per run, 40,000 files each and 12 s in all; `.git`, `node_modules` and build folders skipped.
- States, kept per PC in table `file_locations` (paths differ between PCs, so it is not synced): **live**; **moved**
  (no longer where it was, found once elsewhere: the new path is kept); **gone** (it had a path, it is not there, and
  every folder it could be in was searched whole: its outline's facts are retired with one timestamp, which
  `pane.py restore` brings back, and files.py learns it again if it returns); **notfile** (no extension, nothing on
  disk by that name: the pane's Duplicates tab offers Asset, Concept or It is a file; a re-type is a dupes merge, so
  Undo works); **unknown** (not found, but nothing is proved: its folder is not on this PC, the walk was cut short,
  several files match, or it was only named in a conversation and may live anywhere, like `~/.claude/settings.json`).
- A file found only under another project than the one its facts name is filed there: a `part_of` link to that
  project (origin kind `locate`), and its `part_of` links to the wrong project retired. The map puts it in that band.
- The map fades gone files and strikes them through; its **gone files** chip hides them.

### 8. What would a change hit (`graph/impact.py`)
By code, no model: `depends_on` links walked backwards (A depends_on B: changing B can break A), 3 steps at most,
leaving out gone files; then the decisions, problems and crashes linked to the file or to any file that uses it.
- A short name joins the one full path that ends with it; when several do (three `model.ts`), each gets its own answer.
- `memory_search` with `impact`: the full list. Recall: one line when a message names a file others use, once a
  session per file. The map: picking a file lights the files that use it in orange, and its panel lists them.
- It knows only imports of files sessions worked in (section 6), not files it never read.

### 9. Obsidian vault (`graph/vault.py`)
One-way, by code: the graph written as notes into the folder `/graph-vault` names (kept in `<data>/vault.json`, off
until set), after a capture that saved facts and at the end of session start. Claude never reads it back.
- Under `<vault>/graphcraft-memory/` (ICM's layout: every folder opens with a generated guide):
  `Home.md` (a row per project: memories, open problems, folder); `<project>/<project>.md`, the project's guide (the
  PROJECT node's note when there is one: what it is, its folder, what each folder holds with counts, open problems,
  latest decisions and sessions, under 150 lines); numbered folders `1 Decisions`, `2 Problems`, `3 Files`,
  `4 Tools and concepts`, `5 Sessions`, `6 Preferences and people`, each with a guide `<project> · <folder>.md`
  (newest first, 120 rows at most; Problems open then fixed with what fixed them; Files grouped by directory). A node
  goes to its project by `store.project_owners` (`Shared` for none); a FILE's note sits under `3 Files/` in its own
  directories (`src/anim.py` → `3 Files/src/anim.py.md`). `5 Sessions/` has one note per session origin with live facts
  (its date, title, folder, what it decided, the problems and files it touched, everything it saved), filed under the
  project most of what it saved belongs to; a memory's sources link to these.
- `<data>/vault-index.json`: the vault root, each project's guide (by PROJECT id) and each node's note.
  `store.vault_note` reads it: recall's project brief adds `Project guide: <path>`, and `memory_search` adds the notes
  of what it found. Claude may open them; recall itself still reads only the graph.
- Front-matter: `generated: graphcraft-memory`, kind (`guide` and `session` for those notes), project, first saved,
  aliases, the project tag and `folder` on a project's guide, `status: gone`. Body: a trail to its project's and
  folder's guides, description, `## Links` and `## Linked from` (predicate, `[[note]]`, source, date), `## Sources`.
- File names are unique across the vault (a file by its own name first, else its path; ` (kind)`, then an id, on a
  clash), so a `[[link]]` means one note;
  a name's `/ : * ? " < > | # ^ [ ]` become `-`, and the real name stays as the link's shown text.
- Only notes whose text changed are written; generated notes no longer made are removed. Anything without the
  `generated` mark is never written or removed. About 6 s for 880 notes.
- The person's own notes (every other `.md` in the vault, dot folders skipped) are learned at session start like
  project docs (section 5, `docs.py --vault`): front-matter at once, changed text through the model, MAX_JOBS a start.
  Origin project `""`: a personal note may be about anything, so recall ranks its facts like global ones.
  A note of theirs named like a generated one makes that `[[link]]` ambiguous in Obsidian.
- Once the folder has `.obsidian/` (Obsidian opened it): `graph.json` gets a color group per kind (`[kind:decision]`,
  the map's colors), the person's own groups kept after ours; and the **graphcraft brain** plugin
  (`obsidian/graphcraft-brain/`, plain JS, no build, no network) is copied to `.obsidian/plugins/` with a `data.json` of the colors. Only changed files
  are written. Obsidian asks the person to enable it; nothing turns it on for them.
- The galaxy (the plugin keeps its id, `graphcraft-brain`): two levels drawn on a 2D canvas as dots, with a
  perspective projection, yaw and pitch (left-drag), a roll on the screen, a pan (right- or shift-drag) and a zoom
  (wheel). The galaxy, seen leaning (pitch 0.34, roll -0.42): a soft disk glow, 22,000 dots added up like light (a
  warm bulge; blue-white arms on two log spirals with dust lanes cut out behind them; fainter stars between the arms),
  400 still foreground stars, the User at the core, and a star per project on the arms. A click flies in (0.7 s).
- A solar system, uncluttered: the project's own note is the sun. Up to 10 topic planets: the most linked memories
  (a project put inside it always one), each taking its unclaimed links in the project as moons; what links to no
  planet is bundled by kind into "Other <kind>" planets (3 or more); files and the last strays float in a dotted belt
  halfway out. Planets are drawn as the black hole drew them (ringed giants 20+ moons, banded gas giants 8+, rocky 3+,
  icy), lit from the sun, one per orbit, clouds never touching; moons are dots in their kind's colour (problems red and
  pulsing while open, green once fixed). Orbits hold while something is pointed at or selected.
- The details panel reads the note's first paragraph (Obsidian's cached read) and lists its links, each flying to its
  memory (into its system if need be). The legend is also the filters by kind, plus only open problems. Pause and the
  orbit speed are kept per vault (Obsidian's local storage). Search suggests every name (a datalist) and goes to a
  memory, or flies into a project by name.
- Notes, `kind`, `project` and links come from Obsidian's metadata cache, so it follows the vault on change. Each
  project is a planet (radius 0.035 + 0.1·sqrt(count/largest)); its look follows its size: 150+ memories a ringed giant,
  30+ a banded gas giant, 5+ rocky with craters, fewer an icy moon; its hue comes from its name, its lit side faces the
  hole. Its memories are moons in a cloud round it, in their kind's color (`data.json`, the map's colors). Planets
  share an orbit (up to 4, evenly spaced, so they move together and never meet) when there is room round it, else a
  new orbit opens outside, clear of the last; the view fits the outermost orbit until the person zooms. The generated
  PERSON note `User` sits at the center of the hole. Orbits hold still while a memory is pointed at or found, or a
  project picked; **Pause** stops them (Obsidian's per-vault local storage). Links of memories with more than 40 are
  drawn only when pointed at. The project list or a click on a planet brings it to the front, outlines it and dims the
  rest; search turns a memory round to the near side.

### 10. Graph compact (`graph/resume.py`, setting `graphCompact`)
Replaces auto-compact with a handoff at a turn boundary. In the hook, module variables (they survive `/clear`):
- **Trigger:** `turn.complete` of the main conversation with `session.usage().context.tokens` at or past
  `graphCompactAt`; a seeded session's limit is at least its own first measure + 40k. **Safety net:** `session.compact`
  with trigger `auto` is skipped and the handoff starts there, and the next `turn.step` ends the reply.
- **Handoff:** capture's job queued and drained (facts first, so the fresh session recalls them); a job file with the
  text turns and the files edited goes to `resume.py prepare` (first request + newest 120k characters), one call to the
  extraction model, `resume.py save` assembles `<data>/resume/<session>.md` (the model's sections, else the last
  request quoted; Claude's last reply word for word, 3,000 characters at most; edited files; `git status`); then `/clear`, and at `classic.SessionStart` source `clear` a seed
  prompt `[graph compact] ... Read the resume note at <path>`. Recall adds the project brief to it as to any first
  message.
- **By hand:** `/graph-compact` runs the same handoff now, whatever the size and the setting (not while one runs).
- **Guards:** once per session (`compacted:<session>` in the store); at most 2 in a row without a message of the
  person's; off while `CLAUDE_CODE_PLUGIN_DIRS` names auto-handoff (one toast says why). Any failure leaves the
  session going as it is.

### 11. Which project a memory belongs to (`store.project_owners`, `store.project_folders`)
One rule for the pane, the map, the vault and its black hole, so they agree. Per node in a live fact: a PROJECT is its
own; linked to exactly one PROJECT, that one (a Glovebox decision is Glovebox's wherever the session ran); linked to
several, the one among them whose folder most of its facts were said in, else none; linked to none, the project whose
folder most of its facts were said in (a session folder maps to a PROJECT by its last part or an alias, like
`recall.project_seed`), else none. PERSON, PREFERENCE and global nodes are nobody's unless linked to one project. Cached
by the graph's state (counts and newest timestamps); about 30 ms to compute.
The person's choices win over all of it: `store.choose_project` keeps one `part_of` fact per node, to a PROJECT, under
origin `pane:project choices` (synced like any fact, traceable, retired when changed; "" retires it). A PROJECT put
inside another passes its memories up, to the top (no loops: a choice that would close one is refused). The pane lists
only top projects, each with what it includes (Take out) and a Part of choice; each memory row has a Project choice;
after a move the vault is rewritten. A folder of a project inside another counts as that one for the project brief.
A project's folder: the session folders named like it, and folders of that name beside or one up from any session
folder (`claude-mods/zonecraft` beside `claude-mods/graphcraft-memory`); an existing folder beats a missing one, a real
one a temporary copy (AppData temp, scratch workspaces), then the most used. A folder from the other PC is found here
under the folder its parent project has on this PC (`F:\Minecraft\x` → `C:\Users\diego\Minecraft\x`), else kept and
marked "not on this PC". The pane shows it on each project; the vault on its guide and Home.

## Settings (the user's tuning)

The mod's settings (`.claude-plugin/plugin.json` `userConfig`) are written by the hook at session start to
`settings.json` next to the graph (`store.py settings --set`), cleaned there (numbers clamped, unknown values back to
their defaults). Python reads that one file everywhere, so recall (warm or not), capture, `memory_remember` and the map
agree without flags threaded through each call; `serve.py` rereads it only when its mtime changes.

- `recallFacts` (1-40), `recallDepth` (1-3): the prompt hook's budget and walk; the character budget grows with the
  fact count. `memory_search` keeps its own larger limits.
- `otherProjects`: off drops facts whose source is another project (global facts stay).
- `skipTypes`: those types are not offered to the extraction model, upsert drops their nodes and any fact touching
  them ("switched off in the settings"), and recall skips facts touching them. Facts already saved stay in the graph.
  Link checks still read the full vocabulary, so switching a type off never loosens what a predicate may link.
- `learnDocs`: off skips project docs entirely (front-matter too).
- `warmRecall`: off skips `serve.py`; every prompt runs `recall.py`.
- `mapLayout`: which layout `/graph-view` opens in (the page remembers a later switch in the browser).

## Vocabulary

**Core** (`vocabulary/core.json`, always present):

| Entity types | Predicates |
|---|---|
| PERSON, PROJECT, TOOL, FILE, CONCEPT, DECISION, PROBLEM, PREFERENCE | works_on, uses, part_of, depends_on, decided, because, blocked_by, fixed_by, prefers, avoids, about, references |

**zonecraft** (shipped by zonecraft, merged in when it is installed):

| Entity types | Predicates |
|---|---|
| MOD, ASSET, CRASH_FAMILY, KNOWLEDGE_TOPIC | overrides, patches, conflicts_with, wins_over, crashed_with, advice_in |

Later sources may add CFG_SID, INPUT_ACTION, NEXUS_MOD, CHECKPOINT and tried, failed_because, verified_in, learned_in.

A mod's vocabulary can add types and predicates but cannot redefine core ones.

## How zonecraft benefits

| zonecraft source | Becomes |
|---|---|
| the last conflict scan (`conflicts.json`) | MOD overrides / patches ASSET; the winner wins_over (or, when risky or tied, conflicts_with) each other mod |
| each crash the watcher classified (`crashes.json`) | MOD crashed_with CRASH_FAMILY (advice in its description), CRASH_FAMILY advice_in KNOWLEDGE_TOPIC |
| `knowledge/*.md` headings and "Dead ends" / "Crash families" sections | KNOWLEDGE_TOPIC about ASSET, learned_in MOD |
| each mod's LOG.md / PLAN.md / CLAUDE.md "Current state" | MOD tried X, failed_because Y, CHECKPOINT verified_in MOD |
| `gamedata.py` | only the SIDs your mods patch (MOD patches CFG_SID); the full prototype tree stays in zonecraft's own index |

Result: "it crashed at the campfire" brings back the crash family, the asset, who else overrides it and what was
already tried, before Claude replies, and it survives compaction because it is re-injected on every prompt.

## Milestones
1. **Store + recall:** schema, upsert, recursive walk, prompt hook, a fixture graph and tests.
2. **Capture:** session digest, extraction prompt, validation, upsert.
3. **Feeder contract:** discovery, validation, the zonecraft adapter (conflicts and crashes first). Done in 0.8.0.
4. **Panel:** what was injected this prompt, search the graph, retire or correct a fact. Done in 0.9.0: Fix offers
   the links the vocabulary allows between the two nodes (either way round) and saves the pick under the current
   session, or sends Claude the person's words to retire and re-save with memory_remember.
5. **Meaning-based seeding** for prompts that name nothing exactly. Done in 0.9.0 without a model: `graph/terms.py`
   indexes every node's name and description as word stems (camelCase and snake_case split), maps a short synonym
   list (`vocabulary/synonyms.json`), and seeds the nodes the prompt's rarer words point at (two words, or one name
   word few nodes share). Word seeds start one step out, so names the prompt says still rank first.

## Known limits (plan for them)
- Facts from a session reach recall as it goes only every `captureEvery` messages (default 8, one small model call
  each); the rest at a compaction or the next session start. `memory_remember` saves a fact the moment it is settled.
- Recall runs in one Python process kept for the session (`graph/serve.py`, about 5 ms a prompt), asked over
  127.0.0.1 with a random token only this session knows (`$.process.spawn` cannot write stdin after start). When it
  is not answering, a fresh `recall.py` runs instead (about 150-230 ms on Windows) and a new one is started.
- Word seeding is not meaning: "the sleeping mod" finds Bedroll Mod only if a fact or description says it sleeps.
- Big graphs: facts are ranked by one score, importance (the kind of link; decisions, problems, preferences; said by
  several sources) less a cost per link away and for another project, newest first among equals; from any node
  only its 40 weightiest links are walked, and a person is not walked through unless named. Tested on 3,000 facts
  (`tests/test_ranking.py`): an old decision and its reason still come first, in about 15 ms. A fact linking two
  things the prompt named comes before all of that, so "does Campfires still use Wwise?" finds an old light fact.
- One thing saved under two types (a concept and a tool): a new name already in memory as another type reuses that
  node unless a fact needs the new type; `store.py merge` (run at session start) joins pairs already split, when
  every live fact still fits the vocabulary, keeping each fact's source.
- One thing saved under two names ("Boost facts linking named things" and "Both-named facts first"): nothing
  merges these. Capture lowers the odds by showing the model this session's nodes and word matches with their
  descriptions; any that still slip through are dropped by hand in the pane.
- Wrong extractions get repeated confidently (validation, origins, and the panel to fix them).
- Stale facts (retire instead of delete; extraction can retire "X blocked_by Y" when Y is fixed).
