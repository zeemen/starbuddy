"""转介留记录（specs/t6-referral-record 第二节，迁移 0095）。

讲题对话与点点入口给出转介话术时各调一次：经库函数 platform.record_referral 记“系统给过转介话术”，
只有学生与入口，没有学生说的话，也不是对学生状态的判断。

记不进去（库慢、断开、迁移没执行）不影响学生看到那句话：最多等 TIMEOUT 秒，失败只计数并记一条日志，
日志里没有学生 ID、原文与库的错误文本。失败接告警（deploy/observability/alerts.yaml）。
"""
from __future__ import annotations

import asyncio
import json
import logging
from typing import Any

from . import metrics
from .store import learning_tx

log = logging.getLogger("starbuddy.learning.referral")
PRACTICE_CHAT, ENTRY = "practice_chat", "entry"
TIMEOUT = 2.0


async def record(pool: Any, student: str, source: str) -> None:
    try:
        async with asyncio.timeout(TIMEOUT):
            async with learning_tx(pool) as conn:
                await conn.execute("SELECT platform.record_referral($1::uuid, $2)", student, source)
        outcome = "ok"
    except TimeoutError:
        outcome = "timeout"
        log.error(json.dumps({"event": "referral_record_failed", "method": source, "error_class": "timeout"}, ensure_ascii=False))
    except Exception as e:  # noqa: BLE001 不记异常消息：库的错误文本里可能有学生 ID
        outcome = "error"
        log.error(json.dumps({"event": "referral_record_failed", "method": source, "error_class": type(e).__name__[:48]}, ensure_ascii=False))
    metrics.REFERRAL_RECORD.labels(outcome=outcome).inc()
