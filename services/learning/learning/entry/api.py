"""点点课堂外入口的意图判断接口（只供 BFF 调用；接口定义 services/learning/openapi/entry-internal.v0.yaml；
specs/diandian-entry-intent PR 3，[NEEDS-HUMAN]：模型调用、计量判断）。

- 鉴权与讲评课、再练同一做法：只认 BFF 的会话令牌（LEARNING_SESSION_TOKEN）。请求体限 64 KB，JSON 拒绝 NaN 与重复键，未知键一律 400。
  学习服务不认学生身份：BFF 负责“只认学生本人”，这里只做处理判据（LT-06：退出、删除、没有有效同意 → 404）。
- 学生原文只在内存里经过：不落库、不进日志、不进异常文本；日志只记接口名、状态码、错误码、耗时（与讲评课同口径），
  不记意图、科目、知识点与学生 ID。意图与选择不汇总成偏好，不进画像（规则 12）。
- 模型调用走路由表 T1 × L2（境内已备案模型）。不扣学生额度（规格第六节第 3 条）：usage_id 与 idempotency_key 每次新生成，
  只用于路由的幂等与调用账本（只记哈希）；成本由路由的成本护栏管。
- 学生在选择卡上点“不是题目，想找人说说”（specs/diandian-entry-talk）：/internal/v1/entry/referral 只收学生，不收文字、不调模型，留一条转介记录。
- 返回只有结构化决定，没有给学生看的文字：话术是点点规格书 4.15 的人写人审占位，由前端按决定取用。
- 没开（LEARNING_ENTRY_INTENT 不是 1）一律 501 ENTRY_UNAVAILABLE。
"""
from __future__ import annotations

import json
import logging
import time
import uuid
from typing import Any, Awaitable, Callable

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from .. import processing, referral
from ..diagnosis.api import _body, _keys
from ..errors import IngestError
from ..lesson.service import UUID_RE
from ..store import learning_tx
from . import signals
from .intent_prompt import MAX_CATALOG, MAX_TEXT_CHARS, CatalogNode, IntentResult, classify

log = logging.getLogger("starbuddy.learning.entry")

# 可以带题来问的科目与给模型看的名称（英语搁置）。哪几科对这个学生开通由 BFF 按 platform.subject_enrollment 给
SUBJECT_NAMES = {"aya": "数学", "wenli": "语文", "zhixing": "道德与法治"}
# 置信度阈值：低于它出选择卡（规格第六节第 4 条：先定 0.8，待教研用评测集校准）
CONFIDENCE_THRESHOLD = 0.8
# 等模型的时间上限：学生在等，超过就出选择卡（路由表 T1 的单次超时是 20 秒）
DEADLINE_MS = 10_000
NODE_NAME_MAX = 64
REFERRAL_DECISION = {"decision": "referral", "intent": None, "subject": None, "node_id": None}
DECISIONS = ("route", "choose", "close", "referral", "back_to_study")

CATALOG_SQL = """
SELECT v.subject::text AS subject, n.id::text AS node_id, n.name
  FROM kge.map_version v
  JOIN kge.knowledge_node n ON n.map_version_id = v.id
 WHERE v.status = 'published' AND v.subject::text = ANY($1::text[])
   AND n.status = 'active' AND n.level = 'node'
 ORDER BY v.subject, n.id
 LIMIT $2"""


async def load_catalog(pool: Any, subjects: list[str]) -> tuple[CatalogNode, ...]:
    """已开通科目的已发布地图里全部有效知识节点（level = node）。超过 MAX_CATALOG 时不给模型清单：
    模型只判意图与科目，提示与好好学都不直接路由（出选择卡）；缩小候选的办法待人确认（lessons）"""
    async with learning_tx(pool) as conn:
        rows = await conn.fetch(CATALOG_SQL, subjects, MAX_CATALOG + 1)
    if len(rows) > MAX_CATALOG:
        return ()
    return tuple(CatalogNode(r["node_id"], r["subject"], (r["name"] or "")[:NODE_NAME_MAX]) for r in rows)


def decide(r: IntentResult, text: str = "", threshold: float = CONFIDENCE_THRESHOLD) -> dict[str, Any]:
    """规格第二节第 2、3 条与第三节第 4 条：
    - 情绪信号（合格输出里 other / emotion）不看置信度，一律转介：选择卡上没有这一项，低置信度也不能把它丢掉；
    - 模型不可用或输出不合格时查一遍关键词（entry/signals.py），命中也转介；模型给了合格结果就以模型为准；
    - 置信度够：later 关掉；other（闲聊、问平台）一句引回学习；hint / learn 有科目与知识点才直接路由；
    - 其余（拿不准、输出不合格、路由失败、没有知识点）出选择卡。选择卡带上模型给的科目与第一个知识点（有才带），
      学生选了“要提示 / 好好学”而没有科目或知识点时，前端引到科目选择（2026-12-07 用户确认）。"""
    def out(decision: str, intent: str | None = None, subject: str | None = None, node: str | None = None) -> dict[str, Any]:
        return {"decision": decision, "intent": intent, "subject": subject, "node_id": node}

    if r.valid and r.intent == "other" and r.other_kind == "emotion":
        return out("referral")
    if not r.valid and signals.fallback(text):
        return out("referral")
    sure = r.valid and r.confidence >= threshold
    if sure and r.intent == "later":
        return out("close")
    if sure and r.intent == "other":
        return out("back_to_study")
    if sure and r.intent in ("hint", "learn") and r.subject is not None and r.node_ids:
        return out("route", r.intent, r.subject, r.node_ids[0])
    if not r.valid:
        return out("choose")
    return out("choose", None, r.subject, r.node_ids[0] if r.node_ids and r.subject is not None else None)


