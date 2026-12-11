"""洞察服务工具的唯一实现层（HTTP 只调 ToolCore.call）。

处理顺序：调用方准入（令牌决定 caller，按工具限定为契约允许的调用方）→ 契约版本 → 请求体 caller 与令牌一致 →
按契约严格校验请求 → insight.record 回 501（见下）→ 写入类工具查幂等记录 → 执行（命中则按记录重放） → 组统一信封 →
按契约校验响应，不合格回 500（不把不合契约的数据交出去）。

SIE-03（specs/sie-03-dispute-reconcile，PR②）：
- insight.dispute（只给 BFF，代表学生本人或家长）：三路异议经 Sie03Store.raise_dispute；授权不走 ActorVerifier，而是由
  insight.raise_dispute（0032，属主 authz）按库里关系核对 actor_ref，洞察服务再核对库里记下的身份与请求 actor 一致；
  判断不属于 student_ref、不可见、不存在、身份不符一律同一个 404。验证任务经 VerificationScheduler（KGE-04 第二步 PR 3 起
  非 test 环境调学习服务 /internal/v1/verification，学生取异议记录里的；接口桩只给 test）。
- insight.dispute_withdraw（只给 BFF，sie-deletion-generation 3c 追加）：撤回 actor 本人提出、还没有结束的异议（Sie03Store.withdraw_dispute）；
  先过 ActorVerifier，再按异议记录里的提出人核对；不是本人的、不存在的同一个 404，已以其他方式结束的 409，已被本人撤回的返回现状。
  只结束异议单，不改判断、不撤销验证任务与复核任务。
- insight.predict（只给编排层）：掌握行来源 MasterySource（create_app 缺省直接读 platform.mastery_estimate 的节点键当前行；
  ToolCore 单独构造时缺省没有掌握行 → 证据不足 409）。
- insight.reconcile（只给编排层，只读）：读对账卡，陈述只由判断渲染（每句带 claim_id，只取 agent 可见的判断）。
- insight.export / insight.erase（只给家长）：经 GuardianRequests；0035 的库函数只授 BFF 会话，缺省实现不通（501，lessons）。
- 幂等：契约要求同 key 同体返回同一结果的当前状态、同 key 异体 409。insight.dispute、insight.dispute_withdraw 与 insight.predict 的记录存在库里（迁移 0070、0071
  insight.tool_idempotency，sie-deletion-generation 3b；作用域 调用方 + 工具 + 学生 + key，24 小时），只存请求指纹与结果 ID，
  重放时按 ID 回库重组（返回那条异议 / 预测的当前状态，见 insight.idempotency）。导出与删除（未接线，501）、record（501）
  不记录，导出与删除请求靠 0035 库函数的天然幂等。

- insight.claims、insight.context 只给编排层（受众 agent）；insight.explain 给 BFF（学生本人 / 家长）与编排层。
- 前端受众（student / guardian）只看到可见范围含该受众的非终态、未到期、模板已审核的判断；看不到的判断与“不存在”
  同一个 404（不暴露存在性）；中圈指标（metric）对前端一律不存在。
- caller = bff 时按 actor 与 student_ref 再核对一次授权（契约“调用方、受众与代表谁”）。洞察服务没有读绑定关系的表权限
  （0010 / 0028 都没有授），核对由 ActorVerifier 完成：create_app 缺省用 DbActorVerifier，调迁移 0044（草稿）的
  insight.verify_actor（属主 authz，只授洞察服务，只返回真假）；函数不存在或没有执行权限时一律不通过（fail closed）。
  ToolCore 单独构造时缺省仍是 UnavailableVerifier（一律不通过）。BFF 自己的按档案授权（规则 5）照旧，两道都过才放行。
- insight.report（SIE-02b 第二步，契约草稿追加）：只给 BFF；先核对 actor，再复用第一步的首份报告生成与两道检查
  （jobs.report_inputs + report.build_first_report：一致性、禁用推断），任一不过不出报告；学生 / 家长只看可见范围内的判断。
  无权、没有可出的报告、检查不过一律同一个 404（不暴露存在性），阻断编码只记日志（编码，不带数据）。
- insight.record：契约校验后回 501——洞察服务没有可用的写入路径（0022 / 0025 的写入函数只授 BFF，且只认学生本人会话），
  不新增来源（spec 设计要点 1；lessons）。
- 日志只记 request_id（UUID 形状才记）、caller、工具名、状态码、错误码、耗时；不记请求体里的 student_ref、actor、value。
"""
from __future__ import annotations

