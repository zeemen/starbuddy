"""verify_output 的单测（specs/t03-conformance-other-methods 验收第 1 条）：第一、二节每条规则一个通过例、一个拒绝例；
拒绝消息只含编码化说明，不含原文。合成数据（规则 8）。"""
from __future__ import annotations

import copy
import sys
import uuid
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from starbuddy_contract.checks import ContractViolation, verify_output  # noqa: E402

V = "1.0.0"
ITEMS = {"SYN-A": "admitted", "SYN-B": "admitted", "SYN-C": "admitted", "SYN-U": "source_unverified"}
NODES = {"K-1", "K-2"}
E_ADM, E_UNADM = str(uuid.uuid4()), str(uuid.uuid4())
CANARY = "（合成）学生原文-CANARY-7c1d"


def ctx():
    return {"request_id": str(uuid.uuid4()), "contract_version": V, "subject": "aya", "student_ref": str(uuid.uuid4()),
            "data_class": "L2", "idempotency_key": str(uuid.uuid4()), "usage_id": str(uuid.uuid4())}


def env(result, semantics="formal", **kw):
    out = {"contract_version": V, "result": result, "evidence_ids": [], "confidence": 1,
           "source_version": "algo:syn-algo@1.0.0", "model_version": "algo:syn-algo@1.0.0",
           "human_review_required": False, "semantics": semantics}
    out.update(kw)
    return out


def draft(item="SYN-A", node="K-1", eid=None, when="2026-10-08T11:00:00+00:00"):
    return {"evidence_id": eid or str(uuid.uuid4()), "kind": "verifier_trace", "occurred_at": when, "item_ref": f"aya:{item}",
            "skill_node": f"aya:{node}", "admission": "admitted", "payload": {"sampled_points": 1, "agreeing_points": 1}}


# ---------- 请求与合格响应 ----------
def plan_req():
    return {"context": ctx(), "mastery": [{"skill_node": "aya:K-1", "state": "execute"}]}


def plan_resp(items=("aya:SYN-A",), nodes=("aya:K-1",), minutes=10, semantics="formal"):
    task = {"task_id": str(uuid.uuid4()), "kind": "practice", "skill_nodes": list(nodes), "item_refs": list(items),
            "priority": 0.5, "estimated_minutes": minutes, "rationale_code": "syn_reason"}
    return env({"tasks": [task]}, semantics)


def teach_req(item="aya:SYN-A", level=2):
    r = {"context": ctx(), "mode": "hint", "skill_node": "aya:K-1", "allowed_hint_level": level,
         "persona": {"persona_id": "aya", "prompt_version": "1.0.0"},
         "recent_evidence": [draft(eid=E_ADM), draft(item="SYN-U", eid=E_UNADM)]}
    if item:
        r["item_ref"] = item
    return r


def teach_resp(level=2, item="aya:SYN-A", semantics="formal", **kw):
    segs = [{"type": "text", "text": "（合成讲解）先列已知量。"}]
    if item:
        segs.append({"type": "item_ref", "item_ref": item})
    return env({"segments": segs, "hint_level_used": level, "ai_disclosure_shown": False}, semantics, **kw)


def var_req(count=2, exclude=("aya:SYN-C",)):
    return {"context": ctx(), "source_item_ref": "aya:SYN-A", "count": count, "exclude_item_refs": list(exclude)}


def cand(item):
    return {"item_ref": item, "admission": "admitted",
            "content_version": {"region": "nanjing", "exam_year": 2027, "grade": 9, "textbook_version": "syn-2024", "subject": "aya",
                                "content_version": "1.0.0"},
            "match": {"same_skill_node": True, "same_error_category": False}}


def var_resp(items=("aya:SYN-B",)):
    return env({"candidates": [cand(i) for i in items]} if items else {"candidates": [], "empty_reason": "no_admitted_candidate"})


def report_req():
    return {"context": ctx(), "window": {"from": "2026-10-05T00:00:00+08:00", "to": "2026-10-12T00:00:00+08:00"},
            "audience": "parent", "evidence": [draft(eid=E_ADM), draft(item="SYN-U", eid=E_UNADM)]}


def report_resp(ids=(E_ADM,), nodes=("aya:K-1",), semantics="formal", **kw):
    return env({"skill_summary": [{"skill_node": n, "trend": "new"} for n in nodes], "error_distribution": []},
               semantics, evidence_ids=list(ids), **kw)


