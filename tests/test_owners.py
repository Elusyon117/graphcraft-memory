r"""Which project each memory belongs to, and where each project lives: the one rule the pane, the map and the vault
share (store.project_owners, store.project_folders). Run: py -I tests/test_owners.py"""
import os
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "graph"))
import store  # noqa: E402

VOCAB = store.load_vocabulary()


class OwnersTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        os.environ["GRAPHCRAFT_DB"] = str(base / "data" / "graph.db")
        self.db = store.connect()
        # Folders: two projects side by side, a temporary copy of one, and a home folder that is no project.
        self.mods = base / "mods"
        self.memory, self.zone = self.mods / "memory", self.mods / "zonecraft"
        self.memory.mkdir(parents=True)
        self.zone.mkdir()
        self.temp = base / "AppData" / "Local" / "Temp" / "zonecraft"
        self.home = base / "home"
        for f in (self.temp, self.home):
            f.mkdir(parents=True)

    def tearDown(self):
        self.db.close()
        del os.environ["GRAPHCRAFT_DB"]
        self.tmp.cleanup()

    def say(self, folder, nodes, edges, session):
        store.upsert(self.db, {"scope": str(folder), "nodes": nodes, "edges": edges},
                     store.add_origin(self.db, "session", session, str(folder)), VOCAB)
        self.db.commit()

    def owner(self, typ, name):
        pid = store.project_owners(self.db).get(store.entity_id(typ, name), "")
        return self.db.execute("SELECT name FROM entities WHERE id=?", (pid,)).fetchone()[0] if pid else "Shared"

    def test_one_rule(self):
        P = lambda n: {"name": n, "type": "PROJECT"}  # noqa: E731
        # A session in memory's folder about Glovebox: Glovebox's decision stays Glovebox's.
        self.say(self.memory, [P("memory"), P("Glovebox"), {"name": "Ship list", "type": "DECISION"},
                               {"name": "Recall speed", "type": "CONCEPT"}, {"name": "Zone Kit", "type": "TOOL"},
                               {"name": "Short replies", "type": "PREFERENCE"}, {"name": "User", "type": "PERSON"}],
                 [{"source": "Glovebox", "predicate": "decided", "target": "Ship list"},
                  {"source": "Ship list", "predicate": "because", "target": "Recall speed"},
                  {"source": "memory", "predicate": "uses", "target": "Zone Kit"},
                  {"source": "Glovebox", "predicate": "uses", "target": "Zone Kit"},
                  {"source": "User", "predicate": "prefers", "target": "Short replies"}], "s-1")
        self.say(self.home, [{"name": "Stray bug", "type": "PROBLEM"}, {"name": "Stray idea", "type": "CONCEPT"}],
                 [{"source": "Stray bug", "predicate": "about", "target": "Stray idea"}], "s-2")
        self.assertEqual(self.owner("DECISION", "Ship list"), "Glovebox")  # 2. linked to one project
        self.assertEqual(self.owner("TOOL", "Zone Kit"), "memory")  # 3. two projects: the one whose folder it was said in
        self.assertEqual(self.owner("CONCEPT", "Recall speed"), "memory")  # 4. no project: its session's folder
        self.assertEqual(self.owner("CONCEPT", "Stray idea"), "Shared")  # a home folder is no project
        self.assertEqual(self.owner("PREFERENCE", "Short replies"), "Shared")  # the user's, everywhere
        self.assertEqual(self.owner("PROJECT", "Glovebox"), "Glovebox")  # 1. a project is its own

    def test_the_persons_choice_wins(self):
        P = lambda n: {"name": n, "type": "PROJECT"}  # noqa: E731
        self.say(self.memory, [P("Minecraft"), P("newmods"), P("zonecraft"), {"name": "Dragon spawns", "type": "DECISION"},
                               {"name": "Ship list", "type": "DECISION"}],
                 [{"source": "newmods", "predicate": "decided", "target": "Dragon spawns"},
                  {"source": "zonecraft", "predicate": "decided", "target": "Ship list"},
                  {"source": "Minecraft", "predicate": "uses", "target": "newmods"}], "s-1")
        pid = lambda n: store.entity_id("PROJECT", n)  # noqa: E731
        self.assertEqual(self.owner("DECISION", "Dragon spawns"), "newmods")
        # newmods inside Minecraft: newmods and all its memories are Minecraft's.
        self.assertEqual(store.choose_project(self.db, pid("newmods"), pid("Minecraft"))["into"], pid("Minecraft"))
        self.assertEqual(self.owner("DECISION", "Dragon spawns"), "Minecraft")
        self.assertEqual(self.owner("PROJECT", "newmods"), "Minecraft")
        self.assertIn("error", store.choose_project(self.db, pid("Minecraft"), pid("newmods")))  # no loops
        # One memory moved by hand; "" gives it back to the rule.
        ship = store.entity_id("DECISION", "Ship list")
        store.choose_project(self.db, ship, pid("Minecraft"))
        self.assertEqual(self.owner("DECISION", "Ship list"), "Minecraft")
        store.choose_project(self.db, ship, pid("newmods"))  # a newer choice replaces the old one
        self.assertEqual(self.owner("DECISION", "Ship list"), "Minecraft")  # newmods is inside Minecraft
        self.assertEqual(len(store.project_choices(self.db)), 2)
        store.choose_project(self.db, ship, "")
        self.assertEqual(self.owner("DECISION", "Ship list"), "zonecraft")
        store.choose_project(self.db, pid("newmods"), "")  # taken out again
        self.assertEqual(self.owner("DECISION", "Dragon spawns"), "newmods")

    def test_open_folder_only_a_projects_own(self):
        import pane
        P = lambda n: {"name": n, "type": "PROJECT"}  # noqa: E731
        self.say(self.memory, [P("memory"), P("Campfires")], [{"source": "memory", "predicate": "uses", "target": "Campfires"}], "s-1")
        opened = []
        real, pane.os.startfile = getattr(pane.os, "startfile", None), opened.append  # nothing really opens in a test
        try:
            if sys.platform == "win32":
                self.assertEqual(pane.open_folder(store.entity_id("PROJECT", "memory"))["opened"], str(self.memory))
                self.assertEqual(opened, [str(self.memory)])
            self.assertIn("error", pane.open_folder(store.entity_id("PROJECT", "Campfires")))  # no folder known
            self.assertIn("error", pane.open_folder("C:/Windows"))  # a path is not a project
        finally:
            if real:
                pane.os.startfile = real

    def test_folders(self):
        P = lambda n: {"name": n, "type": "PROJECT"}  # noqa: E731
        self.say(self.memory, [P("memory"), P("zonecraft"), P("Campfires")],
                 [{"source": "memory", "predicate": "uses", "target": "zonecraft"},
                  {"source": "Campfires", "predicate": "uses", "target": "zonecraft"}], "s-1")
        self.say(self.temp, [P("zonecraft"), {"name": "Feeder", "type": "CONCEPT"}],
                 [{"source": "zonecraft", "predicate": "uses", "target": "Feeder"}], "s-2")
        gone = Path(self.tmp.name) / "OtherPC" / "memory" / "sub"  # the other PC's path for a folder that is here
        (self.memory / "sub").mkdir()
        self.say(gone, [P("sub"), {"name": "Thing", "type": "CONCEPT"}],
                 [{"source": "sub", "predicate": "uses", "target": "Thing"}], "s-3")
        folders = store.project_folders(self.db)
        get = lambda n: folders[store.entity_id("PROJECT", n)]  # noqa: E731
        self.assertEqual(get("memory"), str(self.memory))
        self.assertEqual(get("zonecraft"), str(self.zone))  # the real folder beside memory beats the temporary copy
        self.assertEqual(get("Campfires"), "")  # only talked about, never opened
        self.assertEqual(get("sub"), str(self.memory / "sub"))  # found here under its parent's folder on this PC


if __name__ == "__main__":
    unittest.main()
