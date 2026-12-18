r"""Data for the memory pane and the session brief. No model here, like recall (CLAUDE.md rule 1).

    py -I pane.py state [--cwd DIR]                  {"project", "brief", "learned", "problems"}
    py -I pane.py forget SOURCE_ID PREDICATE TARGET_ID   retire one fact (kept for history, never recalled again)
    py -I pane.py projects                           every project: name, description, memories, last saved, folder,
                                                     the projects put inside it
    py -I pane.py open-folder ID                     show a project's folder in the file manager
    py -I pane.py move NODE_ID [--into PROJECT_ID]   put a memory or a project in a project (none: memory decides)
    py -I pane.py project ID                         one project's memories, newest first
    py -I pane.py drop-project ID                    retire all of one project's memories (one timestamp)
    py -I pane.py tag ID [--tag T] [--color HEX]     set (or, with no tag, clear) a project's tag and its color
    py -I pane.py restore AT                         bring back what one drop retired (AT from drop-project)
    py -I pane.py links SOURCE_ID TARGET_ID              the links the vocabulary allows between two nodes, both ways
    py -I pane.py relink SOURCE_ID PREDICATE TARGET_ID NEW --session ID [--project DIR]
                                                         correct a fact's link: NEW is a predicate, or ~predicate for
                                                         the other direction; the old fact is retired, the new one
                                                         saved under this session (so undo takes it back out)

- learned: the facts the newest captured session added that are still live, with its session id (for undo).
- problems: the PROBLEM nodes that are this folder's project's memories (store.project_owners); fixed when one
  has a live fixed_by link.
- brief: one line, "Last time in Campfires: <newest decision> · 1 open problem · 2 decisions"; empty when this
  folder has no PROJECT node or nothing linked to it.
Prints one JSON object; with no database yet it answers empty without creating one.
"""
import argparse
import json
import os
import sys
import time
from pathlib import Path
from contextlib import closing

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import capture  # noqa: E402
import recall  # noqa: E402
import store  # noqa: E402

MAX_LEARNED = 30
MAX_PROBLEMS = 8


def _plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


def learned(db) -> dict | None:
    row = db.execute(
        "SELECT o.id, o.ref, o.at FROM origins o WHERE o.kind='session' AND EXISTS"
        " (SELECT 1 FROM relations r WHERE r.origin_id=o.id AND r.retired IS NULL)"
        " ORDER BY o.at DESC, o.id DESC LIMIT 1").fetchone()
    if not row:
        return None
    facts = [{"source": s, "predicate": p, "target": t, "source_id": si, "target_id": ti}
             for s, p, t, si, ti in db.execute(
                 "SELECT es.name, r.predicate, et.name, r.source_id, r.target_id FROM relations r"
                 " JOIN entities es ON es.id=r.source_id JOIN entities et ON et.id=r.target_id"
                 " WHERE r.origin_id=? AND r.retired IS NULL ORDER BY r.created, es.name", (row[0],))]
    title, auto = store.title_of(db, row[0])
    return {"sessionId": row[1], "at": round(row[2]), "total": len(facts), "facts": store.enrich(db, facts[:MAX_LEARNED]),
            "title": title, "titleIsAuto": auto}


