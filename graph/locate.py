r"""Where each remembered file really is (docs/DESIGN.md § File locations). No model: paths on disk, read by code.

    py -I locate.py run                 check every FILE node, record where it is, act on what changed
    py -I locate.py list                the recorded states
    py -I locate.py retype ID TYPE      a "file" that is not one (a ship model, an image set): CONCEPT or ASSET
    py -I locate.py keep ID             "it is a file": never offer it as not-a-file again

A FILE node gets one of these states, kept per PC in the file_locations table (paths differ between PCs):
- live:     found where memory said, or by the end of its path in its project's folder
- moved:    no longer where it was, found once elsewhere: its new path is kept (and its project, when that changed)
- gone:     not found, though its folder is on this PC and was searched whole: the facts its code outline gave are
            retired (one timestamp per run, so pane.py restore brings them back); the rest stays as history
- notfile:  no file extension and nothing on disk by that name: offered in the pane to re-type
- unknown:  its folder is not on this PC, or the search was cut short: nothing is concluded
A file found only under another project than the one its facts were filed under is moved there: a part_of link to
that project, and the part_of links to the wrong one retired. Every change is under origin kind "locate".
"""
import argparse
import json
import os
import sys
import time
from contextlib import closing
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import docs  # noqa: E402
import recall  # noqa: E402
import store  # noqa: E402

SCHEMA = """
CREATE TABLE IF NOT EXISTS file_locations (
  entity_id TEXT PRIMARY KEY, path TEXT NOT NULL DEFAULT '', root TEXT NOT NULL DEFAULT '', status TEXT NOT NULL,
  checked REAL NOT NULL, kept INTEGER NOT NULL DEFAULT 0);
"""
SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", ".gradle", ".idea", ".vs", "dist", "build", ".next",
             ".cache", "target", "bin", "obj"}
MAX_ENTRIES = 40_000     # per folder: a bigger tree is cut short, and nothing in it is called gone
TIME_BUDGET_S = 12.0     # for all folders together
RETYPES = ("CONCEPT", "ASSET")


def connect():
    db = store.connect()
    db.executescript(SCHEMA)
    return db


def _parts(name: str) -> list:
    return [x for x in name.replace("\\", "/").lower().split("/") if x and x != "."]


class Index:
    """Every file under a folder as lower-case relative parts, walked once; `whole` is False when cut short."""

    def __init__(self, root: Path, deadline: float):
        self.root, self.files, self.whole = root, [], True
        stack = [root]
        while stack:
            if len(self.files) >= MAX_ENTRIES or time.monotonic() > deadline:
                self.whole = False
                break
            d = stack.pop()
            try:
                with os.scandir(d) as it:
                    for e in it:
                        if e.is_dir(follow_symlinks=False):
                            if e.name not in SKIP_DIRS:
                                stack.append(Path(e.path))
                        elif e.is_file(follow_symlinks=False):
                            self.files.append(Path(e.path).relative_to(root).as_posix())
            except OSError:
                continue

    def find(self, name: str) -> list:
        """Files whose path ends with `name`; a name with no extension also matches a file's stem (README)."""
        want = _parts(name)
        if not want:
            return []
        out = [f for f in self.files if f.lower().split("/")[-len(want):] == want]
        if not out and "." not in want[-1]:
            out = [f for f in self.files if f.lower().rsplit(".", 1)[0].split("/")[-len(want):] == want]
        return [self.root / f for f in out]


def _roots(db) -> list:
    """Every project folder memory knows that is on this PC (never the home folder or a drive root)."""
    out = []
    for (p,) in db.execute("SELECT DISTINCT project FROM origins WHERE project != ''"):
        try:
            d = Path(p)
            if docs._is_project(d):  # noqa: SLF001 - the docs reader's own guard
                out.append(d)
        except OSError:
            continue
    return sorted(set(out), key=lambda d: (len(d.parts), str(d)))


