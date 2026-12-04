"""判断陈述显示节点名（specs/statement-node-names）：渲染规则 {node_name}、名称校验、取名口径（假连接）与档案页编译的纯函数测试。

- 合成节点的判断渲染出节点名，不出现编码；查不到、校验不过、命中禁用推断词表时这一句不渲染（不退回编码）；
- {node_id} / {target_id} 仍是编码（现有模板逐字节不变）；value 里的同名键不能冒充节点名；
- 档案页：编译与读取用名称渲染，缺名的判断不作陈述；摘要只对用了 {node_name} 的判断记名称（其余与以前逐字节相同）；
- 带名称的陈述跑陈述—判断一致性检查（check_page）通过。
库上的取名（已发布 / active / 学科）在 test_mastery_profile_db.py；与 BFF 取名口径的跨语言比对在 test_node_names_bff_parity.py。
全部合成数据（规则 8）。
"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone

from learning.mastery import consistency
from learning.mastery import profile as PF
from learning.mastery.consistency import default_forbidden_matcher
from learning.mastery.node_names import MAX_NAME, NODE_NAMES_SQL, display_name, fetch_node_names
from learning.mastery.render import node_name_missing, render_text, uses_node_name

FORBID = default_forbidden_matcher()
NODE = "MATH.SYN.T1.N1"
NAME = "（合成）节点一"
NAMES = {NODE: NAME}
TPL = "「{node_name}」：（合成）掌握情况已更新。"
CFG = PF.synthetic_profile_config()
T = datetime(2026, 12, 4, 8, 0, tzinfo=timezone.utc)


# ---------- 渲染规则 ----------
def test_node_name_renders_name_not_code():
    text = render_text(TPL, NODE, {"level": "apply", "gate": "stable"}, FORBID, NAMES)
    assert text == f"「{NAME}」：（合成）掌握情况已更新。"
    assert NODE not in text


def test_node_name_with_codes_in_same_template():
    assert render_text("{node_name}｜{gate}", NODE, {"gate": "stable"}, FORBID, NAMES) == f"{NAME}｜stable"


def test_missing_or_unusable_name_does_not_render():
    v = {"gate": "stable"}
    assert render_text(TPL, NODE, v, FORBID) is None                                   # 没传名称表
    assert render_text(TPL, NODE, v, FORBID, {}) is None                               # 查不到
    assert render_text(TPL, NODE, v, FORBID, {"MATH.SYN.T1.N2": NAME}) is None         # 别的节点的名称
    assert render_text(TPL, NODE, v, FORBID, {NODE: "   "}) is None                    # 空白
    assert render_text(TPL, NODE, v, FORBID, {NODE: "（合成）{gate}"}) is None          # 花括号（不会再被当变量）
    assert render_text(TPL, NODE, v, FORBID, {NODE: "（合成）节点​一"}) is None     # 零宽字符
    assert render_text(TPL, NODE, v, FORBID, {NODE: "（合成）节点\n一"}) is None         # 换行
    assert render_text(TPL, NODE, v, FORBID, {NODE: "（合成）青春期的焦虑"}) is None      # 名称命中禁用推断词表
    assert render_text(TPL, NODE, v, FORBID, {NODE: "甲" * (MAX_NAME + 1)}) is None     # 超过节点名上限
    assert render_text("x" * 290 + "{node_name}", NODE, v, FORBID, {NODE: "甲" * 11}) is None  # 代入后超 300 字
    assert render_text("x" * 290 + "{node_name}", NODE, v, FORBID, {NODE: "甲" * 10}) == "x" * 290 + "甲" * 10


def test_name_never_falls_back_to_code():
    for names in (None, {}, {NODE: ""}, {NODE: "（合成）青春期的焦虑"}):
        text = render_text("（合成）{node_name}", NODE, {}, FORBID, names)
        assert text is None


def test_node_id_still_renders_code():
    # 现有模板（含 Agent 版）行为不变：{node_id} / {target_id} 仍是编码，传不传名称表都一样
    for names in (None, NAMES):
        assert render_text("（合成）{node_id}｜{gate}", NODE, {"gate": "stable"}, FORBID, names) == f"（合成）{NODE}｜stable"
        assert render_text("（合成）{target_id}", NODE, {}, FORBID, names) == f"（合成）{NODE}"


def test_value_cannot_supply_node_name():
    assert render_text("（合成）{node_name}", NODE, {"node_name": "syn_code"}, FORBID) is None
    assert render_text("（合成）{node_name}", NODE, {"node_name": "syn_code"}, FORBID, NAMES) == f"（合成）{NAME}"


def test_uses_and_missing_helpers():
    assert uses_node_name(TPL) and not uses_node_name("（合成）{node_id}") and not uses_node_name(None) and not uses_node_name("")
    assert node_name_missing(TPL, NODE, None, FORBID) and node_name_missing(TPL, NODE, {}, FORBID)
    assert node_name_missing(TPL, NODE, {NODE: "（合成）青春期的焦虑"}, FORBID)
    assert not node_name_missing(TPL, NODE, NAMES, FORBID)
    assert not node_name_missing("（合成）{node_id}", NODE, None, FORBID)       # 没用 {node_name} 的模板不算缺名


def test_display_name_rules():
    assert display_name("  （合成）节点一  ", FORBID) == "（合成）节点一"
    assert display_name("甲" * MAX_NAME, FORBID) == "甲" * MAX_NAME
    for bad in (None, 7, "", " ", "甲" * (MAX_NAME + 1), "a{b", "a}b", "a\tb", "a⁠b", "a﻿b", "孩子很聪明"):
        assert display_name(bad, FORBID) is None, bad


# ---------- 取名口径（假连接） ----------
class FakeConn:
    def __init__(self, rows):
        self.rows = rows
        self.calls: list[tuple[str, list[str]]] = []

    async def fetch(self, sql, ids):
        self.calls.append((sql, list(ids)))
        return [r for r in self.rows if r["id"] in ids]


def test_fetch_node_names_checks_subject_and_uniqueness():
    rows = [{"id": NODE, "name": NAME, "subject": "aya"},
            {"id": "MATH.SYN.T1.N2", "name": "（合成）节点二", "subject": "aya"},
            {"id": "MATH.SYN.T1.N3", "name": "（合成）甲", "subject": "aya"}, {"id": "MATH.SYN.T1.N3", "name": "（合成）乙", "subject": "zhixing"},
            {"id": "MORAL.SYN.T1.N4", "name": "（合成）道法", "subject": "zhixing"}]
    conn = FakeConn(rows)
    got = asyncio.run(fetch_node_names(conn, [("aya", NODE), ("aya", NODE), ("aya", "MATH.SYN.T1.N3"), ("aya", "MORAL.SYN.T1.N4"),
                                              (None, "MATH.SYN.T1.N2"), ("aya", "MATH.SYN.T1.N9"),
                                              ("aya", "MATH.SYN.T1.N5"), ("zhixing", "MATH.SYN.T1.N5")]))
    assert got == {NODE: NAME}                      # 不止一行、学科对不上、学科为空、查不到、同一 ID 要求两个学科，都不在结果里
    assert len(conn.calls) == 1 and conn.calls[0][0] == NODE_NAMES_SQL
    assert sorted(conn.calls[0][1]) == [NODE, "MATH.SYN.T1.N3", "MATH.SYN.T1.N9", "MORAL.SYN.T1.N4"]


def test_fetch_node_names_skips_query_when_nothing_wanted():
    conn = FakeConn([])
    assert asyncio.run(fetch_node_names(conn, [])) == {} and conn.calls == []
    assert asyncio.run(fetch_node_names(conn, [(None, NODE)])) == {} and conn.calls == []


# ---------- 档案页 ----------
def claim(n: int, text: str | None = TPL, target: str = NODE) -> PF.ClaimRow:
    return PF.ClaimRow(f"00000000-0000-4000-8000-{n:012d}", "aya", target, "syn.mastery.stable", 1, "established",
                       {"level": "apply", "gate": "stable"}, text, T)


def test_profile_compile_and_read_use_names():
    cands = PF.candidates([claim(1), claim(2, target="MATH.SYN.T1.N2")], CFG)
    page = PF.compile_page(cands, CFG, FORBID, names=NAMES)
    mastered = next(s for s in page.sections if s["key"] == "mastered")
    assert [x["claim_id"] for x in mastered["statements"]] == [cands[0].claim_id]   # N2 没有名称：不作陈述
    out = PF.render_sections(page.sections, {r.claim_id: r for r in cands}, CFG, FORBID, NAMES)
    texts = [x["text"] for s in out for x in s["statements"]]
    assert texts == [f"「{NAME}」：（合成）掌握情况已更新。"]
    # 读取时名称没了（例如节点在新版地图里停用）：这一句消失，同节衔接语一起不显示
    gone = PF.render_sections(page.sections, {r.claim_id: r for r in cands}, CFG, FORBID, {})
    assert all(not s["statements"] and not s["connective"] for s in gone)


def test_profile_digest_counts_names_only_for_node_name_templates():
    old = [claim(1, "（合成模板）{node_id}｜{gate}")]
    assert PF.claims_digest(old, CFG) == PF.claims_digest(old, CFG, NAMES) == PF.claims_digest(old, CFG, {NODE: "（合成）别的名字"})
    new = [claim(1)]
    assert PF.claims_digest(new, CFG, NAMES) != PF.claims_digest(new, CFG, {NODE: "（合成）别的名字"})
    assert PF.claims_digest(new, CFG, NAMES) != PF.claims_digest(new, CFG, {})


def test_named_statements_pass_consistency_check():
    text = render_text(TPL, NODE, {"gate": "stable"}, FORBID, NAMES)
    assert text is not None
    st = consistency.Statement("00000000-0000-4000-8000-000000000001", text)
    views = {st.claim_id: consistency.ClaimView(st.claim_id, "established", "syn.mastery.stable")}
    res = consistency.check_page([consistency.Section("mastered", "", (st,))], views, CFG.check, FORBID)
    assert res.passed, res.violations
