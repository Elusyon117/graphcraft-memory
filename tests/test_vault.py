r"""The Obsidian vault: one note per node, links that resolve, the person's own notes never touched. Run: py -I tests/test_vault.py"""
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "graph"))
import store  # noqa: E402
import vault  # noqa: E402

VOCAB = store.load_vocabulary()


def made_session(root):
    return next(p.name for p in (root / "Campfires" / "5 Sessions").glob("*.md") if not p.name.startswith("Campfires ·"))  # the session, not the folder's guide


class VaultTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        os.environ["GRAPHCRAFT_DB"] = str(base / "data" / "graph.db")
        self.db = store.connect()
        proj = str(base / "Campfires")
        store.upsert(self.db, {
            "scope": proj,  # as capture saves them: scoped to the folder the session ran in
            "nodes": [{"name": "Campfires", "type": "PROJECT"}, {"name": "Linked anim layer", "type": "DECISION",
                                                                 "description": "Sit animation on its own [[layer]]."},
                      {"name": "Sit crash", "type": "PROBLEM"}, {"name": "src/anim.py", "type": "FILE"},
                      {"name": "Zone Kit", "type": "TOOL"}],
            "edges": [{"source": "Campfires", "predicate": "decided", "target": "Linked anim layer"},
                      {"source": "Linked anim layer", "predicate": "about", "target": "src/anim.py"},
                      {"source": "Campfires", "predicate": "blocked_by", "target": "Sit crash"},
                      {"source": "Campfires", "predicate": "uses", "target": "Zone Kit"}]},
            store.add_origin(self.db, "session", "s-1", proj), VOCAB)
        self.db.commit()
        self.where = base / "vault"
        self.where.mkdir()
        (self.where / "My own note.md").write_text("mine", encoding="utf-8")

    def tearDown(self):
        self.db.close()
        del os.environ["GRAPHCRAFT_DB"]
        self.tmp.cleanup()

    def test_notes_links_and_own_notes(self):
        vault.setup(str(self.where))
        root = self.where / "graphcraft-memory"
        made = sorted(p.relative_to(root).as_posix() for p in root.rglob("*.md"))
        self.assertEqual(made, sorted([
            "Campfires/1 Decisions/Campfires · Decisions.md", "Campfires/1 Decisions/Linked anim layer.md",
            "Campfires/2 Problems/Campfires · Problems.md", "Campfires/2 Problems/Sit crash.md",
            "Campfires/3 Files/Campfires · Files.md", "Campfires/3 Files/src/anim.py.md",  # the project's own folders
            "Campfires/4 Tools and concepts/Campfires · Tools and concepts.md", "Campfires/4 Tools and concepts/Zone Kit.md",
            "Campfires/5 Sessions/Campfires · Sessions.md", f"Campfires/5 Sessions/{made_session(root)}",
            "Campfires/Campfires.md", "Home.md"]))
        page = (root / "Campfires" / "Campfires.md").read_text(encoding="utf-8")  # read me first
        self.assertIn("## Open problems\n- [[Sit crash]]", page)
        self.assertIn("## Latest decisions\n- [[Linked anim layer]]", page)
        self.assertIn("→ [[Campfires · Decisions]]", page)
        self.assertIn("not on this PC", page)  # its folder is a made-up path
        problems = (root / "Campfires" / "2 Problems" / "Campfires · Problems.md").read_text(encoding="utf-8")
        self.assertIn("## Open (1)\n- [[Sit crash]]", problems)
        note = (root / "Campfires" / "1 Decisions" / "Linked anim layer.md").read_text(encoding="utf-8")
        self.assertIn("kind: decision", note)
        self.assertIn("[[Campfires]] › [[Campfires · Decisions]]", note)  # where it sits
        self.assertIn("about [[anim.py.md|src/anim.py]]", note)  # .md named, or Obsidian links to a .py file
        self.assertIn("\\[\\[layer]]", note)  # "[[layer]]" in a description is text
        home = (root / "Home.md").read_text(encoding="utf-8")
        self.assertIn("| [[Campfires]] | 4 | 1 |", home)
        names = {p.name.lower() for p in root.rglob("*.md")}
        for p in root.rglob("*.md"):  # how Obsidian reads a link: a name with an extension is that file
            for target in re.findall(r"(?<!\\)\[\[([^\]|]+)", p.read_text(encoding="utf-8")):
                full = target if re.search(r"\.\w+$", target) else target + ".md"
                self.assertIn(full.lower(), names, f"{p.name} links to a missing note: {target}")
        self.assertEqual(vault.run()["written"], 0)  # nothing changed: nothing rewritten

        # A note no longer made is removed; one the person put in the folder is not; nor are their own notes.
        stale, theirs = root / "Campfires" / "4 Tools and concepts" / "Old.md", root / "Campfires" / "Scratch.md"
        stale.write_text("---\n" + vault.MARK + "\n---\n", encoding="utf-8")
        theirs.write_text("my thoughts", encoding="utf-8")
        self.assertEqual(vault.run()["removed"], 1)
        self.assertFalse(stale.exists())
        self.assertTrue(theirs.exists())
        self.assertEqual((self.where / "My own note.md").read_text(encoding="utf-8"), "mine")

    def test_own_notes_are_learned(self):
        import docs
        vault.setup(str(self.where))
        (self.where / "Ideas.md").write_text(
            "---\ngraphcraft:\n  nodes:\n    - Bedroll: PROJECT\n    - Zone Kit: TOOL\n  links:\n    - Bedroll uses Zone Kit\n---\n"
            "Bedroll should reuse the Zone Kit rig.\n", encoding="utf-8")
        out = docs.scan("", in_vault=True)
        self.assertEqual(out["facts"], 1)  # the front-matter, read at once
        self.assertEqual(sorted(Path(j).name for j in out["jobs"]), ["Ideas.md", "My own note.md"])  # never generated notes
        project = self.db.execute("SELECT o.project FROM relations r JOIN origins o ON o.id=r.origin_id"
                                  " WHERE r.predicate='uses' AND o.kind='file'").fetchone()[0]
        self.assertEqual(project, "")  # a personal note belongs to no project
        (self.where / "Ideas.md").unlink()
        self.assertEqual(docs.scan("", in_vault=True)["retired"], 1)  # a deleted note takes its facts with it

    def test_obsidian_colors_and_brain_plugin(self):
        conf = self.where / ".obsidian"
        out = vault.setup(str(self.where))
        self.assertFalse(out["brain"])  # not opened in Obsidian yet: nothing written into its settings
        conf.mkdir()
        (conf / "graph.json").write_text(json.dumps({"colorGroups": [{"query": "tag:#mine", "color": {"a": 1, "rgb": 1}}],
                                                     "showTags": True}), encoding="utf-8")
        out = vault.run()
        self.assertTrue(out["colors"] and out["brain"])
        graph = json.loads((conf / "graph.json").read_text(encoding="utf-8"))
        self.assertEqual(graph["colorGroups"][0]["query"], "[kind:project]")
        self.assertEqual(graph["colorGroups"][-1]["query"], "tag:#mine")  # the person's own group stays
        self.assertTrue(graph["showTags"])
        plugin = conf / "plugins" / "graphcraft-brain"
        self.assertEqual(sorted(p.name for p in plugin.iterdir()), ["data.json", "main.js", "manifest.json", "styles.css"])
        self.assertEqual(json.loads((plugin / "data.json").read_text(encoding="utf-8"))["colors"]["decision"], "#7F77DD")
        again = vault.run()
        self.assertFalse(again["colors"] or again["brain"])  # unchanged: nothing rewritten

    def test_off_and_names(self):
        self.assertEqual(vault.run(), {"vault": "off"})
        self.assertEqual(vault.clean('a/b: "c"?'), "a-b- -c--")


if __name__ == "__main__":
    unittest.main()