def project_view(db, cwd: str) -> dict:
    owners = store.project_owners(db)  # a folder of a project put inside another counts as that one
    seeds = {owners.get(p) or p for p in recall.project_seed(db, cwd)}
    if not seeds:
        return {"project": "", "brief": "", "problems": [], "decisions": []}
    name = db.execute("SELECT name FROM entities WHERE id=?", (next(iter(sorted(seeds))),)).fetchone()[0]
    ids = sorted(set().union(*(_members(db, pid) for pid in seeds))) or sorted(seeds)  # its memories, by the shared rule
    marks = ",".join("?" * len(ids))
    near = db.execute(f"SELECT id, name, type FROM entities WHERE id IN ({marks})"  # noqa: S608
                      f" AND type IN ('PROBLEM', 'DECISION')", ids).fetchall()

    def newest(eid: str) -> float:
        r = db.execute("SELECT MAX(created) FROM relations WHERE retired IS NULL AND (source_id=? OR target_id=?)",
                       (eid, eid)).fetchone()
        return r[0] or 0

    problems = []
    for eid, pname, _ in (n for n in near if n[2] == "PROBLEM"):
        desc = db.execute("SELECT description FROM entities WHERE id=?", (eid,)).fetchone()[0]
        fix = db.execute("SELECT e.name FROM relations r JOIN entities e ON e.id=r.target_id WHERE r.source_id=?"
                         " AND r.predicate='fixed_by' AND r.retired IS NULL", (eid,)).fetchone()
        problems.append({"name": pname, "description": desc, "fixed": fix is not None, "fixedBy": fix[0] if fix else "",
                         "at": newest(eid)})
    problems.sort(key=lambda p: (p["fixed"], -p["at"]))
    decisions = sorted((n for n in near if n[2] == "DECISION"), key=lambda n: -newest(n[0]))
    open_count = sum(1 for p in problems if not p["fixed"])

    parts = []
    if decisions:
        parts.append(f"latest decision: {decisions[0][1]}")
    if open_count:
        parts.append(_plural(open_count, "open problem"))
    if len(decisions) > 1:
        parts.append(_plural(len(decisions), "decision"))
    brief = f"Last time in {name}: " + " · ".join(parts) if parts else ""
    for p in problems:
        del p["at"]
    tag = (store.project_tags().get(next(iter(sorted(seeds)))) or {}).get("tag", "")
    return {"project": name, "tag": tag, "brief": brief, "problems": problems[:MAX_PROBLEMS],
            "decisions": [d[1] for d in decisions[:MAX_PROBLEMS]]}


def state(cwd: str = "") -> dict:
    db = store.connect(create=False)
    if db is None:
        return {"project": "", "brief": "", "learned": None, "problems": []}
    with closing(db):
        return {**project_view(db, cwd), "learned": learned(db)}


def forget(source_id: str, predicate: str, target_id: str) -> dict:
    db = store.connect(create=False)
    if db is None:
        return {"retired": 0}
    with closing(db):
        return {"retired": store.retire_ids(db, source_id, predicate, target_id)}


MAX_PROJECT_FACTS = 60
FACT_COLS = ("SELECT es.name, r.predicate, et.name, r.source_id, r.target_id, MAX(r.created) FROM relations r"
             " JOIN entities es ON es.id=r.source_id JOIN entities et ON et.id=r.target_id")


def _members(db, pid: str) -> set:
    """A project's memories: the nodes store.project_owners gives it (the rule the map and the vault use too)."""
    return {n for n, p in store.project_owners(db).items() if p == pid}


def _project_facts(db, pid: str) -> list:
    """Every live fact of one of the project's memories."""
    own = _members(db, pid)
    if not own:
        return []
    marks = ",".join("?" * len(own))
    rows = db.execute(f"{FACT_COLS} WHERE r.retired IS NULL AND (r.source_id IN ({marks}) OR r.target_id IN ({marks}))"
                      " GROUP BY r.source_id, r.predicate, r.target_id ORDER BY MAX(r.created) DESC",  # noqa: S608
                      [*own, *own]).fetchall()
    return [{"source": s, "predicate": p, "target": t, "source_id": si, "target_id": ti, "at": round(at)}
            for s, p, t, si, ti, at in rows]


TAG_COLORS = {"#E5534B", "#E8892E", "#D9B23A", "#57AB5A", "#39B8B0", "#4A90D9", "#986EE2", "#D461A6", "#8A8A90"}


def _tags_file():
    return store.db_path().parent / "tags.json"


tags = store.project_tags


def set_tag(pid: str, tag: str, color: str) -> dict:
    all_ = tags()
    tag = " ".join(tag.split())[:24]
    if tag:
        all_[pid] = {"tag": tag, "color": color if color in TAG_COLORS else "#4A90D9"}
    else:
        all_.pop(pid, None)
    _tags_file().parent.mkdir(parents=True, exist_ok=True)
    _tags_file().write_text(json.dumps(all_, indent=2), encoding="utf-8")
    return {"tag": all_.get(pid)}


