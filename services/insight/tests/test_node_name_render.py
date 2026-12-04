"""判断陈述里的节点名（specs/sie-node-name-render），洞察服务一侧：
- 首份报告、周报：模板用 {node_name} 时渲染出节点名；取不到名字的判断只去掉这一句，其余照常（不算渲染失败、不整份阻断，
  用户 2026-12-04 定）；其他渲染失败照旧整份阻断；
- RenderedStatement（explain）：取不到名字时不出陈述；
- 月度计划：只判断能否渲染，{node_name} 用中性替身，不查库（按快照重放结果确定）；
- 不用 {node_name} 的模板：传不传节点名结果逐字一致。
全部是合成数据（规则 8）。"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

from insight import monthly as M
from insight.policy import synthetic_check_config
from insight.render import ClaimForRender, render_statement
from insight.report import ReportClaim, build_first_report
from insight.shared import forbidden_matcher
from insight.weekly import (ObjectiveFacts, WeeklyClaim, build_weekly, sentences_of, synthetic_weekly_check_config,
                            synthetic_weekly_policy)
from support import NODE_A, NODE_B, T0, make_policy

POLICY = make_policy()
FORBID = forbidden_matcher()
NAMED_M = "【占位模板·未审核】{node_name}｜{level}｜{gate}"
NAMED_T = "【占位模板·未审核】迁移｜{node_name}｜{level}"
NAMES = {NODE_A: "合成节点甲", NODE_B: "合成节点乙"}


def cid(i: int) -> str:
    return f"c1a00000-0000-4000-8000-{i:012d}"


def claim(i: int, node: str, key: str = "syn.math.node_mastery", text: str = NAMED_M, gate: str = "execute",
          status: str = "hypothesis") -> ClaimForRender:
    return ClaimForRender(cid(i), key, 1, text, status, node, {"level": "apply", "gate": gate}, 0.5)


# ---------- 首份报告 ----------
def rc(c: ClaimForRender) -> ReportClaim:
    return ReportClaim(c, "aya", "node", ("agent", "student", "guardian"), T0 + timedelta(days=10))


def report(claims, names):
    return build_first_report([rc(c) for c in claims], "student", POLICY, synthetic_check_config(), FORBID, T0, node_names=names)


def texts(res):
    return [s["text"] for sec in res.report["sections"] for s in sec["sentences"]]


def test_report_renders_node_names():
    res = report([claim(1, NODE_A), claim(2, NODE_B, gate="stable", status="established")], NAMES)
    assert res.ok, res.blocked
    assert sorted(texts(res)) == sorted(["【占位模板·未审核】合成节点甲｜apply｜execute", "【占位模板·未审核】合成节点乙｜apply｜stable"])
    assert NODE_A not in str(res.report) and NODE_B not in str(res.report)


def test_report_drops_only_the_sentence_without_a_name():
    res = report([claim(1, NODE_A), claim(2, NODE_B, gate="stable", status="established")], {NODE_A: "合成节点甲"})
    assert res.ok, res.blocked
    assert res.report["claim_ids"] == [cid(1)] and texts(res) == ["【占位模板·未审核】合成节点甲｜apply｜execute"]
    # 一节的判断全都缺名：这一节不出；全部缺名：与没有可见判断相同
    res = report([claim(1, NODE_A), claim(3, NODE_A, key="syn.math.node_transfer", text=NAMED_T, gate="transfer")], {})
    assert not res.ok and res.blocked == ("no_visible_claims",)


def test_report_other_render_failures_still_block():
    """缺的是别的变量（不是节点名）：照旧整份阻断"""
    bad = claim(2, NODE_B, text="【占位模板·未审核】{node_name}｜{missing}")
    res = report([claim(1, NODE_A), bad], NAMES)
    assert not res.ok and "render_failed" in res.blocked


def test_report_without_node_name_templates_is_unchanged():
    plain = [claim(1, NODE_A, text="【占位模板·未审核】{node_id}｜{level}｜{gate}")]
    a = build_first_report([rc(c) for c in plain], "student", POLICY, synthetic_check_config(), FORBID, T0)
    b = report(plain, NAMES)
    assert a == b and texts(a) == [f"【占位模板·未审核】{NODE_A}｜apply｜execute"]


# ---------- 周报 ----------
UTC = timezone.utc
WEEK = date(2026, 9, 28)
NOW = datetime(2026, 10, 1, 8, 0, tzinfo=UTC)
IN_WEEK = datetime(2026, 9, 29, 3, 0, tzinfo=UTC)
FACTS = ObjectiveFacts(session_seconds=5 * 3600 + 59, plan_done=4, plan_skipped=1, practice={"aya": (3600, 18)})


def wc(c: ClaimForRender) -> WeeklyClaim:
    return WeeklyClaim(c, "aya", "node", ("agent", "student", "guardian"), NOW + timedelta(days=10), "inferred", IN_WEEK)


def weekly(claims, names):
    return build_weekly([wc(c) for c in claims], "student", WEEK, POLICY, synthetic_weekly_policy(), synthetic_weekly_check_config(),
                        FORBID, NOW, FACTS, node_names=names)


def test_weekly_renders_names_and_drops_only_nameless():
    both = [claim(1, NODE_A), claim(2, NODE_B, gate="stable", status="established")]
    res = weekly(both, NAMES)
    assert res.report is not None, res
    assert sorted(s["text"] for s in sentences_of(res.report)) == sorted(
        ["【占位模板·未审核】合成节点甲｜apply｜execute", "【占位模板·未审核】合成节点乙｜apply｜stable"])
    res = weekly(both, {NODE_A: "合成节点甲"})
    assert res.report is not None, res
    assert [s["claim_id"] for s in sentences_of(res.report)] == [cid(1)]
    bad = claim(2, NODE_B, gate="stable", status="established", text="【占位模板·未审核】{node_name}｜{missing}")
    res = weekly([claim(1, NODE_A), bad], NAMES)
    assert res.report is None and "render_failed" in res.blocked


# ---------- RenderedStatement（explain 等） ----------
def test_rendered_statement_needs_the_name():
    c = claim(1, NODE_A)
    assert render_statement(c, "moderate", FORBID, node_names=NAMES)["text"] == "【占位模板·未审核】合成节点甲｜apply｜execute"
    assert render_statement(c, "moderate", FORBID) is None
    assert render_statement(c, "moderate", FORBID, node_names={NODE_B: "合成节点乙"}) is None


# ---------- 月度计划 ----------
def test_monthly_renderability_uses_a_standin_and_no_lookup():
    pc = M.PlanClaim(cid(1), "aya", "node", NODE_A, "syn.math.node_mastery", 1, "hypothesis", {"level": "apply", "gate": "execute"},
                     ("agent", "guardian"), "inferred", NOW + timedelta(days=10), IN_WEEK, NAMED_M, None, None)
    assert M._renders(pc, FORBID)
    assert not FORBID(M.NODE_NAME_STANDIN)
