"""数据库读写（asyncpg）。每个事务 SET LOCAL ROLE starbuddy_learning（spec 范围第 7 条）。

参数一律以文本传入再在 SQL 里转换类型，避免驱动对枚举、域类型的编码差异。
数据库报错可能带出整行数据（例如约束报错的 “Failing row contains ...”），所以这里只把
SQLSTATE 与约束名转成 IngestError，原文不进日志、不进响应。
"""
from __future__ import annotations

import json
import math
import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass

import asyncpg

from .attributes import NON_ATTEMPT_KINDS, V0, Attributes
from .checks import local_id, parse_time
from .errors import IngestError
from .fingerprint import sha256_hex


@asynccontextmanager
async def learning_tx(pool: asyncpg.Pool):
    async with pool.acquire() as conn:
        async with conn.transaction():
            await conn.execute("SET LOCAL ROLE starbuddy_learning")
            yield conn


def db_error(e: asyncpg.PostgresError) -> IngestError:
    """约束类错误（23xxx）说明结果本身违反平台规则：确定失败。其余（连接中断 08、关停 57P、并发冲突 40 等）
    发生在提交阶段时事务可能已提交：结果未知，同 key 重试（评审 N18 b；契约审查建议 2）。"""
    sqlstate = e.sqlstate or ""
    if not sqlstate.startswith("23"):
        return IngestError(500, "INTERNAL", "internal error", retryable=True)
    constraint = getattr(e, "constraint_name", None) or ""
    return IngestError(
        502,
        "ADAPTER_RESULT_REJECTED",
        "result violates platform constraints",
        detail=f"sqlstate {sqlstate}" + (f" constraint {constraint}" if constraint else ""),
    )


# ---------- 请求级幂等（0007 ingest_request） ----------
@dataclass
class Claim:
    kind: str  # new | takeover | done | conflict | busy | sealed
    attempt_ids: list[str]
    lease_token: str | None = None
    summary: dict | None = None


async def _key_lock(conn, method: str, key: str) -> None:
    """同一 (method, key) 的执行认领与重放封存串行（0016：否则重放看到“没有记录”封存的同时，原请求刚好插入）。"""
    await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended('platform.ingest:' || $1 || ':' || $2, 0))", method, key)


async def claim(pool, *, method, key, subject, student_id, fingerprint, attempt_ids, lease_seconds, usage_id=None) -> Claim:
    token = str(uuid.uuid4())
    try:
        async with learning_tx(pool) as conn:
            await _key_lock(conn, method, key)
            # 重放接口封存过的 key：原请求一律不执行（learning-internal.v1 IDEMPOTENCY_KEY_SEALED）
            if await conn.fetchval("SELECT 1 FROM platform.replay_seal WHERE method = $1 AND idempotency_key = $2", method, key):
                return Claim("sealed", [])
            row = await conn.fetchrow(
                """INSERT INTO platform.ingest_request (method, idempotency_key, subject, student_id, request_fingerprint,
                     attempt_ids, lease_token, lease_until, usage_id)
                   VALUES ($1, $2, $3::platform.subject, $4::uuid, $5, $6::text[]::uuid[], $7::uuid,
                           now() + make_interval(secs => $8::float8), $9::uuid)
                   ON CONFLICT (method, idempotency_key) DO NOTHING
                   RETURNING attempt_ids::text[]""",
                method, key, subject, student_id, fingerprint, attempt_ids, token, lease_seconds, usage_id,
            )
            if row:
                return Claim("new", list(row[0]), token)
            row = await conn.fetchrow(
                """SELECT request_fingerprint, status, lease_until > now() AS leased, summary, attempt_ids::text[]
                     FROM platform.ingest_request WHERE method = $1 AND idempotency_key = $2 FOR UPDATE""",
                method, key,
            )
            if row["request_fingerprint"] != fingerprint:
                return Claim("conflict", [])
            if row["status"] == "succeeded":
                return Claim("done", list(row["attempt_ids"]), summary=json.loads(row["summary"]))
            if row["status"] == "pending" and row["leased"]:
                return Claim("busy", list(row["attempt_ids"]))
            # 失败过，或者持有者的租约已过期（例如进程中途崩溃）：接管，沿用原 attempt_id
            await conn.execute(
                """UPDATE platform.ingest_request
                      SET status = 'pending', lease_token = $3::uuid, error_code = NULL,
                          lease_until = now() + make_interval(secs => $4::float8)
                    WHERE method = $1 AND idempotency_key = $2""",
                method, key, token, lease_seconds,
            )
            return Claim("takeover", list(row["attempt_ids"]), token)
    except asyncpg.ForeignKeyViolationError:
        raise IngestError(404, "STUDENT_NOT_FOUND", "student_ref is not a registered student") from None
    except asyncpg.InsufficientPrivilegeError as e:
        # 删除封口守卫（迁移 0067）先于外键检查：档案不存在或已执行删除都是 42501 not allowed，同样当作学生不存在。
        # 别的权限错误（授权配错）照常抛出
        if getattr(e, "message", None) != "not allowed":
            raise
        raise IngestError(404, "STUDENT_NOT_FOUND", "student_ref is not a registered student") from None


