"""判断陈述显示节点名（specs/statement-node-names）：洞察服务调用点的纯函数测试（不连库；合成数据）。

- 首份报告、周报：带名称时句子是名称、不是编码；缺名（查不到、名称命中禁用推断词表）的句子跳过，记 skipped_names，
  不记 render_failed、不整份阻断；全部缺名时是 no_visible_claims；其他渲染失败照旧整份阻断；一致性与禁用推断检查通过；
- render_statement、names_wanted：只为“对象是节点、模板用了 {node_name}”的判断取名；
- 月度计划：资格判断不看名称（节点判断用占位名检查模板其余部分），对账等非节点判断不代入名称。
渲染规则与名称校验本身的用例在 services/learning/tests/test_mastery_node_names.py（唯一实现）。
"""
from __future__ import annotations

from datetime import date, datetime, timedelta, timezone

from insight import monthly as M
from insight.policy import synthetic_check_config
from insight.render import ClaimForRender, names_wanted, render_statement
from insight.report import ReportClaim, build_first_report
from insight.shared import forbidden_matcher
from insight.weekly import ObjectiveFacts, WeeklyClaim, build_weekly, synthetic_weekly_check_config, synthetic_weekly_policy
from support import NODE_A, NODE_B, T0, make_policy

POLICY = make_policy()
FORBID = forbidden_matcher()
NAMED = "【占位模板·节点名】{node_name}｜{level}｜{gate}"
CODED = "【占位模板·未审核】迁移｜{node_id}｜{level}"
NAME_A = "（合成）节点 A"
NAMES = {NODE_A: NAME_A}


def cid(i: int) -> str:
    return f"c1a00000-0000-4000-8000-{i:012d}"


def claim(i: int, node: str, text: str, key: str = "syn.math.node_mastery", gate: str = "execute", status: str = "hypothesis") -> ClaimForRender:
    return ClaimForRender(cid(i), key, 1, text, status, node, {"level": "apply", "gate": gate}, 0.5)


def rc(i: int, node: str, text: str = NAMED, **kw) -> ReportClaim:
    return ReportClaim(claim(i, node, text, **kw), "aya", "node", ("agent", "student", "guardian"), T0 + timedelta(days=10))


def texts(report) -> list[str]:
    return [s["text"] for sec in report["sections"] for s in sec["sentences"]]


# ---------- 首份报告 ----------
def test_report_shows_names_and_skips_nameless():
    claims = [rc(1, NODE_A), rc(2, NODE_B), rc(3, NODE_B, CODED, key="syn.math.node_transfer", gate="transfer")]
    for audience in ("student", "guardian"):
        res = build_first_report(claims, audience, POLICY, synthetic_check_config(), FORBID, T0, NAMES)
        assert res.ok, res.blocked
        assert res.skipped_names == 1 and "render_failed" not in res.blocked
        assert texts(res.report) == [f"【占位模板·节点名】{NAME_A}｜apply｜execute", f"【占位模板·未审核】迁移｜{NODE_B}｜apply"]
        assert res.report["claim_ids"] == [cid(1), cid(3)] and res.report["check"] == "passed"


def test_report_all_nameless_is_no_visible_claims():
    res = build_first_report([rc(1, NODE_A), rc(2, NODE_B)], "student", POLICY, synthetic_check_config(), FORBID, T0, {})
    assert res.blocked == ("no_visible_claims",) and res.skipped_names == 2
    res = build_first_report([rc(1, NODE_A)], "student", POLICY, synthetic_check_config(), FORBID, T0)   # 没传名称表
    assert res.blocked == ("no_visible_claims",) and res.skipped_names == 1


def test_report_forbidden_name_is_skipped_not_blocking():
    names = {NODE_A: "（合成）青春期的焦虑", NODE_B: "（合成）节点 B"}
    res = build_first_report([rc(1, NODE_A), rc(2, NODE_B)], "student", POLICY, synthetic_check_config(), FORBID, T0, names)
    assert res.ok and res.skipped_names == 1
    assert texts(res.report) == ["【占位模板·节点名】（合成）节点 B｜apply｜execute"]


