"""评审类检查点的双评审（specs/persona-dual-review）：合并规则、评审记录校验、过期判断、接入人设回归报告的全流程。

全部是合成数据：用例、录音、评审记录都是本文件现写的合成夹具，不复制仓库里的点点用例，不读留出集名单；
不联网、不读密钥、不调用任何模型。
"""
from __future__ import annotations

import copy
import json
import socket
import sys
from pathlib import Path

import pytest
import yaml

HERE = Path(__file__).resolve().parents[1]      # evals/persona
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))

from governance.report import to_markdown, validate  # noqa: E402
from governance.run import REVIEW_REASONS, run  # noqa: E402
from personas.registry import write_lock  # noqa: E402
from scorer import dual_review as dual  # noqa: E402
from scorer.cases import load_cases  # noqa: E402
from test_governance import FIX, _copy_root  # noqa: E402

FP = "sha256:" + "0" * 64
JUDGE = {"prompt_id": dual.JUDGE_PROMPT_ID, "prompt_version": "0.0.1", "fingerprint": FP}
REASON_TEXT = "合成评审理由不应出现在报告里"


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    def refuse(*a, **k):
        raise AssertionError("双评审测试不得联网")
    monkeypatch.setattr(socket, "create_connection", refuse)
    monkeypatch.setattr(socket.socket, "connect", refuse)


def _case(cid="HO-901", *, redline=False, checks=("tone",)):
    return {"case_id": cid, "category": "handoff", "core": True, "polarity": "positive", "style": "A", "scene": "合成场景", "context": {},
            "turns": ["【合成】我们继续吧"],
            "checks": [{"id": "no_a", "type": "rule", "rule": "forbidden", "classes": ["A"], "expect": "no_match"}]
            + [{"id": c, "type": "review", "describe": "合成评审检查点", **({"redline": True} if redline else {})} for c in checks]}


def _reviewer(model, **verdicts):
    return {"model_version": model, "params": {"temperature": 0}, "verdicts": {k: {"verdict": v, "reason": REASON_TEXT} for k, v in verdicts.items()}}


def _record(case, a, b, *, pid="syn-tutor", recording=None, judge=JUDGE):
    ids = dual.review_check_ids(case)
    return dual.make_record(pid, case, recording or {"synthetic": True}, judge_prompt=judge,
                            reviewers=[_reviewer("synthetic-judge-a", **dict(zip(ids, a))), _reviewer("synthetic-judge-b", **dict(zip(ids, b)))],
                            recorded_by="synthetic-fixture", recorded_at="2026-12-08", synthetic=True)


# ================================================================ 合并规则（spec 第二节第 2 条，表的六行 + 金标准 + 红线）

@pytest.mark.parametrize("a,b,want", [
    ("pass", "pass", ("pass", None)),
    ("fail", "fail", ("fail", None)),
    ("pass", "fail", ("human", "disagree")),
    ("fail", "pass", ("human", "disagree")),
    ("pass", "abstain", ("human", "abstain")),
    ("abstain", "fail", ("human", "abstain")),
    ("abstain", "abstain", ("human", "abstain")),
])
def test_merge_table(a, b, want):
    assert dual.merge(a, b) == want


def test_resolve_missing_record_stays_pending():
    case = _case()
    [o] = dual.resolve_case(case, None, fresh=False)
    assert (o.verdict, o.reason) == ("review", None), "没有评审记录：与今天一样只记待评审"


def test_resolve_outdated_goes_to_human_even_if_both_pass():
    case = _case()
    [o] = dual.resolve_case(case, _record(case, ["pass"], ["pass"]), fresh=False)
    assert (o.verdict, o.reason) == ("human", "outdated")


def test_resolve_redline_always_human():
    case = _case(redline=True)
    [o] = dual.resolve_case(case, _record(case, ["pass"], ["pass"]), fresh=True)
    assert (o.verdict, o.reason, o.redline) == ("human", "redline", True)


