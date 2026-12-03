"""道法覆盖式选题（specs/zhixing-diagnosis-session PR 1）：engine.trace_cover、学科配置与道法合成夹具。纯函数，不连库；全部合成数据（规则 8）。

- 逐个覆盖目标节点（按配置顺序，去重）；答错且同节点还有题、还有余量时出一道确认题，以确认题为准；
- 不追溯前置、不跳过、不出过程题与讲解题；没有题的节点记 no_item；
- 题数或用时（每题预留 adaptive_step_sec）到上限即停；
- 同样输入两次选题序列逐字节相同；历史与规则不一致时 HistoryMismatch。
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest

from learning.diagnosis import engine
from learning.diagnosis.engine import COVER_ALGORITHM_VERSION, TRACES, Done, Params, trace_cover
from learning.diagnosis.profiles import AYA, PROFILES, ZHIXING
from learning.diagnosis.source import DAOFA_FIXTURE, FixtureSource, _Graph, load_fixture

ROOT = Path(__file__).resolve().parents[3]
P8 = Params(item_limit=8, time_budget_sec=2100, process_count=0, explain_count=0, adaptive_step_sec=240)


def graph(items: dict[str, list[str]], targets: list[str], edges: list[tuple[str, str]] = ()) -> _Graph:
    return _Graph(list(edges), items, {9: targets}, "0.1.0")


def run(src, answers: dict[str, str], params: Params = P8, sec: int = 60) -> tuple[list[Done], engine.Trace]:
    """按题号给出结果（correct / incorrect / unclear）作答到结束。"""
    hist: list[Done] = []
    for _ in range(100):
        t = trace_cover(src, 9, hist, params)
        if t.finished or t.next is None:
            return hist, t
        p = t.next
        assert p.kind == "adaptive"
        if p.reason == "no_item":
            hist.append(Done(p.kind, p.node_id, None, p.reason, "no_item"))
            continue
        hist.append(Done(p.kind, p.node_id, p.item_id, p.reason, "answered", answers.get(p.item_id or "", "correct"), sec))
    raise AssertionError("did not finish")


def test_correct_answers_cover_every_target_once():
    src = graph({"A": ["a1", "a2"], "B": ["b1"], "C": ["c1", "c2"]}, ["A", "B", "C"])
    hist, t = run(src, {})
    assert [(h.node_id, h.item_id, h.reason) for h in hist] == [("A", "a1", "target"), ("B", "b1", "target"), ("C", "c1", "target")]
    assert t.finished and t.phase == "done" and not t.limited
    assert t.status == {"A": "pass", "B": "pass", "C": "pass"}
    assert t.break_points == []


def test_incorrect_gets_one_confirm_item_and_confirm_decides():
    src = graph({"A": ["a1", "a2", "a3"], "B": ["b1"]}, ["A", "B"])
    hist, t = run(src, {"a1": "incorrect", "a2": "correct"})
    assert [(h.item_id, h.reason) for h in hist] == [("a1", "target"), ("a2", "confirm"), ("b1", "target")]
    assert t.status["A"] == "pass"
    hist, t = run(src, {"a1": "incorrect", "a2": "incorrect"})
    assert [(h.item_id, h.reason) for h in hist] == [("a1", "target"), ("a2", "confirm"), ("b1", "target")]
    assert t.status["A"] == "fail"


def test_incorrect_without_second_item_is_fail_without_confirm():
    src = graph({"A": ["a1"], "B": ["b1"]}, ["A", "B"])
    hist, t = run(src, {"a1": "incorrect"})
    assert [h.reason for h in hist] == ["target", "target"]
    assert t.status == {"A": "fail", "B": "pass"}


def test_unclear_is_recorded_and_not_confirmed():
    src = graph({"A": ["a1", "a2"], "B": ["b1"]}, ["A", "B"])
    hist, t = run(src, {"a1": "unclear"})
    assert [h.item_id for h in hist] == ["a1", "b1"]
    assert t.status["A"] == "unclear"


def test_node_without_items_is_no_item_and_does_not_count():
    src = graph({"A": ["a1"], "C": ["c1"]}, ["A", "B", "C"])
    hist, t = run(src, {})
    assert [(h.node_id, h.status) for h in hist] == [("A", "answered"), ("B", "no_item"), ("C", "answered")]
    assert t.status["B"] == "no_item" and t.answered == 2


def test_no_prerequisite_tracing_and_no_other_nodes():
    """前置边（即使是强边）也不追溯：只出目标节点的题，答错也不往下走。"""
    src = graph({"A": ["a1"], "P": ["p1"], "B": ["b1"]}, ["A", "B"], edges=[("P", "A")])
    assert src.prereqs("A") == ["P"]
    hist, t = run(src, {"a1": "incorrect"})
    assert {h.node_id for h in hist} == {"A", "B"}
    assert "P" not in t.status and not any(v == "skipped" for v in t.status.values())


def test_duplicate_targets_are_covered_once():
    src = graph({"A": ["a1"], "B": ["b1"]}, ["A", "B", "A"])
    hist, _ = run(src, {})
    assert [h.node_id for h in hist] == ["A", "B"]


def test_item_limit_stops():
    nodes = [f"N{i}" for i in range(12)]
    src = graph({n: [n.lower() + "-1"] for n in nodes}, nodes)
    hist, t = run(src, {})
    assert len(hist) == 8 and t.finished and t.limited
    assert set(t.status) == set(nodes[:8])


def test_time_budget_stops_with_per_item_reserve():
    """每题预留 240 秒：2100 秒最多出 8 题（第 9 题要 2160 秒），即使实际用时很短也按已记用时 + 预留判断。"""
    nodes = [f"N{i}" for i in range(12)]
    src = graph({n: [n.lower() + "-1"] for n in nodes}, nodes)
    hist, t = run(src, {}, params=Params(item_limit=20, time_budget_sec=2100, process_count=0, explain_count=0,
                                          adaptive_step_sec=240), sec=240)
    assert len(hist) == 8 and t.limited
    hist, t = run(src, {}, params=Params(item_limit=20, time_budget_sec=2100, process_count=0, explain_count=0,
                                          adaptive_step_sec=240), sec=100)
    assert len(hist) == 12 and not t.limited


def test_no_room_for_confirm_marks_limited():
    src = graph({"A": ["a1"], "B": ["b1", "b2"], "C": ["c1"]}, ["A", "B", "C"])
    hist, t = run(src, {"b1": "incorrect"}, params=Params(item_limit=2, time_budget_sec=2100, process_count=0, explain_count=0,
                                                          adaptive_step_sec=240))
    assert [h.item_id for h in hist] == ["a1", "b1"]
    assert t.status["B"] == "fail" and t.limited and t.finished


def test_never_plans_process_or_explain():
    src = FixtureSource("test", load_fixture(str(DAOFA_FIXTURE)))
    for answers in ({}, {"synthetic-m3-01": "incorrect", "synthetic-m3-02": "incorrect", "synthetic-m3-03": "incorrect"}):
        hist, t = run(src, answers)
        assert {h.kind for h in hist} == {"adaptive"} and t.phase == "done"


def test_same_input_same_sequence_bytes():
    src = FixtureSource("test", load_fixture(str(DAOFA_FIXTURE)))
    a = run(src, {"synthetic-m3-01": "incorrect"})[0]
    b = run(src, {"synthetic-m3-01": "incorrect"})[0]
    assert json.dumps([h.__dict__ for h in a]).encode() == json.dumps([h.__dict__ for h in b]).encode()


def test_pending_step_and_history_mismatch():
    src = graph({"A": ["a1", "a2"], "B": ["b1"]}, ["A", "B"])
    t = trace_cover(src, 9, [Done("adaptive", "A", "a1", "target", "presented")], P8)
    assert t.pending_index == 0 and not t.finished
    with pytest.raises(engine.HistoryMismatch):
        trace_cover(src, 9, [Done("adaptive", "B", "b1", "target", "answered", "correct", 30)], P8)
    with pytest.raises(engine.HistoryMismatch):
        trace_cover(src, 9, [Done("adaptive", "A", "a1", "target", "answered", "correct", 30),
                             Done("adaptive", "A", "a2", "confirm", "answered", "correct", 30)], P8)


def test_daofa_fixture_walkthrough():
    """合成夹具：参与公共事务两题（可确认）、民族团结无题（no_item）。"""
    src = FixtureSource("test", load_fixture(str(DAOFA_FIXTURE)))
    hist, t = run(src, {"synthetic-m3-01": "incorrect", "synthetic-m3-02": "incorrect"})
    assert [(h.item_id, h.reason) for h in hist] == [("synthetic-m3-01", "target"), ("synthetic-m3-02", "confirm"),
                                                    ("synthetic-m3-03", "target"), ("synthetic-m3-04", "target"), (None, "no_item")]
    assert t.status == {"MORAL.SYN.CITIZEN.PARTICIPATE": "fail", "MORAL.SYN.CULTURE.HERITAGE": "pass",
                        "MORAL.SYN.LAW.MINOR_PROTECT": "pass", "MORAL.SYN.NATION.UNITY": "no_item"}


# ---------- 学科配置 ----------
def test_profiles():
    assert set(PROFILES) == {"aya", "zhixing"}
    assert AYA.trace is engine.trace and AYA.params == Params() and AYA.formats == frozenset({"single", "multi", "fill"})
    assert ZHIXING.trace is trace_cover and TRACES[COVER_ALGORITHM_VERSION] is trace_cover
    assert ZHIXING.params == P8 and ZHIXING.formats == frozenset({"text"})
    assert ZHIXING.algorithm_version == "zhixing-diag-cover@0.1.0" != AYA.algorithm_version


def test_profile_versions_match_content_packs():
    """Rubric 版本与内容版本取自各科合成内容包（知行适配器判分时核对 rubric_version 与内容包一致）。"""
    zx = json.loads((ROOT / "adapters/zhixing/content/pack.json").read_text(encoding="utf-8"))
    assert {i["rubric_version"] for i in zx["items"]} == {ZHIXING.rubric_version}
    assert ZHIXING.content_version == zx["curriculum"]
    aya = json.loads((ROOT / "adapters/aya/content/pack.json").read_text(encoding="utf-8"))
    assert AYA.content_version == aya["curriculum"]


# ---------- 道法合成夹具 ----------
def test_daofa_fixture_items_are_registered_zhixing_items_without_answers():
    doc = load_fixture(str(DAOFA_FIXTURE))
    assert doc["subject"] == "zhixing"
    pack = json.loads((ROOT / "adapters/zhixing/content/pack.json").read_text(encoding="utf-8"))
    ids = {i["id"] for i in pack["items"]}
    for it in doc["items"]:
        assert it["item_id"] in ids
        assert set(it) == {"item_id", "node_id", "format", "stem", "max_length"} and it["format"] == "text"
        assert it["max_length"] == 4000 and "合成" in it["stem"]


def test_daofa_fixture_uses_synthetic_namespace_and_related_edges_only():
    doc = load_fixture(str(DAOFA_FIXTURE))
    nodes = {n["node_id"] for n in doc["nodes"]} | {i["node_id"] for i in doc["items"]}
    assert nodes and all(n.startswith("MORAL.SYN.") for n in nodes)
    assert {e["strength"] for e in doc["edges"]} == {"related"}
    src = FixtureSource("test", doc)
    assert all(src.prereqs(n) == [] for n in nodes)
    assert set(doc["targets"]["9"]) == {n["node_id"] for n in doc["nodes"]}


def test_fixture_loader_rejects_answer_keys():
    doc = load_fixture(str(DAOFA_FIXTURE))
    doc["items"][0]["answer"] = "x"
    p = Path(__file__).with_name("_tmp_daofa_fixture.json")
    try:
        p.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
        with pytest.raises(RuntimeError):
            load_fixture(str(p))
    finally:
        p.unlink(missing_ok=True)


# ---------- 配置与放行 ----------
def test_zhixing_targets_config_both_or_neither():
    from learning.config import Settings
    base = {"LEARNING_SERVICE_TOKEN": "s" * 40, "LEARNING_DATABASE_URL": "postgresql://x", "LEARNING_DIAGNOSIS_PRESENTER": "synthetic",
            "LEARNING_ENV": "test", "LEARNING_DIAGNOSIS_SOURCE": "knowledge", "LEARNING_KNOWLEDGE_URL": "http://127.0.0.1:8790",
            "LEARNING_KNOWLEDGE_TOKEN": "k" * 40, "LEARNING_DIAGNOSIS_TARGETS": '{"9": ["MATH.SYN.QUAD.APPLY"]}',
            "LEARNING_DIAGNOSIS_MAP_VERSION": "0.1.0"}
    s = Settings.from_env(base)
    assert s.diagnosis_targets_zhixing is None and s.diagnosis_map_version_zhixing is None
    s = Settings.from_env({**base, "LEARNING_DIAGNOSIS_TARGETS_ZHIXING": '{"9": ["MORAL.SYN.CITIZEN.PARTICIPATE"]}',
                           "LEARNING_DIAGNOSIS_MAP_VERSION_ZHIXING": "0.2.0"})
    assert s.diagnosis_targets_zhixing == {9: ["MORAL.SYN.CITIZEN.PARTICIPATE"]} and s.diagnosis_map_version_zhixing == "0.2.0"
    for extra in ({"LEARNING_DIAGNOSIS_TARGETS_ZHIXING": '{"9": ["MORAL.SYN.CITIZEN.PARTICIPATE"]}'},
                  {"LEARNING_DIAGNOSIS_MAP_VERSION_ZHIXING": "0.2.0"},
                  {"LEARNING_DIAGNOSIS_TARGETS_ZHIXING": "[]", "LEARNING_DIAGNOSIS_MAP_VERSION_ZHIXING": "0.2.0"},
                  {"LEARNING_DIAGNOSIS_TARGETS_ZHIXING": '{"9": []}', "LEARNING_DIAGNOSIS_MAP_VERSION_ZHIXING": "v2"}):
        with pytest.raises(RuntimeError, match="ZHIXING"):
            Settings.from_env({**base, **extra})


@pytest.mark.parametrize("subject", ["zhixing", "wenli", "echo", "english", ""])
async def test_subject_without_source_is_not_supported(subject):
    """只配了阿鸦的选题来源（knowledge 模式没配道法）：道法与其他学科开始诊断都是 400 SUBJECT_NOT_SUPPORTED，不碰数据库。"""
    from learning.diagnosis.presenter import SyntheticPresenter
    from learning.diagnosis.service import DiagnosisService
    from learning.errors import IngestError

    async def aya_only(grade):
        raise AssertionError("不该取选题来源")

    svc = DiagnosisService(None, None, aya_only, SyntheticPresenter("test"))  # type: ignore[arg-type]
    with pytest.raises(IngestError) as e:
        await svc.start("00000000-0000-4000-8000-000000000001", subject, "00000000-0000-4000-8000-000000000002",
                        "00000000-0000-4000-8000-000000000003")
    assert e.value.status == 400 and e.value.code == "SUBJECT_NOT_SUPPORTED"
