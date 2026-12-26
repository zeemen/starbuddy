"""讲题对话（specs/t5-tutoring 第三节）：学生在一道再练题上看完提示仍卡住、或提交后没做对，和这一科的老师就这道题打字对话一轮。

- 只做数学（阿鸦）。模型、Prompt、输出检查都在阿鸦适配器里（adapters/aya/src/methods/chat.ts）；本模块决定“能不能聊”、组装请求、记等级。
- 开关 LEARNING_PRACTICE_CHAT 只收 dev / test：对话 Prompt 还是草稿。不开时一律 501 CHAT_UNAVAILABLE。
- 能不能聊由服务端看库里的事实，不信前端：
  - 还没作答：这道题的提示已经要到头（看过第 3 级，或再往上没有了），否则 409 HINT_FIRST；
  - 作答过（同一个作答键）：判分已出、不待复核，且是错或部分对，否则 409 CHAT_NOT_ALLOWED。对错只读判分结果（规则 3）。
- 对话历史由 BFF 从自己封存的内容里取出，不收前端拼的；这里只核对形状。
- 老师的话给出之前，先把这道题记成看过第 3 级提示（platform.practice_hint）：之后做对不算独立做对。写不进就不给。
  固定的话（没答好、暂时用不了、转介）没有讲题，不记等级。
- 不握着单元锁等模型：只在记等级时拿锁。
- 计量在 BFF（预留、结算、释放），模型路由调用前另核一次预留。日志与计数只有状态，不记学生 ID 与原文。
"""
from __future__ import annotations

import json
import logging
import uuid

from ..adapter_client import call_adapter
from ..checks import ContractViolation, verify_output
from ..contract import plugin_contract
from ..errors import IngestError
from .. import referral
from ..lesson.service import DEFINITE, SUBJECTS as PERSONA
from . import answer as A
from . import hint as H
from . import queue as Q
from . import store
from .service import HINT_SUBJECTS, UUID_RE, PracticeService, err

log = logging.getLogger("starbuddy.learning.practice")
# 单次调用上限要大于适配器等模型的上限（adapters/aya/src/route-client.ts 的 9.5 秒）：超时由适配器先应答成“暂时用不了”
TIMEOUT = 12.0
MAX_MESSAGE = 200
MAX_TUTOR = 400
MAX_HISTORY = 6     # 3 轮
REPLY, BLOCKED, UNAVAILABLE, REFERRAL = "reply", "blocked", "unavailable", "referral"
# 阿鸦标在 model_version 里的固定话（CHAT_FIXED）；model: 开头才是模型的话
FIXED = {"algo:aya-chat-blocked@": BLOCKED, "algo:aya-chat-unavailable@": UNAVAILABLE, "algo:aya-chat-referral@": REFERRAL}


def read_history(history: object, message: object) -> list[tuple[str, str]]:
    """历史（一问一答，最多 3 轮）加这一句，按先后排好；形状不对 400，不回显内容。"""
    bad = err(400, "INVALID_REQUEST", "message or history is not valid")
    if not isinstance(message, str) or not message.strip() or len(message) > MAX_MESSAGE:
        raise bad
    if not isinstance(history, list) or len(history) > MAX_HISTORY or len(history) % 2:
        raise bad
    turns = []
    for i, h in enumerate(history):
        role, limit = ("tutor", MAX_TUTOR) if i % 2 else ("student", MAX_MESSAGE)
        if not isinstance(h, dict) or set(h) != {"role", "text"} or h["role"] != role:
            raise bad
        if not isinstance(h["text"], str) or not h["text"].strip() or len(h["text"]) > limit:
            raise bad
        turns.append((role, h["text"]))
    return [*turns, ("student", message)]


def read_reply(data: dict) -> tuple[str, str] | None:
    """（状态，原文）；不是一段文字、或不是对话给出的（例如适配器没配模型路由，回了提示原文）返回 None。"""
    result, version = data["result"], data["model_version"]
    segs = result["segments"]
    if len(segs) != 1 or segs[0]["type"] != "text" or not segs[0]["text"].strip():
        return None
    status = REPLY if version.startswith("model:") else next((s for p, s in FIXED.items() if version.startswith(p)), None)
    # 转介标记与固定话必须对得上：标了转介却是别的话，或反过来，都不外露
    if status is None or (result["referral_triggered"] is True) != (status == REFERRAL):
        return None
    return status, segs[0]["text"]


def _request(*, student: str, subject: str, key: str, usage_id: str, skill: str, item_ref: str, level: int, submitted: bool) -> dict:
    return {"context": {"request_id": str(uuid.uuid4()), "contract_version": H.CONTRACT, "subject": subject, "student_ref": student,
                        "data_class": "L2", "usage_id": usage_id, "idempotency_key": key},
            "mode": "hint", "skill_node": f"{subject}:{skill}", "item_ref": item_ref, "allowed_hint_level": level,
            "persona": dict(PERSONA[subject]), "answer_submitted": submitted}


async def _record_level(svc: PracticeService, student: str, subject: str, unit: Q.Unit, item_id: str) -> None:
    async with A.unit_lock(svc, A.lock_name(student, subject, unit)):
        async with store.tx(svc.pool) as conn:
            if (await store.hint_levels(conn, student, subject, item_id))[1] < H.MAX_LEVEL:
                await store.insert_hint(conn, student, subject, item_id, H.MAX_LEVEL, True)