def projects() -> dict:
    db = store.connect(create=False)
    if db is None:
        return {"projects": []}
    with closing(db):
        out, labels, folders = [], tags(), store.project_folders(db)
        owners = store.project_owners(db)
        rows = db.execute("SELECT id, name, description FROM entities WHERE type='PROJECT'").fetchall()
        inside = {}  # a project put inside another is listed in that one's row, not on its own
        for pid, name, _ in rows:
            if owners.get(pid, pid) not in ("", pid):
                inside.setdefault(owners[pid], []).append({"id": pid, "name": name})
        for pid, name, desc in rows:
            if owners.get(pid, pid) not in ("", pid):
                continue
            facts = _project_facts(db, pid)
            if facts:
                label = labels.get(pid) or {}
                folder = folders.get(pid, "")
                out.append({"id": pid, "name": name, "description": desc, "facts": len(_members(db, pid) - {pid}),  # its memories, not counting its own note
                            "at": facts[0]["at"], "tag": label.get("tag", ""), "color": label.get("color", ""),
                            "folder": folder, "folderHere": bool(folder) and Path(folder).is_dir(),
                            "includes": sorted(inside.get(pid, []), key=lambda x: x["name"].lower())})
        out.sort(key=lambda p: -p["at"])
        return {"projects": out}


def project(pid: str) -> dict:
    db = store.connect(create=False)
    if db is None:
        return {"facts": [], "total": 0}
    with closing(db):
        facts = _project_facts(db, pid)
        return {"facts": store.enrich(db, facts[:MAX_PROJECT_FACTS]), "total": len(facts)}


def drop_project(pid: str) -> dict:
    """Retire every memory of one project with one timestamp, so restore can bring back exactly that drop."""
    db = store.connect(create=False)
    if db is None:
        return {"retired": 0}
    with closing(db):
        at = time.time()
        n = sum(db.execute("UPDATE relations SET retired=? WHERE source_id=? AND predicate=? AND target_id=?"
                           " AND retired IS NULL", (at, f["source_id"], f["predicate"], f["target_id"])).rowcount
                for f in _project_facts(db, pid))
        db.commit()
        capture._log({"event": "dropped-project", "project": pid, "retired": n, "dropAt": at})
        return {"retired": n, "at": repr(at)}


def restore(at: str) -> dict:
    db = store.connect(create=False)
    if db is None:
        return {"restored": 0}
    with closing(db):
        n = db.execute("UPDATE relations SET retired=NULL WHERE retired=?", (float(at),)).rowcount
        db.commit()
        return {"restored": n}


def _node(db, eid: str) -> tuple:
    row = db.execute("SELECT name, type FROM entities WHERE id=?", (eid,)).fetchone()
    if not row:
        raise ValueError("that node is no longer in memory")
    return row


def links(source_id: str, target_id: str) -> dict:
    """[{value, label}]: each predicate the vocabulary allows source -> target, then those allowed the other way
    (value "~p"), for the pane's Fix picker."""
    db = store.connect(create=False)
    if db is None:
        return {"links": []}
    with closing(db):
        (sn, st), (tn, tt) = _node(db, source_id), _node(db, target_id)
        vocab = capture.active_vocabulary()
        out = []
        for flip, (a, at, b, bt) in ((False, (sn, st, tn, tt)), (True, (tn, tt, sn, st))):
            for p, rule in vocab["predicates"].items():
                srcs, tgts = store.signature(p, rule, vocab["types"])
                if (not srcs or at in srcs) and (not tgts or bt in tgts):
                    out.append({"value": ("~" if flip else "") + p, "label": f"{a} {p.replace('_', ' ')} {b}"})
        return {"links": out}


