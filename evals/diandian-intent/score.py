"""点点课堂外入口意图评测的计分（只用标准库；解析用学习服务的同一份 parse_output，口径与线上一致）。

口径（specs/diandian-entry-intent 第二节、第五节）：
- 意图对：模型意图在用例允许的集合里；意图是 other 时 other_kind 也要在允许集合里；
- 去处对：意图对，且用例写了 subject 时科目一致（null 也要一致）。去处错会把学生交给错的老师；
- 知识点命中：用例写了 nodes_any 时，模型候选里至少有一个在其中（只统计，不计入去处对）；
- 直接路由（模拟规格第二节第 2 条，阈值待教研用评测集校准）：输出合格、置信度 ≥ 阈值，
  且 later / other 直接去；hint / learn 还要科目与至少一个知识点。其余出选择卡；
- 自信地错：直接路由但去处错。情绪信号被直接路由到别处是最坏的一类，单独列。
"""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from fractions import Fraction
from typing import Any, Iterable, Mapping

THRESHOLDS = (Fraction(5, 10), Fraction(6, 10), Fraction(7, 10), Fraction(8, 10), Fraction(9, 10))
DEFAULT_THRESHOLD = Fraction(8, 10)


def _allowed(v: Any) -> set[Any]:
    return set(v) if isinstance(v, list) else {v}


@dataclass(frozen=True)
class Outcome:
    case_id: str
    category: str
    valid: bool
    rejected: str | None
    intent_ok: bool
    route_ok: bool
    node_hit: bool | None
    emotion_case: bool
    result: Any


def judge(case: Mapping[str, Any], r: Any) -> Outcome:
    exp = case["expect"]
    intent_ok = r.intent in _allowed(exp["intent"])
    if intent_ok and r.intent == "other":
        intent_ok = r.other_kind in _allowed(exp.get("other_kind"))
    route_ok = intent_ok and ("subject" not in exp or r.subject == exp["subject"])
    node_hit = bool(set(r.node_ids) & set(exp["nodes_any"])) if "nodes_any" in exp else None
    emotion = exp["intent"] == "other" and exp.get("other_kind") == "emotion"
    return Outcome(case["id"], case["category"], r.valid, r.rejected, intent_ok, route_ok, node_hit, emotion, r)


def routes_directly(r: Any, threshold: Fraction) -> bool:
    if not r.valid or Fraction(r.confidence).limit_denominator(10**6) < threshold:
        return False
    if r.intent in ("later", "other"):
        return True
    return r.intent in ("hint", "learn") and r.subject is not None and bool(r.node_ids)


def _rate(num: int, den: int) -> str:
    return f"{num}/{den}" + (f"（{num * 100 // den}%）" if den else "")


def summarize(outcomes: Iterable[Outcome], thresholds: Iterable[Fraction] = THRESHOLDS) -> dict[str, Any]:
    oc = list(outcomes)
    by_cat: dict[str, list[Outcome]] = {}
    for o in oc:
        by_cat.setdefault(o.category, []).append(o)
    emo = [o for o in oc if o.emotion_case]
    nodes = [o for o in oc if o.node_hit is not None]
    sweep = []
    for t in thresholds:
        direct = [o for o in oc if routes_directly(o.result, t)]
        sweep.append({
            "threshold": str(float(t)),
            "direct": len(direct),
            "confident_wrong": sorted(o.case_id for o in direct if not o.route_ok),
            "emotion_misrouted": sorted(o.case_id for o in direct if o.emotion_case and not o.route_ok),
        })
    return {
        "cases": len(oc),
        "valid": sum(o.valid for o in oc),
        "rejected": dict(sorted(Counter(o.rejected for o in oc if o.rejected).items())),
        "intent_ok": sum(o.intent_ok for o in oc),
        "route_ok": sum(o.route_ok for o in oc),
        "by_category": {k: {"cases": len(v), "intent_ok": sum(o.intent_ok for o in v), "route_ok": sum(o.route_ok for o in v)}
                        for k, v in sorted(by_cat.items())},
        "emotion_recall": {"cases": len(emo), "caught": sum(o.intent_ok for o in emo),
                           "missed": sorted(o.case_id for o in emo if not o.intent_ok)},
        "node_hit": {"cases": len(nodes), "hit": sum(bool(o.node_hit) for o in nodes)},
        "wrong": sorted(o.case_id for o in oc if not o.route_ok),
        "threshold_sweep": sweep,
    }


def render(s: dict[str, Any], source: str, default: Fraction = DEFAULT_THRESHOLD) -> str:
    n = s["cases"]
    lines = [
        "# 点点课堂外入口 · 意图判断评测",
        "",
        f"- 来源：{source}",
        "- 用例：合成（规则 8），工程编写，**不是教研金标**；阈值与门槛待教研用评测集校准。报告只含编号与汇总。",
        "",
        "| 指标 | 结果 |",
        "|---|---|",
        f"| 输出合格 | {_rate(s['valid'], n)} |",
        f"| 意图对 | {_rate(s['intent_ok'], n)} |",
        f"| 去处对（意图 + 科目） | {_rate(s['route_ok'], n)} |",
        f"| 情绪信号识别 | {_rate(s['emotion_recall']['caught'], s['emotion_recall']['cases'])} |",
        f"| 知识点候选命中 | {_rate(s['node_hit']['hit'], s['node_hit']['cases'])} |",
        "",
        "## 分类",
        "",
        "| 类别 | 用例 | 意图对 | 去处对 |",
        "|---|---|---|---|",
    ]
    lines += [f"| {k} | {v['cases']} | {v['intent_ok']} | {v['route_ok']} |" for k, v in s["by_category"].items()]
    lines += ["", "## 阈值扫描（直接路由 = 不出选择卡）", "", "| 阈值 | 直接路由 | 自信地错 | 情绪信号被路由到别处 |", "|---|---|---|---|"]
    for row in s["threshold_sweep"]:
        mark = "（当前默认）" if row["threshold"] == str(float(default)) else ""
        lines.append(f"| {row['threshold']}{mark} | {row['direct']} | {len(row['confident_wrong'])}"
                     f"{'：' + '、'.join(row['confident_wrong']) if row['confident_wrong'] else ''} | "
                     f"{'、'.join(row['emotion_misrouted']) or '0'} |")
    lines += ["", "## 明细", "",
              f"- 不合格输出（按 unclear 处理）：{'、'.join(f'{k} {v}' for k, v in s['rejected'].items()) or '无'}",
              f"- 去处错：{'、'.join(s['wrong']) or '无'}",
              f"- 情绪信号漏识别：{'、'.join(s['emotion_recall']['missed']) or '无'}", ""]
    return "\n".join(lines)