def _project_node(db, root: Path) -> str:
    seeds = sorted(recall.project_seed(db, str(root)))
    return seeds[0] if seeds else ""


def _under(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except (ValueError, OSError):
        return False


def check(db, now: float | None = None) -> dict:
    """One pass over every FILE node in a live fact. Returns counts and what changed."""
    now = now or time.time()
    deadline = time.monotonic() + TIME_BUDGET_S
    roots = _roots(db)
    indexes: dict = {}

    def index(root: Path) -> Index:
        if root not in indexes:
            indexes[root] = Index(root, deadline)
        return indexes[root]

    prev = {r[0]: r[1:] for r in db.execute("SELECT entity_id, path, root, status, kept FROM file_locations")}
    files = db.execute(
        "SELECT DISTINCT e.id, e.name FROM entities e JOIN relations r ON (r.source_id=e.id OR r.target_id=e.id)"
        " WHERE e.type='FILE' AND r.retired IS NULL").fetchall()
    out = {"checked": 0, "live": 0, "moved": 0, "gone": 0, "notfile": 0, "unknown": 0, "retired": 0, "refiled": 0,
           "changes": []}
    locate_oid = None
    files_state = store.db_path().parent / "files.json"  # files.py's record of what it learned, by path
    try:
        learned = json.loads(files_state.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        learned = {}
    for eid, name in files:
        out["checked"] += 1
        # Where its facts came from: a code outline's own path, and the folders its sessions ran in.
        origins = db.execute(
            "SELECT DISTINCT o.id, o.kind, o.ref, o.project FROM relations r JOIN origins o ON o.id=r.origin_id"
            " WHERE (r.source_id=? OR r.target_id=?) AND r.retired IS NULL", (eid, eid)).fetchall()
        outlines = [(oid, Path(ref)) for oid, kind, ref, _ in origins if kind == "file" and Path(ref).suffix]
        own = [Path(p) for _, kind, _, p in origins if p and kind != "locate"]
        own_roots = [r for r in roots if any(_under(r, o) or _under(o, r) for o in own)]
        was_path, was_root, was_status, kept = prev.get(eid, ("", "", "", 0))

        known = [Path(was_path)] if was_path else [o for _, o in outlines]  # where memory last saw it
        found, root, whole = next((k for k in known if k.is_file()), None), None, True
        if found is None:
            # By the end of its path: its own folders first, then every folder memory knows.
            for group in (own_roots, [r for r in roots if r not in own_roots]):
                hits = []
                for r in group:
                    ix = index(r)
                    whole = whole and ix.whole
                    hits += [(h, r) for h in ix.find(name)]
                hits = list({str(h).lower(): (h, r) for h, r in hits}.values())
                if len(hits) == 1:
                    found, root = hits[0]
                    break
                if len(hits) > 1:
                    found = False  # several files end with this name: which one is unknown
                    break
        if found and root is None:
            root = next((r for r in sorted(roots, key=lambda d: -len(d.parts)) if _under(found, r)), None)

        parts = _parts(name)
        if found:
            status = "moved" if known and all(not k.is_file() for k in known) else "live"
        elif found is False:
            status = "unknown"
        elif not parts or "." not in parts[-1]:
            status = "live" if kept else "notfile"
        elif known and own_roots and whole and all(index(r).whole for r in own_roots):
            # Only a file memory had a path for is called gone: one only named in a conversation may live
            # anywhere (~/.claude/settings.json), so not finding it proves nothing.
            status = "gone"
        else:
            status = "unknown"

        # Filed under the wrong project: found only under another one, whose PROJECT node memory has.
        if found and root is not None and own_roots and not any(_under(found, r) for r in own_roots):
            right = _project_node(db, root)
            if right:
                if locate_oid is None:
                    locate_oid = store.add_origin(db, "locate", "files", "")
                right_name = db.execute("SELECT name FROM entities WHERE id=?", (right,)).fetchone()[0]
                db.execute("INSERT OR IGNORE INTO relations(source_id, predicate, target_id, origin_id, created)"
                           " VALUES (?,?,?,?,?)", (eid, "part_of", right, locate_oid, now))
                wrong = [r for r in (_project_node(db, o) for o in own_roots) if r and r != right]
                for w in wrong:
                    db.execute("UPDATE relations SET retired=? WHERE source_id=? AND predicate='part_of' AND target_id=?"
                               " AND retired IS NULL", (now, eid, w))
                out["refiled"] += 1
                out["changes"].append(f"{name}: filed under {right_name}")

        if status == "gone" and was_status != "gone":
            n = 0
            for oid, path in outlines:
                n += db.execute("UPDATE relations SET retired=? WHERE origin_id=? AND retired IS NULL", (now, oid)).rowcount
                learned.pop(docs._ref(path), None)  # noqa: SLF001 - so files.py learns it again if it comes back
            out["retired"] += n
            out["changes"].append(f"{name}: gone" + (f", {n} outline facts retired" if n else ""))
        elif status == "moved":
            out["changes"].append(f"{name}: moved to {found}")

        out[status] += 1
        db.execute("INSERT OR REPLACE INTO file_locations(entity_id, path, root, status, checked, kept) VALUES (?,?,?,?,?,?)",
                   (eid, str(found) if found else was_path, str(root) if root else was_root, status, now, kept))
    db.commit()
    if out["retired"]:
        files_state.write_text(json.dumps(learned), encoding="utf-8")
    out["at"] = now
    return out


def states(db) -> list:
    return [{"id": i, "name": n, "path": p, "root": r, "status": s, "checked": round(c)}
            for i, n, p, r, s, c in db.execute(
                "SELECT l.entity_id, e.name, l.path, l.root, l.status, l.checked FROM file_locations l"
                " JOIN entities e ON e.id=l.entity_id ORDER BY l.status, e.name")]


def retype(db, eid: str, new_type: str) -> dict:
    """Re-type a FILE node that is not a file: a node of the new type takes its facts (dupes.merge, so Undo works)."""
    import dupes
    if new_type not in RETYPES:
        return {"error": f"type must be one of {', '.join(RETYPES)}"}
    row = db.execute("SELECT name, description FROM entities WHERE id=? AND type='FILE'", (eid,)).fetchone()
    if not row:
        return {"error": "no such file node"}
    vocab = dupes._vocab()  # noqa: SLF001 - the vocabulary in force, as dupes reads it
    db.executescript(dupes.SCHEMA)  # its merge log, so /graph-merge undo takes a re-type back
    oid = store.add_origin(db, "locate", "retype", "")
    new_id, now = store.entity_id(new_type, row[0]), time.time()
    # Made directly: upsert would find the FILE node by its name and keep it.
    db.execute("INSERT OR IGNORE INTO entities(id, name, norm, type, description, scope, origin_id, created, updated)"
               " VALUES (?,?,?,?,?,?,?,?,?)", (new_id, row[0], store.normalise(row[0]), new_type, row[1], "global", oid, now, now))
    out = dupes.merge(db, eid, new_id, vocab)
    if "error" not in out:
        db.execute("DELETE FROM file_locations WHERE entity_id=?", (eid,))
        db.commit()
    return out


def keep(db, eid: str) -> dict:
    db.execute("UPDATE file_locations SET kept=1, status='live' WHERE entity_id=?", (eid,))
    db.commit()
    return {"kept": eid}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("run")
    sub.add_parser("list")
    r = sub.add_parser("retype")
    r.add_argument("id")
    r.add_argument("type")
    k = sub.add_parser("keep")
    k.add_argument("id")
    args = ap.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    try:
        with closing(connect()) as db:
            out = (check(db) if args.cmd == "run" else {"files": states(db)} if args.cmd == "list"
                   else retype(db, args.id, args.type.upper()) if args.cmd == "retype" else keep(db, args.id))
    except Exception as e:  # one JSON answer either way, so the mod can log it
        out = {"error": f"{type(e).__name__}: {e}"}
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