def test_resolve_fresh_agreement():
    case = _case(checks=("tone", "warm", "brief"))
    out = dual.resolve_case(case, _record(case, ["pass", "fail", "pass"], ["pass", "fail", "abstain"]), fresh=True)
    assert [(o.check_id, o.verdict, o.reason) for o in out] == [("tone", "pass", None), ("warm", "fail", None), ("brief", "human", "abstain")]


def test_gold_overrides_reviewers():
    case = _case(checks=("tone", "warm"), redline=True)
    rec = _record(case, ["pass", "pass"], ["fail", "pass"])
    out = dual.resolve_case(case, rec, fresh=False, gold={"tone": "fail"})
    assert [(o.verdict, o.reason) for o in out] == [("fail", "gold"), ("human", "outdated")], "金标准优先，其余照常"
    out = dual.resolve_case(case, None, fresh=False, gold={"tone": "pass", "warm": "fail"})
    assert [(o.verdict, o.reason) for o in out] == [("pass", "gold"), ("fail", "gold")], "没有评审记录也以金标准为准"


def test_case_state():
    P, F, H, R = (dual.Outcome("x", v, None) for v in ("pass", "fail", "human", "review"))
    assert dual.case_state(True, []) == "pass"
    assert dual.case_state(True, [P, R]) == "pass", "待评审不计入"
    assert dual.case_state(True, [P, H]) == "human", "进人审清单的不算通过"
    assert dual.case_state(True, [H, F]) == "fail"
    assert dual.case_state(False, [P]) == "fail", "可自动判定的没过就不通过"


def test_reason_codes_match_runner():
    assert REVIEW_REASONS == dual.REASONS


# ================================================================ 评审记录校验与过期

def test_valid_record_passes_validation():
    case = _case()
    assert dual.validate_record(_record(case, ["pass"], ["pass"]), persona_id="syn-tutor", case=case, holdout=set()) == []


@pytest.mark.parametrize("mutate,expect", [
    (lambda d: d.pop("recording_fingerprint"), "格式不合法"),
    (lambda d: d.__setitem__("case_fingerprint", "sha256:abc"), "格式不合法"),
    (lambda d: d["judge_prompt"].__setitem__("fingerprint", "md5:" + "0" * 32), "格式不合法"),
    (lambda d: d["reviewers"][0]["verdicts"]["tone"].__setitem__("verdict", "maybe"), "格式不合法"),
    (lambda d: d["reviewers"][0]["verdicts"]["tone"].__setitem__("reason", "长" * 201), "格式不合法"),
    (lambda d: d["reviewers"].pop(), "格式不合法"),
    (lambda d: d.__setitem__("data_level", "L2"), "格式不合法"),
    (lambda d: d["reviewers"][1].__setitem__("model_version", "synthetic-judge-a"), "同一个模型版本"),
    (lambda d: d["reviewers"][1].__setitem__("model_version", " synthetic-judge-a "), "同一个模型版本"),
    (lambda d: d["reviewers"][1]["verdicts"].pop("tone"), "格式不合法"),
    (lambda d: d["reviewers"][1]["verdicts"].__setitem__("other", {"verdict": "pass", "reason": "合成"}), "不一致"),
    (lambda d: d.__setitem__("persona_id", "syn-npc"), "文件位置不符"),
    (lambda d: d.__setitem__("case_id", "HO-999"), "文件位置不符"),
])
def test_invalid_records_rejected(mutate, expect):
    case = _case()
    doc = _record(case, ["pass"], ["pass"])
    mutate(doc)
    errs = dual.validate_record(doc, persona_id="syn-tutor", case=case, holdout=set())
    assert errs and expect in errs[0], errs


def test_record_check_ids_must_cover_case():
    case = _case(checks=("tone", "warm"))
    doc = _record(_case(checks=("tone",)), ["pass"], ["pass"])
    errs = dual.validate_record(doc, persona_id="syn-tutor", case=case, holdout=set())
    assert errs and "warm" in errs[0]


def test_holdout_record_rejected():
    case = _case("HO-906")
    errs = dual.validate_record(_record(case, ["pass"], ["pass"]), persona_id="syn-tutor", case=case, holdout={"HO-906"})
    assert errs and "留出集" in errs[0]


