"""再练、复测道法作答判分后接着跑过程诊断（specs/zhixing-process-diagnose-trigger 第三节）。

- 只在开关 LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE=1 时跑，只对 PROCESS_SUBJECTS（道法）；判分不论对错、不论是否待复核都跑。
- 请求由刚才的判分信封派生：同一道作答（attempt_id、item_ref、occurred_at 原字符串、作答、提示等级），同一写入情境（ingest 原样），
  幂等键 v4_shaped(判分键 | process)，进程内调 IngestService.ingest("diagnose")：既往证据从库里组装、只写观察（specs/zhixing-process-diagnose）。
- 计量：meter.follows_grade，跟着判分口径走（搭这道作答的计量，不另扣）：客观题只认 counted，简答认这道作答的 AI 预留
  （reserved、settled；specs/zhixing-process-diagnose-subjective-meter）。判分口径由调用方传入判分用的同一个对象。
- 有时间预算；超时、拒收、出错只记计数与一行日志（学科、结果、错误码），不影响作答的返回；不重试，同一作答的幂等重放会再走一遍
  （过程诊断的键已成功就直接回放，不调适配器）。
"""
from __future__ import annotations

import asyncio
import copy
import json
import logging
import uuid

from . import meter as M
from .errors import IngestError
from .metrics import PROCESS_DIAGNOSE

log = logging.getLogger("starbuddy.learning.process_after")

PROCESS_SUBJECTS = frozenset({"zhixing"})
VERSION = "1.0.0"
NS = uuid.UUID("6b1f0d4e-8a2c-4f3b-9d5e-7c1a2b3e4f50")


def process_key(grade_key: str) -> str:
    """过程诊断的幂等键：由判分键确定地派生（UUIDv4 形状），同一作答重放得到同一个键"""
    b = bytearray(uuid.uuid5(NS, f"{grade_key}|process").bytes)
    b[6] = (b[6] & 0x0F) | 0x40
    b[8] = (b[8] & 0x3F) | 0x80
    return str(uuid.UUID(bytes=bytes(b)))


def envelope(grade_body: dict) -> dict:
    """由判分信封派生过程诊断信封：作答与写入情境原样，换幂等键与 request_id"""
    g = grade_body["request"]
    ctx = g["context"]
    request = {
        "context": {**copy.deepcopy(ctx), "request_id": str(uuid.uuid4()), "idempotency_key": process_key(ctx["idempotency_key"])},
        "mode": "process",
        "attempts": [copy.deepcopy(g["attempt"])],
    }
    return {"request": request, "ingest": dict(grade_body["ingest"])}


async def after_grade(ingest, grade_body: dict, summary: dict, *, grade_basis: M.MeterBasis) -> str | None:
    """判分已落库之后调用；返回结果（ok 写入、dedup 回放、error 拒收或出错、timeout 超时；取值沿用指标的结果枚举），没跑返回 None。从不抛出。"""
    settings = ingest.settings
    ctx = grade_body["request"]["context"]
    subject = ctx["subject"]
    if not settings.process_diagnose_after_grade or subject not in PROCESS_SUBJECTS:
        return None
    if summary.get("learner_model_updated") is False:
        return None  # C 级不进学习者模型，过程诊断也不会被放行
    code = None
    try:
        _, replayed = await asyncio.wait_for(
            ingest.ingest("diagnose", envelope(grade_body), VERSION,
                          meter=M.follows_grade(ctx["usage_id"], ctx["idempotency_key"], grade_basis)),
            settings.process_diagnose_budget_seconds)
        outcome = "dedup" if replayed else "ok"
    except asyncio.TimeoutError:
        outcome = "timeout"
    except IngestError as e:
        outcome, code = "error", e.code
    except Exception as e:  # noqa: BLE001  失败不外溢：作答已经落库
        outcome, code = "error", type(e).__name__[:48]
    PROCESS_DIAGNOSE.labels(subject=subject, outcome=outcome).inc()
    line = {"event": "process_diagnose_after_grade", "subject": subject, "outcome": outcome,
            "purpose": grade_body["ingest"].get("purpose")}
    if code is not None:
        line["code"] = code
    (log.info if code is None and outcome != "timeout" else log.warning)(json.dumps(line, ensure_ascii=False))
    return outcome