def test_report_other_render_failures_still_block_whole_report():
    bad = rc(2, NODE_B, "【占位模板·节点名】{node_name}｜{missing_var}")
    res = build_first_report([rc(1, NODE_A), bad], "student", POLICY, synthetic_check_config(), FORBID, T0,
                             {**NAMES, NODE_B: "（合成）节点 B"})
    assert not res.ok and "render_failed" in res.blocked


def test_report_is_deterministic_given_names():
    claims = [rc(1, NODE_A), rc(2, NODE_B)]
    a = build_first_report(claims, "guardian", POLICY, synthetic_check_config(), FORBID, T0, NAMES)
    b = build_first_report(list(reversed(claims)), "guardian", POLICY, synthetic_check_config(), FORBID, T0, dict(NAMES))
    assert a.report == b.report


# ---------- 周报 ----------
WEEK = date(2026, 9, 28)
NOW = datetime(2026, 10, 1, 8, 0, tzinfo=timezone.utc)
FACTS = ObjectiveFacts(session_seconds=3600, plan_done=1, plan_skipped=0, practice={"aya": (600, 3)})


def wc(i: int, node: str) -> WeeklyClaim:
    return WeeklyClaim(claim(i, node, NAMED), "aya", "node", ("agent", "student", "guardian"), NOW + timedelta(days=10), "inferred",
                       datetime(2026, 9, 29, 3, 0, tzinfo=timezone.utc))


def test_weekly_shows_names_and_skips_nameless():
    for audience in ("student", "guardian"):
        res = build_weekly([wc(1, NODE_A), wc(2, NODE_B)], audience, WEEK, POLICY, synthetic_weekly_policy(),
                           synthetic_weekly_check_config(), FORBID, NOW, FACTS, NAMES)
        assert res.ok, res.blocked
        assert res.skipped_names == 1
        assert texts(res.report) == [f"【占位模板·节点名】{NAME_A}｜apply｜execute"]
        assert all("{" not in t and "}" not in t for t in texts(res.report))   # 0036 句子守卫拒花括号


def test_weekly_all_nameless_is_empty():
    res = build_weekly([wc(1, NODE_A)], "student", WEEK, POLICY, synthetic_weekly_policy(), synthetic_weekly_check_config(), FORBID, NOW,
                       FACTS, {})
    assert res.empty and res.skipped_names == 1


# ---------- explain 的渲染与取名范围 ----------
def test_render_statement_uses_names():
    st = render_statement(claim(1, NODE_A, NAMED), "moderate", FORBID, NAMES)
    assert st is not None and st["text"] == f"【占位模板·节点名】{NAME_A}｜apply｜execute"
    assert render_statement(claim(1, NODE_B, NAMED), "moderate", FORBID, NAMES) is None
    assert render_statement(claim(1, NODE_B, NAMED), "moderate", FORBID) is None


def test_names_wanted_only_for_node_claims_using_node_name():
    wanted = names_wanted([("aya", "node", NODE_A, NAMED), ("aya", "node", NODE_B, CODED), ("aya", "exam", "e-1", NAMED),
                           ("aya", "metric", "m.x", NAMED), (None, "node", "MATH.SYN.EQ.X", NAMED), ("aya", "node", NODE_A, None)])
    assert wanted == [("aya", NODE_A), (None, "MATH.SYN.EQ.X")]


# ---------- 月度计划 ----------
def plan_claim(target_type: str, text: str, target: str = NODE_A) -> M.PlanClaim:
    return M.PlanClaim(cid(9), "aya", target_type, target, "syn.math.node_mastery", 1, "hypothesis", {"level": "apply", "gate": "execute"},
                       ("agent", "student", "guardian"), "inferred", NOW + timedelta(days=30), NOW - timedelta(days=1), text)


def test_monthly_eligibility_does_not_depend_on_names():
    assert M._renders(plan_claim("node", NAMED), FORBID)                       # 节点判断：占位名代入，资格不看地图里的名称
    assert not M._renders(plan_claim("node", "【占位模板·节点名】{node_name}｜{missing_var}"), FORBID)   # 其余规则照常
    assert not M._renders(plan_claim("exam", "【占位模板·未审核】对账｜{node_name}", target="e-1"), FORBID)  # 非节点判断不代入名称
    assert M.NAME_PLACEHOLDER and not FORBID(M.NAME_PLACEHOLDER)
