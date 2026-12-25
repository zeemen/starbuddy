"""再练提示（specs/t5-tutoring 第二节）：学生点一次“要提示”给下一级，提交前最多到第 3 级；不调模型。

- 只做数学（阿鸦）的错题再练；延迟复测没有这个入口（它要测独立完成）。
- 原文只来自内容包：经插件契约 1.1.0 的 teach(mode: hint) 取回，平台不改写。阿鸦判定那一级原文含标准答案时不给，
  只指回题目（status = withheld，不算看过提示）；那道题没有更高一级时 status = none。
- 等级由服务端记，不信前端：核对都通过、拿到原文之后先写 platform.practice_hint（迁移 0094），写成了才返回原文；
  写不进就报错、不给原文。记录按“学生 × 题目”，不按票据：换一张票据不会清零。
- 请求带要看第几级，只能是已要过的级别（重看，不再写行）或紧接着的下一级；跳级 409 HINT_SKIPPED（防连点跳级）。
- 与作答拿同一把单元锁：作答已经提交过（不论成败）的票据不再给提示，所以同一个作答键重试时上报的等级不变。
- 作答上报的 hint_level_used 由 store.answer_hint_level 读出：上次作答这道题之后给出过的最高等级（第 0 级是思路提醒，看过仍是 0）。
- 不计量（BFF 不扣次）；usage_id 只为满足契约的必填项，是这张票据作答用的那一个。
- 返回只有等级、原文与还能不能要下一级；日志与计数只有等级和状态，不记学生 ID 与原文。
"""
from __future__ import annotations

import json
import logging
import uuid

from ..adapter_client import call_adapter
from ..checks import ContractViolation, verify_output
from ..contract import plugin_contract
from ..errors import IngestError
from ..lesson.service import DEFINITE, SUBJECTS as PERSONA
from . import answer as A
from . import queue as Q
from . import store
from .service import UUID_RE, PracticeService, err

log = logging.getLogger("starbuddy.learning.practice")
CONTRACT = "1.1.0"
SUBJECTS = frozenset({"aya"})
MAX_LEVEL = 3
TIMEOUT = 5.0
GIVEN, WITHHELD, NONE = "given", "withheld", "none"


def read_segment(data: dict, item_ref: str, level: int) -> tuple[str, str | None] | None:
    """（状态，原文）；形状或等级对不上返回 None（不外露）。"""
    result = data["result"]
    segs = result["segments"]
    if len(segs) != 1:
        return None
    seg, used = segs[0], result["hint_level_used"]
    if seg["type"] == "item_ref" and seg["item_ref"] == item_ref and used == 0:
        return WITHHELD, None
    if seg["type"] != "text" or not seg["text"].strip():
        return None
    # 给的等级比要的低：这道题的提示到头了（那一级原文已经看过，不重复给）
    return (GIVEN, seg["text"]) if used == level else (NONE, None)


async def _ask(svc: PracticeService, req: dict, item_ref: str, level: int) -> tuple[str, str | None]:
    subject = req["context"]["subject"]
    try:
        data = await call_adapter(svc.client, svc.adapters[subject], "teach", req, TIMEOUT)
    except IngestError as e:
        if e.status in DEFINITE and not e.retryable:
            svc.stats["hint_refused"] += 1
            log.warning(json.dumps({"event": "practice_hint_refused", "subject": subject, "status": e.status}, ensure_ascii=False))
            return NONE, None
        raise err(503, "UPSTREAM_UNAVAILABLE", "adapter is unavailable", retryable=True) from None
    rejected = err(502, "ADAPTER_RESULT_REJECTED", "adapter hint does not match the contract")
    try:
        await verify_output(svc.pool, "teach", req, data)
    except ContractViolation:
        raise rejected from None
    out = read_segment(data, item_ref, level)
    if out is None:
        raise rejected
    return out


async def hint(svc: PracticeService, *, student: str, subject: str, ticket: object, level: object, key: object, usage_id: object) -> dict:
    svc.check_subject(student, subject)
    if subject not in SUBJECTS:
        raise err(400, "SUBJECT_NOT_SUPPORTED", "hints are only available for aya")
    if not isinstance(level, int) or isinstance(level, bool) or not 0 <= level <= MAX_LEVEL:
        raise err(400, "INVALID_REQUEST", "level must be an integer between 0 and 3")
    if not isinstance(key, str) or not A.UUID4_RE.fullmatch(key):
        raise err(400, "INVALID_REQUEST", "idempotency_key must be a lowercase UUIDv4")
    if not isinstance(usage_id, str) or not UUID_RE.fullmatch(usage_id):
        raise err(400, "INVALID_REQUEST", "usage_id must be a lowercase UUID")
    if not svc.hints_ready or subject not in svc.adapters:
        raise err(501, "HINT_UNAVAILABLE", "hints are not available on this service")
    now = svc.clock()
    t = svc.ticket_of(ticket, now)
    if t.student != student or t.subject != subject:
        svc.stats["ticket_invalid"] += 1
        raise err(403, "TICKET_INVALID", "practice ticket is not valid")
    unit = Q.Unit(t.node_id, t.cognitive_level)
    item_ref = f"{subject}:{t.item_id}"
    async with A.unit_lock(svc, A.lock_name(student, subject, unit)):
        async with store.tx(svc.pool) as conn:
            submitted = await store.grade_key_student(conn, key) is not None
            skill = await store.item_skill(conn, subject, t.item_id)
            asked, _ = await store.hint_levels(conn, student, subject, t.item_id)
        if submitted:
            svc.stats["ticket_used"] += 1
            raise err(409, "TICKET_USED", "this practice ticket has already been answered")
        await A.check_round_open(svc, t, student, subject, unit, now)
        if level > asked + 1:
            svc.stats["hint_skipped"] += 1
            raise err(409, "HINT_SKIPPED", "ask for the next hint level first")
        if skill is None:
            raise err(422, "CONTENT_NOT_REGISTERED", "item has no registered skill node")
        req = {"context": {"request_id": str(uuid.uuid4()), "contract_version": CONTRACT, "subject": subject, "student_ref": student,
                           "data_class": "L2", "usage_id": usage_id, "idempotency_key": A.v4_shaped(f"{key}|hint|{t.item_id}|{level}")},
               "mode": "hint", "skill_node": f"{subject}:{skill}", "item_ref": item_ref, "allowed_hint_level": level,
               "persona": dict(PERSONA[subject]), "answer_submitted": False}
        if plugin_contract(CONTRACT).validate("TeachRequest", req):
            raise err(500, "INTERNAL", "assembled hint request does not match the contract", retryable=True)
        status, text = await _ask(svc, req, item_ref, level)
        if status != NONE and level > asked:
            # 先落库再返回：这里失败就抛出去，学生看不到原文，也就不会“看过提示却按没看过记”
            async with store.tx(svc.pool) as conn:
                await store.insert_hint(conn, student, subject, t.item_id, level, status == GIVEN)
    svc.stats[f"hint_{status}"] += 1
    log.info(json.dumps({"event": "practice_hint", "subject": subject, "level": level, "status": status, "replayed": level <= asked},
                        ensure_ascii=False))
    out: dict = {"status": status, "level": level, "next_level": level + 1 if status != NONE and level < MAX_LEVEL else None}
    if text is not None:
        out["text"] = text
    return out