@dataclass
class Replay:
    kind: str  # found | not_found | busy
    summary: dict | None = None


async def replay(pool, *, method, key, student_id, usage_id) -> Replay:
    """只查不执行（learning-internal.v1 重放接口，评审 N17）。
    - 已成功且学生、usage_id 都对得上 → found；
    - 同 key 仍在执行（租约未过期）→ busy；
    - 学生或 usage_id 对不上（旧行 usage_id 为空时只比学生）→ not_found，**不封存**（不能替别人封 key，也不透露 key 是否存在）；
    - 没有记录、失败过、或持有者租约已过期 → not_found，并封存这个 key。"""
    async with learning_tx(pool) as conn:
        await _key_lock(conn, method, key)
        row = await conn.fetchrow(
            """SELECT student_id::text, usage_id::text, status, lease_until > now() AS leased, summary
                 FROM platform.ingest_request WHERE method = $1 AND idempotency_key = $2""",
            method, key,
        )
        # 0016 之前的旧行没有 usage_id：只核对学生（安全审查必须改 2：否则 404 却不封存，BFF 换新 key 后原 key 仍可能执行）
        if row is not None and (row["student_id"] != student_id or row["usage_id"] not in (None, usage_id)):
            return Replay("not_found")
        if row is not None and row["status"] == "succeeded":
            return Replay("found", json.loads(row["summary"]))
        if row is not None and row["status"] == "pending" and row["leased"]:
            return Replay("busy")
        if not await conn.fetchval("SELECT 1 FROM platform.student_profile WHERE id = $1::uuid", student_id):
            return Replay("not_found")
        await conn.execute(
            """INSERT INTO platform.replay_seal (method, idempotency_key, student_id, usage_id)
               VALUES ($1, $2, $3::uuid, $4::uuid) ON CONFLICT (method, idempotency_key) DO NOTHING""",
            method, key, student_id, usage_id,
        )
        return Replay("not_found")


async def mark_failed(pool, *, method, key, lease_token, error_code) -> None:
    """尽力而为：只有租约仍归自己时才标记失败，之后同 key 重试可以立即接管。"""
    try:
        async with learning_tx(pool) as conn:
            await conn.execute(
                """UPDATE platform.ingest_request
                      SET status = 'failed', error_code = $4, lease_token = NULL, lease_until = NULL
                    WHERE method = $1 AND idempotency_key = $2 AND status = 'pending' AND lease_token = $3::uuid""",
                method, key, lease_token, error_code,
            )
    except Exception:  # noqa: BLE001 — 标记失败本身失败（含取连接超时）：不能盖住原始错误，租约到期后照样能被接管
        pass


# ---------- 计量核对（0058，LT-04） ----------
METER_CHECK_FUNCTION = "platform.learning_meter_check(uuid,text,uuid,text)"


