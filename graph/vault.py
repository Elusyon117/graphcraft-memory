r"""The Obsidian vault: memory written out as notes, one per node, linked with [[links]]. No model, like recall.

    py -I vault.py setup FOLDER     write memory into FOLDER (an Obsidian vault, or a folder to open as one), then run
    py -I vault.py run              write it again: after a session's facts are saved and at session start
    py -I vault.py off              stop writing (the notes stay)

Read-only for memory: Claude never reads the vault back (recall reads the graph). Every generated note sits under
FOLDER/graphcraft-memory/ and says `generated: graphcraft-memory` in its header; only those are rewritten or removed,
so the person's own notes anywhere in the vault are never touched. A note is rewritten only when its text changed,
so a synced folder (OneDrive) uploads only what is new.

Layout: graphcraft-memory/Home.md links every project; graphcraft-memory/<project>/<project>.md is the project page
(tag, open problems, latest decisions, every note in it); graphcraft-memory/<project>/<Kind>/<name>.md is one node,
filed under the project most of its facts come from ("Shared" when none). Retired facts are left out.
Prints one JSON object.
"""
import argparse
import json
import os
import re
import sys
import time
from contextlib import closing
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pane  # noqa: E402
import recall  # noqa: E402
import store  # noqa: E402

ROOT = "graphcraft-memory"
MARK = "generated: graphcraft-memory"
SHARED = "Shared"
KINDS = {"PERSON": "People", "PROJECT": "Projects", "TOOL": "Tools", "FILE": "Files", "CONCEPT": "Concepts",
         "DECISION": "Decisions", "PROBLEM": "Problems", "PREFERENCE": "Preferences", "MOD": "Mods",
         "ASSET": "Assets", "CRASH_FAMILY": "Crash families", "KNOWLEDGE_TOPIC": "Knowledge"}
# The map's colors (graph/view.html COLOR), for Obsidian's graph view and the memory brain.
COLORS = {"PROJECT": "#1D9E75", "MOD": "#1D9E75", "PERSON": "#378ADD", "DECISION": "#7F77DD", "PROBLEM": "#D85A30",
          "CRASH_FAMILY": "#D85A30", "PREFERENCE": "#D4537E", "CONCEPT": "#BA7517", "FILE": "#888780", "TOOL": "#888780",
          "ASSET": "#888780"}
OURS = re.compile(r"^\[kind:")  # a color group graphcraft wrote; the person's own groups are kept
BAD = re.compile(r'[\\/:*?"<>|#^\[\]]')  # not allowed in a file name, or special in an Obsidian link


def _state_file() -> Path:
    return store.db_path().parent / "vault.json"


def _state() -> dict:
    try:
        st = json.loads(_state_file().read_text(encoding="utf-8"))
        return st if isinstance(st, dict) else {}
    except (OSError, ValueError):
        return {}


def _save(st: dict) -> None:
    _state_file().parent.mkdir(parents=True, exist_ok=True)
    _state_file().write_text(json.dumps(st, indent=2), encoding="utf-8")


def folder() -> Path | None:
    raw = _state().get("folder")
    return Path(os.path.expanduser(os.path.expandvars(raw))) if isinstance(raw, str) and raw else None


def clean(name: str) -> str:
    out = BAD.sub("-", name).strip(" .") or "untitled"
    return out[:120]


def _yaml(v: str) -> str:
    return json.dumps(v, ensure_ascii=False)  # a JSON string is a valid YAML scalar