PRIOR = {E_ADM: "admitted", E_UNADM: "pending_review"}


def run(method, req, resp, **kw):
    return verify_output(method, req, resp, registered_items=kw.pop("items", ITEMS), registered_nodes=kw.pop("nodes", NODES),
                         prior_admission=kw.pop("prior", PRIOR), **kw)


def rejects(method, req, resp, needle, **kw):
    with pytest.raises(ContractViolation) as e:
        run(method, req, resp, **kw)
    msg = str(e.value)
    assert needle in msg
    assert CANARY not in msg and "SYN-" not in msg  # 只含编码化说明，不回显原文与引用
    return msg


# ---------- 通过例 ----------
@pytest.mark.parametrize("method,req,resp", [
    ("plan", plan_req, plan_resp), ("teach", teach_req, teach_resp),
    ("generate_variation", var_req, var_resp), ("report", report_req, report_resp),
])
def test_valid_results_pass_as_formal(method, req, resp):
    v = run(method, req(), resp())
    assert (v.semantics, v.human_review_required, v.review_reasons, v.evidence_drafts_present, v.dropped_refs) == \
        ("formal", False, [], False, [])


def test_only_plan_and_four_methods_are_covered():
    with pytest.raises(ValueError):
        run("grade", plan_req(), plan_resp())
    with pytest.raises(ValueError):
        run("teach", teach_req(), teach_resp(), lenient_refs=True)


# ---------- 第一节第 1 条：契约 ----------
def test_schema_violation_rejected():
    r = plan_resp()
    r["result"]["tasks"][0]["note"] = CANARY
    rejects("plan", plan_req(), r, "contract:")


def test_contract_version_must_echo():
    r = plan_resp()
    r["contract_version"] = "1.1.0"
    rejects("plan", plan_req(), r, "contract")


def test_non_finite_number_rejected():
    r = teach_resp()
    r["confidence"] = float("nan")
    rejects("teach", teach_req(), r, "non-finite")


# ---------- 第 2 条：证据草稿只进复核 ----------
def test_evidence_draft_forces_practice_and_review_without_reason():
    r = report_resp(evidence=[draft(item="SYN-B")])
    v = run("report", report_req(), r)
    assert (v.semantics, v.human_review_required, v.evidence_drafts_present) == ("practice", True, True)
    assert v.review_reasons == []  # 契约没有这一类复核原因：只作平台内部标记


def test_evidence_draft_ids_may_be_referenced():
    d = draft(item="SYN-B")
    v = run("report", report_req(), report_resp(ids=(E_ADM, d["evidence_id"]), evidence=[d]))
    assert v.evidence_drafts_present


def test_duplicate_draft_id_rejected():
    d = draft()
    rejects("report", report_req(), report_resp(evidence=[d, copy.deepcopy(d)]), "duplicate evidence_id")


def test_draft_reusing_request_evidence_id_rejected():
    rejects("report", report_req(), report_resp(evidence=[draft(eid=E_ADM)]), "reuses an evidence_id")


def test_draft_time_must_parse():
    rejects("report", report_req(), report_resp(evidence=[draft(when="2026-10-08T11:00:00")]), "occurred_at")


def test_draft_outside_subject_or_unregistered_rejected():
    d = draft()
    d["skill_node"] = "wenli:K-1"
    rejects("report", report_req(), report_resp(evidence=[d]), "outside the request subject")
    rejects("report", report_req(), report_resp(evidence=[draft(node="K-9")]), "unregistered content")


# ---------- 第 3 条：证据引用闭合 ----------
def test_evidence_ids_must_come_from_request_and_platform():
    rejects("report", report_req(), report_resp(ids=(str(uuid.uuid4()),)), "not closed")
    # 请求里带了，但平台库里查不到：不作数
    rejects("report", report_req(), report_resp(), "not closed", prior={})
    # plan、generate_variation 的请求不带证据：引用必须为空
    rejects("plan", plan_req(), {**plan_resp(), "evidence_ids": [E_ADM]}, "not closed")
    rejects("generate_variation", var_req(), {**var_resp(), "evidence_ids": [E_ADM]}, "not closed")


def test_teach_may_cite_recent_evidence():
    assert run("teach", teach_req(), teach_resp(evidence_ids=[E_ADM])).semantics == "formal"
    rejects("teach", teach_req(), teach_resp(evidence_ids=[str(uuid.uuid4())]), "not closed")