async def meter_check(pool, *, usage_id, key, student_id, method) -> str:
    """只读：经 0058 的 SECURITY DEFINER 函数拿到状态编码（学习服务对计量表没有读权限）。
    usage_id 不是 UUID 形状时直接 none（函数参数是 uuid，不让驱动报错带出原文）。"""
    if not isinstance(usage_id, str) or not isinstance(student_id, str) or not isinstance(key, str):
        return "none"
    try:
        uuid.UUID(usage_id)
        uuid.UUID(student_id)
    except ValueError:
        return "none"
    async with learning_tx(pool) as conn:
        state = await conn.fetchval("SELECT platform.learning_meter_check($1::text::uuid, $2, $3::text::uuid, $4)",
                                    usage_id, key, student_id, method)
    return state if isinstance(state, str) else "none"


# ---------- 登记查询 ----------
async def registered(pool, subject: str, item_refs: set[str], node_refs: set[str]) -> tuple[dict[str, str], set[str]]:
    async with learning_tx(pool) as conn:
        items = await conn.fetch(
            "SELECT item_id::text, admission::text FROM platform.item WHERE subject = $1::platform.subject AND item_id = ANY($2::text[])",
            subject, [local_id(r) for r in item_refs],
        )
        nodes = await conn.fetch(
            "SELECT local_id::text FROM platform.skill_node WHERE subject = $1::platform.subject AND local_id = ANY($2::text[])",
            subject, [local_id(r) for r in node_refs],
        )
    return {r[0]: r[1] for r in items}, {r[0] for r in nodes}


async def prior_evidence_admission(pool, student_id: str, subject: str, ids: list[str]) -> dict[str, str]:
    """请求里的既有证据必须真在平台库里，且属于同一学生、同一学科（契约守护阻断 1）。
    返回 evidence_id → 平台判定的准入状态（证据自身与题目当前登记，取更严的那个）。
    C 级证据不进入学习者模型，也不能经“既有证据”间接进入：引用 C 级证据的请求一律 422（安全审查必须改 2）。"""
    if not ids:
        return {}
    async with learning_tx(pool) as conn:
        rows = await conn.fetch(
            """SELECT e.evidence_id::text, e.admission::text AS ev_adm, i.admission::text AS item_adm, e.evidence_level
                 FROM platform.evidence_event e
                 LEFT JOIN platform.item i ON i.subject = e.subject AND i.item_id = e.item_id
                WHERE e.evidence_id = ANY($1::text[]::uuid[]) AND e.student_id = $2::uuid AND e.subject = $3::platform.subject""",
            ids, student_id, subject,
        )
    if any(r["evidence_level"] == "C" for r in rows):
        raise IngestError(422, "INVALID_REQUEST", "prior_evidence cites level C evidence, which does not enter the learner model")
    rank = {"admitted": 0, "pending_review": 1, "source_unverified": 2, "rejected": 3}
    return {r[0]: max((r["ev_adm"], r["item_adm"] or "admitted"), key=rank.__getitem__) for r in rows}


PROCESS_NOT_RECORDED = "process diagnose attempts must be this student's recorded attempts in this subject"
PROCESS_DIFFERS = "process diagnose attempt differs from the recorded attempt"


def _iso(t) -> str:
    return t.isoformat()