def notes(db) -> dict:
    """{relative path: text} for every generated note."""
    nodes = {i: {"name": n, "type": t, "desc": d or ""} for i, n, t, d in db.execute(
        "SELECT id, name, type, description FROM entities WHERE id IN"
        " (SELECT source_id FROM relations WHERE retired IS NULL UNION SELECT target_id FROM relations WHERE retired IS NULL)")}
    edges = db.execute(
        "SELECT r.source_id, r.predicate, r.target_id, o.id, o.kind, o.ref, o.project, r.created FROM relations r"
        " JOIN origins o ON o.id=r.origin_id WHERE r.retired IS NULL ORDER BY r.created").fetchall()
    aliases = {}
    for eid, a in db.execute("SELECT entity_id, alias FROM aliases"):
        aliases.setdefault(eid, []).append(a)
    gone = set()
    if db.execute("SELECT 1 FROM sqlite_master WHERE name='file_locations'").fetchone():
        gone = {r[0] for r in db.execute("SELECT entity_id FROM file_locations WHERE status='gone'")}

    # Each node's project: the folder most of its facts were said in; a PROJECT node is its own.
    paths, votes = {}, {}
    for s, _, t, _, _, _, proj, _ in edges:
        if proj:
            name = Path(proj).name
            paths.setdefault(name, proj)
            for n in (s, t):
                votes.setdefault(n, {}).setdefault(name, 0)
                votes[n][name] += 1
    for i, n in nodes.items():
        if n["type"] == "PROJECT" and n["name"] in paths:
            n["project"] = n["name"]
        else:
            v = votes.get(i)
            n["project"] = clean(max(sorted(v), key=v.get)) if v else SHARED

    # File names are unique across the vault, so a [[link]] always means one note.
    taken = set()
    for i in sorted(nodes, key=lambda i: (nodes[i]["type"] != "PROJECT", nodes[i]["name"], i)):
        base = clean(nodes[i]["name"])
        for cand in (base, f"{base} ({nodes[i]['type'].lower()})", f"{base} ({i[:6]})"):
            if cand.lower() not in taken:
                break
        taken.add(cand.lower())
        nodes[i]["file"] = cand

    def link(i):
        n = nodes[i]
        shown = re.sub(r"[\[\]|]", "-", n["name"])  # a path keeps its slashes in the shown text
        # A name ending in an extension ("game.ts") would link to that file, not the note: name the .md outright.
        target = n["file"] + ".md" if re.search(r"\.\w+$", n["file"]) else n["file"]
        return f"[[{target}]]" if target == shown else f"[[{target}|{shown}]]"

    titles = {}
    def origin(oid, kind, ref):
        if kind == "session":
            if oid not in titles:
                titles[oid] = store.title_of(db, oid)[0]
            return f"session {titles[oid] or ref[:8]}"
        return recall.short_origin(f"{kind}:{ref}")

    out_links, in_links, first, sources = {}, {}, {}, {}
    for s, p, t, oid, kind, ref, _, at in edges:
        when = time.strftime("%Y-%m-%d", time.localtime(at))
        src = origin(oid, kind, ref)
        out_links.setdefault(s, []).append(f"- {p.replace('_', ' ')} {link(t)} · {src}, {when}")
        in_links.setdefault(t, []).append(f"- {link(s)} {p.replace('_', ' ')} this · {src}, {when}")
        for n in (s, t):
            first.setdefault(n, when)
            sources.setdefault(n, set()).add(src)

    files, by_project = {}, {}
    for i, n in nodes.items():
        kind = KINDS.get(n["type"], n["type"].title())
        head = ["---", MARK, f"kind: {n['type'].lower()}", f"project: {_yaml(n['project'])}", f"saved: {first.get(i, '')}"]
        if aliases.get(i):
            head.append("aliases: [" + ", ".join(_yaml(a) for a in sorted(aliases[i])) + "]")
        if i in gone:
            head.append("status: gone")
        head.append("---")
        desc = n["desc"].replace("[[", "\\[\\[")  # "[[links]]" said in a description is text, not a link
        body = [f"# {n['name']}", ""] + ([desc, ""] if desc else [])
        if i in gone:
            body += ["*This file was deleted; its notes are kept as history.*", ""]
        if out_links.get(i):
            body += ["## Links", *out_links[i], ""]
        if in_links.get(i):
            body += ["## Linked from", *in_links[i], ""]
        body += ["## Sources", *(f"- {s}" for s in sorted(sources.get(i, ()))), ""]
        path = f"{ROOT}/{n['project']}/{kind}/{n['file']}.md"
        if n["type"] == "PROJECT" and n["project"] == n["name"]:
            path = f"{ROOT}/{n['project']}/{n['file']}.md"  # the project's own note is its page
        files[path] = (head, body)
        by_project.setdefault(n["project"], []).append(i)

    # Project pages: the project's note when there is one, else a page of its own; Home links them all.
    tags = store.project_tags()
    home = ["---", MARK, "---", "# Memory", "", "Written by graphcraft-memory after each session. Edits here are"
            " overwritten; write your own notes outside this folder.", "", "## Projects"]
    for proj in sorted(by_project, key=lambda p: (p == SHARED, p.lower())):
        own = next((i for i in by_project[proj] if nodes[i]["type"] == "PROJECT" and nodes[i]["name"] == proj), None)
        page = f"{ROOT}/{proj}/{nodes[own]['file'] if own else proj}.md"
        head, body = files.get(page, (["---", MARK, "kind: project", "---"], [f"# {proj}", ""]))
        extra = []
        if proj in paths:
            view = pane.project_view(db, paths[proj])
            tag = next((tags[i]["tag"] for i in sorted(recall.project_seed(db, paths[proj])) if tags.get(i, {}).get("tag")), "")
            if tag:
                head = head[:-1] + [f"tags: [{_yaml(re.sub(r'[^\w/-]', '-', tag))}]", "---"]
            open_ = [p["name"] for p in view["problems"] if not p["fixed"]]
            if open_:
                extra += ["## Open problems", *(f"- {link(store.entity_id('PROBLEM', p))}" if store.entity_id('PROBLEM', p) in nodes
                                                  else f"- {p}" for p in open_), ""]
            if view["decisions"]:
                extra += ["## Latest decisions", *(f"- {link(store.entity_id('DECISION', d))}" if store.entity_id('DECISION', d) in nodes
                                                     else f"- {d}" for d in view["decisions"][:5]), ""]
        extra.append("## Everything in this project")
        for t in sorted({nodes[i]["type"] for i in by_project[proj]}, key=lambda t: KINDS.get(t, t)):
            members = sorted((i for i in by_project[proj] if nodes[i]["type"] == t and i != own), key=lambda i: nodes[i]["name"].lower())
            if members:
                extra += [f"### {KINDS.get(t, t.title())}", *(f"- {link(i)}" for i in members), ""]
        files[page] = (head, body[:2] + extra + body[2:])
        stem = Path(page).stem
        home.append(f"- [[{stem}.md|{stem}]]" if re.search(r"\.\w+$", stem) else f"- [[{stem}]]")
        home[-1] += f" ({len(by_project[proj])} notes)"
    files[f"{ROOT}/Home.md"] = (home, [""])
    return {p: "\n".join(h + b).rstrip() + "\n" for p, (h, b) in files.items()}