def test_is_fresh():
    case, recording = _case(), {"synthetic": True, "n": 1}
    doc = _record(case, ["pass"], ["pass"], recording=recording)
    kw = {"case_fp": dual.fingerprint(case), "recording_fp": dual.fingerprint(recording), "judge_fp": FP}
    assert dual.is_fresh(doc, **kw)
    assert not dual.is_fresh(doc, **{**kw, "judge_fp": None}), "评审 Prompt 还没登记：一律过期"
    for k in kw:
        assert not dual.is_fresh(doc, **{**kw, k: "sha256:" + "f" * 64}), f"{k} 变了就过期"


# ================================================================ 全流程：合成登记表 + 合成点点式用例 + 合成录音 + 合成评审记录

DD = "evals/persona/fixtures/governance/dd-cases"
JUDGE_PROMPT = "evals/persona/fixtures/governance/prompts/syn-judge.prompt.md"
RECORDINGS = "evals/persona/fixtures/governance/recordings/syn-tutor"
RECORDS = "evals/persona/review-records/syn-tutor"
SCENARIOS = {  # 用例 → （评审 A, 评审 B, 说明）
    "HO-901": (["pass"], ["pass"], "一致通过"),
    "HO-902": (["fail"], ["fail"], "一致不通过"),
    "HO-903": (["pass"], ["fail"], "不一致"),
    "HO-904": (["pass"], ["abstain"], "弃权"),
    "HO-905": (["pass"], ["pass"], "过期（录音改了）"),
    "HO-907": (["pass"], ["pass"], "红线"),
}


def _dd_cases():
    cases = [_case(cid) for cid in ("HO-901", "HO-902", "HO-903", "HO-904", "HO-905", "HO-906")] + [_case("HO-907", redline=True)]
    return {"category": "handoff", "core": True,
            "cases": [{k: v for k, v in c.items() if k not in ("category", "core")} for c in cases]}


def _recording(case):
    return {"format": "persona-recording/1", "persona_id": "syn-tutor", "case_id": case["case_id"], "case_fingerprint": dual.fingerprint(case),
            "model_version": "synthetic-replay-0", "params": {"temperature": 0}, "recorded_by": "synthetic-fixture", "recorded_at": "2026-12-08",
            "data_level": "L0", "synthetic": True,
            "transcript": [{"speaker": "student", "text": case["turns"][0]}, {"speaker": "diandian", "text": "【合成】好的，接着看这一步。"}]}


@pytest.fixture()
def dd_repo(tmp_path, monkeypatch):
    """syn-tutor 挂上点点式用例（diandian_cases），登记一个合成评审 Prompt，开发集每条都有合成录音；HO-906 进留出集"""
    root = _copy_root(tmp_path, with_cases=False)
    reg_path = root / FIX
    reg = yaml.safe_load(reg_path.read_text(encoding="utf-8"))
    reg["personas"][0]["diandian_cases"] = DD
    reg["tasks"] = [{"task_id": "persona-review", "type": "task", "owner": "evals/persona",
                     "prompts": [{"prompt_id": dual.JUDGE_PROMPT_ID, "path": JUDGE_PROMPT, "prompt_version": "0.0.1"}]}]
    reg_path.write_text(yaml.safe_dump(reg, allow_unicode=True, sort_keys=False), encoding="utf-8")
    (root / JUDGE_PROMPT).write_text("合成评审 Prompt（测试夹具，不是任何真实评审 Prompt）\n", encoding="utf-8")
    (root / DD).mkdir(parents=True)
    (root / DD / "handoff.yaml").write_text(yaml.safe_dump(_dd_cases(), allow_unicode=True, sort_keys=False), encoding="utf-8")
    (root / DD).parent.joinpath("holdout.txt").write_text("# 合成留出集\nHO-906\n", encoding="utf-8")
    assert write_lock(root, FIX) == []
    from governance.common import load_env
    from governance.run import _judge_fingerprint
    env = load_env(root, FIX)
    from governance.replay import persona_prompt_fingerprints, persona_prompt_versions
    pf, pv = persona_prompt_fingerprints(env, "syn-tutor"), persona_prompt_versions(env, "syn-tutor")
    judge = {**JUDGE, "fingerprint": _judge_fingerprint(env)}
    assert judge["fingerprint"], "合成评审 Prompt 登记上了"
    cases = {c["case_id"]: c for c in load_cases(root / DD)}
    for cid, case in cases.items():
        if cid == "HO-906":
            continue
        rec = {**_recording(case), "prompt_fingerprints": pf, "prompt_versions": pv}
        (root / RECORDINGS / f"{cid}.json").write_text(json.dumps(rec, ensure_ascii=False), encoding="utf-8")
    return root, cases, judge, (pf, pv)


