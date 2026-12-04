"""判断陈述里的节点名（specs/sie-node-name-render）：{node_name} 只从调用方传入的节点名表按 target_id 取。
名称不合格或取不到时整句不渲染，不退回编码；不传 node_names 时与以前逐字一致；学情档案页编译与读取都用节点名。
全部是合成数据（规则 8）。"""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone

import pytest

from learning.mastery import profile as PF
from learning.mastery.consistency import default_forbidden_matcher
from learning.mastery.render import (NODE_NAME_MAX, NODE_NAMES_SQL, fetch_node_names, node_name_missing, render_text,
                                     wants_node_name)

FORBID = default_forbidden_matcher()
NONE = lambda text: ()  # noqa: E731  不命中任何禁用词
NODE = "MATH.SYN.T1.N1"
TPL = "「{node_name}」：（合成模板）{gate}"
V = {"level": "apply", "gate": "stable"}


def test_node_name_is_substituted():
    assert render_text(TPL, NODE, V, NONE, node_names={NODE: "合成节点甲"}) == "「合成节点甲」：（合成模板）stable"
    # 名称前后空白去掉；名称可以是任意文字（不受编码规则限制）
    assert render_text(TPL, NODE, V, NONE, node_names={NODE: "  合成节点 (乙)  "}) == "「合成节点 (乙)」：（合成模板）stable"
    assert render_text(TPL, NODE, V, NONE, node_names={NODE: "甲" * NODE_NAME_MAX}) is not None


@pytest.mark.parametrize("names", [
    None, {}, {"MATH.SYN.T1.OTHER": "别的节点"},          # 取不到
    {NODE: ""}, {NODE: "   "},                          # 空
    {NODE: "甲" * (NODE_NAME_MAX + 1)},                   # 超长
    {NODE: "合成\n节点"}, {NODE: "合成\t节点"}, {NODE: "合成​节点"},   # 控制、格式字符
    {NODE: "合成{node_id}"}, {NODE: "合成}"},              # 花括号
    {NODE: 42},                                            # 不是文字
])
def test_bad_or_missing_name_never_renders(names):
    assert render_text(TPL, NODE, V, NONE, node_names=names) is None
    assert node_name_missing(TPL, NODE, names)


def test_value_cannot_supply_node_name():
    """判断 value 里的同名键不算节点名（名字只来自公共知识层）"""
    assert render_text(TPL, NODE, {**V, "node_name": "value里的名字"}, NONE) is None
    assert render_text(TPL, NODE, {**V, "node_name": "value里的名字"}, NONE, node_names={NODE: "合成节点甲"}) \
        == "「合成节点甲」：（合成模板）stable"


def test_name_hitting_forbidden_lexicon_is_not_rendered():
    """名称和模板文字一起过禁用推断词表"""
    def forbid(text: str):
        return ("synthetic",) if "禁用合成词" in text else ()
    assert render_text(TPL, NODE, V, forbid, node_names={NODE: "禁用合成词"}) is None
    assert render_text(TPL, NODE, V, forbid, node_names={NODE: "合成节点甲"}) is not None


def test_whole_text_length_limit_still_applies():
    long_tpl = "{node_name}" + "字" * (300 - NODE_NAME_MAX)
    assert render_text(long_tpl, NODE, {}, NONE, node_names={NODE: "甲" * NODE_NAME_MAX}) == "甲" * NODE_NAME_MAX + "字" * (300 - NODE_NAME_MAX)
    assert render_text(long_tpl + "字", NODE, {}, NONE, node_names={NODE: "甲" * NODE_NAME_MAX}) is None


@pytest.mark.parametrize("tpl,target,value", [
    ("（合成模板）{node_id}｜{gate}", NODE, V),
    ("（合成模板）{target_id}", "syn-exam-1", {}),
    ("（合成模板）{low}–{high}", "syn-exam-1", {"low": 1, "high": 2.5}),
    ("（合成模板）{missing}", NODE, V),
    (None, NODE, V),
])
def test_without_node_name_unchanged(tpl, target, value):
    """不用 {node_name} 的模板：传不传 node_names 结果逐字一致（回归）；{node_id} 仍是编码"""
    assert render_text(tpl, target, value, FORBID) == render_text(tpl, target, value, FORBID, node_names={NODE: "合成节点甲"})
    assert not wants_node_name(tpl) and not node_name_missing(tpl, target, None)


def test_node_id_stays_a_code():
    assert render_text("{node_id}｜{node_name}", NODE, {}, NONE, node_names={NODE: "合成节点甲"}) == f"{NODE}｜合成节点甲"


def test_exam_target_with_node_name_template_does_not_render():
    """对象不是节点（考试）时取不到节点名：整句不渲染"""
    assert render_text("考试「{node_name}」", "syn-exam-1", {}, NONE, node_names={NODE: "合成节点甲"}) is None


class FakeConn:
    def __init__(self, rows):
        self.rows, self.calls = rows, []

    async def fetch(self, sql, *args):
        self.calls.append((sql, args))
        return self.rows


def test_fetch_node_names_uses_the_one_sql_and_skips_empty():
    conn = FakeConn([("MATH.SYN.T1.N1", "合成节点甲")])
    assert asyncio.run(fetch_node_names(conn, ["MATH.SYN.T1.N1", "MATH.SYN.T1.N1", "", None])) == {"MATH.SYN.T1.N1": "合成节点甲"}
    assert conn.calls == [(NODE_NAMES_SQL, (["MATH.SYN.T1.N1"],))]
    conn = FakeConn([])
    assert asyncio.run(fetch_node_names(conn, [])) == {} and conn.calls == []


def test_sql_matches_bff_scope():
    """口径与 BFF services/bff/src/node-names.ts 一致：只取已发布地图里 active 的节点"""
    for part in ("kge.knowledge_node", "kge.map_version", "v.status = 'published'", "n.status = 'active'", "n.id = ANY ($1::text[])"):
        assert part in NODE_NAMES_SQL


# ---------- 学情档案页 ----------
CFG = PF.synthetic_profile_config()
T = datetime(2026, 10, 1, 8, 0, tzinfo=timezone.utc)


def claim(n: int, text: str) -> PF.ClaimRow:
    return PF.ClaimRow(f"00000000-0000-4000-8000-{n:012d}", "aya", f"MATH.SYN.T1.N{n}", "syn.mastery.stable", 1, "established",
                       {"level": "apply", "gate": "stable"}, text, T)


def test_profile_compile_and_read_use_node_names():
    named = "（合成模板）{node_name}｜{gate}"
    rows = [claim(1, named), claim(2, named)]
    names = {"MATH.SYN.T1.N1": "合成节点甲"}
    page = PF.compile_page(PF.candidates(rows, CFG), CFG, FORBID, node_names=names)
    mastered = next(s for s in page.sections if s["key"] == "mastered")
    # 缺名的那条不成句；有名的照常
    assert [s["claim_id"] for s in mastered["statements"]] == [rows[0].claim_id]
    out = PF.render_sections(page.sections, {r.claim_id: r for r in rows}, CFG, FORBID, node_names=names)
    sec = next(s for s in out if s["key"] == "mastered")
    assert [s["text"] for s in sec["statements"]] == ["（合成模板）合成节点甲｜stable"]
    # 读取时名字取不到：陈述消失，同节衔接语一起不显示（与判断消失同一处理）
    out = PF.render_sections(page.sections, {r.claim_id: r for r in rows}, CFG, FORBID, node_names={})
    sec = next(s for s in out if s["key"] == "mastered")
    assert sec["statements"] == [] and sec["connective"] == ""
