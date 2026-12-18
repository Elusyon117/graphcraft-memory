r"""What would a change hit: files that use a file, through others, and same-named files kept apart. Run: py -I tests/test_impact.py"""
import os
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "graph"))
import impact  # noqa: E402
import store  # noqa: E402

VOCAB = store.load_vocabulary()


class ImpactTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["GRAPHCRAFT_DB"] = str(Path(self.tmp.name) / "graph.db")
        self.db = store.connect()
        f = lambda n: {"name": n, "type": "FILE"}  # noqa: E731
        dep = lambda a, b: {"source": a, "predicate": "depends_on", "target": b}  # noqa: E731
        store.upsert(self.db, {
            "nodes": [f("a/kit.ts"), f("a/page.ts"), f("a/app.ts"), f("a/model.ts"), f("b/model.ts"), f("b/use.ts"),
                      {"name": "Keep kit exports stable", "type": "DECISION"}],
            # app -> page -> kit; b/use -> b/model only
            "edges": [dep("a/page.ts", "a/kit.ts"), dep("a/app.ts", "a/page.ts"), dep("b/use.ts", "b/model.ts"),
                      {"source": "Keep kit exports stable", "predicate": "about", "target": "a/kit.ts"}]},
            store.add_origin(self.db, "session", "s-1", self.tmp.name), VOCAB)
        self.db.commit()

    def tearDown(self):
        self.db.close()
        del os.environ["GRAPHCRAFT_DB"]
        self.tmp.cleanup()

    def test_direct_and_through(self):
        out = impact.impact(self.db, "a/kit.ts")
        self.assertEqual(out["used_by"], [{"name": "a/page.ts", "depth": 1}, {"name": "a/app.ts", "depth": 2}])
        self.assertEqual([n["name"] for n in out["notes"]], ["Keep kit exports stable"])

    def test_same_name_split(self):
        out = impact.impact(self.db, "model.ts")
        self.assertEqual([e["file"] for e in out["files"]], [["a/model.ts"], ["b/model.ts"]])
        self.assertEqual(out["files"][1]["used_by"], [{"name": "b/use.ts", "depth": 1}])

    def test_recall_line(self):
        self.assertIn("used by 2 files", impact.line(self.db, store.entity_id("FILE", "a/kit.ts")))
        self.assertEqual(impact.line(self.db, store.entity_id("FILE", "a/app.ts")), "")


if __name__ == "__main__":
    unittest.main()