import json
import logging
import re
import time
from pathlib import Path
from typing import Any, Awaitable, Callable, Mapping, Protocol

import asyncpg
import yaml

from ..claims import NODE_ID
from ..dispute import UnavailableVerificationScheduler, VerificationScheduler
from ..idempotency import RESULT_KINDS, IdempotencyStore, MemoryIdempotencyStore, request_digest
from ..guardian_requests import GuardianRequests, NotWired, UnwiredGuardianRequests, erase_result, export_result
from ..metrics import METRIC_DEFS
from ..policy import Policy
from ..predict import MODEL_VERSION as PREDICT_MODEL_VERSION
from ..predict import RECONCILE_MODEL_VERSION, MasterySource, NoMasterySource
from ..render import render_statement
from ..jobs import report_inputs, report_node_names
from ..report import build_first_report
from ..shared import ROOT, Forbidden, consistency
from ..sie03_policy import Sie03Policy
from ..store import VisibleClaim
from ..store_sie03 import DisputeOutcome, PredictOutcome, Sie03Store, StoreError, WithdrawOutcome
from .contract import CONTRACT_VERSION, NOT_IMPLEMENTED, Contract
from .errors import ServiceError, forbidden, internal, invalid, not_found, not_implemented

log = logging.getLogger("starbuddy.insight")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
ALGO_VERSION = "0.1.0"
ALLOWED_CALLERS: dict[str, frozenset[str]] = {
    "insight.context": frozenset({"orchestrator"}), "insight.claims": frozenset({"orchestrator"}),
    "insight.explain": frozenset({"bff", "orchestrator"}), "insight.record": frozenset({"bff", "orchestrator"}),
    "insight.dispute": frozenset({"bff"}), "insight.predict": frozenset({"orchestrator"}),
    "insight.reconcile": frozenset({"orchestrator"}), "insight.export": frozenset({"bff"}), "insight.erase": frozenset({"bff"}),
    "insight.report": frozenset({"bff"}), "insight.dispute_withdraw": frozenset({"bff"}),
}
FIELD_DICTIONARY = ROOT / "docs" / "design" / "sie" / "field-dictionary.v0.9.yaml"
NODE_FIELD = "inner.g3.node_mastery"
VERSIONED_ALGO = re.compile(r"^algo:([a-z0-9][a-z0-9\-]{0,47})@([A-Za-z0-9][A-Za-z0-9._\-]{0,31})$")
EVIDENCE_SOURCE = {"objective": "objective", "model_inference": "inferred"}  # platform.evidence_source_type → 契约 SourceType
MAX_CONTEXT_EVIDENCE = 50
WRITE_TOOLS = ("insight.dispute", "insight.dispute_withdraw", "insight.predict", "insight.record", "insight.export", "insight.erase")
SIE03_VERSION = "0.1.0"


SIE03_TOOLS = ("insight.dispute", "insight.dispute_withdraw", "insight.predict", "insight.reconcile")


def _store_error(e: StoreError) -> ServiceError:
    """库层业务错误 → Problem：不存在与无权同一个 404；标题只用固定的英文短语（不带数据）"""
    title = str(e.args[0]) if e.args and isinstance(e.args[0], str) else e.kind.replace("_", " ")
    if e.kind == "not_found":
        return not_found()
    if e.kind == "rate_limited":
        return ServiceError(429, "RATE_LIMITED", "too many requests for this student", retryable=True)
    if e.kind in ("conflict", "unavailable"):
        return ServiceError(409, "INVALID_REQUEST", title)
    return invalid(title)


