r"""The Obsidian vault: memory written out as notes, one per node, linked with [[links]]. No model, like recall.

    py -I vault.py setup FOLDER     write memory into FOLDER (an Obsidian vault, or a folder to open as one), then run
    py -I vault.py run              write it again: after a session's facts are saved and at session start
    py -I vault.py off              stop writing (the notes stay)

Read-only for memory: Claude never reads the vault back (recall reads the graph). Every generated note sits under
FOLDER/graphcraft-memory/ and says `generated: graphcraft-memory` in its header; only those are rewritten or removed,
so the person's own notes anywhere in the vault are never touched. A note is rewritten only when its text changed,
so a synced folder (OneDrive) uploads only what is new.

Layout (each folder starts with a guide note, written here, never by hand):
    graphcraft-memory/Home.md                      every project: memories, open problems, folder on disk
    graphcraft-memory/<project>/<project>.md       read me first: what it is, its folder, what each folder holds,
                                                   open problems, latest decisions and sessions
    graphcraft-memory/<project>/1 Decisions/ 2 Problems/ 3 Files/ 4 Tools and concepts/ 5 Sessions/
                                6 Preferences and people/   each with "<project> · <folder>.md" and one note per memory
A memory's project is store.project_owners' (the pane's and the map's rule); "Shared" holds what belongs to none.
3 Files mirrors the project's own folders; 5 Sessions has one note per conversation. Retired facts are left out.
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
import recall  # noqa: E402
import store  # noqa: E402

ROOT = "graphcraft-memory"
MARK = "generated: graphcraft-memory"
SHARED = "Shared"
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


# The numbered folders every project has, in this order, and the kinds each holds (anything else: 4).
SUBS = [("1 Decisions", "Decisions", {"DECISION"}), ("2 Problems", "Problems", {"PROBLEM", "CRASH_FAMILY"}),
        ("3 Files", "Files", {"FILE", "ASSET"}), ("4 Tools and concepts", "Tools and concepts", set()),
        ("5 Sessions", "Sessions", {"SESSION"}), ("6 Preferences and people", "Preferences and people",
                                                   {"PREFERENCE", "PERSON"})]
MAX_LISTED = 120  # a guide stays short enough to read in one go
GUIDE_SAYS = {
    "Decisions": "What was decided and why, newest first.",
    "Problems": "Open problems first, then the fixed ones and what fixed them.",
    "Files": "The project's files memory knows, in the project's own folders.",
    "Tools and concepts": "Tools, mods and ideas this project uses.",
    "Sessions": "One note per conversation: what it decided, fixed and saved, newest first.",
    "Preferences and people": "How the user likes things done here, and who is involved.",
}


def _sub(typ: str) -> tuple:
    return next((s for s in SUBS if typ in s[2]), SUBS[3])


def _link_to(file: str, shown: str = "") -> str:
    """[[file|shown]]; a name ending in an extension ("game.ts") would link to that file, so the .md is named."""
    shown = re.sub(r"[\[\]|]", "-", shown or file)
    target = file + ".md" if re.search(r"\.\w+$", file) else file
    return f"[[{target}]]" if target == shown else f"[[{target}|{shown}]]"


def notes(db) -> tuple:
    """({relative path: text} for every generated note, {"guides": {project: path}, "notes": {node id: path}})."""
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

    # Each memory's project: the one rule the pane and the map use (store.project_owners).
    owners, folders = store.project_owners(db), store.project_folders(db)
    pnames = {i: n for i, n in db.execute("SELECT id, name FROM entities WHERE type='PROJECT'")}
    for i, n in nodes.items():
        n["pid"] = owners.get(i, "")
        n["project"] = clean(pnames[n["pid"]]) if n["pid"] in pnames else SHARED

    # Sessions: one note each, filed under the project most of what it saved belongs to.
    sessions = {}
    for oid, ref, at, folder in db.execute(
            "SELECT o.id, o.ref, o.at, o.project FROM origins o WHERE o.kind='session' AND EXISTS"
            " (SELECT 1 FROM relations r WHERE r.origin_id=o.id AND r.retired IS NULL) ORDER BY o.at"):
        sessions[oid] = {"ref": ref, "at": at, "folder": folder, "title": store.title_of(db, oid)[0] or ref[:8],
                         "facts": [], "votes": {}}
    for s, p, t, oid, kind, _ref, _proj, at in edges:
        if oid in sessions:
            sessions[oid]["facts"].append((s, p, t))
            for x in (s, t):
                if nodes[x]["pid"] and nodes[x]["type"] != "PROJECT":
                    sessions[oid]["votes"][nodes[x]["project"]] = sessions[oid]["votes"].get(nodes[x]["project"], 0) + 1
    for ses in sessions.values():
        v = ses["votes"]
        ses["project"] = max(sorted(v), key=v.get) if v else SHARED
        ses["date"] = time.strftime("%Y-%m-%d", time.localtime(ses["at"]))

    # File names are unique across the vault, so a [[link]] always means one note. A file is named by its own name
    # when no other memory has it, else by its path.
    taken = set()
    def unique(cands):
        for cand in cands:
            if cand.lower() not in taken:
                taken.add(cand.lower())
                return cand
        raise AssertionError("an id-suffixed name is always free")
    for pid in sorted(pnames):
        if pid in nodes:
            nodes[pid]["file"] = unique([clean(pnames[pid]), clean(pnames[pid]) + " (project)", f"{clean(pnames[pid])} ({pid[:6]})"])
    for i in sorted(nodes, key=lambda i: (nodes[i]["name"].lower(), i)):
        n = nodes[i]
        if "file" in n:
            continue
        base = clean(n["name"])
        first = clean(n["name"].replace("\\", "/").rsplit("/", 1)[-1]) if n["type"] in ("FILE", "ASSET") else base
        n["file"] = unique([first, base, f"{base} ({n['type'].lower()})", f"{base} ({i[:6]})"])
    for oid in sorted(sessions, key=lambda o: sessions[o]["at"]):
        ses = sessions[oid]
        ses["file"] = unique([clean(f"{ses['date']} {ses['title']}")[:110], clean(f"{ses['date']} {ses['title']} {ses['ref'][:8]}")])
    guide_of = {}
    def guide(proj, sub=None):
        key = (proj, sub)
        if key not in guide_of:
            guide_of[key] = unique([f"{proj} · {sub}" if sub else proj, f"{proj} · {sub} (guide)" if sub else f"{proj} (guide)"])
        return guide_of[key]

    pid_of = {clean(name): pid for pid, name in pnames.items()}  # a project folder's PROJECT node
    pdesc = {i: d or "" for i, d in db.execute("SELECT id, description FROM entities WHERE type='PROJECT'")}
    page_stem = lambda proj: nodes[pid_of[proj]]["file"] if pid_of.get(proj) in nodes else guide(proj)  # its guide's name
    link = lambda i: _link_to(nodes[i]["file"], nodes[i]["name"])
    def origin_text(oid, kind, ref):
        if oid in sessions:
            return _link_to(sessions[oid]["file"], f"session {sessions[oid]['title']}")
        return recall.short_origin(f"{kind}:{ref}")

    out_links, in_links, first, sources, last = {}, {}, {}, {}, {}
    for s, p, t, oid, kind, ref, _proj, at in edges:
        when = time.strftime("%Y-%m-%d", time.localtime(at))
        src = origin_text(oid, kind, ref)
        out_links.setdefault(s, []).append(f"- {p.replace('_', ' ')} {link(t)} · {src}, {when}")
        in_links.setdefault(t, []).append(f"- {link(s)} {p.replace('_', ' ')} this · {src}, {when}")
        for n in (s, t):
            first.setdefault(n, when)
            last[n] = at
            sources.setdefault(n, set()).add(src)

    def path_of(i):
        n = nodes[i]
        if n["type"] == "PROJECT" and n["pid"] == i:
            return f"{ROOT}/{n['project']}/{n['file']}.md"  # the project's own note is its guide
        folder, _, _ = _sub(n["type"])
        mirror = ""
        if n["type"] in ("FILE", "ASSET") and "/" in n["name"].replace("\\", "/"):
            parts = [clean(x) for x in n["name"].replace("\\", "/").split("/")[:-1] if x and not x.endswith(":")][:6]
            mirror = "/".join(parts) + "/" if parts else ""
        return f"{ROOT}/{n['project']}/{folder}/{mirror}{n['file']}.md"

    fixes = [(s_, p_) for s_, p_, *_ in edges if p_ == "fixed_by"]
    files, index = {}, {"guides": {}, "notes": {}}
    by_project = {}
    for i, n in nodes.items():
        sub = _sub(n["type"])
        head = ["---", MARK, f"kind: {n['type'].lower()}", f"project: {_yaml(n['project'])}", f"saved: {first.get(i, '')}"]
        if aliases.get(i):
            head.append("aliases: [" + ", ".join(_yaml(a) for a in sorted(aliases[i])) + "]")
        if i in gone:
            head.append("status: gone")
        elif n["type"] in ("PROBLEM", "CRASH_FAMILY"):  # the galaxy draws open problems differently from fixed ones
            head.append("status: " + ("fixed" if any(e[0] == i and e[1] == "fixed_by" for e in fixes) else "open"))
        head.append("---")
        own_guide = n["type"] == "PROJECT" and n["pid"] == i
        trail = f"{_link_to(page_stem(n['project']))} › {_link_to(guide(n['project'], sub[1]))}" if not own_guide else ""
        desc = n["desc"].replace("[[", "\\[\\[")  # "[[links]]" said in a description is text, not a link
        body = [f"# {n['name']}", ""] + ([trail, ""] if trail else []) + ([desc, ""] if desc else [])
        if i in gone:
            body += ["*This file was deleted; its notes are kept as history.*", ""]
        if not own_guide:  # a project's guide lists its memories by folder instead of every link
            if out_links.get(i):
                body += ["## Links", *out_links[i], ""]
            if in_links.get(i):
                body += ["## Linked from", *in_links[i], ""]
            body += ["## Sources", *(f"- {s}" for s in sorted(sources.get(i, ()))), ""]
        path = path_of(i)
        files[path] = (head, body)
        index["notes"][i] = path
        by_project.setdefault(n["project"], []).append(i)

    for oid, ses in sessions.items():
        proj = ses["project"]
        by_project.setdefault(proj, [])
        touched = {x for s, _, t in ses["facts"] for x in (s, t)}
        head = ["---", MARK, "kind: session", f"project: {_yaml(proj)}", f"saved: {ses['date']}",
                f"session: {_yaml(ses['ref'])}", "---"]
        body = [f"# {ses['title']}", "", f"{_link_to(page_stem(proj))} › {_link_to(guide(proj, 'Sessions'))}", "",
                f"A conversation on {ses['date']}" + (f", in `{ses['folder']}`" if ses["folder"] else "") + f". Session id `{ses['ref']}`.", ""]
        for title, kinds in (("Decided", {"DECISION"}), ("Problems", {"PROBLEM", "CRASH_FAMILY"}), ("Files", {"FILE", "ASSET"})):
            hit = sorted((x for x in touched if nodes[x]["type"] in kinds), key=lambda x: nodes[x]["name"].lower())
            if hit:
                body += [f"## {title}", *(f"- {link(x)}" for x in hit[:40]), ""]
        body += ["## Everything it saved", *(f"- {link(s)} {p.replace('_', ' ')} {link(t)}" for s, p, t in ses["facts"][:80])]
        if len(ses["facts"]) > 80:
            body.append(f"- …and {len(ses['facts']) - 80} more")
        files[f"{ROOT}/{proj}/5 Sessions/{ses['file']}.md"] = (head, body + [""])

    # Guides: each project's own note says what the project is and what each folder holds; each folder has one too.
    tags = store.project_tags()
    def capped(lines):
        return lines[:MAX_LISTED] + ([f"- …and {len(lines) - MAX_LISTED} more: search the vault (Ctrl+Shift+F)"]
                                     if len(lines) > MAX_LISTED else [])
    def fixed_by(i):
        return [t for s, p, t, *_ in edges if s == i and p == "fixed_by"]
    home_rows = []
    for proj in sorted(by_project, key=lambda p: (p == SHARED, p.lower())):
        members = [i for i in by_project[proj] if not (nodes[i]["type"] == "PROJECT" and nodes[i]["project"] == proj and nodes[i]["pid"] == i)]
        pid = pid_of.get(proj)
        page = f"{ROOT}/{proj}/{page_stem(proj)}.md"
        head, body = files.get(page, (["---", MARK, "kind: guide", f"project: {_yaml(proj)}", "---"], [f"# {proj}", ""]))
        folder = folders.get(pid, "") if pid else ""
        here = bool(folder) and Path(folder).is_dir()
        label = tags.get(pid) if pid else None
        if label and label.get("tag"):
            head = head[:-1] + [f"tags: [{_yaml(re.sub(r'[^\w/-]', '-', label['tag']))}]", "---"]
        if folder:
            head = head[:-1] + [f"folder: {_yaml(folder)}", "---"]
        desc = pdesc.get(pid, "") if pid else "Memories used across projects, and the user's own: tools, people, preferences."
        intro = [f"# {pnames[pid] if pid else proj}", "", desc.replace("[[", "\\[\\["), ""] if desc else [f"# {proj}", ""]
        if pid:
            intro += ["**Folder:** " + (f"`{folder}`" + ("" if here else " (not on this PC)") if folder else
                                        "none known: only talked about, never opened as a folder"), ""]
        ses_here = sorted((s for s in sessions.values() if s["project"] == proj), key=lambda s: -s["at"])
        counts = {sub[1]: sum(1 for i in members if _sub(nodes[i]["type"]) == sub) for sub in SUBS}
        counts["Sessions"] = len(ses_here)
        intro += ["## What's here", "Read this first. Each folder below has a guide like this one.", ""]
        for folder_name, sub_name, _ in SUBS:
            if counts[sub_name]:
                intro.append(f"- **{folder_name}** ({counts[sub_name]}): {GUIDE_SAYS[sub_name]} → {_link_to(guide(proj, sub_name))}")
        intro.append("")
        problems = [i for i in members if nodes[i]["type"] in ("PROBLEM", "CRASH_FAMILY")]
        open_ = sorted((i for i in problems if not fixed_by(i)), key=lambda i: -last.get(i, 0))
        decisions = sorted((i for i in members if nodes[i]["type"] == "DECISION"), key=lambda i: -last.get(i, 0))
        if open_:
            intro += ["## Open problems", *(f"- {link(i)}" for i in open_[:10]), ""]
        if decisions:
            intro += ["## Latest decisions", *(f"- {link(i)}" for i in decisions[:5]), ""]
        nested = sorted((i for i in members if nodes[i]["type"] == "PROJECT"), key=lambda i: nodes[i]["name"].lower())
        if nested:  # projects the person put inside this one
            intro += ["## Includes", *(f"- {link(i)}" + (f" · `{folders[i]}`" if folders.get(i) else "") for i in nested), ""]
        if ses_here:
            intro += ["## Latest sessions", *(f"- {_link_to(s['file'], s['date'] + ' ' + s['title'])}" for s in ses_here[:5]), ""]
        files[page] = (head, intro)
        index["guides"][proj] = page
        for k, owner in owners.items():  # the project and those put inside it all point to this guide
            if k in pnames and (k == pid or owner == pid):
                index.setdefault("projects", {})[k] = page
        home_rows.append(f"| {_link_to(Path(page).stem)} | {len(members)} | {len(open_)} | "
                         + (f"`{folder}`" + ("" if here else " (not on this PC)") if folder else "—") + " |")

        # One guide per folder.
        crumb = _link_to(Path(page).stem)
        for folder_name, sub_name, _ in SUBS:
            if not counts[sub_name]:
                continue
            g = ["---", MARK, "kind: guide", f"project: {_yaml(proj)}", "---",
                 f"# {proj} · {sub_name}", "", f"{crumb} › {sub_name}", "", GUIDE_SAYS[sub_name], ""]
            mine = [i for i in members if _sub(nodes[i]["type"])[1] == sub_name]
            newest = lambda xs: sorted(xs, key=lambda i: -last.get(i, 0))
            short = lambda i: (" — " + nodes[i]["desc"][:90].replace("[[", "\\[\\[") + ("…" if len(nodes[i]["desc"]) > 90 else "")) if nodes[i]["desc"] else ""
            if sub_name == "Problems":
                still = newest(i for i in mine if not fixed_by(i))
                done = newest(i for i in mine if fixed_by(i))
                g += [f"## Open ({len(still)})", *capped([f"- {link(i)}{short(i)}" for i in still]), "",
                      f"## Fixed ({len(done)})", *capped([f"- {link(i)} — fixed by " + ", ".join(link(t) for t in fixed_by(i)) for i in done]), ""]
            elif sub_name == "Files":
                tree = {}
                for i in mine:
                    d = nodes[i]["name"].replace("\\", "/").rsplit("/", 1)[0] if "/" in nodes[i]["name"].replace("\\", "/") else "(top)"
                    tree.setdefault(d, []).append(i)
                for d in sorted(tree):
                    g += [f"### {d}", *capped([f"- {link(i)}{short(i)}" for i in sorted(tree[d], key=lambda i: nodes[i]['name'].lower())]), ""]
            elif sub_name == "Sessions":
                g += capped([f"- {_link_to(s['file'], s['date'] + ' ' + s['title'])} · {len(s['facts'])} facts" for s in ses_here]) + [""]
            else:
                g += capped([f"- {link(i)}{short(i)}" for i in newest(mine)]) + [""]
            files[f"{ROOT}/{proj}/{folder_name}/{guide(proj, sub_name)}.md"] = (g, [])

    home = ["---", MARK, "kind: guide", "---", "# Memory", "",
            "Written by graphcraft-memory after each session; edits here are overwritten, so write your own notes outside "
            "this folder. Every project has the same numbered folders, and every folder starts with a guide note:",
            "", *(f"- **{f}**: {GUIDE_SAYS[s]}" for f, s, _ in SUBS), "",
            "## Projects", "", "| Project | Memories | Open problems | Folder |", "|---|---|---|---|", *home_rows, ""]
    files[f"{ROOT}/Home.md"] = (home, [])
    index["guides"]["Home"] = f"{ROOT}/Home.md"
    return {p: "\n".join(h + b).rstrip() + "\n" for p, (h, b) in files.items()}, index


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
        texts, index = notes(db)
    # Where each project's guide and each memory's note is, so recall and memory_search can point Claude at them.
    index["root"] = str(where)
    (store.db_path().parent / "vault-index.json").write_text(json.dumps(index), encoding="utf-8")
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
