"""洞察服务内部接口：POST /internal/v1/exam-record/deleted（specs/sie-guardian-item-deletion 第九节第 1 条；接口定义
services/insight/openapi/exam-record-deleted-internal.v0.yaml，放在服务目录、不进 packages/contracts，沿用月度计划内部接口的先例）。

BFF 经 0072 insight.delete_exam_record 删掉一条考试记录之后调用：洞察服务撤回以已删记录为对象的考试判断，事实指向它的
“数据有误”异议以 fact_corrected 结案（Sie03Store.retire_deleted_exams，规则 11：判断只由洞察服务写）。

- 鉴权：Bearer 服务间令牌，只收 BFF（其他调用方 401）；必须带 actor = {role: student | guardian, actor_ref: 账号}，
  在库内经 insight.verify_actor（0044）再核为该学生本人或有效绑定家长；不通过与档案不存在同一个回答（404）。
- 请求体不带记录 ID：按学生扫“对象记录已不存在”的考试判断与异议，重复调用幂等（没有可处理的就不写）。
  每天的到期扫描（insight.jobs sweep）兜底同一件事，补本接口调用失败的情况。
- 结果只回撤回与结案的条数，不回判断或异议 ID。日志只记接口名、调用方、状态码、错误码、耗时；不记学生 ID、账号与请求体。不计量。
"""
from __future__ import annotations

import json
import logging
import re
import time
from typing import Any, Callable

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from .errors import ServiceError, internal, invalid, not_found, unauthenticated

log = logging.getLogger("starbuddy.insight.exam_deleted")
PATH = "/internal/v1/exam-record/deleted"
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
ROLES = frozenset({"student", "guardian"})


def parse_body(body: Any) -> tuple[str, dict]:
    if not isinstance(body, dict) or set(body) != {"student_id", "actor"}:
        raise invalid("request body must have exactly student_id and actor")
    sid, actor = body["student_id"], body["actor"]
    if not isinstance(sid, str) or not UUID.fullmatch(sid):
        raise invalid("student_id must be a lowercase uuid")
    if not (isinstance(actor, dict) and set(actor) == {"role", "actor_ref"} and actor["role"] in ROLES
            and isinstance(actor["actor_ref"], str) and UUID.fullmatch(actor["actor_ref"])):
        raise invalid("actor must be {role: student | guardian, actor_ref}")
    return sid, actor


def register(app: FastAPI, *, caller_of: Callable[[Request], str | None], read_body: Callable[[Request], Any], state: dict) -> None:
    @app.post(PATH)
    async def exam_record_deleted(request: Request) -> JSONResponse:
        started = time.monotonic()
        record: dict[str, Any] = {"method": "exam_record.deleted"}
        try:
            caller = caller_of(request)
            record["caller"] = caller
            if caller != "bff":
                raise unauthenticated()
            student, actor = parse_body(await read_body(request))
            # 库内再核：BFF 代表的是该学生本人或有效绑定家长；不通过与档案不存在同一个回答
            if not await state["verifier"].verify(actor, actor["role"], student):
                raise not_found()
            out = await state["ops"].retire_deleted_exams(student)
            record["status"] = 200
            return JSONResponse({"withdrawn": len(out.withdrawn_claims), "settled": len(out.settled)})
        except ServiceError as e:
            record.update(status=e.status, code=e.code)
            return JSONResponse(e.problem(), status_code=e.status, media_type="application/problem+json")
        except Exception as e:  # noqa: BLE001 不记异常消息：可能带出数据
            record.update(status=500, code="INTERNAL", error_class=type(e).__name__[:48])
            return JSONResponse(internal().problem(), status_code=500, media_type="application/problem+json")
        finally:
            record["duration_ms"] = round((time.monotonic() - started) * 1000)
            log.info(json.dumps(record, ensure_ascii=False))