async def process_prior(pool, student_id: str, subject: str, attempts: list[dict],
                        attrs: Attributes) -> tuple[list[dict], dict[str, str]]:
    """过程诊断（mode = process，specs/zhixing-process-diagnose）：请求里的作答必须就是库里本学生、本学科已落库的作答，
    题目、时间、原文、提示等级与写入情境（作答情境、等级、通道、地图版本）都要一致，否则 422、不调适配器。
    返回 (既往证据, attempt_id → 作答证据 ID)：既往证据 = 每道作答的作答证据，加指向它的采分点片段，内容一律取自
    platform.evidence_event（调用方给的内容不作数）。准入状态由调用方随后经 prior_evidence_admission 按平台口径取。"""
    ids = [a["attempt_id"] for a in attempts]
    async with learning_tx(pool) as conn:
        rows = await conn.fetch(
            """SELECT a.attempt_id::text, a.occurred_at, a.item_id, a.response_evidence_id::text AS ev_id, a.hint_level_used,
                      a.evidence_kind, a.evidence_level, a.channel, a.map_version_id::text,
                      e.kind, e.payload, e.admission::text, e.occurred_at AS ev_at
                 FROM platform.attempt a
                 JOIN platform.evidence_event e ON e.evidence_id = a.response_evidence_id AND e.student_id = a.student_id
                                                AND e.subject = a.subject
                WHERE a.attempt_id = ANY($1::text[]::uuid[]) AND a.student_id = $2::uuid AND a.subject = $3::platform.subject""",
            ids, student_id, subject,
        )
        by_id = {r["attempt_id"]: r for r in rows}
        if len(by_id) != len(set(ids)):
            raise IngestError(422, "INVALID_REQUEST", PROCESS_NOT_RECORDED)
        if any(r["evidence_level"] == "C" for r in rows):
            raise IngestError(422, "INVALID_REQUEST", "prior_evidence cites level C evidence, which does not enter the learner model")
        for a in attempts:
            r = by_id[a["attempt_id"]]
            payload = json.loads(r["payload"])
            facts = (local_id(a["item_ref"]), parse_time(a["occurred_at"]), a["response"].get("text"), a.get("hint_level_used"),
                     attrs.kind_for(a.get("hint_level_used")), attrs.evidence_level, attrs.channel, attrs.map_version_id)
            stored = (r["item_id"], r["occurred_at"], payload.get("text") if r["kind"] == "response_text" else None,
                      r["hint_level_used"], r["evidence_kind"], r["evidence_level"], r["channel"], r["map_version_id"])
            if facts != stored:
                raise IngestError(422, "INVALID_REQUEST", PROCESS_DIFFERS)
        recorded = {a["attempt_id"]: by_id[a["attempt_id"]]["ev_id"] for a in attempts}
        spans = await conn.fetch(
            """SELECT evidence_id::text, occurred_at, item_id, skill_local_id, admission::text, payload
                 FROM platform.evidence_event
                WHERE student_id = $1::uuid AND subject = $2::platform.subject AND kind = 'scoring_point_span'
                  AND payload->>'source_evidence_id' = ANY($3::text[])
                ORDER BY occurred_at, evidence_id""",
            student_id, subject, list(recorded.values()),
        )
    prefix = f"{subject}:"
    records: list[dict] = []
    for a in attempts:
        r = by_id[a["attempt_id"]]
        records.append({"evidence_id": r["ev_id"], "attempt_id": r["attempt_id"], "kind": r["kind"], "occurred_at": _iso(r["ev_at"]),
                        "item_ref": prefix + r["item_id"], "admission": r["admission"], "payload": json.loads(r["payload"])})
    for s in spans:
        rec = {"evidence_id": s["evidence_id"], "kind": "scoring_point_span", "occurred_at": _iso(s["occurred_at"]),
               "admission": s["admission"], "payload": json.loads(s["payload"])}
        if s["item_id"] is not None:
            rec["item_ref"] = prefix + s["item_id"]
        if s["skill_local_id"] is not None:
            rec["skill_node"] = prefix + s["skill_local_id"]
        records.append(rec)
    return records, recorded


# ---------- 落库 ----------
class LeaseLost(Exception):
    """落库前发现租约已被别人接管：放弃本次写入，回到幂等检查。"""


def _num(v) -> str | None:
    if v is None:
        return None
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise IngestError(502, "ADAPTER_RESULT_REJECTED", "adapter result rejected by platform checks", detail="non-finite number")
    return repr(v)


