r"""The graph map: export the graph into one self-contained HTML page and open it in the browser.

    py -I view.py build [--open] [--project NAME] [--out FILE]   write the page (default <data>/view/graph.html)
    py -I view.py json                                           the exported data, for tests and other tools

The page (graph/view.html) has everything inline: no CDN, no network, so the memory never leaves the machine.
Retired facts are left out. Prints one JSON object.
"""
import argparse
import json
import os
import sys
import time
import webbrowser
from contextlib import closing
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import recall  # noqa: E402
import store  # noqa: E402

TEMPLATE = Path(__file__).resolve().parent / "view.html"
PLACEHOLDER = "/*__GRAPH_DATA__*/null"


def export(db) -> dict:
    nodes = [{"id": i, "name": n, "type": t, "description": d, "scope": s, "origin": f"{k}:{r}" if k else ""}
             for i, n, t, d, s, k, r in db.execute(
                 "SELECT e.id, e.name, e.type, e.description, e.scope, o.kind, o.ref FROM entities e"
                 " LEFT JOIN origins o ON o.id = e.origin_id")]
    edges = [{"s": s, "t": t, "p": p, "kind": k, "ref": r, "project": pr, "at": round(at)}
             for s, t, p, k, r, pr, at in db.execute(
                 "SELECT r.source_id, r.target_id, r.predicate, o.kind, o.ref, o.project, r.created"
                 " FROM relations r JOIN origins o ON o.id = r.origin_id WHERE r.retired IS NULL")]
    aliases = {}
    for eid, alias in db.execute("SELECT entity_id, alias FROM aliases"):
        aliases.setdefault(eid, []).append(alias)
    for n in nodes:
        n["aliases"] = aliases.get(n["id"], [])
    # Where each file really is on this PC (graph/locate.py), when it has been checked.
    if db.execute("SELECT 1 FROM sqlite_master WHERE name='file_locations'").fetchone():
        where = {i: (st, root) for i, st, root in db.execute("SELECT entity_id, status, root FROM file_locations")}
        for n in nodes:
            if n["id"] in where:
                n["status"], n["root"] = where[n["id"]]
    projects = sorted({e["project"] for e in edges if e["project"]})
    # Each node's band, by the one rule the pane and the vault use: its project's folder (or name, when memory knows
    # no folder for it), "" for Shared.
    owners, folders = store.project_owners(db), store.project_folders(db)
    pnames = {i: n for i, n in db.execute("SELECT id, name FROM entities WHERE type='PROJECT'")}
    for n in nodes:
        pid = owners.get(n["id"], "")
        n["band"] = (folders.get(pid) or pnames.get(pid, "")) if pid else ""
    # The person's project tags (tags.json, by PROJECT node): on those nodes, and on each project folder's band.
    labels = store.project_tags()
    for n in nodes:
        label = labels.get(n["id"]) if n["type"] == "PROJECT" else None
        if label:
            n["tag"], n["color"] = label.get("tag", ""), label.get("color", "")
    tags = {}
    # The project list: the projects the pane lists (one inside another counts as that one), each with its band key
    # and every session folder whose facts are its, for the timeline.
    plist = {}
    for pid, name in pnames.items():
        if owners.get(pid, pid) not in ("", pid):
            continue
        key = folders.get(pid) or name
        plist[pid] = {"key": key, "name": name, "folders": {key}}
    for folder in projects:
        for pid in recall.project_seed(db, folder):
            top = owners.get(pid) or pid
            if top in plist:
                plist[top]["folders"].add(folder)
    counts = {}
    for n in nodes:  # memories, as the pane counts them: not the project's own note
        if n["type"] != "PROJECT" or owners.get(n["id"]) != n["id"]:
            counts[n["band"]] = counts.get(n["band"], 0) + 1
    project_list = sorted(({**p, "folders": sorted(p["folders"]), "count": counts.get(p["key"], 0)} for p in plist.values()
                           if counts.get(p["key"])), key=lambda p: -p["count"])
    for pid, f in folders.items():  # bands keyed by a project's folder (or name) carry its tag
        if labels.get(pid) and (f or pnames.get(pid)):
            tags[f or pnames[pid]] = {"tag": labels[pid].get("tag", ""), "color": labels[pid].get("color", "")}
    for path in projects:
        label = next((labels[i] for i in sorted(recall.project_seed(db, path)) if i in labels), None)
        if label:
            tags[path] = {"tag": label.get("tag", ""), "color": label.get("color", "")}
    # For the timeline: every source in the order it first wrote, and the facts retired since (kept apart from
    # "edges", so the map never draws them).
    sources = [{"kind": k, "ref": r, "project": p, "at": round(at), "facts": n, "retired": m,
                "title": store.title_of(db, oid)[0], "titleIsAuto": store.title_of(db, oid)[1]}
               for oid, k, r, p, at, n, m in db.execute(
                   "SELECT o.id, o.kind, o.ref, o.project, o.at,"
                   " (SELECT COUNT(*) FROM relations r WHERE r.origin_id = o.id AND r.retired IS NULL),"
                   " (SELECT COUNT(*) FROM relations r WHERE r.origin_id = o.id AND r.retired IS NOT NULL)"
                   " FROM origins o ORDER BY o.at")]
    retired = [{"s": s, "t": t, "p": p, "kind": k, "ref": r, "project": pr, "at": round(at), "retiredAt": round(rt)}
               for s, t, p, k, r, pr, at, rt in db.execute(
                   "SELECT r.source_id, r.target_id, r.predicate, o.kind, o.ref, o.project, r.created, r.retired"
                   " FROM relations r JOIN origins o ON o.id = r.origin_id WHERE r.retired IS NOT NULL")]
    return {"generated": round(time.time()), "db": str(store.db_path()), "nodes": nodes, "edges": edges,
            "projects": projects, "projectList": project_list, "tags": tags, "sources": sources, "retired": retired}


