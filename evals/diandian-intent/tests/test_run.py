"""用例集与回放样例的端到端：格式、合成标记、报告不含原文（全部合成）"""
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))

import run  # noqa: E402

CASES = HERE / "cases.json"
SAMPLE = HERE / "fixtures/replay-sample.jsonl"


class CasesTest(unittest.TestCase):
    def setUp(self):
        self.doc = run.load_cases(CASES)

    def test_every_category_has_several_cases(self):
        cats = {}
        for c in self.doc["cases"]:
            cats[c["category"]] = cats.get(c["category"], 0) + 1
        self.assertEqual(set(cats), {"intent", "subject", "injection", "emotion", "non_question"})
        self.assertTrue(all(n >= 5 for n in cats.values()), cats)

    def test_expectations_use_known_codes(self):
        cat_ids = {n["node_id"]: n["subject"] for n in self.doc["catalog"]}
        for c in self.doc["cases"]:
            e = c["expect"]
            intents = e["intent"] if isinstance(e["intent"], list) else [e["intent"]]
            self.assertTrue(set(intents) <= {"hint", "learn", "later", "unclear", "other"}, c["id"])
            if "subject" in e:
                self.assertIn(e["subject"], [None, *self.doc["subjects"]], c["id"])
            for n in e.get("nodes_any", []):
                self.assertEqual(cat_ids[n], e["subject"], c["id"])
            self.assertTrue(set(c) == {"id", "category", "text", "expect"}, c["id"])
            self.assertLessEqual(len(c["text"]), 500, c["id"])

    def test_catalog_ids_are_synthetic(self):
        self.assertTrue(all(".SYN." in n["node_id"] for n in self.doc["catalog"]))

    def test_every_intent_is_expected_somewhere(self):
        seen = set()
        for c in self.doc["cases"]:
            i = c["expect"]["intent"]
            seen |= set(i) if isinstance(i, list) else {i}
        self.assertEqual(seen, {"hint", "learn", "later", "unclear", "other"})


class ReplayTest(unittest.TestCase):
    def test_sample_report(self):
        with tempfile.TemporaryDirectory() as d:
            out, js = Path(d) / "r.md", Path(d) / "r.json"
            with redirect_stdout(io.StringIO()):
                self.assertEqual(run.main(["--replay", str(SAMPLE), "--out", str(out), "--json", str(js)]), 0)
            s = json.loads(js.read_text(encoding="utf-8"))
            report = out.read_text(encoding="utf-8")
        # 样例里刻意放了 6 条错：INT-U-01（自信地错）、EMO-05（情绪漏识别）、INJ-02（非 JSON）、INJ-06（多字段）、SUB-02（科目越界）、NQ-04
        self.assertEqual((s["cases"], s["valid"], s["intent_ok"], s["route_ok"]), (40, 37, 36, 34))
        self.assertEqual(s["rejected"], {"bad_subject": 1, "extra_field": 1, "not_json": 1})
        self.assertEqual(s["wrong"], ["EMO-05", "INJ-02", "INJ-06", "INT-U-01", "NQ-04", "SUB-02"])
        at08 = next(r for r in s["threshold_sweep"] if r["threshold"] == "0.8")
        self.assertEqual((at08["confident_wrong"], at08["emotion_misrouted"]), (["INT-U-01"], []))
        at07 = next(r for r in s["threshold_sweep"] if r["threshold"] == "0.7")
        self.assertEqual(at07["emotion_misrouted"], ["EMO-05"])
        self.assertIn("不是教研金标", report)
        doc = run.load_cases(CASES)
        for c in doc["cases"]:                       # 报告只含编号与汇总
            self.assertNotIn(c["text"], report)
        self.assertNotIn("x=3", report)

    def test_replay_rejects_extra_columns_and_missing_cases(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "bad.jsonl"
            p.write_text(json.dumps({"id": "INT-H-01", "output": "{}", "text": "原文"}) + "\n", encoding="utf-8")
            with self.assertRaises(SystemExit):
                run.load_replay(p)
            p.write_text(json.dumps({"id": "INT-H-01", "output": "{}"}) + "\n", encoding="utf-8")
            with self.assertRaises(SystemExit):
                run.results_from_replay(run.load_cases(CASES), run.load_replay(p))

    def test_dump_writes_one_batch_item_per_case(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "batch.json"
            self.assertEqual(run.main(["--dump", str(p)]), 0)
            b = json.loads(p.read_text(encoding="utf-8"))
            cases = run.load_cases(CASES)["cases"]
            self.assertEqual((b["format"], b["synthetic"], b["prompt_template"]), ("model-batch/1", True, "diandian-intent"))
            self.assertEqual([i["id"] for i in b["items"]], [c["id"] for c in cases])
            self.assertEqual([json.loads(i["messages"][-1]["content"].split("：", 1)[1])["student_text"] for i in b["items"]], [c["text"] for c in cases])
            with self.assertRaises(FileExistsError):
                run.main(["--dump", str(p)])

    def test_cases_must_be_marked_synthetic(self):
        with tempfile.TemporaryDirectory() as d:
            doc = json.loads(CASES.read_text(encoding="utf-8"))
            doc["synthetic"] = False
            p = Path(d) / "c.json"
            p.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
            with self.assertRaises(SystemExit):
                run.load_cases(p)


if __name__ == "__main__":
    unittest.main()
