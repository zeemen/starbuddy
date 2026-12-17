"""模型路由接口的计量核对与去重（specs/b06-route-meter-check 第三节第 2–4 条，第五节六条 2026-12-17 按默认确认；迁移 0086）。

计量核对：POST /internal/v1/model/route 在调路由之前经 0086 的只读函数 platform.route_meter_check 按 usage_id 找 BFF 的预留或
题库自练计次（路由请求里没有学生，适配器传的幂等键是派生键，所以只能按 usage_id）。只有 live 放行；stale、released、none 一律
400 ROUTE_REJECTED（detail ROUTE_METER_NOT_LIVE，契约里 ROUTE_REJECTED 已写明“计量字段不合要求（不重试）”，不改契约枚举）。
0086 未执行（函数不在）时照旧放行，指标记 unavailable、启动日志告警一次（第五节 #5）；每次都按函数在来调，所以 0086 执行后
不用重启就生效，回滚（0086 down）后也不用重启就回到照旧放行。函数在但调用出别的错（如没有执行权）照常 500（不放行）。
日志与指标只记结果，不记 usage_id。

去重：进程内有界缓存，键 (学科, usage_id, idempotency_key)，值是成功结果与请求摘要（任务、数据级别、Prompt 名与版本、messages 的 sha256；
不含 deadline_ms）。同键同摘要直接返回缓存结果，不再打供应商；同键不同摘要 400 ROUTE_REJECTED（detail ROUTE_IDEMPOTENCY_CONFLICT）。
同键请求并发到达时，后到的等先到的那次：成功就用它的结果，失败就自己再调一次。只缓存成功结果；保留 15 分钟、最多 2000 条，
满了先淘汰最旧的；只在内存，不落库、不进日志。多实例各自去重（第五节 #3：同一请求被路由到两个实例仍会打两次供应商）。
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable
from typing import Any

import asyncpg

from .model_router import RouteRequest
from .store import learning_tx

FUNCTION = "platform.route_meter_check(uuid)"
METER_NOT_LIVE = "ROUTE_METER_NOT_LIVE"
IDEMPOTENCY_CONFLICT = "ROUTE_IDEMPOTENCY_CONFLICT"
DEDUP_TTL_SECONDS = 15 * 60
DEDUP_MAX_ENTRIES = 2000

# 核对结果（指标 outcome）：allowed 放行；refused 拒绝（400）；unavailable 没核对（0086 未执行、或测试里没有连接池）
ALLOWED, REFUSED, UNCHECKED = "allowed", "refused", "unavailable"


async def available(pool: Any) -> bool:
    """迁移 0086 是否已执行、本角色能否执行核对函数（启动时查一次，只用于告警）"""
    if pool is None:
        return False
    return bool(await pool.fetchval(
        "SELECT to_regprocedure($1) IS NOT NULL AND has_function_privilege(current_user, to_regprocedure($1), 'EXECUTE')", FUNCTION))


async def meter_check(pool: Any, usage_id: str) -> str:
    """返回 allowed / refused / unavailable。没有连接池（测试不跑 lifespan）或函数不在（0086 未执行或已回滚）时 unavailable。"""
    if pool is None:
        return UNCHECKED
    try:
        async with learning_tx(pool) as conn:
            state = await conn.fetchval("SELECT platform.route_meter_check($1::text::uuid)", usage_id)
    except asyncpg.UndefinedFunctionError:
        return UNCHECKED
    return ALLOWED if state == "live" else REFUSED


def digest(req: RouteRequest) -> str:
    """请求摘要：同一个路由幂等键必须对应同一份请求内容（deadline_ms 不算内容）"""
    canon = json.dumps({"task": req.task.value, "data_class": req.data_class.value, "prompt_template": req.prompt_template,
                        "prompt_version": req.prompt_version, "messages": [[m["role"], m["content"]] for m in req.messages]},
                       ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    return hashlib.sha256(canon.encode("utf-8")).hexdigest()


class Conflict(Exception):
    """同一个路由幂等键、不同的请求内容"""


class RouteDedup:
    def __init__(self, ttl: float = DEDUP_TTL_SECONDS, max_entries: int = DEDUP_MAX_ENTRIES,
                 clock: Callable[[], float] = time.monotonic) -> None:
        self.ttl, self.max_entries, self.clock = ttl, max_entries, clock
        self._done: OrderedDict[tuple[str, str, str], tuple[str, dict[str, Any], float]] = OrderedDict()
        self._inflight: dict[tuple[str, str, str], tuple[str, asyncio.Future]] = {}

    def __len__(self) -> int:
        return len(self._done)

    def _purge(self) -> None:
        now = self.clock()
        while self._done:
            _, (_, _, expires) = next(iter(self._done.items()))
            if expires > now:
                break
            self._done.popitem(last=False)

    async def run(self, req: RouteRequest, call: Callable[[], Awaitable[dict[str, Any]]]) -> tuple[dict[str, Any], bool]:
        """返回 (结果, 是否重放)。call 失败时原样抛出，不缓存。"""
        key = (req.subject, req.usage_id, req.idempotency_key)
        d = digest(req)
        while True:
            self._purge()
            hit = self._done.get(key)
            if hit is not None:
                if hit[0] != d:
                    raise Conflict()
                return hit[1], True
            flight = self._inflight.get(key)
            if flight is None:
                break
            if flight[0] != d:
                raise Conflict()
            out = await asyncio.shield(flight[1])
            if out is not None:
                return out, True
            # 先到的那次失败了：再看一轮（可能已有别的请求在调），没有就自己调
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        self._inflight[key] = (d, fut)
        result: dict[str, Any] | None = None
        try:
            result = await call()
            self._done[key] = (d, result, self.clock() + self.ttl)
            self._done.move_to_end(key)
            while len(self._done) > self.max_entries:
                self._done.popitem(last=False)
            return result, False
        finally:
            self._inflight.pop(key, None)
            fut.set_result(result)  # 失败或被取消时是 None：等着的请求自己再调