async def chat(svc: PracticeService, *, student: str, subject: str, ticket: object, answer_key: object, message: object,
               history: object, key: object, usage_id: object) -> dict:
    svc.check_subject(student, subject)
    if subject not in HINT_SUBJECTS:
        raise err(400, "SUBJECT_NOT_SUPPORTED", "chat is only available for aya")
    if not all(isinstance(k, str) and A.UUID4_RE.fullmatch(k) for k in (key, answer_key)) or key == answer_key:
        raise err(400, "INVALID_REQUEST", "idempotency_key and answer_key must be two different lowercase UUIDv4")
    if not isinstance(usage_id, str) or not UUID_RE.fullmatch(usage_id):
        raise err(400, "INVALID_REQUEST", "usage_id must be a lowercase UUID")
    turns = read_history(history, message)
    if not svc.chat_enabled or not svc.hints_ready or subject not in svc.adapters:
        raise err(501, "CHAT_UNAVAILABLE", "chat is not available on this service")
    now = svc.clock()
    t = svc.ticket_of(ticket, now)
    if t.student != student or t.subject != subject:
        svc.stats["ticket_invalid"] += 1
        raise err(403, "TICKET_INVALID", "practice ticket is not valid")
    unit = Q.Unit(t.node_id, t.cognitive_level)
    item_ref = f"{subject}:{t.item_id}"
    async with store.tx(svc.pool) as conn:
        state = await store.grade_key_student(conn, answer_key)
        graded = await store.graded_answer(conn, student, subject, t.item_id, A.v4_shaped(f"{answer_key}|attempt")) if state else None
        skill = await store.item_skill(conn, subject, t.item_id)
        asked, _ = await store.hint_levels(conn, student, subject, t.item_id)
    if skill is None:
        raise err(422, "CONTENT_NOT_REGISTERED", "item has no registered skill node")
    common = dict(student=student, subject=subject, usage_id=usage_id, skill=skill, item_ref=item_ref)
    if state is not None:
        if state.student != student or graded is None or graded.human_review_required or graded.verdict not in ("incorrect", "partial"):
            svc.stats["chat_not_allowed"] += 1
            raise err(409, "CHAT_NOT_ALLOWED", "chat after answering is only for answers graded incorrect or partial")
        level = graded.hint_level
    else:
        await A.check_round_open(svc, t, student, subject, unit, now)
        if asked < H.MAX_LEVEL:
            # 题目的提示可能不到 3 级：再往上要一级（不给学生看、不记等级），没有了才算要到头
            # 键不能与学生真要这一级时的键相同（hint.py）：同键不同请求适配器会拒，学生就拿不到那一级了
            probe = _request(key=A.v4_shaped(f"{key}|chat-probe|{asked + 1}"), level=asked + 1, submitted=False, **common)
            if (await H._ask(svc, probe, item_ref, asked + 1))[0] != H.NONE:
                svc.stats["chat_hint_first"] += 1
                raise err(409, "HINT_FIRST", "ask for the remaining hints first")
        # 固定给 3，不用 asked：聊过一轮后 asked 会变成 3，同一个键重试时请求必须一字不差
        level = H.MAX_LEVEL
    req = _request(key=key, level=level, submitted=state is not None, **common)
    req["conversation"] = [{"turn_id": A.v4_shaped(f"{key}|turn|{i}"), "role": role, "content": text} for i, (role, text) in enumerate(turns)]
    if plugin_contract(H.CONTRACT).validate("TeachRequest", req):
        raise err(500, "INTERNAL", "assembled chat request does not match the contract", retryable=True)
    try:
        data = await call_adapter(svc.client, svc.adapters[subject], "teach", req, TIMEOUT)
    except IngestError as e:
        if e.status not in DEFINITE or e.retryable:
            raise err(503, "UPSTREAM_UNAVAILABLE", "adapter is unavailable", retryable=True) from None
        svc.stats["chat_refused"] += 1
        log.warning(json.dumps({"event": "practice_chat_refused", "subject": subject, "status": e.status}, ensure_ascii=False))
        raise err(422, "CHAT_NOT_SUPPORTED", "chat is not available for this item") from None
    try:
        await verify_output(svc.pool, "teach", req, data)
    except ContractViolation:
        raise err(502, "ADAPTER_RESULT_REJECTED", "adapter reply does not match the contract") from None
    if data["model_version"].startswith("algo:aya-hint-ladder@"):  # 适配器没配模型路由：回的是提示原文，不当成老师的话
        svc.stats["chat_no_route"] += 1
        raise err(501, "CHAT_UNAVAILABLE", "chat is not available on this service")
    out = read_reply(data)
    if out is None:
        raise err(502, "ADAPTER_RESULT_REJECTED", "adapter reply does not match the contract")
    status, text = out
    if status == REPLY:
        await _record_level(svc, student, subject, unit, t.item_id)   # 先记等级再给老师的话
    elif status == REFERRAL:
        await referral.record(svc.pool, student, referral.PRACTICE_CHAT)   # 记不进去也照样给这句话
    svc.stats[f"chat_{status}"] += 1
    log.info(json.dumps({"event": "practice_chat", "subject": subject, "status": status}, ensure_ascii=False))
    return {"status": status, "text": text}