async def _insert_evidence(conn, e: dict, *, student_id, subject, method, ctx, attrs: Attributes = V0,
                           evidence_kind: str | None = None) -> None:
    stored = {
        "student_id": student_id,
        "subject": subject,
        "kind": e["kind"],
        "item_id": local_id(e["item_ref"]) if "item_ref" in e else None,
        "skill_local_id": local_id(e["skill_node"]) if "skill_node" in e else None,
        "payload": e["payload"],
        "media_ref": e.get("media_ref"),
        "occurred_at": e["occurred_at"],
    }
    # 摘要不含准入状态：题目的准入状态之后可能变严，同一证据重试不应因此被判为“内容不同”
    digest = sha256_hex(stored)
    inserted = await conn.fetchval(
        """INSERT INTO platform.evidence_registry (evidence_id, occurred_at, student_id, content_digest, request_idempotency_key)
           VALUES ($1::uuid, $2::text::timestamptz, $3::uuid, $4, $5)
           ON CONFLICT (evidence_id) DO NOTHING RETURNING true""",
        e["evidence_id"], e["occurred_at"], student_id, digest, ctx["idempotency_key"],
    )
    if not inserted:
        existing = await conn.fetchval(
            "SELECT content_digest FROM platform.evidence_registry WHERE evidence_id = $1::uuid", e["evidence_id"]
        )
        if existing != digest:
            raise IngestError(502, "ADAPTER_RESULT_REJECTED", "adapter result rejected by platform checks",
                              detail="evidence_id already recorded with different content")
        # 内容相同但补列不同（例如换了通道或等级）：不能静默沿用旧属性，否则作答与证据会分叉（契约审查建议 2）
        recorded = await conn.fetchrow(
            """SELECT evidence_kind, evidence_level, channel, map_version_id::text FROM platform.evidence_event
                WHERE evidence_id = $1::uuid""", e["evidence_id"])
        if recorded is not None and tuple(recorded) != (evidence_kind, attrs.evidence_level, attrs.channel, attrs.map_version_id):
            raise IngestError(502, "ADAPTER_RESULT_REJECTED", "adapter result rejected by platform checks",
                              detail="evidence_id already recorded with different attributes")
        return  # 同一证据重试：跳过
    await conn.execute(
        """INSERT INTO platform.evidence_event (evidence_id, occurred_at, student_id, subject, kind, item_id, skill_local_id,
             admission, payload, media_ref, source_method, request_id, request_idempotency_key,
             evidence_kind, evidence_level, channel, map_version_id)
           VALUES ($1::uuid, $2::text::timestamptz, $3::uuid, $4::platform.subject, $5, $6, $7, $8::platform.admission,
                   $9::jsonb, $10, $11, $12::uuid, $13, $14, $15, $16, $17::uuid)""",
        e["evidence_id"], e["occurred_at"], student_id, subject, e["kind"], stored["item_id"], stored["skill_local_id"],
        e["admission"], json.dumps(e["payload"], ensure_ascii=False), e.get("media_ref"), method, ctx["request_id"],
        ctx["idempotency_key"], evidence_kind, attrs.evidence_level, attrs.channel, attrs.map_version_id,
    )


async def _insert_attempt(conn, a: dict, attempt_id: str, response_evidence_id: str, *, student_id, subject, ctx,
                          attrs: Attributes = V0, evidence_kind: str | None = None) -> None:
    await conn.execute(
        """INSERT INTO platform.attempt (attempt_id, occurred_at, student_id, subject, item_id, response_evidence_id,
             hint_level_used, elapsed_sec, self_report, request_idempotency_key,
             evidence_kind, evidence_level, channel, map_version_id)
           VALUES ($1::uuid, $2::text::timestamptz, $3::uuid, $4::platform.subject, $5, $6::uuid,
                   $7::text::smallint, $8::text::integer, $9, $10, $11, $12, $13, $14::uuid)""",
        attempt_id, a["occurred_at"], student_id, subject, local_id(a["item_ref"]), response_evidence_id,
        None if a.get("hint_level_used") is None else str(a["hint_level_used"]),
        None if a.get("elapsed_sec") is None else str(a["elapsed_sec"]),
        a.get("self_report"), ctx["idempotency_key"], evidence_kind, attrs.evidence_level, attrs.channel, attrs.map_version_id,
    )