class ClaimReader(Protocol):
    async def visible_claims(self, student: str, audience: str, *, subject: str | None = None, target_type: str | None = None,
                             statuses: Any = None, limit: int = 200, claim_id: str | None = None) -> list[VisibleClaim]: ...

    async def evidence(self, student: str, ids: Any) -> list[Mapping[str, Any]]: ...


class ActorVerifier(Protocol):
    async def verify(self, actor: Mapping[str, Any], audience: str, student: str) -> bool: ...


class UnavailableVerifier:
    """ToolCore 单独构造时的缺省：一律不通过（BFF 代表学生 / 家长的请求按 404 处理）"""

    async def verify(self, actor: Mapping[str, Any], audience: str, student: str) -> bool:  # noqa: ARG002
        return False


class DbActorVerifier:
    """create_app 的缺省实现（迁移 0044 草稿）：经 insight.verify_actor 按库里的档案与有效绑定再核对 BFF 代表的学生本人或家长。
    - 受众只收 student / guardian，actor.role 必须与受众一致（契约已强制，这里再核一遍），actor_ref 与学生必须是 UUID；
    - 函数只返回真假；返回值不是 True 一律不通过；
    - 迁移 0044 未执行（函数不存在）或没有执行权限：一律不通过（fail closed，按 404 处理），只记错误类别；
    - 其他数据库错误照常抛出（500，同样不放行）。
    link_id 不进核对：同一家长对同一学生的有效绑定至多一条，按（家长, 学生）核对即可（lessons 待人确认）"""

    def __init__(self, pool: Any) -> None:
        self.pool = pool

    async def verify(self, actor: Mapping[str, Any], audience: str, student: str) -> bool:
        ref = actor.get("actor_ref") if isinstance(actor, Mapping) else None
        if (not isinstance(ref, str) or audience not in ("student", "guardian") or actor.get("role") != audience
                or not UUID_RE.fullmatch(ref) or not isinstance(student, str) or not UUID_RE.fullmatch(student)):
            return False
        try:
            async with self.pool.acquire() as conn:
                ok = await conn.fetchval("SELECT insight.verify_actor($1::uuid, $2::text, $3::uuid)", ref, audience, student)
        except (asyncpg.UndefinedFunctionError, asyncpg.InsufficientPrivilegeError) as e:
            log.error(json.dumps({"event": "actor_verifier_unavailable", "error_class": type(e).__name__[:48]}, ensure_ascii=False))
            return False
        return ok is True


def load_field_dictionary(path: Path = FIELD_DICTIONARY) -> dict[str, dict[str, Any]]:
    doc = yaml.safe_load(path.read_text(encoding="utf-8"))
    return {f["id"]: {"source_type": tuple(f.get("source_type") or ()), "visibility": tuple(f.get("visibility") or ())}
            for f in doc["fields"]}


