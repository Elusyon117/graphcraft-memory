r"""Graph compact's resume note: the conversation's tail for the model, and a note that stands even without it.
Run: py -I tests/test_resume.py"""
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "graph"))
import resume  # noqa: E402


class ResumeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        os.environ["GRAPHCRAFT_DB"] = str(base / "data" / "graph.db")
        self.job = base / "job.json"
        msgs = [{"role": "user", "text": "build graph compact"}]
        msgs += [{"role": "assistant" if i % 2 else "user", "text": f"turn {i} " + "x" * 2000} for i in range(200)]
        msgs.append({"role": "user", "text": "now add the tests"})
        msgs += [{"role": "assistant", "text": "Summary one.\nSummary two."}, {"role": "assistant", "text": "Done."}]
        self.job.write_text(json.dumps({"sessionId": "abcdef123456", "project": str(base), "tokens": 451000,
                                        "messages": msgs, "edited": ["C:/repo/b.py", "C:/repo/a.py", "C:/repo/a.py"]}),
                            encoding="utf-8")

    def tearDown(self):
        del os.environ["GRAPHCRAFT_DB"]
        self.tmp.cleanup()

    def test_prompt_keeps_first_request_and_newest_turns(self):
        prompt = resume.prepare(str(self.job))["prompt"]
        self.assertIn("[user] build graph compact", prompt)
        self.assertIn("now add the tests", prompt)
        self.assertIn("earlier turns, saved in memory", prompt)
        self.assertNotIn("turn 0 ", prompt)
        self.assertLess(len(prompt), resume.TAIL_CHARS + resume.FIRST_CHARS + 3000)

    def test_note_from_the_model_and_without_it(self):
        reply = Path(self.tmp.name) / "reply.txt"
        reply.write_text("## Last request\nAdd the tests. Not started.\n\n## Next step\nWrite tests/test_x.py.", encoding="utf-8")
        out = resume.save(str(self.job), str(reply))
        note = Path(out["path"]).read_text(encoding="utf-8")
        self.assertTrue(out["modelWrote"])
        self.assertIn("451k tokens", note)
        self.assertIn("## Next step", note)
        self.assertEqual(note.count("C:/repo/a.py"), 1)  # each edited file once, sorted
        self.assertLess(note.index("a.py"), note.index("b.py"))
        self.assertIn("## Claude's last reply", note)
        self.assertIn("> Summary one.\n> Summary two.\n> \n> Done.", note)  # both parts of the last reply, as quoted
        self.assertNotIn("turn 199", note.split("## Claude's last reply")[1])
        reply.write_text("", encoding="utf-8")  # the model failed: the last request still comes through
        note = Path(resume.save(str(self.job), str(reply))["path"]).read_text(encoding="utf-8")
        self.assertIn("> now add the tests", note)


if __name__ == "__main__":
    unittest.main()