# ---------- 能力观测与错因的证据等级（迁移 0087，specs/b18-observation-evidence-level） ----------
# 0087 加的列：两张表都有才写等级；启动时查一次（app.py），缺列时按旧语句写（spec 第五节 #5），执行 0087 后重启生效
INFERENCE_LEVEL_SQL = ("SELECT count(*) = 2 FROM pg_attribute WHERE attname = 'evidence_level' AND NOT attisdropped"
                       " AND attrelid IN ('platform.skill_observation'::regclass, 'platform.error_attribution'::regclass)")


async def inference_level_available(pool) -> bool:
    return bool(await pool.fetchval(INFERENCE_LEVEL_SQL))


async def _insert_attribution(conn, a: dict, *, student_id, subject, ctx, level: str | None, with_level: bool) -> None:
    """level：本次请求推导的证据等级（A / B；v0 路径为空）。with_level 为假（0087 未执行）时不写这一列。"""
    args = [student_id, subject, local_id(a["skill_node"]) if "skill_node" in a else None, a["subject_category"],
            a["cross_subject_category"], _num(a["confidence"]), a["algorithm_version"], a["evidence_ids"], ctx["request_id"]]
    col, val = (", evidence_level", ", $10") if with_level else ("", "")
    await conn.execute(
        f"""INSERT INTO platform.error_attribution (student_id, subject, skill_local_id, subject_category, cross_subject_category,
             confidence, algorithm_version, evidence_ids, source_request_id{col})
           VALUES ($1::uuid, $2::platform.subject, $3, $4, $5::platform.cross_subject_error, $6::text::numeric, $7,
                   $8::text[]::uuid[], $9::uuid{val})""",
        *args, *([level] if with_level else []),
    )


async def _insert_observation(conn, o: dict, *, student_id, subject, ctx, level: str | None, with_level: bool) -> None:
    """level、with_level 同 _insert_attribution。"""
    args = [student_id, subject, local_id(o["skill_node"]), o["outcome"], o.get("local_level"), _num(o["confidence"]),
            o["algorithm_version"], o["evidence_ids"], ctx["request_id"]]
    col, val = (", evidence_level", ", $10") if with_level else ("", "")
    await conn.execute(
        f"""INSERT INTO platform.skill_observation (student_id, subject, skill_local_id, outcome, local_level, confidence,
             algorithm_version, evidence_ids, source_request_id{col})
           VALUES ($1::uuid, $2::platform.subject, $3, $4, $5, $6::text::numeric, $7, $8::text[]::uuid[], $9::uuid{val})""",
        *args, *([level] if with_level else []),
    )


# 复核原因里只能由洞察服务放进队列的一类（画像异议）；它不在插件契约的原因枚举里，适配器不会返回
QUEUE_RESERVED_REASONS = frozenset({"profile_dispute"})