class ToolCore:
    def __init__(self, store: ClaimReader, contract: Contract, policy: Policy, forbidden: Forbidden,
                 verifier: ActorVerifier | None = None, fields: Mapping[str, Mapping[str, Any]] | None = None, *,
                 sie03: Sie03Policy | None = None, ops: Sie03Store | None = None, scheduler: VerificationScheduler | None = None,
                 mastery: MasterySource | None = None, guardian: GuardianRequests | None = None,
                 check_cfg: "consistency.CheckConfig | None" = None, idempotency: IdempotencyStore | None = None) -> None:
        self.store = store
        self.check_cfg = check_cfg  # 首份报告一致性检查词表（insight.report；不配置时 501）
        self.contract = contract
        self.policy = policy
        self.forbidden = forbidden
        self.verifier = verifier or UnavailableVerifier()
        self.fields = fields if fields is not None else load_field_dictionary()
        self.sie03 = sie03
        self.ops = ops
        self.scheduler = scheduler or UnavailableVerificationScheduler()  # 接口桩只由 create_app 在 test 环境注入（F2）
        self.mastery = mastery or NoMasterySource()
        self.guardian = guardian or UnwiredGuardianRequests()
        # 幂等记录：create_app 注入库实现（0070 insight.tool_idempotency）；单独构造时是进程内实现
        self.idempotency = idempotency or MemoryIdempotencyStore()
        self.handlers: dict[str, Callable[[dict, str], Awaitable[tuple[dict, dict]]]] = {
            "insight.claims": self.claims, "insight.context": self.context, "insight.explain": self.explain,
            "insight.dispute": self.dispute, "insight.predict": self.predict, "insight.reconcile": self.reconcile,
            "insight.export": self.export, "insight.erase": self.erase, "insight.report": self.report,
            "insight.dispute_withdraw": self.dispute_withdraw,
        }

    async def call(self, tool: str, body: Any, caller: str | None) -> tuple[int, dict]:
        started = time.monotonic()
        rid = None
        record: dict[str, Any] = {"tool": tool, "caller": caller}
        try:
            if isinstance(body, dict) and isinstance(body.get("context"), dict):
                cand = body["context"].get("request_id")
                rid = cand if isinstance(cand, str) and UUID_RE.fullmatch(cand) else None
            out = await self._call(tool, body, caller)
            record["status"] = 200
            return 200, out
        except ServiceError as e:
            record.update(status=e.status, code=e.code)
            return e.status, e.problem(rid)
        except Exception as e:  # noqa: BLE001 不记异常消息：可能带出数据
            record.update(status=500, code="INTERNAL", error_class=type(e).__name__[:48])
            return 500, internal().problem(rid)
        finally:
            if rid:
                record["request_id"] = rid
            record["duration_ms"] = round((time.monotonic() - started) * 1000)
            log.info(json.dumps(record, ensure_ascii=False))

    async def _call(self, tool: str, body: Any, caller: str | None) -> dict:
        spec = self.contract.tools.get(tool)
        if spec is None:
            raise not_found()
        if caller not in ALLOWED_CALLERS[tool]:
            raise forbidden("caller is not allowed to use this tool")
        if tool in NOT_IMPLEMENTED:
            raise not_implemented("tool is not implemented in this version")
        if tool in SIE03_TOOLS and (self.ops is None or self.sie03 is None):
            raise not_implemented("SIE-03 tools are not configured")
        if tool == "insight.report" and self.check_cfg is None:
            raise not_implemented("first report is not configured")
        if not isinstance(body, dict) or not isinstance(body.get("context"), dict):
            raise invalid("request body must be an object with context")
        ctx = body["context"]
        if "contract_version" in ctx and ctx["contract_version"] != CONTRACT_VERSION:
            raise ServiceError(400, "CONTRACT_VERSION_UNSUPPORTED", "contract version is not supported")
        if ctx.get("caller") != caller:
            raise forbidden("context.caller does not match the service token")
        errors = self.contract.validate(spec.request_schema, body)
        if errors:
            raise invalid("request does not conform to the contract", "; ".join(errors)[:500])
        if tool == "insight.record":
            raise not_implemented("no write path for this event in the insight service yet")
        # BFF 代表学生 / 家长的写入：先核对 actor（按账号、受众与学生在库里再核；link_id 只经契约校验存在，不进核对；
        # 核对不可用时一律不通过，与 explain 同一口径），
        # 再查幂等记录——命中记录也要先过这一道（安全审查 F4、F6）
        if caller == "bff" and tool in WRITE_TOOLS and not await self.verifier.verify(ctx.get("actor") or {}, ctx["audience"],
                                                                                    ctx["student_ref"]):
            raise not_found()
        # 幂等（0070）：同 key 同体 → 按记录里的结果 ID 回库重组响应（不重新执行）；同 key 异体 → 409
        idem = None
        replay_of: str | None = None
        if tool in RESULT_KINDS and ctx.get("idempotency_key"):
            idem = ((caller, tool, ctx["student_ref"], ctx["idempotency_key"]), request_digest(body))
            hit = await self.idempotency.get(idem[0])
            if hit is not None:
                if hit.digest != idem[1] or hit.result_kind != RESULT_KINDS[tool][0]:
                    raise ServiceError(409, "IDEMPOTENCY_CONFLICT", "idempotency key was used with a different request")
                replay_of = hit.result_id
        try:
            if replay_of is not None:
                result, meta = await self._replay(tool, body, replay_of)
            else:
                result, meta = await self.handlers[tool](body, caller)
        except StoreError as e:
            raise _store_error(e) from None
        envelope: dict[str, Any] = {"contract_version": CONTRACT_VERSION, "result": result,
                                    "evidence_ids": list(meta.get("evidence_ids", [])), "confidence": meta.get("confidence", 1.0),
                                    "source_version": meta["source_version"], "model_version": meta["model_version"],
                                    "human_review_required": False}
        bad = self.contract.validate(spec.response_schema, envelope)
        if bad:
            log.error(json.dumps({"tool": tool, "response_contract_errors": bad[:20]}, ensure_ascii=False))
            raise internal()
        if idem is not None and replay_of is None:
            kind, id_field = RESULT_KINDS[tool]
            try:
                await self.idempotency.put(idem[0], idem[1], kind, str(result[id_field]))
            except (asyncpg.PostgresError, asyncpg.InterfaceError, OSError) as e:
                # 写入已经完成：记录失败不改结果，只记编码（重试由库里的天然幂等兜底，见 insight.idempotency）
                log.error(json.dumps({"event": "idempotency_put_failed", "tool": tool, "error_class": type(e).__name__[:48]},
                                     ensure_ascii=False))
        return envelope

    async def _replay(self, tool: str, body: dict, result_id: str) -> tuple[dict, dict]:
        """幂等重放：按结果 ID 回库重读，与首次执行用同一套结果组装（见 insight.idempotency）"""
        assert self.ops is not None and self.sie03 is not None
        student = body["context"]["student_ref"]
        if tool == "insight.dispute":
            return self._dispute_result(await self.ops.replay_dispute(student, result_id, self.scheduler, self.sie03))
        if tool == "insight.dispute_withdraw":
            return self._withdraw_result(await self.ops.read_withdrawal(student, result_id))
        return self._predict_result(await self.ops.read_prediction(student, result_id))

    # ---------- 公共 ----------
    def _source(self, tool: str) -> str:
        return f"algo:sie-{tool}@{ALGO_VERSION};algo:sie-claims-policy@{self.policy.config_version}"

    @staticmethod
    def _union(lists: Any) -> list[str]:
        seen: dict[str, None] = {}
        for ids in lists:
            for e in ids:
                seen.setdefault(e, None)
        return sorted(seen)

    def _field_ok(self, field_id: str, source_type: str, audience: str) -> bool:
        f = self.fields.get(field_id)
        return f is not None and source_type in f["source_type"] and audience in f["visibility"]

    # ---------- insight.claims ----------
    async def claims(self, body: dict, caller: str) -> tuple[dict, dict]:  # noqa: ARG002
        ctx = body["context"]
        rows = await self.store.visible_claims(ctx["student_ref"], "agent", subject=body.get("subject"),
                                               target_type=body.get("target_type"), statuses=body.get("statuses"),
                                               limit=int(body.get("limit", 50)))
        out = []
        for v in rows:
            c = v.row
            s: dict[str, Any] = {"claim_id": c.id, "target_type": c.target_type, "target_id": c.target_id,
                                 "template_key": c.template_key, "template_version": c.template_version, "status": c.status,
                                 "confidence": c.confidence, "evidence_ids": list(c.evidence_ids)[:200],
                                 "expires_at": c.expires_at.isoformat(), "source_type": c.source_type}
            if c.subject is not None:
                s["subject"] = c.subject
            if c.model_version is not None:
                s["model_version"] = c.model_version
            out.append(s)
        meta = {"evidence_ids": self._union(s["evidence_ids"] for s in out),
                "confidence": min((s["confidence"] for s in out), default=1.0),
                "source_version": self._source("claims"), "model_version": f"algo:sie-claims@{ALGO_VERSION}"}
        return {"claims": out}, meta

    # ---------- insight.context ----------
    async def context(self, body: dict, caller: str) -> tuple[dict, dict]:  # noqa: ARG002
        ctx = body["context"]
        budget = body.get("token_budget")
        cap = 200 if budget is None else max(1, min(200, int(budget) // 25))
        rows = await self.store.visible_claims(ctx["student_ref"], "agent", subject=body.get("subject"), limit=200)
        entries: list[dict[str, Any]] = []
        for v in rows:
            for e in self._entries(v):
                if self._field_ok(e["field_id"], e["source_type"], "agent"):
                    entries.append(e)
        entries = entries[:cap]
        meta = {"evidence_ids": self._union(e.get("evidence_ids", []) for e in entries),
                "confidence": min((c.row.confidence for c in rows if any(e.get("claim_id") == c.row.id for e in entries)),
                                  default=1.0),
                "source_version": self._source("context"), "model_version": f"algo:sie-context@{ALGO_VERSION}"}
        return {"task": body["task"], "entries": entries, "statements": []}, meta

    def _entries(self, v: VisibleClaim) -> list[dict[str, Any]]:
        c = v.row
        cat = self.policy.category_of(c.template_key)
        ev = list(c.evidence_ids)[-MAX_CONTEXT_EVIDENCE:]
        base = {"source_type": c.source_type, "claim_id": c.id, "evidence_ids": ev}
        if cat in ("node_mastery", "node_transfer") and c.target_type == "node" and isinstance(c.value.get("gate"), str):
            return [{"field_id": NODE_FIELD, "value": c.value["gate"], **base}]
        if cat == "metric" and c.target_type == "metric":
            key = c.target_id.split(".", 1)[0]
            d = METRIC_DEFS.get(key)
            val = c.value.get("v")
            if d is None or not isinstance(val, (int, float)) or isinstance(val, bool):
                return []
            out = [{"field_id": d[0], "value": val, **base}]
            if key == "self_assessment_calibration" and isinstance(c.value.get("dir"), str):
                out.append({"field_id": d[0], "value": c.value["dir"], **base})
            return out
        return []

    # ---------- insight.explain ----------
    async def explain(self, body: dict, caller: str) -> tuple[dict, dict]:
        ctx = body["context"]
        audience, student = ctx["audience"], ctx["student_ref"]
        if caller == "bff" and not await self.verifier.verify(ctx.get("actor") or {}, audience, student):
            raise not_found()  # 无权访问与不存在同一个 404
        rows = await self.store.visible_claims(student, audience, claim_id=body["claim_id"], limit=1)
        if not rows:
            raise not_found()
        v = rows[0]
        c = v.row
        band = self.policy.confidence_band(c.confidence)
        fr = v.for_render()
        statement = render_statement(fr, band, self.forbidden,
                                     node_names=await self.store.node_names_for([(fr.text_template, fr.target_id)]))
        if statement is None:
            raise not_found()  # 没有可渲染的结论（agent 专用模板或占位变量缺失）：不输出任何账本外的陈述
        chain = []
        for r in await self.store.evidence(student, list(c.evidence_ids)):
            item: dict[str, Any] = {"evidence_id": str(r["evidence_id"]), "occurred_at": r["occurred_at"].isoformat(),
                                    "source_type": EVIDENCE_SOURCE.get(r["source_type"], "objective")}
            if r["evidence_level"] in ("A", "B"):
                item["evidence_level"] = r["evidence_level"]
            if c.target_type == "node" and NODE_ID.fullmatch(c.target_id):
                item["node_id"] = c.target_id
            chain.append(item)
        result = {"statement": statement, "evidence_chain": chain, "confidence_band": band, "expires_at": c.expires_at.isoformat()}
        source = self._source("explain")
        m = VERSIONED_ALGO.fullmatch(c.model_version or "")
        if m:
            source += f";algo:{m.group(1)}@{m.group(2)}"  # 依据推断行的算法版本
        meta = {"evidence_ids": list(dict.fromkeys(c.evidence_ids)), "confidence": c.confidence, "source_version": source,
                "model_version": c.model_version or f"algo:sie-explain@{ALGO_VERSION}"}
        return result, meta

    # ---------- SIE-03：insight.dispute ----------
    def _sie03_source(self, tool: str) -> str:
        assert self.sie03 is not None
        return f"algo:sie-{tool}@{SIE03_VERSION};algo:sie03-policy@{self.sie03.config_version}"

    async def dispute(self, body: dict, caller: str) -> tuple[dict, dict]:  # noqa: ARG002
        assert self.ops is not None and self.sie03 is not None
        ctx = body["context"]
        actor = ctx["actor"]
        if body["kind"] == "i_know" and not getattr(self.scheduler, "available", True):
            raise not_implemented("verification tasks are not available in this environment")
        out = await self.ops.raise_dispute(ctx["student_ref"], body["claim_id"], body["kind"], actor["role"], actor["actor_ref"],
                                           self.scheduler, self.sie03)
        return self._dispute_result(out)

    def _dispute_result(self, out: "DisputeOutcome") -> tuple[dict, dict]:
        result: dict[str, Any] = {"dispute_id": out.dispute_id, "next_step": out.next_step}
        if out.verification_item_refs:
            result["verification_item_refs"] = list(out.verification_item_refs)
        if out.verify_by is not None:
            result["verify_by"] = out.verify_by.isoformat()
        if out.fact_ref is not None:
            result["fact_ref"] = out.fact_ref
        meta = {"evidence_ids": list(out.evidence_ids), "confidence": 1.0, "source_version": self._sie03_source("dispute"),
                "model_version": f"algo:sie-dispute@{SIE03_VERSION}"}
        return result, meta

    # ---------- 撤回异议：insight.dispute_withdraw（sie-deletion-generation 3c） ----------
    async def dispute_withdraw(self, body: dict, caller: str) -> tuple[dict, dict]:  # noqa: ARG002
        """只撤回 actor 本人提出、还没有结束的异议（actor 已在 _call 里经 ActorVerifier 再核；本人与否由 Sie03Store 按 raised_by 核）"""
        assert self.ops is not None
        ctx = body["context"]
        actor = ctx["actor"]
        out = await self.ops.withdraw_dispute(ctx["student_ref"], body["dispute_id"], actor["role"], actor["actor_ref"])
        return self._withdraw_result(out)

    def _withdraw_result(self, out: "WithdrawOutcome") -> tuple[dict, dict]:
        result = {"dispute_id": out.dispute_id, "status": "withdrawn", "withdrawn_at": out.withdrawn_at.isoformat()}
        meta = {"evidence_ids": [], "confidence": 1.0, "source_version": self._sie03_source("dispute-withdraw"),
                "model_version": f"algo:sie-dispute-withdraw@{SIE03_VERSION}"}
        return result, meta

    # ---------- SIE-03：insight.predict ----------
    async def predict(self, body: dict, caller: str) -> tuple[dict, dict]:  # noqa: ARG002
        assert self.ops is not None and self.sie03 is not None
        student, exam = body["context"]["student_ref"], body["exam"]
        rows = await self.mastery.rows(student, exam["subject"], list(exam["scope_node_ids"]))
        out = await self.ops.predict(student, exam, rows, self.sie03)
        return self._predict_result(out)

    def _predict_result(self, out: "PredictOutcome") -> tuple[dict, dict]:
        result = {"prediction_id": out.prediction_id, "claim_id": out.claim_id, "low": out.low, "high": out.high,
                  "interval_level": 0.8, "frozen_at": (out.frozen_at or out.freeze_at).isoformat(),
                  "basis": {"node_count": out.node_count, "evidence_count": out.evidence_count}}
        meta = {"evidence_ids": list(dict.fromkeys(out.evidence_ids)), "confidence": out.confidence,
                "source_version": self._sie03_source("predict") + f";algo:{out.algorithm_version}", "model_version": PREDICT_MODEL_VERSION}
        return result, meta

    # ---------- SIE-03：insight.reconcile ----------
    async def reconcile(self, body: dict, caller: str) -> tuple[dict, dict]:  # noqa: ARG002
        assert self.ops is not None
        student = body["context"]["student_ref"]
        card = await self.ops.read_reconciliation(student, body["exam_record_id"])
        if card is None:
            raise not_found()
        statements = []
        for cid in dict.fromkeys(str(s["claim_id"]) for s in card["sentences"]):
            rows = await self.store.visible_claims(student, "agent", claim_id=cid, limit=1)
            if not rows:
                continue  # 判断已不可见（转待验证之外的终态、过期）：不出陈述
            fr = rows[0].for_render()
            st = render_statement(fr, self.policy.confidence_band(rows[0].row.confidence), self.forbidden,
                                  node_names=await self.store.node_names_for([(fr.text_template, fr.target_id)]))
            if st is not None:
                statements.append(st)
        result = {"prediction_id": str(card["prediction_id"]), "actual_score": float(card["raw_score"]),
                  "within_interval": bool(card["in_interval"]), "deviation_nodes": list(card["deviation_nodes"]),
                  "deviation_directions": list(card["deviation_directions"]), "adjustments": list(card["adjustments"]),
                  "statements": statements}
        meta = {"evidence_ids": list(dict.fromkeys(str(e) for e in card["evidence_ids"])), "confidence": 1.0,
                "source_version": self._sie03_source("reconcile") + f";algo:{card['algorithm_version']}",
                "model_version": RECONCILE_MODEL_VERSION}
        return result, meta

    # ---------- SIE-03：insight.export / insight.erase ----------
    def _guardian_meta(self, tool: str) -> dict:
        version = self.sie03.config_version if self.sie03 is not None else "none"
        return {"evidence_ids": [], "confidence": 1.0, "source_version": f"algo:sie-{tool}@{SIE03_VERSION};algo:sie03-policy@{version}",
                "model_version": f"algo:sie-{tool}@{SIE03_VERSION}"}

    async def export(self, body: dict, caller: str) -> tuple[dict, dict]:  # noqa: ARG002
        ctx = body["context"]
        actor = ctx["actor"]
        try:
            ticket = await self.guardian.export(actor["actor_ref"], actor["link_id"], ctx["student_ref"])
        except NotWired:
            raise not_implemented("export is not wired to the insight service (library functions are granted to the BFF)") from None
        except PermissionError:
            raise not_found() from None
        return export_result(ticket), self._guardian_meta("export")

    async def erase(self, body: dict, caller: str) -> tuple[dict, dict]:  # noqa: ARG002
        ctx = body["context"]
        actor = ctx["actor"]
        try:
            ticket = await self.guardian.erase(actor["actor_ref"], actor["link_id"], ctx["student_ref"], body["confirmation_code"])
        except NotWired:
            raise not_implemented("erase is not wired to the insight service (library functions are granted to the BFF)") from None
        except PermissionError:
            raise not_found() from None
        return erase_result(ticket), self._guardian_meta("erase")

    # ---------- insight.report（SIE-02b 第二步：首份画像报告） ----------
    async def report(self, body: dict, caller: str) -> tuple[dict, dict]:  # noqa: ARG002
        assert self.check_cfg is not None
        ctx = body["context"]
        audience, student = ctx["audience"], ctx["student_ref"]
        if not await self.verifier.verify(ctx.get("actor") or {}, audience, student):
            raise not_found()  # 无权与没有报告同一个 404
        claims, now = await report_inputs(self.store, student, audience)  # type: ignore[arg-type]
        out = build_first_report(claims, audience, self.policy, self.check_cfg, self.forbidden, now,
                                 node_names=await report_node_names(self.store, claims))  # type: ignore[arg-type]
        if out.report is None:
            # 没有可出的报告或两道检查任一不过：不出报告；阻断编码只记日志（固定编码，不带学生、判断 ID 或文字）
            log.info(json.dumps({"tool": "insight.report", "report_blocked": list(out.blocked)}, ensure_ascii=False))
            raise not_found()
        rep = out.report
        # policy_version：固定文字（提示语、标题、衔接短语）须与该版本登记文字逐字一致，供 BFF 与审计核对
        result = {k: rep[k] for k in ("format", "audience", "policy_version", "notice", "title", "sections", "claim_ids")}
        included = set(rep["claim_ids"])
        used = [rc for rc in claims if rc.claim.claim_id in included]
        meta = {"evidence_ids": self._union(rc.evidence_ids for rc in used),
                "confidence": min((rc.claim.confidence for rc in used), default=1.0),
                "source_version": self._source("report"), "model_version": f"algo:sie-report@{ALGO_VERSION}"}
        return result, meta
