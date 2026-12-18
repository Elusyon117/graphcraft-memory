r"""What would a change hit: the files that use a file, and what memory knows about them. No model, like recall.

    py -I impact.py FILE [--hops 3]       FILE: a remembered file's name or the end of its path (store.py)

Walks depends_on links backwards (A depends_on B: changing B can break A), up to `hops` steps, leaving out files
graph/locate.py found gone. Then the decisions, problems and crashes linked to the file or to any file that uses it:
what to keep in mind before changing it. Prints one JSON object: {"file", "used_by": [{name, depth}], "notes",
"text"}, or {"error"} when no remembered file has that name.
"""
import argparse
import json
import os
import sys
from contextlib import closing

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import store  # noqa: E402

HOPS = 3
MAX_LISTED = 12
NOTE_TYPES = ("DECISION", "PROBLEM", "CRASH_FAMILY", "CHECKPOINT")


def _gone(db) -> set:
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='file_locations'").fetchone():
        return set()
    return {r[0] for r in db.execute("SELECT entity_id FROM file_locations WHERE status='gone'")}


def find(db, name: str) -> list:
    """FILE nodes named `name`, by alias, or whose path ends with it ("store.py" finds "graph/store.py")."""
    norm = store.normalise(name)
    want = [x for x in name.replace("\\", "/").lower().split("/") if x]
    out = []
    for eid, ename in db.execute("SELECT id, name FROM entities WHERE type='FILE'"):
        parts = [x for x in ename.lower().split("/") if x]
        if store.normalise(ename) == norm or (want and parts[-len(want):] == want):
            out.append(eid)
    out += [r[0] for r in db.execute("SELECT a.entity_id FROM aliases a JOIN entities e ON e.id=a.entity_id"
                                     " WHERE e.type='FILE' AND a.norm=?", (norm,))]
    return sorted(set(out))


def used_by(db, ids: list, hops: int = HOPS) -> dict:
    """{file id: depth}: every file that depends on one of `ids`, directly (1) or through others."""
    gone, depth, frontier = _gone(db), {}, set(ids)
    for d in range(1, hops + 1):
        marks = ",".join("?" * len(frontier))
        nxt = {r[0] for r in db.execute(
            f"SELECT r.source_id FROM relations r JOIN entities e ON e.id=r.source_id WHERE r.predicate='depends_on'"  # noqa: S608
            f" AND r.retired IS NULL AND e.type='FILE' AND r.target_id IN ({marks})", sorted(frontier))}
        nxt -= set(ids) | set(depth) | gone
        if not nxt:
            break
        for n in nxt:
            depth[n] = d
        frontier = nxt
    return depth


def files(db, name: str) -> list:
    """The distinct files a name means: [[node ids], ...]. A short name ("store.py") joins the one full path that ends
    with it; when several full paths do (three model.ts), each is its own file and the short one stays out."""
    ids = find(db, name)
    full = {i: n for i, n in db.execute(f"SELECT id, name FROM entities WHERE id IN ({','.join('?' * len(ids))})", ids)}  # noqa: S608
    paths = [i for i, n in full.items() if "/" in n]
    if len(paths) <= 1:
        return [ids] if ids else []
    return [[i] for i in sorted(paths, key=lambda i: full[i])]


def impact(db, name: str, hops: int = HOPS) -> dict:
    groups = files(db, name)
    if not groups:
        return {"error": f"no remembered file is named {name!r}"}
    if len(groups) > 1:
        each = [_impact(db, g, hops) for g in groups]
        return {"files": each, "text": f"{len(groups)} remembered files are named {name}:\n\n" + "\n\n".join(e["text"] for e in each)}
    return _impact(db, groups[0], hops)


def _impact(db, ids: list, hops: int) -> dict:
    users = used_by(db, ids, hops)
    names = {i: n for i, n in db.execute(
        f"SELECT id, name FROM entities WHERE id IN ({','.join('?' * (len(ids) + len(users)))})",  # noqa: S608
        ids + sorted(users))}
    every = ids + sorted(users)
    marks = ",".join("?" * len(every))
    notes = []
    for nid, nname, ntype, pred, fid in db.execute(
            f"SELECT e.id, e.name, e.type, r.predicate, CASE WHEN r.source_id=e.id THEN r.target_id ELSE r.source_id END"  # noqa: S608
            f" FROM relations r JOIN entities e ON e.id IN (r.source_id, r.target_id)"
            f" WHERE r.retired IS NULL AND e.type IN ({','.join('?' * len(NOTE_TYPES))})"
            f" AND (r.source_id IN ({marks}) OR r.target_id IN ({marks}))", [*NOTE_TYPES, *every, *every]):
        if fid in names and nid not in {n["id"] for n in notes}:
            notes.append({"id": nid, "name": nname, "type": ntype, "predicate": pred, "file": names[fid]})
    listed = sorted(users, key=lambda i: (users[i], names[i]))
    out = {"file": [names[i] for i in ids], "used_by": [{"name": names[i], "depth": users[i]} for i in listed], "notes": notes}
    out["text"] = text(out)
    return out


def text(out: dict) -> str:
    file = " / ".join(out["file"])
    used = out["used_by"]
    if not used:
        lines = [f"No remembered file uses {file} (memory knows the imports of files sessions worked in)."]
    else:
        direct = [u["name"] for u in used if u["depth"] == 1]
        lines = [f"Changing {file} can affect {len(used)} file{'s' if len(used) != 1 else ''}:"]
        lines += [f"  {'  ' * (u['depth'] - 1)}{u['name']}" + ("" if u["depth"] == 1 else f"  (through {u['depth'] - 1} more)")
                  for u in used[:MAX_LISTED]]
        if len(used) > MAX_LISTED:
            lines.append(f"  +{len(used) - MAX_LISTED} more")
        lines.append(f"{len(direct)} import it directly.")
    if out["notes"]:
        lines.append("Keep in mind:")
        lines += [f"  {n['type'].lower()}: {n['name']} ({n['predicate'].replace('_', ' ')} {n['file']})" for n in out["notes"][:MAX_LISTED]]
    return "\n".join(lines)


def line(db, eid: str) -> str:
    """One line for recall when a message names a file that others use; '' when none do."""
    users = used_by(db, [eid], HOPS)
    if not users:
        return ""
    name = db.execute("SELECT name FROM entities WHERE id=?", (eid,)).fetchone()[0]
    first = [n for (n,) in db.execute(
        f"SELECT name FROM entities WHERE id IN ({','.join('?' * len(users))}) ORDER BY name LIMIT 4", sorted(users))]  # noqa: S608
    more = f", +{len(users) - len(first)} more" if len(users) > len(first) else ""
    return f"{name} is used by {len(users)} file{'s' if len(users) != 1 else ''} ({', '.join(first)}{more}): check them before changing what it exports."


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--hops", type=int, default=HOPS)
    args = ap.parse_args(argv)
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    db = store.connect(create=False)
    if db is None:
        out = {"error": "memory is empty"}
    else:
        with closing(db):
            out = impact(db, args.file, max(1, min(5, args.hops)))
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
