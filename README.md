<p align="center">
  <img src="docs/images/banner.svg" alt="graphcraft-memory: knowledge-graph memory for Claude Code" width="100%">
</p>

<p align="center">
  <img alt="version" src="https://img.shields.io/badge/version-0.20.0-7F77DD">
  <img alt="Claude Code plugin" src="https://img.shields.io/badge/Claude%20Code-plugin-1D9E75">
  <img alt="Python standard library only" src="https://img.shields.io/badge/python-stdlib%20only-378ADD">
  <img alt="offline" src="https://img.shields.io/badge/memory-stays%20on%20your%20PC-888780">
  <img alt="MIT" src="https://img.shields.io/badge/license-MIT-D85A30">
</p>

Claude forgets between sessions, and searching files to remember is slow and easy to get wrong. **graphcraft-memory**
keeps what you work on as a graph of connected facts: things (projects, tools, files, decisions, problems) and typed
links between them. Before every message, code looks up the things you mention, follows their links and hands Claude
the result. Claude never has to search for it.

- **Install once per machine.** One graph for all your projects in `~/.claude/graphcraft-memory/`, shared by the
  desktop app and terminal Claude Code. Nothing leaves your PC.
- **Grows by itself.** While you work, the facts worth keeping are extracted and linked in.
- **You stay in charge.** See what was used for each message, fix or forget a fact, undo a whole session.
- **Mods plug in.** With [zonecraft](https://github.com/Elusyon117/zonecraft) installed, its mod conflicts and crash
  families join the same graph.

## What Claude sees

You ask *"why did we pick resumable uploads for Tidepool?"*. Before Claude reads it, this rides along (from the demo
graph the pictures here are made from; real ones look the same):

```text
graphcraft-memory (linked to this message; may be out of date: files win, and a fact they disprove is retired with memory_remember):
Tidepool --[decided]--> Resumable uploads   (s:654a0668)
Resumable uploads --[because]--> Upload timeouts   (s:654a0668)
Upload timeouts --[fixed_by]--> Resumable uploads   (s:654a0668)
Tidepool --[decided]--> Server-side rendering   (s:9c090f94, saved 12d ago)
Tidepool --[uses]--> Postgres   (s:9c090f94, saved 12d ago)
…
where:
  Resumable uploads: Uploads go in 5 MB chunks that can resume.
  Upload timeouts: Large photos hit the 30 s request limit.
```

Every fact says which session (or mod) it came from, so it can be traced and taken back out.

**What it costs.** About 350–450 tokens on a message that names something you have worked on, nothing on one that
does not ("yes, release it"). Facts already given earlier in the session are not sent again (they are still in the
conversation), so follow-up messages cost much less: on eight typical messages in one session, about 2,000 tokens in
all. The first message of a session also gets the project in a few lines (its open problems and latest
decisions), about 50–300 tokens once. The two tools add about 1,100 tokens to each request (cached). Learning runs as a separate small-model call, not
in your conversation, and the pane, map and settings cost no tokens at all.

## How it works

<p align="center">
  <img src="docs/images/how-it-works.svg" alt="Recall: message, seed, walk and rank, trim, Claude. Learning: conversation, small model, checked, saved. Feeders: zonecraft, feed files, saved." width="100%">
</p>

1. **Every message: recall.** Names and aliases you mention (or, when you name nothing exactly, the words you use:
   "that sleeping mod that clashed with us" finds Bedroll Mod) seed a walk two links out. Facts are ranked: what you
   named first, then weighty links (decisions, reasons, problems, preferences) over light ones, this project before
   others. The top 14 go to Claude. No model is called; with the warm process it takes about 5 ms.
2. **While you work: learning.** Every 8 of your messages, and when a session ends or compacts, a small model (Haiku
   by default) turns the new part of the conversation into facts. It is shown the names already in memory so it
   reuses them, and everything it returns is checked against a closed vocabulary before it is saved.
3. **Other mods: feeders.** A mod drops facts into feed files; they are read at session start, only when changed.
4. **Project docs.** At session start, the project's CLAUDE.md and docs/*.md are read by the small model when they
   changed, and any .md can declare exact facts in its front-matter, read with no model:

   ```yaml
   ---
   graphcraft:
     nodes:
       - Campfires: PROJECT
       - Linked anim layer: DECISION | Chosen over the AnimBP swap, which crashed in build 3.
     links:
       - Campfires decided Linked anim layer
   ---
   ```

   A doc is a snapshot: what it stops saying is retired, so memory follows the docs as they change.
5. **Files you worked in.** The paths Claude reads and edits are noted (never their content). At the next session
   start, in each repo where something was edited, every code file worked in becomes a FILE fact: its opening
   comment's first sentence, the names it exports and which of those files it imports. No model. The next session
   that touches the area is told which file holds what, and can skip re-reading the code to find its way.

The full design is in [docs/DESIGN.md](docs/DESIGN.md).

## The map

`/graph-view` opens an offline map of the whole graph in your browser: one HTML file, no network.

<img src="docs/images/map-structured.png#gh-light-mode-only" alt="Structured map: a column per kind of thing, a band per project, Tidepool's links lit">
<img src="docs/images/map-structured-dark.png#gh-dark-mode-only" alt="Structured map: a column per kind of thing, a band per project, Tidepool's links lit">

**Structured** puts each kind of thing in its own column and each project in its own band (click a band to fold it). Each node is a card with a bar in its kind's color; a project's band and card carry its tag in the tag's color, and links are colored by kind (reasons purple, trouble orange, likes pink). Links to you and between projects show when you hover or pick a node. The view stays on the data: the columns always fill the width and scrolling stops at the first and last band. Clawd sits by the title: exploring, thinking about the node you picked, a detective while you search, reading on the Timeline.
Hover a node to light its links, click it for its facts and where they came from.

<table>
<tr>
<td width="50%">
<img src="docs/images/map-find.png#gh-light-mode-only" alt="Find: matches stay lit, Enter jumps to each">
<img src="docs/images/map-find-dark.png#gh-dark-mode-only" alt="Find: matches stay lit, Enter jumps to each">
<b>Find</b> keeps matches lit; Enter jumps to the next one. Double-click centres on a node.
</td>
<td width="50%">
<img src="docs/images/map-free.png#gh-light-mode-only" alt="Free layout: a force-directed web">
<img src="docs/images/map-free-dark.png#gh-dark-mode-only" alt="Free layout: a force-directed web">
<b>Free</b> is a web you can drag apart. <b>Why chains</b> keeps only decisions and their reasons.
</td>
</tr>
</table>

<img src="docs/images/map-timeline.png#gh-light-mode-only" alt="Timeline: every session newest first, with what it taught" width="80%">
<img src="docs/images/map-timeline-dark.png#gh-dark-mode-only" alt="Timeline: every session newest first, with what it taught" width="80%">

The **Timeline** tab lists every session newest first: what it taught, what has been retired since, and "Show on map"
to light just its facts. Sessions are named for what happened in them; ✎ renames one.

Getting around: drag to pan, the wheel scrolls (Ctrl+wheel zooms), the corner overview moves you anywhere, and keys
work too: arrows, `+`/`-`, `0` to fit, `/` to find, `?` for the list. A link can open a view directly:
`graph.html#layout=free`, `#tab=time`, `#focus=Tidepool`, `#q=upload`.

## Graph compact

Auto-compact summarizes a long session in place, and it can strike in the middle of a task. With **Graph compact**
on, once the context passes its limit (450k by default) graphcraft waits until Claude's reply has ended, then:
1. saves the conversation to memory as facts, as capture always does;
2. has the small model write a short **resume note**: your last request and whether it is done, where the work
   stands, the next step, and open questions, plus Claude's last reply word for word, the files edited and
   `git status` from code;
3. clears the chat and starts the fresh session with one line pointing at the note.

The note holds only where you were: decisions and their reasons are in memory and come back through recall. If one
reply runs all the way to the engine's own auto-compact, graph compact takes its place there and stops the reply. It
hands off at most twice in a row without a message from you, and a fresh session hands off no sooner than 40k past
its own starting size. Notes are kept in `~/.claude/graphcraft-memory/resume/`. `/graph-compact` starts it by hand, whenever you want a fresh session. It stays off while the auto-handoff
mod is loaded, which does the same job.

## In Obsidian

`/graph-vault <folder>` writes your memory into that folder as Obsidian notes, then again after every session that
saves facts and at each session start. In Obsidian, **Open folder as vault** and pick the folder. A synced folder
such as `%OneDrive%/graphcraft-vault` lets your other PC browse it too.

Every folder starts with a "read me first" note, written for you after each session:

```
graphcraft-memory/
  Home.md                      every project: how many memories, open problems, its folder on disk
  Minecraft/
    Minecraft.md               read me first: what it is, its folder, what each folder holds,
                               open problems, latest decisions and sessions
    1 Decisions/               what was decided and why        (each folder has its own guide,
    2 Problems/                open first, then fixed           e.g. "Minecraft · Problems")
    3 Files/                   in the project's own folders (src/, config/…)
    4 Tools and concepts/
    5 Sessions/                one note per conversation: what it decided, fixed and saved
    6 Preferences and people/
  Shared/                      what belongs to no single project: the user, preferences, shared tools
```

Each memory is one note with its links as `[[links]]` and a line at the top saying where it sits, so backlinks,
search and the graph view all work. Claude uses the guides too: the session's first message names the project's
guide, and `memory_search` names the note of what it found.

It is a copy for reading: Claude still recalls from the graph, and the next write overwrites edits to these notes.
Notes of your own, anywhere else in the vault, are never touched, and memory learns from them: at each session
start, notes you wrote or changed are read like project docs (a `graphcraft:` header at once, the text by the small
model, 5 a session start). Their facts belong to no project, and deleting a note takes its facts back out. `/graph-vault now` writes it now,
`/graph-vault off` stops (the notes stay).

**The memory galaxy.** graphcraft also puts a small Obsidian plugin in the vault, **graphcraft brain**: your memory
as a galaxy of dots, leaning as galaxies are seen, with foreground stars. You are its bright core; each project is a
star on the arms, brighter with more memories. Click one (or pick it in the list on the left) and the view flies into
its solar system, kept uncluttered: the most linked memories are planets (giants with rings and bands for big topics,
rocky or icy for small ones), each with the memories linked to it as moons; the rest are bundled by kind into planets
like "Other decisions"; files and a few strays float in a dotted asteroid belt. Moons are dots in their kind's
color, problems red while open and green once fixed, and a project you put inside it is a planet of its own. Click a body for its details on the right: what it is, its links (click one to fly there), **Open
note**. Left-drag tilts, right-drag (or shift-drag) moves, the wheel zooms, double-click opens a note or goes back
out, **Esc** closes the details and then returns to the galaxy, arrows turn, space pauses, **R** resets. The legend
at the bottom left doubles as filters by kind, with **Only open problems**; **Pause**, an orbit speed slider and
**Reset view** sit at top right, and **Find a memory** suggests names as you type and flies to the one you pick. Obsidian asks once before running a plugin it did not install: **Settings → Community plugins → Turn on community
plugins**, then enable **graphcraft brain**, and open it with the sparkles button on the left or **Ctrl+P → Open memory
galaxy**. Obsidian's own graph view is colored by kind as well.

## The Memory pane

The pane opens beside the chat (`/graph-pane` brings it back after you close it). Memories are a plain list: each row
shows its name, its kind, its project's tag and what it is; open it to see the whole fact, its project, what it is
linked from, the session or file it was learned from, and when. The header and tabs stay put while the list scrolls,
and the pane keeps one height on every tab. If a project has a tag, a session's first message names the session after
it (`# Gaming · fix the courier nest`). Five tabs, keys 1 to 5:

- **Now:** a search box over everything remembered, and the memories Claude was just given. **Forget** retires one;
  **Fix** lets you pick the right link or tell Claude what is true.
- **Review:** what the latest capture added. **Reviewed** clears one from the list, **Drop** forgets it; **All
  reviewed**, **Undo session**; **Rename** names the session.
- **Problems:** this project's problems as a list; open one to see what it is and what fixed it. **Start a fix** puts
  a prompt for it in the message box, for you to edit or send.
- **Projects:** every project memory knows, as a list, with how many memories it holds and its folder on this PC
  (or "not on this PC"); open one to see what it is. A memory belongs to the one project it is linked to, else to the
  project whose folder it was learned in, else to no project; the map and Obsidian use the same rule, so all three agree.
  You decide when it is wrong: **Part of** puts a whole project inside another (newmods in Minecraft), listed as
  "Includes" with **Take out**; **Open folder** shows a project's folder in your file manager; every memory row has a **Project** choice ("memory decides" undoes it). Your choices
  are saved as facts, so they sync to your other PC, and Obsidian is rewritten to match. **Add tag** gives it a tag and a
  color (kept in `tags.json` beside the graph), **Memories** lists its memories to drop single ones, **Drop** drops the
  whole project (pressed twice; **Undo** brings it back).
- **Duplicates:** one thing saved under two names. **Merge** or **Not the same**. Below them, **Not files?**: things
  saved as files that no file matches (a ship model, an image set), to re-type as **Asset** or **Concept**.

At each session start memory also checks where every remembered file is: a moved file keeps its new path, a deleted
one's outline is retired (and comes back if the file does; on the map it is faded, and the **gone files** chip hides it), and a file filed under the wrong project moves to the
right one. A file it cannot find for sure is left alone.

Before changing a file, memory can say what the change would hit: the files that import it (directly or
through others) and the decisions and problems linked to them. Ask `memory_search` with impact, name the file in a
message, or pick it on the map (the files that use it turn orange).

Clawd sits left of the title and changes with what you are doing: asleep in a nightcap before your first message, chilling
with headphones and coffee, thinking with a memory bubble when recall finds something, a detective while you search,
reading on Review, lifting weights on Problems, an explorer on Projects, a chef on Duplicates, and launching a rocket
while memory is being saved. With the clawd-pet mod installed he is that mod's Clawd, read from your install and never
copied here, wearing props drawn for this mod; otherwise a stand-in.

## Install

You need **Python 3** on the PC (python.org, with "Add to PATH" ticked) and access to this repository on GitHub
(it is private: the owner invites you, and Git on your PC must be signed in to GitHub, for example through GitHub
Desktop).

In a Claude Code terminal session, type:

```
/plugin install graphcraft-memory --marketplace Elusyon117/graphcraft-memory
```

Answer `y` to add the marketplace, then pick the **user** scope so it loads in every session. From a shell instead:

```bash
claude plugin install graphcraft-memory --marketplace Elusyon117/graphcraft-memory
```

**Desktop app:** click **+** next to the prompt box → **Plugins** → **Add marketplace** → `Elusyon117/graphcraft-memory`
→ **Add plugin**.

Update later with `claude plugin marketplace update elusyon-graphcraft-memory`, then
`claude plugin update graphcraft-memory@elusyon-graphcraft-memory`.

## Commands and tools

| Command | What it does |
|---|---|
| `/graph-view [project]` | Open the map (optionally on one project). |
| `/graph-pane` | Bring the Memory pane back. |
| `/graph-memory` | What is remembered, and recent captures. |
| `/graph-memory-undo [session id]` | Take a session's facts back out (default: the last one). |
| `/graph-rename <session id or last> <name>` | Give a session your own name; later captures keep it. |
| `/graph-merge [<name> into <name>]` | List nodes likely saved twice under two names, or join one pair; `/graph-merge undo` takes the last join back (also in the pane's Duplicates section). |
| `/graph-compact` | Graph compact now, at any size and with the setting off: save this session to memory, write a resume note, clear, and carry on in a fresh session. |
| `/graph-vault <folder>` | Write memory as an Obsidian vault into that folder, kept up to date after each session. `/graph-vault now`, `/graph-vault off`. |
| `/graph-export` | Save all memory to one file in Downloads. |
| `/graph-import <file>` | Merge an export on another PC (a copy of the graph is kept first; importing twice changes nothing). |
| `/graph-sync <folder>` | Keep two PCs in step through a synced folder, e.g. `/graph-sync %OneDrive%/graphcraft-memory-sync` on each PC. Each PC writes only its own file; the other PCs' files are merged at session start. `/graph-sync` syncs now, `/graph-sync off` stops. |

Claude also gets two tools: `memory_search` digs further than the automatic recall, and `memory_remember` saves a
decision, fix or preference the moment it is settled, under the current session, so undo takes it out like any
capture.

## Settings

In the mod's settings; they apply from the next session.

| Setting | Default | What it tunes |
|---|---|---|
| Facts per prompt (`recallFacts`) | 14 | How many facts ride along with each message (1 to 40). |
| How far recall reaches (`recallDepth`) | 2 | 1: only facts about what you named. 3: their wider surroundings too. |
| Recall from other projects (`otherProjects`) | on | Off: only this project's facts and global ones. |
| Kinds of things not to remember (`skipTypes`) | none | e.g. `PERSON, PREFERENCE`: neither learned nor recalled (saved ones stay, hidden). |
| Learn from conversations (`capture`) | on | Off: recall only. |
| Learn during the conversation (`captureEvery`) | 8 | Also learn after every this many of your messages; 0 for only at the end. |
| Extraction model (`extractModel`) | haiku | `sonnet` catches subtler facts and costs more. |
| Learn from project docs (`learnDocs`) | on | Reads CLAUDE.md and docs/*.md when they change (one small model call each), `graphcraft:` front-matter in any .md (free), and the outline of code files sessions worked in (free). Off: none of these are read. |
| Keep recall warm (`warmRecall`) | on | Off: Python starts fresh for each message (about 150 ms instead of 5). |
| Map opens in (`mapLayout`) | Structured | Or Free. |
| Graph compact (`graphCompact`) | off | Instead of auto-compact: past the limit below, wait for the reply to end, save to memory, write a resume note, clear, and carry on in a fresh session. |
| Graph compact limit (`graphCompactAt`) | 450000 | Tokens of context that start graph compact once the reply in progress ends. |

## Other mods

With zonecraft installed, its last mod-conflict check and the crashes its watcher classified become facts: which mods
override or patch which asset, who wins, which crash family hit which mod and where the advice is. So "it crashed at
the campfire" brings them back. To make your own mod a feeder, see [docs/DESIGN.md](docs/DESIGN.md) § Feeders.

## Develop

```bash
py -3 -I tests/test_graph.py            # each tests/test_*.py runs on its own
claude plugin test .                    # the hook tests
node tests/test_brain.js                # the memory galaxy's layout
claude --plugin-dir .                   # a session with the mod loaded from this folder
py -3 -I docs/images/make_images.py     # remake the README pictures (headless Edge or Chrome)
```

Set `GRAPHCRAFT_DB` to a scratch path to keep test facts out of your real graph. The pictures come from a made-up
demo graph ([docs/images/demo_graph.py](docs/images/demo_graph.py)), never from real memory.

## Credits

The push-recall design (typed graph in SQLite, recursive walk, prompt-hook injection) follows the ideas published by
Glitch Cat Club in [graph-memory-starter](https://github.com/Glitch-Cat-Club/graph-memory-starter) (MIT). This repo
is an independent implementation.

## License

MIT
