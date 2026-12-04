"""复核“维持原判”结案后写替代判分（specs/review-upheld-replacement-grade）。

找出由教研人员以 upheld 结案、原判分仍是当前判分的复核任务（source_kind = grade_result），逐条写一条内容照抄、但不需复核的替代判分，
再经迁移 0005 的取代机制把原判分标为已被取代（superseded_by）。之后再练与掌握按现有规则读到新判分，本模块不改那些规则。

替代判分（spec 第三节第 2 条）：
- 照抄：学生、学科、作答 ID 与时间、verdict、rubric_version、score_total、max_total、calibrated、confidence（不提升）、source_version、
  model_version、验证器三列、semantics、evidence_ids——仍是那次 Rubric 的结果，没有新的判分来源（规则 3）；
- 改写：human_review_required = false，review_reasons 为空，source_request_id = 复核任务 ID（这条判分来自哪次结案）；
- 不写维度行：带主观维度的判分必须待复核（0005 的延迟触发器）；维度明细留在原判分上，审核台详情照旧读原判分。

跳过（计数，不报错；下次再看）：原判分已被取代（skipped_superseded）、原判分不需复核（skipped_not_pending）、
verdict = needs_review（skipped_needs_review）、带验证器边界原因码（skipped_verifier_boundary：0005 的 grade_verifier_boundary 要求
带原因码的判分必须待复核，照抄写不进去，又不改判分内容；见 lessons.md 待人确认）、复核原因含学生申诉（skipped_appeal，归 ADR 15）。
结案人是不是教研人员：学习服务读不到 platform.account（没有授权），由库的 check_supersede_target 核对；库拒绝时这一条计为失败、事务回滚。
一条任务一个事务，以只继承 starbuddy_learning 的身份写（learning_tx）。输出只有计数，不含学生 ID、作答与判分内容。
"""
from __future__ import annotations

from datetime import datetime
from typing import Sequence

import asyncpg

from .store import learning_tx

UPHELD = "upheld"
APPEAL = "student_appeal"
SKIPS = ("skipped_superseded", "skipped_not_pending", "skipped_needs_review", "skipped_verifier_boundary", "skipped_appeal")

# 原判分仍是当前判分（没被取代）、任务已由某个账号以 upheld 结案；待复核、needs_review、申诉在事务里锁行后再判（计数）
_TASKS_SQL = """
SELECT r.id::text AS task_id, r.source_id::text AS grade_id, r.reasons::text[] AS task_reasons
  FROM platform.review_task r
  JOIN platform.grade_result g ON g.id = r.source_id
 WHERE r.source_kind = 'grade_result' AND r.status = 'resolved' AND r.resolution_code = $1
   AND r.resolved_by_account IS NOT NULL AND g.superseded_by IS NULL
   AND ($2::timestamptz IS NULL OR r.resolved_at >= $2::timestamptz)
   AND ($3::text[] IS NULL OR r.subject::text = ANY($3::text[]))
 ORDER BY r.resolved_at, r.id
"""

_LOCK_SQL = """
SELECT superseded_by IS NOT NULL AS superseded, human_review_required, verdict, review_reasons::text[] AS review_reasons,
       cardinality(verifier_reason_codes) > 0 AS verifier_boundary
  FROM platform.grade_result WHERE id = $1::uuid FOR UPDATE
"""

_COPY_SQL = """
INSERT INTO platform.grade_result (student_id, subject, attempt_id, attempt_occurred_at, verdict, rubric_version, score_total, max_total,
                                   calibrated, confidence, source_version, model_version, verifier_id, verifier_version,
                                   verifier_reason_codes, human_review_required, review_reasons, semantics, evidence_ids, source_request_id)
SELECT student_id, subject, attempt_id, attempt_occurred_at, verdict, rubric_version, score_total, max_total,
       calibrated, confidence, source_version, model_version, verifier_id, verifier_version,
       verifier_reason_codes, false, '{}'::platform.review_reason[], semantics, evidence_ids, $2::uuid
  FROM platform.grade_result WHERE id = $1::uuid
RETURNING id::text
"""

_SUPERSEDE_SQL = "UPDATE platform.grade_result SET superseded_by = $2::uuid WHERE id = $1::uuid AND superseded_by IS NULL"


def skip_reason(row, task_reasons: Sequence[str]) -> str | None:
    """None = 可以写替代判分；否则返回跳过的计数键（顺序即优先级）。"""
    if row is None or row["superseded"]:
        return "skipped_superseded"
    if not row["human_review_required"]:
        return "skipped_not_pending"
    if row["verdict"] == "needs_review":
        return "skipped_needs_review"
    if row["verifier_boundary"]:
        return "skipped_verifier_boundary"
    if APPEAL in (row["review_reasons"] or ()) or APPEAL in (task_reasons or ()):
        return "skipped_appeal"
    return None


async def replace_one(pool: asyncpg.Pool, task_id: str, grade_id: str, task_reasons: Sequence[str]) -> str:
    """一条复核任务一个事务：锁原判分 → 判跳过 → 写替代判分 → 取代原判分。返回计数键（written 或某个 skipped_*）。"""
    async with learning_tx(pool) as conn:
        row = await conn.fetchrow(_LOCK_SQL, grade_id)
        why = skip_reason(row, task_reasons)
        if why is not None:
            return why
        new_id = await conn.fetchval(_COPY_SQL, grade_id, task_id)
        done = await conn.execute(_SUPERSEDE_SQL, grade_id, new_id)
        if done != "UPDATE 1":  # 已锁行且确认未被取代，不应发生；回滚，不留半条
            raise RuntimeError("supersede did not apply")
        return "written"


async def review_replace(pool: asyncpg.Pool, *, since: datetime | None = None, subjects: Sequence[str] | None = None) -> dict:
    async with learning_tx(pool) as conn:
        tasks = await conn.fetch(_TASKS_SQL, UPHELD, since, list(subjects) if subjects else None)
    counts = {"written": 0, "failed": 0, **{k: 0 for k in SKIPS}}
    for t in tasks:
        try:
            counts[await replace_one(pool, t["task_id"], t["grade_id"], t["task_reasons"])] += 1
        except (asyncpg.PostgresError, RuntimeError):
            counts["failed"] += 1  # 库拒绝（例如结案人不是教研人员）：事务已回滚，下次再看
    counts["candidates"] = len(tasks)
    return counts