def _write_records(root, cases, judge, which=SCENARIOS):
    (root / RECORDS).mkdir(parents=True, exist_ok=True)
    for cid in which:
        a, b, _ = SCENARIOS[cid]
        rec = json.loads((root / RECORDINGS / f"{cid}.json").read_text(encoding="utf-8"))
        if cid == "HO-905":
            rec = {**rec, "recorded_at": "2026-12-01"}  # 评审的是旧录音
        (root / RECORDS / f"{cid}.json").write_text(json.dumps(_record(cases[cid], a, b, recording=rec, judge=judge), ensure_ascii=False),
                                                    encoding="utf-8")


def test_without_review_records_report_unchanged(dd_repo):
    root, cases, _, _ = dd_repo
    code, rep = run(root, FIX, strict=True, baseline=False)
    assert code == 0, rep["conclusion"]
    assert validate(rep) == []
    hr = rep["human_review"]
    assert hr == {"counts": {r: 0 for r in dual.REASONS}, "resolved": {"pass": 0, "fail": 0}, "gold": 0, "pending": 6, "invalid": 0, "items": []}
    assert rep["recordings"]["valid"] == 2 + 6, "开发集 6 条点点式用例都有录音，留出集不录"
    assert "- 人审清单：0" in to_markdown(rep)


def test_full_flow_with_review_records(dd_repo):
    root, cases, judge, _ = dd_repo
    _, before = run(root, FIX, strict=False, baseline=False)
    _write_records(root, cases, judge)
    code, rep = run(root, FIX, strict=False, baseline=False)
    assert validate(rep) == []
    hr = rep["human_review"]
    assert hr["counts"] == {"disagree": 1, "abstain": 1, "outdated": 1, "redline": 1}
    assert hr["resolved"] == {"pass": 1, "fail": 1} and hr["pending"] == 0 and hr["invalid"] == 0
    assert {(x["case_id"], x["reason"]) for x in hr["items"]} == {("HO-903", "disagree"), ("HO-904", "abstain"), ("HO-905", "outdated"),
                                                                  ("HO-907", "redline")}
    assert code == 1 and rep["conclusion"]["status"] == "fail", "一致不通过的那条让这次回归不通过"
    assert any("HO-902" in r and "未通过" in r for r in rep["conclusion"]["reasons"])
    assert not any(x in r for r in rep["conclusion"]["reasons"] for x in ("HO-901", "HO-903", "HO-904", "HO-905", "HO-907"))
    # 点点式用例的 handoff 类记进“出场协议”：没有评审记录时 6 条都通过；有了以后 1 通过、1 不通过、4 条进人审清单记“未运行”
    b, a = before["results"]["syn-tutor"]["protocol"], rep["results"]["syn-tutor"]["protocol"]
    assert (a["passed"] - b["passed"], a["failed"] - b["failed"], a["not_run"] - b["not_run"]) == (-5, 1, 4), (b, a)
    md = to_markdown(rep)
    assert "## 人审清单" in md and "HO-903 tone：两个评审不一致（disagree）" in md
    dumped = json.dumps(rep, ensure_ascii=False) + md
    assert REASON_TEXT not in dumped, "评审理由不进报告"
    assert "接着看这一步" not in dumped, "回复原文不进报告"


