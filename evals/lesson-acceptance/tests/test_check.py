"""讲评课验收清单检查器的单测（specs/lesson-acceptance-checklist 第二节第 5 条）：每条规则的正例与反例；仓库里的清单与合成示例合格。
全部合成数据（规则 8）。"""
from __future__ import annotations

import copy
import json
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import check as C  # noqa: E402

CL = C._load(C.CHECKLIST)
SAMPLE = C._load(C.SAMPLE)
DIGEST = C.checklist_digest()
SIGNED = {**CL, "status": "signed", "signed_by": "（合成）教研负责人", "signed_at": "2026-11-26"}


def items_of(cl: dict) -> list[dict]:
    rep = C.Report()
    out = C.check_checklist(cl, rep)
    assert rep.ok, rep.problems
    return out


ITEMS = items_of(CL)


def run(rec: dict, cl: dict = CL) -> tuple[str | None, list[str]]:
    rep = C.Report()
    v = C.check_record(rec, cl, ITEMS, DIGEST, rep)
    return v, rep.problems


def all_pass() -> dict:
    """旧格式记录（不带证据导出）：所有条目 pass。原有规则在旧格式上测，同时证明不写 evidence_export 的记录照旧（向后兼容）"""
    rec = copy.deepcopy(SAMPLE)
    rec.pop("evidence_export")
    for it in ITEMS:
        e = {"result": "（合成示例）与期望一致", "outcome": "pass"}
        if "evidence_kind_expect" in it:
            e["evidence_kind_actual"] = it["evidence_kind_expect"]
        rec["items"][it["id"]] = e
    return rec


def cl_problems(mutate) -> list[str]:
    cl = copy.deepcopy(CL)
    mutate(cl)
    rep = C.Report()
    C.check_checklist(cl, rep)
    return rep.problems


class RepoFiles(unittest.TestCase):
    def test_checklist_and_sample_are_valid(self):
        self.assertEqual(C.main([]), 0)
        self.assertEqual(run(SAMPLE), ("trial", []))

    def test_checklist_is_draft_and_covers_six_sections(self):
        self.assertEqual(CL["status"], "draft")
        self.assertFalse(C.is_signed(CL))
        self.assertEqual(sorted({it["section"] for it in ITEMS}), list("ABCDEF"))
        must = {it["id"] for it in ITEMS if it["must"]}
        # 待人确认 #3 默认：A 节、C 节全部，D 节的“预设错例”与“没有关于学生的判断”
        self.assertEqual(must, {f"A{i}" for i in range(1, 8)} | {f"C{i}" for i in range(1, 5)} | {"D1", "D2"})
        for it in ITEMS:
            if it["section"] == "A" and it["id"] != "A7":
                self.assertIn(it["evidence_kind_expect"], C.EVIDENCE_KINDS)


class ChecklistRules(unittest.TestCase):
    def test_duplicate_id(self):
        self.assertTrue(any("id 重复" in p for p in cl_problems(lambda c: c["items"].append(copy.deepcopy(c["items"][0])))))

    def test_missing_field_and_empty_expect(self):
        self.assertTrue(cl_problems(lambda c: c["items"][0].pop("expect")))
        self.assertTrue(cl_problems(lambda c: c["items"][0].update(expect="  ")))

    def test_bad_evidence_kind(self):
        self.assertTrue(any("evidence_kind_expect" in p for p in cl_problems(lambda c: c["items"][0].update(evidence_kind_expect="assisted"))))

    def test_refs_must_exist(self):
        self.assertTrue(any("refs" in p for p in cl_problems(lambda c: c["items"][0].update(refs=["no/such/file.md"]))))
        self.assertTrue(any("refs" in p for p in cl_problems(lambda c: c["items"][0].update(refs=["../outside.md"]))))
        self.assertTrue(any("refs" in p for p in cl_problems(lambda c: c["items"][0].update(refs=[]))))

    def test_section_must_match_id(self):
        self.assertTrue(cl_problems(lambda c: c["items"][0].update(section="B")))
        self.assertTrue(cl_problems(lambda c: c["items"][0].update(id="a1")))

    def test_signature_consistency(self):
        self.assertTrue(cl_problems(lambda c: c.update(status="signed")))                       # 签字栏空却标 signed
        self.assertTrue(cl_problems(lambda c: c.update(signed_by="（合成）某人")))              # 有人无日期
        self.assertFalse(cl_problems(lambda c: c.update(status="signed", signed_by="（合成）某人", signed_at="2026-11-26")))

    def test_pii_in_checklist(self):
        self.assertTrue(any("手机号" in p for p in cl_problems(lambda c: c["items"][0].update(setup="联系 13812345678 的同学"))))


