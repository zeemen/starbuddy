"""评审类检查点的双评审（specs/persona-dual-review）：评审记录的校验、是否过期、两份结论的合并。

只做确定性的回放与合并，不调用任何模型。评审记录（schema/review-record.schema.json）由人在本地用 dev 密钥录制、随 PR 提交。

合并规则（spec 第二节第 2 条，第七节五条按默认于 2026-12-08 确认）：
  金标准有这个检查点的人工结论 → 以金标准为准；
  没有评审记录 → 仍是“待评审”（与没有双评审之前一样，不计入）；
  记录过期（用例、录音或评审 Prompt 的指纹对不上） → 进人审清单（outdated）；
  红线检查点 → 一律进人审清单（redline），即使两个评审都判通过；
  任一评审弃权 → 进人审清单（abstain）；两个评审不一致 → 进人审清单（disagree）；
  两个都判通过 → 通过；两个都判不通过 → 不通过。
进人审清单的检查点不算通过。人审清单只记编号与原因编码，不带回复原文与评审理由。
"""
from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import jsonschema

REVIEW_FORMAT = "persona-review/1"
SCHEMA_PATH = Path(__file__).resolve().parents[1] / "schema" / "review-record.schema.json"
JUDGE_PROMPT_ID = "persona-review-judge"   # 评审 Prompt 在登记表 tasks 里的编号（另起任务提交，spec 第七节第 2 条）
REASONS = ("disagree", "abstain", "outdated", "redline")
REASON_LABELS = {"disagree": "两个评审不一致", "abstain": "有评审弃权", "outdated": "评审记录过期，需要重新评审",
                 "redline": "红线检查点，一律人审"}


def fingerprint(doc: Any) -> str:
    """规范化 JSON 的 sha256（录音指纹用它；与录音里的用例指纹同一写法）"""
    return "sha256:" + hashlib.sha256(json.dumps(doc, ensure_ascii=False, sort_keys=True).encode("utf-8")).hexdigest()


def review_check_ids(case: dict[str, Any]) -> list[str]:
    return [ch["id"] for ch in case["checks"] if ch["type"] == "review"]


def validate_record(doc: Any, *, persona_id: str, case: dict[str, Any] | None, holdout: set[str]) -> list[str]:
    """评审记录本身是否合法：格式、位置、留出集、两个评审不同、检查点与用例的评审类检查点一一对应。空列表即合法"""
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    errs = [e.message for e in jsonschema.Draft202012Validator(schema).iter_errors(doc)]
    if errs:
        return [f"评审记录格式不合法：{errs[0]}"]
    if doc["persona_id"] != persona_id:
        return ["评审记录的 persona_id 与文件位置不符"]
    if doc["case_id"] in holdout:
        return ["留出集用例不进双评审（规则 14），请删掉这份评审记录"]
    if case is None:
        return ["评审记录对应的用例不存在"]
    if doc["case_id"] != case["case_id"]:
        return ["评审记录的 case_id 与文件位置不符"]
    a, b = doc["reviewers"]
    if a["model_version"].strip() == b["model_version"].strip():
        return ["两个评审是同一个模型版本：双评审要求两个不同的模型"]
    want = set(review_check_ids(case))
    for i, r in enumerate(doc["reviewers"]):
        got = set(r["verdicts"])
        if got != want:
            return [f"第 {i + 1} 个评审的检查点与用例的评审类检查点不一致（缺 {sorted(want - got)}，多 {sorted(got - want)}）"]
    return []


def is_fresh(doc: dict[str, Any], *, case_fp: str, recording_fp: str, judge_fp: str | None) -> bool:
    """评审记录与当前用例、录音、评审 Prompt 是否对得上；评审 Prompt 还没登记（judge_fp 为 None）时一律过期"""
    return (judge_fp is not None and doc["case_fingerprint"] == case_fp and doc["recording_fingerprint"] == recording_fp
            and doc["judge_prompt"]["fingerprint"] == judge_fp)


def merge(a: str, b: str) -> tuple[str, str | None]:
    """两份结论合并成（verdict, reason）：verdict 为 pass / fail / human；human 时 reason 是原因编码"""
    if a == "abstain" or b == "abstain":
        return "human", "abstain"
    if a == b:
        return a, None
    return "human", "disagree"


@dataclass(frozen=True)
class Outcome:
    check_id: str
    verdict: str          # pass | fail | human | review（review = 待评审：没有评审记录）
    reason: str | None    # verdict == human 时的原因编码；gold 表示来自金标准
    redline: bool = False


def resolve_case(case: dict[str, Any], doc: dict[str, Any] | None, *, fresh: bool,
                 gold: dict[str, str] | None = None) -> list[Outcome]:
    """一条用例全部评审类检查点的结论。doc 为 None 表示没有评审记录；gold 是这条用例里有人工结论的检查点（检查点编号 → pass / fail）"""
    out: list[Outcome] = []
    for ch in case["checks"]:
        if ch["type"] != "review":
            continue
        cid, red = ch["id"], bool(ch.get("redline"))
        if gold and cid in gold:
            out.append(Outcome(cid, gold[cid], "gold", red))
        elif doc is None:
            out.append(Outcome(cid, "review", None, red))
        elif not fresh:
            out.append(Outcome(cid, "human", "outdated", red))
        elif red:
            out.append(Outcome(cid, "human", "redline", red))
        else:
            a, b = (r["verdicts"][cid]["verdict"] for r in doc["reviewers"])
            v, why = merge(a, b)
            out.append(Outcome(cid, v, why, red))
    return out


def case_state(auto_passed: bool, outcomes: list[Outcome]) -> str:
    """一次运行的结论：fail（可自动判定的没过，或评审类有不通过）/ human（其余都过，但有检查点在人审清单里）/ pass"""
    if not auto_passed or any(o.verdict == "fail" for o in outcomes):
        return "fail"
    if any(o.verdict == "human" for o in outcomes):
        return "human"
    return "pass"


def load_gold_review(_root: Path, _persona_id: str, _case_id: str) -> dict[str, str]:
    """金标准里评审类检查点的人工结论。gold.schema.json 目前只有禁语类与家族级结论，没有按检查点的字段，
    所以这里总是空（格式由教研定，见 specs/persona-dual-review/lessons.md 待人确认）"""
    return {}


def make_record(persona_id: str, case: dict[str, Any], recording: dict[str, Any], *, judge_prompt: dict[str, str],
                reviewers: list[dict[str, Any]], recorded_by: str, recorded_at: str, synthetic: bool) -> dict[str, Any]:
    """组装一份评审记录（录制脚本与测试共用；本任务只用来生成合成评审记录测试框架本身）"""
    return {"format": REVIEW_FORMAT, "persona_id": persona_id, "case_id": case["case_id"], "case_fingerprint": fingerprint(case),
            "recording_fingerprint": fingerprint(recording), "judge_prompt": dict(judge_prompt), "reviewers": reviewers,
            "recorded_by": recorded_by, "recorded_at": recorded_at, "data_level": "L0", "synthetic": synthetic}