def _student(b: dict) -> str:
    student = b["student_ref"]
    if not isinstance(student, str) or not UUID_RE.fullmatch(student.lower()):
        raise IngestError(400, "INVALID_REQUEST", "bad student_ref")
    return student.lower()


def _check(b: dict) -> tuple[str, list[str], str]:
    student, subjects, text = _student(b), b["subjects"], b["text"]
    if not (isinstance(subjects, list) and all(isinstance(x, str) for x in subjects) and isinstance(text, str)):
        raise IngestError(400, "INVALID_REQUEST", "bad field types")
    if not subjects or len(set(subjects)) != len(subjects) or any(x not in SUBJECT_NAMES for x in subjects):
        raise IngestError(400, "SUBJECT_NOT_SUPPORTED", "subjects must be distinct codes among aya, wenli, zhixing")
    if not text.strip() or len(text) > MAX_TEXT_CHARS:
        raise IngestError(400, "INVALID_REQUEST", f"text must be 1-{MAX_TEXT_CHARS} characters")
    return student, sorted(subjects), text


def register(app: FastAPI, authorized: Callable[[Request], bool], state: dict, *, enabled: bool) -> None:
    allowed = processing.gate(state)

    async def run(name: str, request: Request, fn: Callable[[], Awaitable[dict]]) -> JSONResponse:
        started = time.monotonic()
        record: dict = {"method": f"entry:{name}"}
        try:
            if not authorized(request):
                raise IngestError(401, "UNAUTHENTICATED", "missing or invalid service token")
            out = await fn()
            record["status"] = 200
            return JSONResponse(out, status_code=200)
        except IngestError as e:
            record.update(status=e.status, code=e.code)
            return JSONResponse(e.problem(), status_code=e.status, media_type="application/problem+json",
                                headers={"retry-after": "2"} if e.retryable else None)
        except Exception as e:  # noqa: BLE001 不记异常消息：可能带出学生原文
            record.update(status=500, code="INTERNAL", error_class=type(e).__name__[:48])
            return JSONResponse(IngestError(500, "INTERNAL", "internal error", retryable=True).problem(), status_code=500,
                                media_type="application/problem+json")
        finally:
            record["duration_ms"] = round((time.monotonic() - started) * 1000)
            log.info(json.dumps(record, ensure_ascii=False))

    @app.post("/internal/v1/entry/intent")
    async def intent(request: Request) -> JSONResponse:
        async def fn() -> dict:
            b = await _body(request)
            _keys(b, {"student_ref", "subjects", "text"})
            if not enabled:
                raise IngestError(501, "ENTRY_UNAVAILABLE", "entry intent is not enabled on this service")
            student, subjects, text = _check(b)
            await allowed(student)
            if signals.urgent(text):   # 最明确的话不等模型：模型慢或出错时学生也马上看到转介话术
                await referral.record(state.get("pool"), student, referral.ENTRY)
                return REFERRAL_DECISION
            catalog = await load_catalog(state.get("pool"), subjects)
            router = state.get("router")
            if router is None:   # 开着却没有路由（只在测试注入时可能）：按拿不准出选择卡
                result = IntentResult(intent="unclear", rejected="route_failed")
            else:
                result = await classify(router, text, {s: SUBJECT_NAMES[s] for s in subjects}, catalog,
                                        usage_id=str(uuid.uuid4()), idempotency_key=str(uuid.uuid4()), deadline_ms=DEADLINE_MS)
            out = decide(result, text)
            if out["decision"] == "referral":
                await referral.record(state.get("pool"), student, referral.ENTRY)   # 只记触发过，不带原文与意图；记不进去也照样返回
            return out
        return await run("intent", request, fn)

    @app.post("/internal/v1/entry/referral")
    async def ask_for_person(request: Request) -> JSONResponse:
        async def fn() -> dict:
            b = await _body(request)
            _keys(b, {"student_ref"})
            if not enabled:
                raise IngestError(501, "ENTRY_UNAVAILABLE", "entry intent is not enabled on this service")
            student = _student(b)
            await allowed(student)
            await referral.record(state.get("pool"), student, referral.ENTRY)
            return REFERRAL_DECISION
        return await run("referral", request, fn)
