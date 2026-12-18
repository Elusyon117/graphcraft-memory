r"""Recall's budget leaves room for what things are: long file-to-file facts must not crowd out every description.
Run: py -I tests/test_budget.py"""
import os
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "graph"))
import recall  # noqa: E402
import store  # noqa: E402

VOCAB = store.load_vocabulary()
ROOT = "src/features/graphics-studio/"


class BudgetTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["GRAPHCRAFT_DB"] = str(Path(self.tmp.name) / "graph.db")
        self.db = store.connect()
        outline = lambda name: (f"Outline of {name}: builds the animated templates, exports ACCENT, backdrop, shade, photo, "  # noqa: E731
                                "flash, rgbTitle, streaks, infoRow, sparkle and the layout helpers the studio pages share.")
        files = [f"{ROOT}template{i:02d}Variants.ts" for i in range(14)]
        store.upsert(self.db, {
            "nodes": [{"name": f"{ROOT}templateKit.ts", "type": "FILE", "description": outline("templateKit.ts")}]
                     + [{"name": f, "type": "FILE", "description": outline(f)} for f in files],
            "edges": [{"source": f, "predicate": "depends_on", "target": f"{ROOT}templateKit.ts"} for f in files]},
            store.add_origin(self.db, "file", "C:/repo/" + ROOT, "C:/repo"), VOCAB)
        self.db.commit()

    def tearDown(self):
        self.db.close()
        del os.environ["GRAPHCRAFT_DB"]
        self.tmp.cleanup()

    def test_descriptions_get_room(self):
        out = recall.recall(f"what uses {ROOT}templateKit.ts?", db=self.db)
        notes = out["context"].split("\nwhere:\n")[1].split("\n") if "\nwhere:\n" in out["context"] else []
        notes = [n for n in notes if n.startswith("  ")]
        self.assertGreaterEqual(len(notes), 3, out["context"])  # was 0 or 1: the facts used the whole budget
        self.assertTrue(notes[0].startswith(f"  {ROOT}templateKit.ts:"))  # what the prompt named comes first
        self.assertGreaterEqual(out["facts"], 6)  # and the facts still come
        self.assertLessEqual(len(out["context"]), recall.MAX_CHARS + 400)  # the budget still holds (header and tail aside)


if __name__ == "__main__":
    unittest.main()
