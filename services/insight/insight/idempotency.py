"""洞察服务写入工具的幂等记录（迁移 0070，specs/sie-deletion-generation 第二节第 3 步 3b）。

契约：写入类工具同 key 同体返回同一结果的当前状态、同 key 异体 409 IDEMPOTENCY_CONFLICT；key 的作用域 = 调用方 + 工具 + 学生。
记录只有请求指纹（SHA-256，不含 context.request_id）与结果 ID（异议 ID / 预测 ID），不存响应内容（用户 2026-12-09 选定；
CLAUDE.md 规则 2）：重放时由工具层按 ID 回库重读、重组响应，返回的是那条异议 / 预测的当前状态。有效期 24 小时，库里定。

- DbIdempotencyStore：生产实现，读写 insight.tool_idempotency（只有 starbuddy_insight 能读写；过期行由定时任务清理）。
  写入用 ON CONFLICT … WHERE 已过期：同一个键还有效时不覆盖（并发的两次同 key 请求，后写的那次不改记录）。
- MemoryIdempotencyStore：ToolCore 单独构造（不连库的单元测试）时的缺省实现，同一组语义，不跨进程。
记录写入失败不影响已经完成的写入：只记一条日志（编码，不带数据），调用方照常拿到结果；重试由库里的天然幂等兜底
（同一人同一判断同一类的未结束异议返回原异议、每场考试一条预测）。
"""
from __future__ import annotations

import hashlib
import json
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any, Mapping, Protocol

import asyncpg

TTL_SECONDS = 24 * 3600
# 工具 → 结果类型、结果里的 ID 字段（与 0070 / 0071 的 tool_idempotency_kind 约束一致）
RESULT_KINDS: dict[str, tuple[str, str]] = {
    "insight.dispute": ("dispute", "dispute_id"),
    "insight.dispute_withdraw": ("dispute", "dispute_id"),  # 0071（sie-deletion-generation 3c）：撤回的结果也是那条异议
    "insight.predict": ("prediction", "prediction_id"),
}
Key = tuple[str, str, str, str]  # (调用方, 工具, 学生, idempotency_key)


@dataclass(frozen=True)
class IdempotencyHit:
    digest: str
    result_kind: str
    result_id: str


def request_digest(body: Mapping[str, Any]) -> str:
    """请求体指纹：去掉 context.request_id（重试会换）后按键排序的 JSON 的 SHA-256"""
    b = dict(body)
    b["context"] = {k: v for k, v in dict(body["context"]).items() if k != "request_id"}
    return hashlib.sha256(json.dumps(b, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()


class IdempotencyStore(Protocol):
    async def get(self, key: Key) -> IdempotencyHit | None: ...

    async def put(self, key: Key, digest: str, result_kind: str, result_id: str) -> None: ...


class MemoryIdempotencyStore:
    """进程内实现（不连库时的缺省）：24 小时、最多 max_entries 条，最早的先淘汰"""

    def __init__(self, max_entries: int = 10_000, ttl_seconds: float = TTL_SECONDS) -> None:
        self.max_entries = max_entries
        self.ttl = ttl_seconds
        self._d: OrderedDict[Key, tuple[IdempotencyHit, float]] = OrderedDict()

    async def get(self, key: Key) -> IdempotencyHit | None:
        hit = self._d.get(key)
        if hit is None or time.monotonic() - hit[1] > self.ttl:
            self._d.pop(key, None)
            return None
        return hit[0]

    async def put(self, key: Key, digest: str, result_kind: str, result_id: str) -> None:
        old = await self.get(key)
        if old is not None:  # 同一个键还有效：不覆盖（与库里的写法一致）
            return
        self._d[key] = (IdempotencyHit(digest, result_kind, result_id), time.monotonic())
        self._d.move_to_end(key)
        while len(self._d) > self.max_entries:
            self._d.popitem(last=False)


class DbIdempotencyStore:
    """insight.tool_idempotency（0070）。时间一律由库里定（守卫设 created_at / expires_at）"""

    def __init__(self, pool: asyncpg.Pool) -> None:
        self.pool = pool

    async def get(self, key: Key) -> IdempotencyHit | None:
        caller, tool, student, idem = key
        async with self.pool.acquire() as conn:
            r = await conn.fetchrow(
                """SELECT request_digest, result_kind, result_id FROM insight.tool_idempotency
                    WHERE caller = $1 AND tool = $2 AND student_id = $3::uuid AND idempotency_key = $4 AND expires_at > now()""",
                caller, tool, student, idem)
        return None if r is None else IdempotencyHit(r["request_digest"], r["result_kind"], str(r["result_id"]))

    async def put(self, key: Key, digest: str, result_kind: str, result_id: str) -> None:
        caller, tool, student, idem = key
        async with self.pool.acquire() as conn:
            await conn.execute(
                """INSERT INTO insight.tool_idempotency AS x (caller, tool, student_id, idempotency_key, request_digest, result_kind,
                                                              result_id, expires_at)
                   VALUES ($1, $2, $3::uuid, $4, $5, $6, $7::uuid, now())
                   ON CONFLICT (caller, tool, student_id, idempotency_key) DO UPDATE
                      SET request_digest = EXCLUDED.request_digest, result_kind = EXCLUDED.result_kind, result_id = EXCLUDED.result_id,
                          created_at = EXCLUDED.created_at, expires_at = EXCLUDED.expires_at
                    WHERE x.expires_at <= now()""",
                caller, tool, student, idem, digest, result_kind, result_id)