def write(where: Path, texts: dict) -> dict:
    """Write what changed, remove generated notes no longer made; anything without the mark is left alone."""
    written = removed = 0
    for rel, text in texts.items():
        p = where / rel
        try:
            if p.read_text(encoding="utf-8") == text:
                continue
        except OSError:
            pass
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
        written += 1
    keep = {(where / rel).resolve() for rel in texts}
    for p in sorted((where / ROOT).rglob("*.md"), reverse=True):
        if p.resolve() in keep:
            continue
        try:
            if MARK in p.read_text(encoding="utf-8")[:200]:
                p.unlink()
                removed += 1
        except OSError:
            pass
    for d in sorted((where / ROOT).rglob("*"), key=lambda d: -len(d.parts)):
        if d.is_dir() and not any(d.iterdir()):
            d.rmdir()
    return {"written": written, "removed": removed}


def graph_colors(where: Path) -> bool:
    """Color Obsidian's own graph view by kind: our groups first, the person's own kept after them."""
    conf = where / ".obsidian"
    if not conf.is_dir():
        return False  # not opened in Obsidian yet: it writes its own defaults on first open
    path = conf / "graph.json"
    try:
        cur = json.loads(path.read_text(encoding="utf-8"))
        cur = cur if isinstance(cur, dict) else {}
    except (OSError, ValueError):
        cur = {}
    theirs = [g for g in cur.get("colorGroups", []) if not (isinstance(g, dict) and OURS.match(str(g.get("query", ""))))]
    ours = [{"query": f"[kind:{k.lower()}]", "color": {"a": 1, "rgb": int(c[1:], 16)}} for k, c in COLORS.items()]
    new = {**cur, "colorGroups": ours + theirs}
    if new == cur:
        return False
    path.write_text(json.dumps(new, indent=2), encoding="utf-8")
    return True


PLUGIN = Path(__file__).resolve().parent.parent / "obsidian" / "graphcraft-brain"


def brain_plugin(where: Path) -> bool:
    """Put the memory brain plugin in the vault (Obsidian still asks the person to turn it on), with the map's colors."""
    conf = where / ".obsidian"
    if not conf.is_dir() or not PLUGIN.is_dir():
        return False
    dest = conf / "plugins" / "graphcraft-brain"
    files = {f.name: f.read_text(encoding="utf-8") for f in PLUGIN.iterdir() if f.is_file()}
    files["data.json"] = json.dumps({"colors": {k.lower(): c for k, c in COLORS.items()}}, indent=2)
    changed = False
    for name, text in files.items():
        target = dest / name
        try:
            if target.read_text(encoding="utf-8") == text:
                continue
        except OSError:
            pass
        dest.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
        changed = True
    return changed


def run() -> dict:
    where = folder()
    if where is None:
        return {"vault": "off"}
    if not where.is_dir():
        return {"error": f"vault folder {where} is missing"}
    db = store.connect(create=False)
    if db is None:
        return {"vault": str(where), "notes": 0, "written": 0, "removed": 0}
    with closing(db):
        texts = notes(db)
    return {"vault": str(where), "notes": len(texts), **write(where, texts), "colors": graph_colors(where),
            "brain": brain_plugin(where)}


def setup(raw: str) -> dict:
    path = Path(os.path.expanduser(os.path.expandvars(raw)))
    if "%" in str(path) or "$" in str(path):
        return {"error": f"{raw}: a variable in it is not set on this PC"}
    path.mkdir(parents=True, exist_ok=True)
    st = _state()
    st["folder"] = raw
    _save(st)
    return run()


def off() -> dict:
    st = _state()
    st.pop("folder", None)
    _save(st)
    return {"vault": "off"}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("setup").add_argument("folder")
    sub.add_parser("run")
    sub.add_parser("off")
    args = ap.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    try:
        out = setup(args.folder) if args.cmd == "setup" else run() if args.cmd == "run" else off()
    except Exception as e:  # noqa: BLE001 - one JSON answer for the hook, never a traceback
        out = {"error": str(e)}
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