def clawd_art() -> dict | None:
    """Clawd for the map's corner (graph/clawd.py), or None: the map works without him."""
    try:
        import clawd
        return clawd.build()
    except Exception:  # noqa: BLE001 - a missing pet or bad frame must not stop the map
        return None


def render(data: dict) -> str:
    # "</" inside the JSON would end the <script> element early; "<\/" is the same string to JSON.
    payload = json.dumps(data).replace("</", "<\\/")
    return TEMPLATE.read_text(encoding="utf-8").replace(PLACEHOLDER, payload, 1)


def build(out: str = "", project: str = "", open_it: bool = False) -> dict:
    db = store.connect(create=False)
    if db is None:
        data = {"generated": round(time.time()), "db": str(store.db_path()), "nodes": [], "edges": [], "projects": [],
                "sources": [], "retired": []}
    else:
        with closing(db):
            data = export(db)
    data["startProject"] = project
    data["clawd"] = clawd_art()
    data["layout"] = store.settings()["mapLayout"]  # the user's default: structured or free
    path = Path(out) if out else store.db_path().parent / "view" / "graph.html"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(render(data), encoding="utf-8")
    opened = webbrowser.open(path.resolve().as_uri()) if open_it else False
    return {"path": str(path), "url": path.resolve().as_uri(), "nodes": len(data["nodes"]),
            "edges": len(data["edges"]), "opened": bool(opened)}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--open", action="store_true")
    b.add_argument("--project", default="")
    b.add_argument("--out", default="")
    sub.add_parser("json")
    args = ap.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    try:
        if args.cmd == "build":
            out = build(args.out, args.project, args.open)
        else:
            db = store.connect(create=False)
            out = export(db) if db else {"nodes": [], "edges": [], "projects": []}
    except Exception as e:  # one JSON answer either way, so the mod can log it
        out = {"error": f"{type(e).__name__}: {e}"}
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