async def _insert_grade(conn, response: dict, verified, attempt: dict, attempt_id: str, *, student_id, subject, ctx) -> str:
    r = response["result"]
    verifier = r.get("verifier") or {}
    grade_id = await conn.fetchval(
        """INSERT INTO platform.grade_result (student_id, subject, attempt_id, attempt_occurred_at, verdict, rubric_version,
             score_total, max_total, calibrated, confidence, source_version, model_version, verifier_id, verifier_version,
             verifier_reason_codes, human_review_required, review_reasons, semantics, evidence_ids, source_request_id)
           VALUES ($1::uuid, $2::platform.subject, $3::uuid, $4::text::timestamptz, $5, $6, $7::text::numeric, $8::text::numeric, $9::bool,
                   $10::text::numeric, $11, $12, $13, $14, $15::text[], $16::bool, $17::text[]::platform.review_reason[],
                   $18::platform.semantics, $19::text[]::uuid[], $20::uuid)
           RETURNING id::text""",
        student_id, subject, attempt_id, attempt["occurred_at"], r["verdict"], r["rubric_version"],
        _num(r["score"]["total"]), _num(r["score"]["max_total"]), r["score"]["calibrated"], _num(response["confidence"]),
        response["source_version"], response["model_version"], verifier.get("verifier_id"), verifier.get("version"),
        verifier.get("reason_codes", []), verified.human_review_required, verified.review_reasons, verified.semantics,
        response["evidence_ids"], ctx["request_id"],
    )
    for d in r["dimensions"]:
        await conn.execute(
            """INSERT INTO platform.grade_dimension (grade_result_id, dimension_id, score, max_score, judged_by, subjective,
                 rule_ref, confidence, evidence_ids)
               VALUES ($1::uuid, $2, $3::text::numeric, $4::text::numeric, $5, $6::bool, $7, $8::text::numeric, $9::text[]::uuid[])""",
            grade_id, d["dimension_id"], _num(d["score"]), _num(d["max_score"]), d["judged_by"], d["subjective"],
            d.get("rule_ref"), _num(d["confidence"]), d["evidence_ids"],
        )
    # 需要复核的判分在同一事务里进统一复核队列（冲刺 2-G）。原因与判分的 review_reasons 一致（0023 策略要求是其子集）：
    # 适配器声明的 spot_check 照常进队，平台不能比适配器更松（契约审查 A1）；画像异议只由洞察服务放。
    reasons = [x for x in verified.review_reasons if x not in QUEUE_RESERVED_REASONS]
    if verified.human_review_required and reasons:
        await conn.execute(
            """INSERT INTO platform.review_task (subject, student_id, source_kind, source_id, reasons)
               VALUES ($1::platform.subject, $2::uuid, 'grade_result', $3::uuid, $4::text[]::platform.review_reason[])""",
            subject, student_id, grade_id, reasons,
        )
    return grade_id


async def map_version_for(pool, subject: str, content_version: dict | None) -> str | None:
    """请求内容版本绑定的知识地图版本（0012 curriculum_version.map_version_id）；未登记或未绑定为空。"""
    if not content_version:
        return None
    async with learning_tx(pool) as conn:
        return await conn.fetchval(
            """SELECT map_version_id::text FROM platform.curriculum_version
                WHERE subject = $1::platform.subject AND region = $2 AND exam_year = $3 AND grade = $4
                  AND textbook_version = $5 AND content_version = $6""",
            subject, content_version["region"], content_version["exam_year"], content_version["grade"],
            content_version["textbook_version"], content_version["content_version"],
        )


async def map_version_number(pool, map_version_id: str | None) -> str | None:
    """绑定的地图版本号（kge.map_version.version，PLT-25 交叉核对用）；没有绑定为空。"""
    if not map_version_id:
        return None
    async with learning_tx(pool) as conn:
        return await conn.fetchval("SELECT version FROM kge.map_version WHERE id = $1::uuid", map_version_id)


async def published_map_versions(pool, subject: str) -> list[str]:
    """该科全部已发布的地图版本号（PLT-25：plan 没有内容版本，只能与已发布的比）。"""
    rows = await pool.fetch("SELECT version FROM kge.map_version WHERE subject = $1::platform.subject AND status = 'published'",
                            subject)
    return [r["version"] for r in rows]


