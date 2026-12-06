"""三段式流水线：探索 → 计划 → 逐题生成；每段结构校验、不合格修复一次；每道草稿复解与体检；输出草稿文件与审核表。

模型两段经 Generator 接口（PR 1 只有测试用的假实现；PR 2 接模型路由 T8 / L0 与任务 Prompt，标 [NEEDS-HUMAN]）。
每次请求的 key（usage_id 与 idempotency_key 共用）由源题、Prompt 版本、段与序号派生：同输入重跑命中幂等，
修复请求另带 -r1 后缀。模型标识不进产物（只在路由的调用记录里）。
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from typing import Any, Protocol

from ..lint.checks import pii_hits
from . import schema
from .explore import VariantError, check_source, public_payload, source_item
from .resolve import resolve

PIPELINE_VERSION = "knowledge-variants@0.1.0"
REPAIR_LIMIT = 1  # 每段不合格时最多修复一次（spec 第三节第 2、3 条）


class Generator(Protocol):
    """模型两段。返回原始文本（应为 JSON）；feedback 非空表示上一次的结构错误，要求修复"""

    source_version: str  # prompt:<模板>@<版本>

    async def plan(self, payload: dict[str, Any], count: int, key: str, feedback: list[str]) -> str: ...

    async def item(self, payload: dict[str, Any], variant: dict[str, Any], key: str, feedback: list[str]) -> str: ...


@dataclass
class Batch:
    item_ref: str
    source_version: str
    license_status: str
    drafts: list[dict[str, Any]] = field(default_factory=list)
    discarded: list[dict[str, Any]] = field(default_factory=list)
    plan_failed: str | None = None
    requests: int = 0


def request_key(item_ref: str, source_version: str, stage: str, index: int, attempt: int) -> str:
    digest = hashlib.sha256(f"{item_ref}|{source_version}|{stage}|{index}".encode()).hexdigest()[:16]
    return f"variant-{digest}" + (f"-r{attempt}" if attempt else "")


def _parse(kind: str, text: str) -> tuple[Any, list[str]]:
    try:
        doc = json.loads(text)
    except ValueError:
        return None, ["$: 不是 JSON"]
    return doc, schema.errors(kind, doc)


async def _with_repair(call, kind: str, extra=None) -> tuple[Any, list[str], int]:
    """调用一次；不合格时把错误回给模型再调一次（REPAIR_LIMIT）。返回（文档或 None，最后的错误，请求数）"""
    feedback: list[str] = []
    for attempt in range(REPAIR_LIMIT + 1):
        doc, errs = _parse(kind, await call(attempt, feedback))
        if not errs and extra is not None:
            errs = extra(doc)
        if not errs:
            return doc, [], attempt + 1
        feedback = errs
    return None, feedback, REPAIR_LIMIT + 1


def _compact(s: str) -> str:
    return re.sub(r"[\s$]", "", s)


def reveals_answer(stem: str, answers: list[str]) -> bool:
    """题面含标准答案（与阿鸦 hintRevealsAnswer 同一规则：两个字符以上按子串，单字符要求前后不是字母数字）"""
    h = _compact(stem)
    for a in answers:
        c = _compact(a)
        if not c:
            continue
        if len(c) >= 2 and c in h:
            return True
        if len(c) == 1 and re.search(rf"(?<![A-Za-z0-9.^_\\]){re.escape(c)}(?![A-Za-z0-9.^_])", h):
            return True
    return False


def _strings(doc: Any) -> list[str]:
    if isinstance(doc, str):
        return [doc]
    if isinstance(doc, dict):
        return [s for v in doc.values() for s in _strings(v)]
    if isinstance(doc, list):
        return [s for v in doc for s in _strings(v)]
    return []


def plan_errors(plan: dict[str, Any]) -> list[str]:
    """计划会原样带进逐题请求：命中个人信息模式的按不合格处理（修复一次，仍有就整批放弃），不把它发出去"""
    return [f"$.variants[{i}]: 疑似个人信息" for i, v in enumerate(plan["variants"]) if any(pii_hits(s) for s in _strings(v))]


def checks(item: dict[str, Any], source: dict[str, Any], seen_stems: set[str], trap_codes: set[str]) -> str | None:
    """确定性体检；返回丢弃原因（只给规则，不回显内容）"""
    if item["format"] == "fill" and reveals_answer(item["stem"], item["answer"]):
        return "题面含标准答案"
    stem = _compact(item["stem"])
    if stem == _compact(source["stem"]):
        return "题面与源题相同"
    if stem in seen_stems:
        return "题面与同批草稿相同"
    used = [c for o in item.get("options", []) for c in o.get("traps", [])]
    used += [c for w in item.get("wrong_answer_traps", []) for c in w["traps"]]
    if any(c not in trap_codes for c in used):
        return "引用了陷阱表里没有的陷阱码"
    if any(pii_hits(s) for s in _strings(item)):
        return "疑似个人信息"
    return None


async def run(source_doc: dict[str, Any], item_ref: str, gen: Generator, count: int) -> Batch:
    if not 1 <= count <= schema.MAX_VARIANTS:
        raise VariantError(f"count 必须在 1 到 {schema.MAX_VARIANTS} 之间")
    check_source(source_doc)  # 调用方传进来的源题也要整份再查一遍（fail closed）
    src = source_item(source_doc, item_ref)
    payload = public_payload(source_doc, item_ref)
    sv = gen.source_version
    batch = Batch(item_ref, sv, src["license_status"])

    async def plan_call(attempt: int, feedback: list[str]) -> str:
        return await gen.plan(payload, count, request_key(item_ref, sv, "plan", 0, attempt), feedback)

    plan, errs, n = await _with_repair(plan_call, "plan", plan_errors)
    batch.requests += n
    if plan is None:
        batch.plan_failed = "计划两次都不合格：" + "；".join(errs[:3])
        return batch

    trap_codes = {t["code"] for t in source_doc["traps"]}
    seen: set[str] = set()
    for i, variant in enumerate(plan["variants"][:count], start=1):
        draft_id = f"VD-{item_ref}-{i:02d}"

        async def item_call(attempt: int, feedback: list[str], i: int = i, variant: dict[str, Any] = variant) -> str:
            return await gen.item(payload, variant, request_key(item_ref, sv, "item", i, attempt), feedback)

        doc, errs, n = await _with_repair(item_call, "item", lambda d: schema.item_errors(d, src["format"]))
        batch.requests += n
        if doc is None:
            batch.discarded.append({"draft_id": draft_id, "stage": "item", "reason": "结构两次都不合格：" + "；".join(errs[:3])})
            continue
        if reason := checks(doc, src, seen, trap_codes):
            batch.discarded.append({"draft_id": draft_id, "stage": "check", "reason": reason})
            continue
        res = resolve(doc)
        if res.status == "mismatch":
            batch.discarded.append({"draft_id": draft_id, "stage": "resolve", "reason": res.note})
            continue
        seen.add(_compact(doc["stem"]))
        batch.drafts.append({
            "draft_id": draft_id,
            "source_item_ref": item_ref,
            "main_node": src["main_node"]["id"],
            "license_status": src["license_status"],
            "plan": dict(variant),
            **{k: doc[k] for k in ("format", "stem", "options", "answer", "wrong_answer_traps", "answer_basis") if k in doc},
            "verification": res.status,
            "verification_note": res.note,
            "source_version": sv,
            "admission": "draft",
            "human_review_required": True,
        })
    return batch


def draft_file(batch: Batch) -> str:
    """草稿文件（variant-draft/1）：同输入逐字节相同；不含模型标识"""
    doc = {
        "format": schema.DRAFT_FORMAT,
        "pipeline": PIPELINE_VERSION,
        "source_item_ref": batch.item_ref,
        "source_version": batch.source_version,
        "license_status": batch.license_status,
        "plan_failed": batch.plan_failed,
        "drafts": batch.drafts,
        "discarded": batch.discarded,
        "notice": "草稿不是题目：admission 一律为 draft，必须两位教研确认后走现有准入流程；不得直接进内容包或题目表。",
    }
    return json.dumps(doc, ensure_ascii=False, sort_keys=True, indent=2) + "\n"


_ORDER = {"unverifiable": 0, "verified": 1}


def review_table(batch: Batch) -> str:
    """审核表（Markdown）：不能机器复解的排在前面；每行留两位教研的确认栏。一律高风险"""
    lines = [
        f"# 变式题草稿审核表 · 源题 {batch.item_ref}",
        "",
        f"- 流水线 `{PIPELINE_VERSION}`，`{batch.source_version}`；源题来源状态 `{batch.license_status}`",
        "- 一律高风险：两位教研各自解一遍、核对考点与错因后签名；“不能机器复解”的必须手解。题面、选项、答案与依据见同批草稿文件。",
        "- 来源状态不是 licensed / original / public 的，来源记录补齐前不得申请准入。",
        "",
    ]
    if batch.plan_failed:
        lines += [f"计划阶段失败：{batch.plan_failed}", ""]
    lines += ["| 草稿 | 题型 | 复解 | 说明 | 教研 1 | 教研 2 |", "|---|---|---|---|---|---|"]
    for d in sorted(batch.drafts, key=lambda d: (_ORDER[d["verification"]], d["draft_id"])):
        mark = "**不能机器复解**" if d["verification"] == "unverifiable" else "通过"
        lines.append(f"| {d['draft_id']} | {d['format']} | {mark} | {d['verification_note']} |  |  |")
    if batch.discarded:
        lines += ["", "## 已丢弃", "", "| 草稿 | 阶段 | 原因 |", "|---|---|---|"]
        lines += [f"| {d['draft_id']} | {d['stage']} | {d['reason']} |" for d in batch.discarded]
    return "\n".join(lines) + "\n"