class RecordRules(unittest.TestCase):
    def test_every_item_exactly_once(self):
        rec = copy.deepcopy(SAMPLE)
        rec["items"].pop("A1")
        rec["items"]["Z9"] = {"result": "（合成示例）多出来的", "outcome": "pass"}
        v, probs = run(rec)
        self.assertIsNone(v)
        self.assertTrue(any("A1" in p and "缺这一条" in p for p in probs))
        self.assertTrue(any("Z9" in p for p in probs))

    def test_fail_and_blocked_need_repro(self):
        for outcome in ("fail", "blocked"):
            rec = all_pass()
            rec["items"]["B1"] = {"result": "（合成示例）没有还给学生", "outcome": outcome}
            v, probs = run(rec)
            self.assertIsNone(v)
            self.assertTrue(any("复现" in p for p in probs))

    def test_n_a_needs_reason(self):
        rec = all_pass()
        rec["items"]["F3"] = {"result": "（合成示例）本次不涉及", "outcome": "n_a"}
        self.assertIsNone(run(rec)[0])

    def test_evidence_kind_mismatch_cannot_pass(self):
        rec = all_pass()
        rec["items"]["A3"] = {"result": "（合成示例）重做被记成独立", "outcome": "pass", "evidence_kind_actual": "independent"}
        v, probs = run(rec)
        self.assertIsNone(v)
        self.assertTrue(any("不能记 pass" in p for p in probs))
        rec["items"]["A3"] = {"result": "（合成示例）重做被记成独立", "outcome": "fail", "evidence_kind_actual": "independent",
                              "repro": "（合成示例）看完示范 → 重做 → 证据情境为 independent"}
        self.assertEqual(run(rec, SIGNED)[0], "failed")

    def test_evidence_kind_required_where_expected(self):
        for outcome, extra in [("pass", {}), ("fail", {"repro": "（合成示例）作答后查看证据记录"})]:
            rec = all_pass()
            rec["items"]["A1"] = {"result": "（合成示例）没看证据记录", "outcome": outcome, **extra}
            v, probs = run(rec)
            self.assertIsNone(v, outcome)
            self.assertTrue(any("这一条要记" in p for p in probs), probs)
        rec = all_pass()
        rec["items"]["B1"]["evidence_kind_actual"] = "assisted"     # 没有期望的条目，写了也要是四种之一
        self.assertIsNone(run(rec)[0])

    def test_header_rules(self):
        for key, bad in [("synthetic_inputs", False), ("environment", "production"), ("date", "26/11/2026"), ("tester", " "),
                         ("checklist_sha256", "0" * 64), ("checklist_version", "9.9.9"), ("schema_version", "x")]:
            rec = all_pass()
            rec[key] = bad
            self.assertIsNone(run(rec)[0], key)
        rec = all_pass()
        rec["tested_versions"].pop("persona_prompt")
        self.assertIsNone(run(rec)[0])
        rec = all_pass()
        rec["score"] = 95
        self.assertIsNone(run(rec)[0])

    def test_attachments_only_relative_refs(self):
        for bad in ["https://example.invalid/a.png", "/abs/path.png", "data:image/png;base64,AAAA", "../up.png", "a b.png"]:
            rec = all_pass()
            rec["items"]["A1"]["attachments"] = [bad]
            self.assertIsNone(run(rec)[0], bad)
        rec = all_pass()
        rec["items"]["A1"]["attachments"] = ["shots/syn-001.png", "syn-log-7"]
        self.assertEqual(run(rec)[0], "trial")

    def test_pii_scan_does_not_backtrack_quadratically(self):
        """3 万字无 @ 的字母串 300 ms 内扫完；去掉邮箱模式的起点断言要 4 秒上下"""
        rep = C.Report()
        t0 = time.monotonic()
        C._pii("记录", "（合成示例）" + "a" * 30000, rep)
        self.assertLess(time.monotonic() - t0, 0.3)
        self.assertEqual(rep.problems, [])

    def test_pii_in_record(self):
        for text, kind in [("（合成示例）回拨 13912345678", "手机号"), ("（合成示例）证件 32010219990101123X", "身份证号"),
                           ("（合成示例）发到 someone@example.com", "邮箱"), ("（合成示例）在金陵某某中学测的", "学校全名")]:
            rec = all_pass()
            rec["items"]["B2"]["result"] = text
            v, probs = run(rec)
            self.assertIsNone(v, text)
            self.assertTrue(any(kind in p for p in probs), probs)
            self.assertFalse(any(text in p for p in probs), "问题里不回显原文")
        rec = all_pass()
        rec["items"]["B2"]["result"] = "（合成示例）在合成实验中学的账号上测"
        self.assertEqual(run(rec)[0], "trial")
        for ok in ["（合成示例）这是初中学生常见的写法", "（合成示例）回到学校以后再做", "（合成示例）初中学段的题", "（合成示例）小学阶段学过"]:
            rec = all_pass()
            rec["items"]["B2"]["result"] = ok
            self.assertEqual(run(rec)[0], "trial", ok)