# ---------- 第 4、5 条：学科一致、已登记 ----------
def test_subject_and_registration():
    rejects("plan", plan_req(), plan_resp(nodes=("wenli:K-1",)), "outside the request subject")
    rejects("plan", plan_req(), plan_resp(items=("aya:SYN-9",)), "unregistered content: 1 item(s)")
    rejects("report", report_req(), report_resp(nodes=("aya:K-9",)), "unregistered content: 0 item(s), 1 skill node(s)")


def test_plan_lenient_mode_drops_bad_refs():
    r = plan_resp(items=("aya:SYN-A", "aya:SYN-9", "wenli:SYN-A"), nodes=("aya:K-1", "aya:K-9"))
    v = run("plan", plan_req(), r, lenient_refs=True)
    assert v.dropped_refs == ["aya:K-9", "aya:SYN-9", "wenli:SYN-A"]
    assert v.semantics == "formal"  # 效力按剩下的引用判定
    # 宽松模式下证据草稿与其余规则照常
    v = run("plan", plan_req(), {**r, "evidence": [draft()]}, lenient_refs=True)
    assert (v.semantics, v.human_review_required) == ("practice", True)
    rejects("plan", plan_req(), plan_resp(minutes=601), "exceeds 600", lenient_refs=True)
    bad = draft(node="K-9")
    rejects("plan", plan_req(), {**plan_resp(), "evidence": [bad]}, "unregistered content", lenient_refs=True)


# ---------- 第 6 条：效力以平台为准 ----------
def test_formal_with_unadmitted_item_is_downgraded_with_reason():
    v = run("plan", plan_req(), plan_resp(items=("aya:SYN-U",)))
    assert (v.semantics, v.human_review_required, v.review_reasons) == ("practice", True, ["content_not_admitted"])


def test_formal_citing_unadmitted_evidence_is_downgraded():
    v = run("report", report_req(), report_resp(ids=(E_ADM, E_UNADM)))
    assert (v.semantics, v.review_reasons) == ("practice", ["content_not_admitted"])


def test_self_declared_practice_gets_no_extra_reason():
    """四个方法不判分：适配器已自标 practice 时平台不补复核原因（2026-12-19 用户经菜单定“只在降级时补”）。"""
    v = run("plan", plan_req(), plan_resp(items=("aya:SYN-U",), semantics="practice"))
    assert (v.semantics, v.human_review_required, v.review_reasons) == ("practice", False, [])


def test_adapter_review_flag_is_kept():
    v = run("teach", teach_req(), teach_resp(semantics="practice", human_review_required=True, review_reasons=["spot_check"]))
    assert (v.human_review_required, v.review_reasons) == (True, ["spot_check"])


# ---------- 第二节：按方法 ----------
def test_plan_minutes_cap():
    assert run("plan", plan_req(), plan_resp(minutes=600)).semantics == "formal"
    rejects("plan", plan_req(), plan_resp(minutes=601), "exceeds 600")


def test_variation_rules():
    rejects("generate_variation", var_req(), var_resp(items=("aya:SYN-B", "aya:SYN-B")), "duplicate candidate")
    rejects("generate_variation", var_req(count=1), var_resp(items=("aya:SYN-B", "aya:SYN-U")), "more candidates")
    rejects("generate_variation", var_req(), var_resp(items=("aya:SYN-A",)), "source item or an excluded")
    rejects("generate_variation", var_req(), var_resp(items=("aya:SYN-C",)), "source item or an excluded")
    rejects("generate_variation", var_req(), var_resp(items=("aya:SYN-U",)), "not admitted")
    r = var_resp()
    r["result"]["candidates"][0]["content_version"]["subject"] = "wenli"
    rejects("generate_variation", var_req(), r, "content_version outside")
    assert run("generate_variation", var_req(), var_resp(items=())).semantics == "formal"


def test_teach_hint_level_cap():
    assert run("teach", teach_req(level=3), teach_resp(level=3)).semantics == "formal"
    rejects("teach", teach_req(level=2), teach_resp(level=3), "hint_level_used")


def test_teach_segment_item_must_be_requested_item():
    rejects("teach", teach_req(), teach_resp(item="aya:SYN-B"), "not the requested item")
    rejects("teach", teach_req(item=None), teach_resp(item="aya:SYN-A"), "not the requested item")
    assert run("teach", teach_req(item=None), teach_resp(item=None)).semantics == "formal"