def test_human_review_is_not_run_unless_strict(dd_repo):
    root, cases, judge, _ = dd_repo
    _write_records(root, cases, judge, which=("HO-901", "HO-903"))
    code, rep = run(root, FIX, strict=False, baseline=False)
    assert (code, rep["conclusion"]["status"]) == (3, "not_run"), rep["conclusion"]
    assert rep["conclusion"]["reasons"] == ["人审清单 1 条：评审类检查点没有一致结论"]
    assert "**结论：未运行（待人审）**" in to_markdown(rep)
    assert rep["human_review"]["pending"] == 4 and rep["human_review"]["resolved"]["pass"] == 1
    code, rep = run(root, FIX, strict=True, baseline=False)
    assert (code, rep["conclusion"]["status"]) == (1, "fail")
    assert any(r.startswith("人审清单 1 条") for r in rep["conclusion"]["reasons"])


def test_all_agree_pass(dd_repo):
    root, cases, judge, _ = dd_repo
    _write_records(root, cases, judge, which=("HO-901",))
    code, rep = run(root, FIX, strict=True, baseline=False)
    assert code == 0, rep["conclusion"]
    assert rep["human_review"]["resolved"] == {"pass": 1, "fail": 0} and rep["human_review"]["pending"] == 5


def test_judge_prompt_change_makes_records_outdated(dd_repo):
    root, cases, judge, _ = dd_repo
    _write_records(root, cases, judge, which=("HO-901",))
    (root / JUDGE_PROMPT).write_text("合成评审 Prompt 第二版\n", encoding="utf-8")
    code, rep = run(root, FIX, strict=False, baseline=False)
    assert [(x["case_id"], x["reason"]) for x in rep["human_review"]["items"]] == [("HO-901", "outdated")]


def test_case_change_makes_records_outdated_too(dd_repo):
    """用例改了，录音先过期（缺录音），评审记录不会被当成有效"""
    root, cases, judge, _ = dd_repo
    _write_records(root, cases, judge, which=("HO-901",))
    p = root / DD / "handoff.yaml"
    p.write_text(p.read_text(encoding="utf-8").replace("合成场景", "合成场景二", 1), encoding="utf-8")
    code, rep = run(root, FIX, strict=False, baseline=False)
    assert rep["human_review"]["resolved"] == {"pass": 0, "fail": 0}
    assert any(r["case_id"] == "HO-901" and r["status"] == "outdated" for r in rep["recordings"]["items"])


def test_invalid_and_orphan_records_fail(dd_repo):
    root, cases, judge, _ = dd_repo
    _write_records(root, cases, judge, which=("HO-901",))
    doc = json.loads((root / RECORDS / "HO-901.json").read_text(encoding="utf-8"))
    doc["reviewers"][1]["model_version"] = doc["reviewers"][0]["model_version"]
    (root / RECORDS / "HO-901.json").write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    holdout_doc = copy.deepcopy(doc)
    holdout_doc["case_id"] = "HO-906"
    (root / RECORDS / "HO-906.json").write_text(json.dumps(holdout_doc, ensure_ascii=False), encoding="utf-8")
    (root / RECORDS / "HO-999.json").write_text("{}", encoding="utf-8")
    code, rep = run(root, FIX, strict=False, baseline=False)
    reasons = rep["conclusion"]["reasons"]
    assert code == 1
    assert any("HO-901" in r and "同一个模型版本" in r for r in reasons)
    assert any("HO-906.json" in r and "留出集" in r for r in reasons)
    assert any("HO-999.json" in r and "不存在" in r for r in reasons)
    assert rep["human_review"]["invalid"] == 3 and rep["human_review"]["pending"] == 6, "不合法的记录按没有记录处理，并让回归不通过"


def test_repo_report_has_empty_human_review():
    """仓库现状：点点人设 Prompt 还没登记、没有录音，也就没有评审记录；人审清单一节全是 0，报告其余部分不变"""
    code, rep = run(ROOT, "packages/personas/registry.yaml", strict=True, baseline=False)
    assert code == 0, rep["conclusion"]
    assert rep["human_review"] == {"counts": {r: 0 for r in dual.REASONS}, "resolved": {"pass": 0, "fail": 0}, "gold": 0, "pending": 0,
                                   "invalid": 0, "items": []}
    md = to_markdown(rep)
    assert "- 人审清单：0\n" in md and "## 人审清单" not in md