EXPORT = json.loads((C.SAMPLE.parent / "sample-evidence-export.json").read_text(encoding="utf-8"))
REF = {iid: SAMPLE["items"][iid]["attempt_ref"] for iid in ("A1", "A2", "A3", "A4", "A5", "A6")}


def run_export(rec: dict, exp: object, cl: dict = CL, path: str = "exp.json") -> tuple[str | None, list[str]]:
    """把导出写进临时目录，记录头指向它，按这个目录解析 evidence_export"""
    with tempfile.TemporaryDirectory() as t:
        Path(t, "exp.json").write_text(json.dumps(exp, ensure_ascii=False), encoding="utf-8")
        rec = {**rec, "evidence_export": path}
        rep = C.Report()
        v = C.check_record(rec, cl, ITEMS, DIGEST, rep, base=Path(t))
        return v, rep.problems


def with_rows(**rows: dict) -> dict:
    """在合成导出上改某几条作答的行（键是清单条目 id）"""
    exp = copy.deepcopy(EXPORT)
    by_ref = {r["attempt_id"]: r for r in exp["rows"]}
    for iid, change in rows.items():
        by_ref[REF[iid]].update(change)
    return exp


class ExportRules(unittest.TestCase):
    """A 节自动比对（specs/lesson-acceptance-auto-a 第二节第 3、5 条）"""

    def test_sample_record_with_export_passes_when_signed(self):
        self.assertEqual(run_export(copy.deepcopy(SAMPLE), EXPORT), ("trial", []))
        self.assertEqual(run_export(copy.deepcopy(SAMPLE), EXPORT, SIGNED)[0], "passed")

    def test_sql_file_is_read_only_and_matches_sample_fingerprint(self):
        sql = C.EXPORT_SQL.read_text(encoding="utf-8")
        self.assertIn("BEGIN TRANSACTION READ ONLY;", sql)
        self.assertTrue(sql.rstrip().endswith("ROLLBACK;"))
        body = "\n".join(line for line in sql.splitlines() if not line.lstrip().startswith("--")).upper()
        for verb in ("INSERT", "UPDATE", "DELETE", "TRUNCATE", "GRANT", "CREATE", "ALTER", "DROP", "COMMIT"):
            self.assertNotIn(verb, body, verb)
        self.assertEqual(EXPORT["sql_sha256"], C.sql_digest(), "改了 SQL 要同步更新合成导出的 sql_sha256")

    def test_attempt_ref_required_and_must_exist(self):
        rec = copy.deepcopy(SAMPLE)
        del rec["items"]["A1"]["attempt_ref"]
        v, probs = run_export(rec, EXPORT)
        self.assertIsNone(v)
        self.assertTrue(any("A1" in p and "要写 attempt_ref" in p for p in probs), probs)
        rec = copy.deepcopy(SAMPLE)
        rec["items"]["A1"]["attempt_ref"] = "b0b0b0b0-0000-4000-8000-00000000b000"
        self.assertTrue(any("找不到" in p for p in run_export(rec, EXPORT)[1]))
        rec["items"]["A1"]["attempt_ref"] = "not-a-uuid"
        self.assertTrue(any("小写 UUID" in p for p in run_export(rec, EXPORT)[1]))

    def test_attempt_ref_cannot_be_reused(self):
        rec = copy.deepcopy(SAMPLE)
        rec["items"]["A6"]["attempt_ref"] = REF["A1"]     # A1、A6 都期望 independent：复用同一次作答也会“对得上”
        v, probs = run_export(rec, EXPORT)
        self.assertIsNone(v)
        self.assertTrue(any("A6" in p and "复用" in p for p in probs), probs)

    def test_hand_filled_value_must_equal_export(self):
        exp = with_rows(A3={"attempt_evidence_kind": "independent", "hint_level_used": 0, "evidence_kinds": ["independent"]})
        v, probs = run_export(copy.deepcopy(SAMPLE), exp)    # 记录里 A3 手填 hinted、记 pass
        self.assertIsNone(v)
        self.assertTrue(any("A3" in p and "抄错" in p for p in probs), probs)

    def test_current_platform_gap_is_recorded_as_failed(self):
        """spec 第一节第 3 条：按现状 A3 看完讲评课后的重做记成 independent。如实记 fail 时检查器合格、结论不通过"""
        exp = with_rows(A3={"attempt_evidence_kind": "independent", "hint_level_used": 0, "evidence_kinds": ["independent"]})
        rec = copy.deepcopy(SAMPLE)
        rec["items"]["A3"].update(outcome="fail", evidence_kind_actual="independent",
                                  repro="（合成示例）看完讲评课示范 → 再练重做 → 库里记 independent")
        self.assertEqual(run_export(rec, exp, SIGNED), ("failed", []))

    def test_library_inconsistency_is_reported(self):
        for change, words in [({"evidence_kinds": ["independent"]}, "库内不一致"),
                              ({"evidence_kinds": ["hinted", "independent"]}, "库内不一致"),
                              ({"evidence_kinds": []}, "没有这次作答的证据")]:
            v, probs = run_export(copy.deepcopy(SAMPLE), with_rows(A2=change))
            self.assertIsNone(v, change)
            self.assertTrue(any("A2" in p and words in p for p in probs), probs)

    def test_empty_export_kind_cannot_pass(self):
        exp = with_rows(A1={"attempt_evidence_kind": None, "hint_level_used": None, "evidence_kinds": [None]})
        v, probs = run_export(copy.deepcopy(SAMPLE), exp)
        self.assertIsNone(v)
        self.assertTrue(any("没有记下证据情境，不能记 pass" in p for p in probs), probs)
        self.assertTrue(any("evidence_kind_actual 不能填" in p for p in probs), probs)
        rec = copy.deepcopy(SAMPLE)
        rec["items"]["A1"] = {"result": "（合成示例）库里没有记下情境", "outcome": "fail", "attempt_ref": REF["A1"],
                              "repro": "（合成示例）不开提示作答 → 导出情境为空"}
        self.assertEqual(run_export(rec, exp, SIGNED), ("failed", []))

    def test_blocked_and_n_a_need_no_attempt_ref(self):
        rec = copy.deepcopy(SAMPLE)
        rec["items"]["A5"] = {"result": "（合成示例）环境里没有迁移题", "outcome": "blocked", "repro": "（合成示例）找不到不同题目族的新题"}
        self.assertEqual(run_export(rec, EXPORT, SIGNED), ("failed", []))

    def test_export_whitelist_and_header(self):
        cases = [
            (lambda e: e["rows"][0].update(student_id="c0c0c0c0-0000-4000-8000-00000000c000"), "白名单"),
            (lambda e: e["rows"][0].update(response_text="（合成示例）作答原文"), "白名单"),
            (lambda e: e.update(students=["c0c0c0c0-0000-4000-8000-00000000c000"]), "白名单"),
            (lambda e: e.update(sql_sha256="0" * 64), "SHA-256"),
            (lambda e: e.update(environment="production"), "environment"),
            (lambda e: e.update(row_count=99), "row_count"),
            (lambda e: e.update(schema_version="x"), "schema_version"),
            (lambda e: e.update(exported_at="2026-11-26"), "exported_at"),
            (lambda e: e.pop("rows"), "缺字段"),
            (lambda e: e["rows"].append(copy.deepcopy(e["rows"][0])), "attempt_id 重复"),
            (lambda e: e["rows"][0].update(attempt_evidence_kind="assisted"), "attempt_evidence_kind"),
            (lambda e: e["rows"][0].update(hint_level_used=9), "hint_level_used"),
            (lambda e: e["rows"][0].update(environment="13812345678"), "白名单"),
            (lambda e: e.update(environment="13812345678"), "手机号"),
        ]
        for mutate, words in cases:
            exp = copy.deepcopy(EXPORT)
            mutate(exp)
            v, probs = run_export(copy.deepcopy(SAMPLE), exp)
            self.assertIsNone(v, words)
            self.assertTrue(any(words in p for p in probs), (words, probs))

    def test_export_path_rules(self):
        for bad in ["../exp.json", "/tmp/exp.json", "https://example.invalid/exp.json", "exp.yaml"]:
            v, probs = run_export(copy.deepcopy(SAMPLE), EXPORT, path=bad)
            self.assertIsNone(v, bad)
            self.assertTrue(any("只写相对记录文件的 .json 路径" in p for p in probs), (bad, probs))
        v, probs = run_export(copy.deepcopy(SAMPLE), EXPORT, path="missing.json")
        self.assertIsNone(v)
        self.assertTrue(any("读不了导出文件" in p for p in probs), probs)
        with tempfile.TemporaryDirectory() as t:   # 越出记录目录的路径即使指向真实存在的导出也不收
            Path(t, "exp.json").write_text(json.dumps(EXPORT), encoding="utf-8")
            Path(t, "rec").mkdir()
            rep = C.Report()
            self.assertIsNone(C.check_record({**SAMPLE, "evidence_export": "../exp.json"}, CL, ITEMS, DIGEST, rep, base=Path(t, "rec")))
            self.assertTrue(any("只写相对记录文件的 .json 路径" in p for p in rep.problems), rep.problems)
        with tempfile.TemporaryDirectory() as t:
            Path(t, "exp.json").write_text("{不是 JSON", encoding="utf-8")
            rep = C.Report()
            self.assertIsNone(C.check_record({**SAMPLE, "evidence_export": "exp.json"}, CL, ITEMS, DIGEST, rep, base=Path(t)))
            self.assertTrue(any("读不了导出文件" in p for p in rep.problems), rep.problems)


class Verdict(unittest.TestCase):
    def test_unsigned_checklist_is_only_trial(self):
        self.assertEqual(run(all_pass())[0], "trial")

    def test_signed_all_must_pass_passes_even_if_observation_fails(self):
        rec = all_pass()
        rec["items"]["B3"] = {"result": "（合成示例）重复了导入", "outcome": "fail", "repro": "（合成示例）新会话 → 说会了 → 重复导入"}
        self.assertEqual(run(rec, SIGNED)[0], "passed")

    def test_must_blocked_or_fail_or_n_a_fails(self):
        for outcome, extra in [("blocked", {"repro": "（合成示例）环境没起来，无法核对"}), ("fail", {"repro": "（合成示例）出现了答案"}),
                               ("n_a", {"n_a_reason": "（合成示例）这节课没有新题"})]:
            rec = all_pass()
            rec["items"]["C2"] = {"result": "（合成示例）按清单操作", "outcome": outcome, **extra}
            self.assertEqual(run(rec, SIGNED)[0], "failed", outcome)

    def test_signed_all_pass(self):
        self.assertEqual(run(all_pass(), SIGNED)[0], "passed")


if __name__ == "__main__":
    unittest.main()
