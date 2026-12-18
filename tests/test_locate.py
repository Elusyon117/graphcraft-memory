r"""Where remembered files really are: live, moved, gone, not a file, unknown. Run: py -I tests/test_locate.py"""
import os
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "graph"))
import docs  # noqa: E402
import locate  # noqa: E402
import pane  # noqa: E402
import store  # noqa: E402

VOCAB = store.load_vocabulary()


class LocateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        os.environ["GRAPHCRAFT_DB"] = str(base / "data" / "graph.db")
        self.a, self.b = base / "Campfires", base / "Glovebox"
        (self.a / "src").mkdir(parents=True)
        (self.b / "web").mkdir(parents=True)
        (self.a / "src" / "anim.py").write_text('"""Sit animation."""\n', encoding="utf-8")
        (self.b / "web" / "ShipLoadouts.tsx").write_text("export const x = 1\n", encoding="utf-8")
        self.db = locate.connect()
        # A code outline (files.py) for anim.py, and a session in Campfires that names three more "files".
        docs.load_snapshot(self.db, docs._ref(self.a / "src" / "anim.py"), str(self.a), "anim (code)", {
            "nodes": [{"name": "src/anim.py", "type": "FILE", "description": "Sit animation."},
                      {"name": "Campfires", "type": "PROJECT"}],
            "edges": [{"source": "src/anim.py", "predicate": "part_of", "target": "Campfires"}]}, VOCAB)
        store.upsert(self.db, {
            "nodes": [{"name": "Campfires", "type": "PROJECT"}, {"name": "Glovebox", "type": "PROJECT"},
                      {"name": "ShipLoadouts.tsx", "type": "FILE"}, {"name": "M80 hull model", "type": "FILE"},
                      {"name": "settings.json", "type": "FILE"}],
            "edges": [{"source": "ShipLoadouts.tsx", "predicate": "part_of", "target": "Campfires"},
                      {"source": "M80 hull model", "predicate": "part_of", "target": "Campfires"},
                      {"source": "settings.json", "predicate": "part_of", "target": "Campfires"},
                      {"source": "Glovebox", "predicate": "uses", "target": "settings.json"}]},
            store.add_origin(self.db, "session", "s-1", str(self.a)), VOCAB)
        store.add_origin(self.db, "session", "s-2", str(self.b))  # memory knows the Glovebox folder too
        self.db.commit()

    def tearDown(self):
        self.db.close()
        del os.environ["GRAPHCRAFT_DB"]
        self.tmp.cleanup()

    def status(self):
        return {f["name"]: f["status"] for f in locate.states(self.db)}

    def live_part_of(self, name):
        fid = store.entity_id("FILE", name)
        return {r[0] for r in self.db.execute(
            "SELECT e.name FROM relations r JOIN entities e ON e.id=r.target_id WHERE r.source_id=?"
            " AND r.predicate='part_of' AND r.retired IS NULL", (fid,))}

    def test_each_file_gets_its_state(self):
        locate.check(self.db)
        self.assertEqual(self.status(), {"src/anim.py": "live", "ShipLoadouts.tsx": "live",
                                         "M80 hull model": "notfile", "settings.json": "unknown"})

    def test_a_file_found_only_under_another_project_is_filed_there(self):
        out = locate.check(self.db)
        self.assertEqual(out["refiled"], 1)
        self.assertEqual(self.live_part_of("ShipLoadouts.tsx"), {"Glovebox"})

    def test_a_deleted_file_is_gone_and_its_outline_retired_and_restorable(self):
        locate.check(self.db)
        (self.a / "src" / "anim.py").unlink()
        out = locate.check(self.db)
        self.assertEqual(self.status()["src/anim.py"], "gone")
        self.assertEqual(out["retired"], 1)
        self.assertEqual(self.live_part_of("src/anim.py"), set())
        self.db.close()
        self.assertEqual(pane.restore(str(out["at"]))["restored"], 1)  # the same timestamp brings it back
        self.db = locate.connect()

    def test_a_moved_file_keeps_its_new_path(self):
        locate.check(self.db)
        (self.a / "lib").mkdir()
        (self.a / "src" / "anim.py").rename(self.a / "lib" / "anim.py")
        out = locate.check(self.db)
        self.assertEqual(out["moved"], 0)  # "src/anim.py" no longer ends any path: not the same file for sure
        self.assertEqual(self.status()["src/anim.py"], "gone")

    def test_a_file_moved_within_its_folder_by_name_is_found_again(self):
        self.db.execute("DELETE FROM file_locations")
        store.upsert(self.db, {"nodes": [{"name": "anim.py", "type": "FILE"}, {"name": "Campfires", "type": "PROJECT"}],
                               "edges": [{"source": "anim.py", "predicate": "part_of", "target": "Campfires"}]},
                     store.add_origin(self.db, "session", "s-3", str(self.a)), VOCAB)
        locate.check(self.db)
        (self.a / "lib").mkdir()
        (self.a / "src" / "anim.py").rename(self.a / "lib" / "anim.py")
        locate.check(self.db)
        row = self.db.execute("SELECT status, path FROM file_locations WHERE entity_id=?",
                              (store.entity_id("FILE", "anim.py"),)).fetchone()
        self.assertEqual(row[0], "moved")
        self.assertTrue(row[1].endswith("anim.py") and "lib" in row[1])

    def test_a_folder_not_on_this_pc_concludes_nothing(self):
        locate.check(self.db)
        (self.a / "src" / "anim.py").unlink()
        os.rename(self.a, self.a.with_name("Elsewhere"))
        locate.check(self.db)
        self.assertEqual(self.status()["src/anim.py"], "unknown")
        self.assertEqual(self.live_part_of("src/anim.py"), {"Campfires"})  # nothing retired

    def test_not_a_file_can_be_retyped_or_kept(self):
        locate.check(self.db)
        fid = store.entity_id("FILE", "M80 hull model")
        self.assertIn("merged", locate.retype(self.db, fid, "ASSET"))
        kinds = {r[0] for r in self.db.execute("SELECT type FROM entities WHERE name='M80 hull model'")}
        self.assertEqual(kinds, {"ASSET"})
        self.assertNotIn("M80 hull model", self.status())
        self.assertIn("error", locate.retype(self.db, fid, "PERSON"))

    def test_keep_marks_it_a_file_for_good(self):
        locate.check(self.db)
        locate.keep(self.db, store.entity_id("FILE", "M80 hull model"))
        locate.check(self.db)
        self.assertEqual(self.status()["M80 hull model"], "live")


if __name__ == "__main__":
    unittest.main()