async def persist(pool, *, method, key, lease_token, request, response, verified, attempt_ids, summary_base,
                  attrs: Attributes = V0, new_attempts: bool = True, inference_level: bool = False) -> dict:
    """一个事务写完全部行，并把幂等记录推进到 succeeded。返回结果摘要。
    C 级证据（迁移 0017、ADR 15）照常写证据、作答、判分结果，不写能力观察与错因。
    inference_level：0087 已执行（启动时查），能力观察与错因带上本次请求的证据等级（A / B）。
    new_attempts = False：过程诊断引用的是已落库的作答（specs/zhixing-process-diagnose），不写作答行；
    作答证据与判分时那条相同，按“同一证据重试”跳过，只写观察与错因。"""
    ctx = request["context"]
    student_id, subject = ctx["student_ref"], ctx["subject"]
    attempts = [request["attempt"]] if method == "grade" else request["attempts"]
    # 适配器证据里的“打开提示”信号：带题目的只标那道作答，不带题目的标全部作答（最保守，安全审查必须改 3）
    hint_items: set[str | None] = {
        e.get("item_ref") for e in verified.evidence
        if e["kind"] == "interaction_signal" and e["payload"].get("signal_code") == "hint_opened" and e["payload"].get("value")}
    def attempt_kind(a: dict) -> str | None:
        return attrs.kind_for(a.get("hint_level_used"), hint_signal=None in hint_items or a["item_ref"] in hint_items)
    # 每条证据的作答情境取它所属作答的：v1.0 证据带 attempt_id 时按它配对（契约审查建议 3），否则按 item_ref + 时间（核对第 7 步口径）
    kind_of = {(a["item_ref"], parse_time(a["occurred_at"])): attempt_kind(a) for a in attempts}
    kind_by_attempt = {a["attempt_id"]: attempt_kind(a) for a in attempts if a.get("attempt_id")}
    try:
        async with learning_tx(pool) as conn:
            # 与重放封存串行：租约已过期的持有者若在封存之后才提交，就成了一次重放说“没有”的执行（N17），所以封存后一律不落库
            await _key_lock(conn, method, key)
            if await conn.fetchval("SELECT 1 FROM platform.replay_seal WHERE method = $1 AND idempotency_key = $2", method, key):
                raise LeaseLost()
            holder = await conn.fetchval(
                """SELECT lease_token::text FROM platform.ingest_request
                    WHERE method = $1 AND idempotency_key = $2 AND status = 'pending' FOR UPDATE""",
                method, key,
            )
            if holder != lease_token:
                raise LeaseLost()
            for e in verified.evidence:
                kind = (None if e["kind"] in NON_ATTEMPT_KINDS
                        else kind_by_attempt[e["attempt_id"]] if e.get("attempt_id") in kind_by_attempt
                        else kind_of.get((e.get("item_ref"), parse_time(e["occurred_at"]))))
                await _insert_evidence(conn, e, student_id=student_id, subject=subject, method=method, ctx=ctx,
                                       attrs=attrs, evidence_kind=kind)
            if new_attempts:
                taken = await conn.fetchval(
                    "SELECT count(*) FROM platform.attempt WHERE attempt_id = ANY($1::text[]::uuid[])", attempt_ids
                )
                if taken:
                    raise IngestError(409, "ATTEMPT_ID_CONFLICT", "attempt_id is already recorded for another request")
                for a, attempt_id, ev_id in zip(attempts, attempt_ids, verified.response_evidence_ids):
                    await _insert_attempt(conn, a, attempt_id, ev_id, student_id=student_id, subject=subject, ctx=ctx,
                                          attrs=attrs, evidence_kind=attempt_kind(a))
            summary = dict(summary_base)
            if method == "grade":
                summary["grade_result_id"] = await _insert_grade(
                    conn, response, verified, attempts[0], attempt_ids[0], student_id=student_id, subject=subject, ctx=ctx
                )
            if attrs.learner_model_updated:
                for o in response["result"].get("observations", []):
                    await _insert_observation(conn, o, student_id=student_id, subject=subject, ctx=ctx,
                                              level=attrs.evidence_level, with_level=inference_level)
                for a in response["result"].get("error_attributions", []):
                    await _insert_attribution(conn, a, student_id=student_id, subject=subject, ctx=ctx,
                                              level=attrs.evidence_level, with_level=inference_level)
            await conn.execute(
                """UPDATE platform.ingest_request
                      SET status = 'succeeded', summary = $3::jsonb, lease_token = NULL, lease_until = NULL
                    WHERE method = $1 AND idempotency_key = $2""",
                method, key, json.dumps(summary),
            )
            return summary
    except asyncpg.PostgresError as e:
        raise db_error(e) from None