def relink(source_id: str, predicate: str, target_id: str, new: str, session: str, project: str = "") -> dict:
    allowed = {x["value"] for x in links(source_id, target_id)["links"]}
    if new not in allowed:
        return {"error": f"{new!r} is not a link the vocabulary allows between these two"}
    db = store.connect(create=False)
    with closing(db):
        retired = store.retire_ids(db, source_id, predicate, target_id)
        s, t = (target_id, source_id) if new.startswith("~") else (source_id, target_id)
        p = new.lstrip("~")
        oid = store.add_origin(db, "session", session, project)
        db.execute("INSERT OR IGNORE INTO relations(source_id, predicate, target_id, origin_id, created) VALUES (?,?,?,?,?)",
                   (s, p, t, oid, time.time()))
        db.execute("UPDATE relations SET retired=NULL, created=? WHERE source_id=? AND predicate=? AND target_id=?"
                   " AND origin_id=? AND retired IS NOT NULL", (time.time(), s, p, t, oid))
        db.commit()
        (sn, _), (tn, _) = _node(db, s), _node(db, t)
        capture._log({"event": "corrected", "sessionId": session, "project": project, "facts": 1, "retired": retired})
        return {"retired": retired, "fact": {"source": sn, "predicate": p, "target": tn, "source_id": s, "target_id": t}}


def move(node_id: str, project_id: str = "") -> dict:
    """The person puts a memory, or a whole project, in a project ("" lets memory decide again)."""
    db = store.connect(create=False)
    if db is None:
        return {"error": "memory is empty"}
    with closing(db):
        out = store.choose_project(db, node_id, project_id)
        if "error" not in out:
            capture._log({"event": "moved", "node": node_id, "into": project_id})
        return out


def open_folder(pid: str) -> dict:
    """Show a project's folder in the file manager. By project id, not a path: only a folder memory knows as that
    project's is opened, and only a folder (never a file, so nothing is run)."""
    db = store.connect(create=False)
    if db is None:
        return {"error": "memory is empty"}
    with closing(db):
        folder = store.project_folders(db).get(pid, "")
    if not folder or not Path(folder).is_dir():
        return {"error": "that project has no folder on this PC"}
    if sys.platform == "win32":
        os.startfile(folder)  # noqa: S606 - a folder: Explorer opens it
    else:
        import subprocess
        subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", folder])  # noqa: S603
    return {"opened": folder}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("state")
    s.add_argument("--cwd", default="")
    f = sub.add_parser("forget")
    f.add_argument("source_id")
    f.add_argument("predicate")
    f.add_argument("target_id")
    sub.add_parser("projects")
    sub.add_parser("open-folder").add_argument("id")
    mv = sub.add_parser("move")
    mv.add_argument("node_id")
    mv.add_argument("--into", default="", help="a PROJECT id; empty: let memory decide")
    for name in ("project", "drop-project"):
        sub.add_parser(name).add_argument("id")
    sub.add_parser("restore").add_argument("at")
    tg = sub.add_parser("tag")
    tg.add_argument("id")
    tg.add_argument("--tag", default="")
    tg.add_argument("--color", default="")
    lk = sub.add_parser("links")
    lk.add_argument("source_id")
    lk.add_argument("target_id")
    rl = sub.add_parser("relink")
    for a in ("source_id", "predicate", "target_id", "new"):
        rl.add_argument(a)
    rl.add_argument("--session", required=True)
    rl.add_argument("--project", default="")
    args = ap.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    try:
        if args.cmd == "state":
            out = state(args.cwd)
        elif args.cmd == "forget":
            out = forget(args.source_id, args.predicate, args.target_id)
        elif args.cmd == "open-folder":
            out = open_folder(args.id)
        elif args.cmd == "move":
            out = move(args.node_id, args.into)
        elif args.cmd == "projects":
            out = projects()
        elif args.cmd == "project":
            out = project(args.id)
        elif args.cmd == "drop-project":
            out = drop_project(args.id)
        elif args.cmd == "tag":
            out = set_tag(args.id, args.tag, args.color)
        elif args.cmd == "restore":
            out = restore(args.at)
        elif args.cmd == "links":
            out = links(args.source_id, args.target_id)
        else:
            out = relink(args.source_id, args.predicate, args.target_id, args.new, args.session, args.project)
    except Exception as e:  # one JSON answer either way, so the mod can log it
        out = {"error": f"{type(e).__name__}: {e}"}
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
