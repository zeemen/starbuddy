"""平台侧核对：消费方（学习服务）对适配器结果的期望（specs/contract-conformance-sprint1 范围第 1 条）。

学习服务落库前用它（services/learning），一致性测试也用它（packages/contracts/conformance），
所以“消费方的期望”只有这一份。纯函数，不连库：登记情况由调用方查好传进来。

任何一条不通过，就抛出 ContractViolation，调用方整体拒绝。通过则返回 Verified：
落库要用的证据（准入状态已按平台改写）、效力、复核标记、作答 ↔ 作答证据的对应关系。
（最初写在 services/learning/learning/checks.py，冲刺 1-A 移到这里，规则未变。）
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from datetime import datetime

from .contract import plugin_contract


class ContractViolation(Exception):
    """适配器结果不符合契约或平台侧规则。消息只含编码化说明，不含学生作答或答案。"""


def rejected(reason: str) -> ContractViolation:
    return ContractViolation(reason)

# 准入状态由松到严（契约 Admission；aya adapter-design §3.1）
ADMISSION_RANK = {"admitted": 0, "pending_review": 1, "source_unverified": 2, "rejected": 3}
SUPPORTED_METHODS = ("grade", "diagnose")
RESPONSE_KINDS = ("response_text", "response_choice", "ocr_transcription", "asr_transcription")
TIME_RE = re.compile(r"\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d{1,6})?([Zz]|[+-]\d{2}:\d{2})")
# 这些证据含照片、语音转写，属于 L3（ADR 09 §2；契约 RequestContext.data_class）
L3_KINDS = ("ocr_transcription", "asr_transcription", "speech_features")


def local_id(ref: str) -> str:
    return ref.split(":", 1)[1]


def parse_time(s: str) -> datetime:
    """RFC 3339 时间，必须带时区。jsonschema 在没装格式插件时不检查 date-time，
    Postgres 又接受 epoch / infinity 这类值，所以这里自己严格解析（安全审查 S4）。"""
    if not isinstance(s, str) or not TIME_RE.fullmatch(s):
        raise ValueError("occurred_at is not an RFC 3339 date-time")
    t = datetime.fromisoformat(s.replace("Z", "+00:00").replace("z", "+00:00"))
    if t.tzinfo is None:
        raise ValueError("occurred_at must carry a time zone")
    return t


def _walk(node: object, key: str):
    """深度遍历，产出所有名为 key 的字段值。"""
    if isinstance(node, dict):
        for k, v in node.items():
            if k == key:
                yield v
            yield from _walk(v, key)
    elif isinstance(node, list):
        for v in node:
            yield from _walk(v, key)


def _numbers(node: object):
    if isinstance(node, bool):
        return
    if isinstance(node, (int, float)):
        yield float(node)
    elif isinstance(node, dict):
        for v in node.values():
            yield from _numbers(v)
    elif isinstance(node, list):
        for v in node:
            yield from _numbers(v)


def _request_media_refs(request: dict) -> set[str]:
    refs: set[str] = set()
    attempts = [request["attempt"]] if "attempt" in request else request.get("attempts", [])
    for a in attempts:
        for k in ("image_ref", "transcript_ref"):
            if k in a["response"]:
                refs.add(a["response"][k])
    refs.update(request.get("paper_image_refs", []))
    refs.update(p["media_ref"] for p in request.get("prior_evidence", []) if "media_ref" in p)
    return refs


def collect_refs(response: dict) -> tuple[set[str], set[str]]:
    """响应里引用的题目与能力点（带学科前缀），用于查平台登记。"""
    items = {v for v in _walk(response, "item_ref") if isinstance(v, str)}
    nodes = {v for v in _walk(response, "skill_node") if isinstance(v, str)}
    return items, nodes


@dataclass
class Verified:
    evidence: list[dict]
    semantics: str
    human_review_required: bool
    review_reasons: list[str]
    # 第 i 道作答 → 它的作答证据 ID
    response_evidence_ids: list[str]
    admission_rewritten: list[str] = field(default_factory=list)


def verify(
    method: str,
    request: dict,
    response: dict,
    *,
    registered_items: dict[str, str],
    registered_nodes: set[str],
    prior_admission: dict[str, str] | None = None,
) -> Verified:
    """registered_items：local item_id → 平台准入状态；registered_nodes：已登记的 local skill id。

    只覆盖 grade 与 diagnose（有作答的方法）；plan、teach、generate_variation、report 用 verify_output。"""
    if method not in SUPPORTED_METHODS:
        raise ValueError(f"platform checks for method {method} are not implemented yet")
    subject = request["context"]["subject"]
    schema = "GradeResponse" if method == "grade" else "DiagnoseResponse"

    # 1. 契约 schema
    version = request["context"].get("contract_version")
    errors = plugin_contract(version).validate(schema, response)
    if errors:
        raise rejected("contract: " + "; ".join(errors[:10]))
    if response.get("contract_version") != version:
        raise rejected("response contract_version differs from the request")
    # v1.0：证据的 attempt_id 只能指向本次请求里的作答（评审 N3；specs/plugin-api-v1.0-step2）
    if version != "0.9.0":
        attempt_ids = {a.get("attempt_id") for a in ([request["attempt"]] if method == "grade" else request.get("attempts", []))}
        if any("attempt_id" in e and e["attempt_id"] not in attempt_ids for e in response.get("evidence", [])):
            raise rejected("evidence attempt_id does not belong to this request")

    # 1b. 数值必须有限；时间必须可解析（NaN 能穿过 schema 的 minimum/maximum）
    for v in _numbers(response):
        if not math.isfinite(v):
            raise rejected("non-finite number in response")
    for e in response.get("evidence", []):
        try:
            parse_time(e["occurred_at"])
        except ValueError:
            raise rejected("evidence occurred_at is not a valid date-time") from None

    # 1c. 契约写明由平台校验的项（契约守护 / 安全审查 S2）
    if method == "grade":
        r = response["result"]
        if r["rubric_version"] != request["rubric_version"]:
            raise rejected("result.rubric_version differs from the request")
        # 分数不超过满分（契约 DimensionScore.score、GradeResult.score 的“平台侧校验”；冲刺 1-A 契约守护 S6）
        if r["score"]["total"] is not None and r["score"]["total"] > r["score"]["max_total"]:
            raise rejected("score.total exceeds max_total")
        if any(d["score"] is not None and d["score"] > d["max_score"] for d in r["dimensions"]):
            raise rejected("dimension score exceeds max_score")

    evidence: list[dict] = [dict(e) for e in response.get("evidence", [])]
    new_ids = [e["evidence_id"] for e in evidence]
    if len(set(new_ids)) != len(new_ids):
        raise rejected("duplicate evidence_id in response")

    # 2. 证据 ID 闭合：引用只能指向本次证据或请求里的既有证据
    # 既有证据只认平台库里查到的（契约守护阻断 1）：请求里自带的 admission 不作数
    prior_admission = prior_admission or {}
    prior = {p["evidence_id"]: {**p, "admission": prior_admission[p["evidence_id"]]}
             for p in request.get("prior_evidence", []) if p["evidence_id"] in prior_admission}
    allowed = set(new_ids) | set(prior)
    referenced = set(response.get("evidence_ids", []))
    for ids in _walk(response.get("result", {}), "evidence_ids"):
        referenced.update(ids)
    for e in evidence:
        src = e.get("payload", {}).get("source_evidence_id")
        if src:
            referenced.add(src)
    dangling = referenced - allowed
    if dangling:
        raise rejected(f"evidence_ids not closed: {len(dangling)} unknown id(s)")

    # 3. 学科一致
    items, nodes = collect_refs(response)
    for ref in items | nodes:
        if ref.split(":", 1)[0] != subject:
            raise rejected("item_ref or skill_node outside the request subject")

    # 4. 已登记
    missing_items = {local_id(r) for r in items} - set(registered_items)
    missing_nodes = {local_id(r) for r in nodes} - registered_nodes
    if missing_items or missing_nodes:
        raise rejected(f"unregistered content: {len(missing_items)} item(s), {len(missing_nodes)} skill node(s)")

    # 4b. media_ref 只能是本次请求里出现过的引用，防止把别的学生的照片记在这个学生名下（安全审查 B2）
    allowed_media = _request_media_refs(request)
    for e in evidence:
        if "media_ref" in e and e["media_ref"] not in allowed_media:
            raise rejected("evidence media_ref does not come from this request")

    # 4c. 含照片、语音的证据要求请求声明为 L3（ADR 04 第 2 条：声明低于实际级别时平台拒绝）
    if request["context"]["data_class"] != "L3" and any(e["kind"] in L3_KINDS or "media_ref" in e for e in evidence):
        raise rejected("L3 evidence in a request declared below L3")

    # 5. 准入以平台为准：只能往更严的方向改
    rewritten = []
    for e in evidence:
        if "item_ref" not in e:
            continue
        platform_adm = registered_items[local_id(e["item_ref"])]
        if ADMISSION_RANK[platform_adm] > ADMISSION_RANK[e["admission"]]:
            rewritten.append(e["evidence_id"])
            e["admission"] = platform_adm

    # 6. 效力以平台为准：全部证据（本次 + 引用到的既有证据）都已准入才可能是 formal
    used_prior = [prior[i] for i in referenced & set(prior)]
    all_admitted = all(e["admission"] == "admitted" for e in evidence + used_prior)
    semantics = "formal" if response["semantics"] == "formal" and all_admitted else "practice"
    reasons = list(response.get("review_reasons", []))
    if not all_admitted and "content_not_admitted" not in reasons:
        reasons.append("content_not_admitted")
    # 申诉重判必须进复核（契约 GradeRequest.appeal）；适配器漏标时平台补上，只会更严
    if method == "grade" and request.get("appeal") is True and "student_appeal" not in reasons:
        reasons.append("student_appeal")
    hrr = bool(response["human_review_required"]) or bool(reasons)

    # 7. 作答 ↔ 作答证据：按 item_ref + occurred_at 匹配，不依赖数组顺序；零条或多条都拒绝
    attempts = [request["attempt"]] if method == "grade" else request.get("attempts", [])
    response_evidence_ids = []
    for a in attempts:
        t = parse_time(a["occurred_at"])
        matches = [
            e["evidence_id"]
            for e in evidence
            if e["kind"] in RESPONSE_KINDS and e.get("item_ref") == a["item_ref"] and parse_time(e["occurred_at"]) == t
            # v1.0：作答证据的 attempt_id 必须就是这道作答的（契约审查建议 1：对调两道作答的 attempt_id 也要拒绝）
            and (version == "0.9.0" or e.get("attempt_id") == a.get("attempt_id"))
        ]
        if len(matches) != 1:
            raise rejected(f"attempt must match exactly one response evidence, got {len(matches)}")
        response_evidence_ids.append(matches[0])
    if len(set(response_evidence_ids)) != len(response_evidence_ids):
        raise rejected("two attempts matched the same response evidence")

    # 8. 作答类证据只能是本次作答本身：内容必须等于请求里的作答，题目必须是本次作答的题目。
    #    否则适配器可以把讲解或正确答案当成“学生原文”存下来（安全审查 S3）
    by_id = {e["evidence_id"]: e for e in evidence}
    for a, ev_id in zip(attempts, response_evidence_ids):
        e = by_id[ev_id]
        given = a["response"]
        if e["kind"] == "response_text" and e["payload"].get("text") != given.get("text"):
            raise rejected("response_text evidence differs from the student's response")
        if e["kind"] == "response_choice" and e["payload"].get("choice") != given.get("choice"):
            raise rejected("response_choice evidence differs from the student's response")
    extra = [e for e in evidence if e["kind"] in ("response_text", "response_choice") and e["evidence_id"] not in response_evidence_ids]
    if extra:
        raise rejected("response evidence that does not belong to any attempt")

    return Verified(
        evidence=evidence,
        semantics=semantics,
        human_review_required=hrr,
        review_reasons=reasons,
        response_evidence_ids=response_evidence_ids,
        admission_rewritten=rewritten,
    )


# ---------- 其余四个方法（specs/t03-conformance-other-methods） ----------
OUTPUT_METHODS = ("plan", "teach", "generate_variation", "report")
RESPONSE_SCHEMAS = {"plan": "PlanResponse", "teach": "TeachResponse", "generate_variation": "GenerateVariationResponse",
                    "report": "ReportResponse"}
# 请求里由平台带来的既有证据（plan、generate_variation 的请求不带证据）
REQUEST_EVIDENCE_FIELD = {"report": "evidence", "teach": "recent_evidence"}
MAX_TASK_MINUTES = 600  # 学习服务原有规则（plan.py），上移到这里


@dataclass
class VerifiedOutput:
    """平台对 plan / teach / generate_variation / report 结果的判定。

    evidence_drafts_present：响应带了证据草稿。契约的复核原因枚举里没有这一类，所以只作平台内部标记，
    不写进 review_reasons（spec 待人确认 1、5）；草稿不落库。
    dropped_refs：宽松模式（只给学习服务的 plan）下，别科前缀或未登记、因此被忽略的引用；严格模式下恒为空。"""
    semantics: str
    human_review_required: bool
    review_reasons: list[str]
    evidence_drafts_present: bool = False
    dropped_refs: list[str] = field(default_factory=list)


def _output_refs(response: dict) -> tuple[set[str], set[str]]:
    """响应里引用的题目与能力点：单数字段（item_ref、skill_node）加 plan 任务的复数字段（item_refs、skill_nodes）。"""
    items, nodes = collect_refs(response)
    for refs in _walk(response, "item_refs"):
        items.update(r for r in refs if isinstance(r, str))
    for refs in _walk(response, "skill_nodes"):
        nodes.update(r for r in refs if isinstance(r, str))
    return items, nodes


def verify_output(
    method: str,
    request: dict,
    response: dict,
    *,
    registered_items: dict[str, str],
    registered_nodes: set[str],
    prior_admission: dict[str, str] | None = None,
    lenient_refs: bool = False,
) -> VerifiedOutput:
    """plan / teach / generate_variation / report 结果的平台侧核对（spec 第一、二节）。

    registered_items：local item_id → 平台准入状态；registered_nodes：已登记的 local skill id；
    prior_admission：请求带来的既有证据（report 的 evidence、teach 的 recent_evidence）在平台库里查到的准入状态，
    请求里自带的 admission 不作数（与 verify 第 2 条同口径）。
    lenient_refs：只给学习服务的 plan 用（待人确认 2）——别科前缀与未登记的引用不拒绝，放进 dropped_refs，
    效力按剩下的引用判定；一致性测试一律严格。不通过抛 ContractViolation，消息只含编码化说明。"""
    if method not in OUTPUT_METHODS:
        raise ValueError(f"verify_output does not cover method {method}")
    if lenient_refs and method != "plan":
        raise ValueError("lenient_refs is only for plan")
    subject = request["context"]["subject"]

    # 1. 契约：schema、回显契约版本、数值有限
    version = request["context"].get("contract_version")
    errors = plugin_contract(version).validate(RESPONSE_SCHEMAS[method], response)
    if errors:
        raise rejected("contract: " + "; ".join(errors[:10]))
    if response.get("contract_version") != version:
        raise rejected("response contract_version differs from the request")
    for v in _numbers(response):
        if not math.isfinite(v):
            raise rejected("non-finite number in response")
    result = response["result"]

    # 2. 证据草稿：允许，但只进复核；草稿本身仍要可解析、不重复
    drafts = response.get("evidence", [])
    draft_ids = [e["evidence_id"] for e in drafts]
    if len(set(draft_ids)) != len(draft_ids):
        raise rejected("duplicate evidence_id in response")
    for e in drafts:
        try:
            parse_time(e["occurred_at"])
        except ValueError:
            raise rejected("evidence occurred_at is not a valid date-time") from None

    # 3. 证据引用闭合：只能指向请求带来、且平台库里查得到的证据，或本次草稿
    prior_admission = prior_admission or {}
    field_name = REQUEST_EVIDENCE_FIELD.get(method)
    given = {p["evidence_id"] for p in request.get(field_name, [])} if field_name else set()
    prior = {i: prior_admission[i] for i in given if i in prior_admission}
    if set(draft_ids) & given:
        raise rejected("evidence draft reuses an evidence_id from the request")
    referenced = set(response.get("evidence_ids", []))
    for ids in _walk(result, "evidence_ids"):
        referenced.update(ids)
    for e in drafts:
        src = e.get("payload", {}).get("source_evidence_id")
        if src:
            referenced.add(src)
    dangling = referenced - set(prior) - set(draft_ids)
    if dangling:
        raise rejected(f"evidence_ids not closed: {len(dangling)} unknown id(s)")

    # 4、5. 学科一致、已登记（plan 的宽松模式：不拒绝，记进 dropped_refs）
    items, nodes = _output_refs(response)
    dropped: set[str] = set()
    for ref in sorted(items | nodes):
        wrong_subject = ref.split(":", 1)[0] != subject
        unregistered = (local_id(ref) not in registered_items) if ref in items else (local_id(ref) not in registered_nodes)
        if not (wrong_subject or unregistered):
            continue
        if lenient_refs and not any(ref == e.get("item_ref") or ref == e.get("skill_node") for e in drafts):
            dropped.add(ref)
            continue
        if wrong_subject:
            raise rejected("item_ref or skill_node outside the request subject")
        missing_items = {local_id(r) for r in items} - set(registered_items)
        missing_nodes = {local_id(r) for r in nodes} - registered_nodes
        raise rejected(f"unregistered content: {len(missing_items)} item(s), {len(missing_nodes)} skill node(s)")
    items -= dropped

    # 按方法的规则（spec 第二节）
    if method == "plan":
        if any(t["estimated_minutes"] > MAX_TASK_MINUTES for t in result["tasks"]):
            raise rejected(f"task estimated_minutes exceeds {MAX_TASK_MINUTES}")
    elif method == "generate_variation":
        cands = result["candidates"]
        refs = [c["item_ref"] for c in cands]
        if len(set(refs)) != len(refs):
            raise rejected("duplicate candidate item_ref")
        if len(cands) > request["count"]:
            raise rejected("more candidates than the requested count")
        excluded = set(request.get("exclude_item_refs", [])) | ({request["source_item_ref"]} if "source_item_ref" in request else set())
        if excluded & set(refs):
            raise rejected("candidate is the source item or an excluded item")
        for c in cands:
            if c["admission"] != "admitted" or registered_items[local_id(c["item_ref"])] != "admitted":
                raise rejected("candidate item is not admitted on the platform")
            if c["content_version"]["subject"] != subject:
                raise rejected("candidate content_version outside the request subject")
    elif method == "teach":
        if result["hint_level_used"] > request["allowed_hint_level"]:
            raise rejected("hint_level_used exceeds allowed_hint_level")
        allowed_item = request.get("item_ref")
        if any("item_ref" in s and s["item_ref"] != allowed_item for s in result["segments"]):
            raise rejected("segment item_ref is not the requested item")

    # 6. 效力以平台为准：所引题目与所引证据在平台都已准入，且没有证据草稿，才可能是 formal。
    #    这四个方法不判分：适配器已自标 practice 时平台不再补复核原因；只有平台把 formal 降为 practice 时
    #    才补 content_not_admitted 并进复核（2026-12-19 用户经菜单定“只在降级时补”，见 lessons）
    all_admitted = all(registered_items[local_id(r)] == "admitted" for r in items) and all(
        prior[i] == "admitted" for i in referenced & set(prior))
    drafts_present = bool(drafts)
    declared_formal = response["semantics"] == "formal"
    semantics = "formal" if declared_formal and all_admitted and not drafts_present else "practice"
    reasons = list(response.get("review_reasons", []))
    if declared_formal and not all_admitted and "content_not_admitted" not in reasons:
        reasons.append("content_not_admitted")
    hrr = bool(response["human_review_required"]) or bool(reasons) or drafts_present
    return VerifiedOutput(semantics=semantics, human_review_required=hrr, review_reasons=reasons,
                          evidence_drafts_present=drafts_present, dropped_refs=sorted(dropped))
