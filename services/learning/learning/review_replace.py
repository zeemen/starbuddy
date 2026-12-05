"""复核结案后写替代判分：“维持原判”（specs/review-upheld-replacement-grade）与“需要改判”（specs/review-regrade 第三节第 4 条）。

找出由教研人员以 upheld 或 regrade_required 结案、原判分仍是当前判分的复核任务（source_kind = grade_result），逐条写一条不需复核的
替代判分，再经迁移 0005 的取代机制把原判分标为已被取代（superseded_by）。之后再练与掌握按现有规则读到新判分，本模块不改那些规则。
库的 check_supersede_target（迁移 0066）核对替代判分与那次结案一致，不一致的取代被拒绝（计为失败）。

替代判分（spec 第三节第 2 条）：
- 照抄：学生、学科、作答 ID 与时间、verdict、rubric_version、score_total、max_total、calibrated、confidence（不提升）、source_version、
  model_version、验证器三列、semantics、evidence_ids——仍是那次 Rubric 的结果，没有新的判分来源（规则 3）；
- 改写：human_review_required = false，review_reasons 为空，source_request_id = 复核任务 ID（这条判分来自哪次结案）；
- 不写维度行：带主观维度的判分必须待复核（0005 的延迟触发器）；维度明细留在原判分上，审核台详情照旧读原判分。

需要改判的替代判分（review-regrade 第三节第 4 条）：
- 取自改判记录（platform.review_regrade）：verdict、score_total；
- 照抄原判分：学生、学科、作答 ID 与时间、rubric_version、max_total、calibrated、confidence（不提升）、source_version、semantics、
  evidence_ids——复核人按同一份 Rubric 给分（规则 3）；
- model_version 写 algo:review-regrade@1.0.0（结论不是模型给的）；验证器三列清空（结论不是验证器的）；
- 其余同维持原判：human_review_required = false，review_reasons 为空，source_request_id = 复核任务 ID，不写维度行。

跳过（计数，不报错；下次再看）：原判分已被取代（skipped_superseded）、原判分不需复核（skipped_not_pending）、
复核原因含学生申诉（skipped_appeal，归 ADR 15）。只对维持原判：verdict = needs_review（skipped_needs_review）、带验证器边界原因码
（skipped_verifier_boundary：0005 的 grade_verifier_boundary 要求带原因码的判分必须待复核，照抄写不进去，又不改判分内容）——
这两类经改判出队（改判写新结论、清空验证器列）。只对需要改判：没有改判记录（skipped_no_regrade，0066 之前的 regrade_required 结案）。
结案人是不是教研人员：学习服务读不到 platform.account（没有授权），由库的 check_supersede_target 核对；库拒绝时这一条计为失败、事务回滚。
一条任务一个事务，以只继承 starbuddy_learning 的身份写（learning_tx）。输出只有计数，不含学生 ID、作答与判分内容。

写出后立即重算掌握（specs/review-replace-mastery）：传入掌握引擎（MasteryEngine，配置同 mastery-sweep）时，每写出一条（事务已提交）
就对那次作答调用一次已有的 after_ingest（只重算这次作答涉及的单元，算法不改）；跳过与失败的不重算。重算失败不回滚已写出的判分，
计入 mastery_failed_units（次日对账补上）。不传引擎时只写判分，与以前一样。
"""
from __future__ import annotations

from datetime import datetime
from collections import Counter
from typing import Sequence

import asyncpg

from .mastery.recompute import MasteryEngine, after_ingest
from .store import learning_tx

UPHELD = "upheld"
REGRADE = "regrade_required"
APPEAL = "student_appeal"
REGRADE_MODEL_VERSION = "algo:review-regrade@1.0.0"
SKIPS = ("skipped_superseded", "skipped_not_pending", "skipped_needs_review", "skipped_verifier_boundary", "skipped_appeal",
         "skipped_no_regrade")

# 原判分仍是当前判分（没被取代）、任务已由某个账号以 upheld 或 regrade_required 结案；待复核、needs_review、申诉、改判记录
# 在事务里锁行后再判（计数）
_TASKS_SQL = """
SELECT r.id::text AS task_id, r.source_id::text AS grade_id, r.reasons::text[] AS task_reasons, r.resolution_code AS code
  FROM platform.review_task r
  JOIN platform.grade_result g ON g.id = r.source_id
 WHERE r.source_kind = 'grade_result' AND r.status = 'resolved' AND r.resolution_code = ANY($1::text[])
   AND r.resolved_by_account IS NOT NULL AND g.superseded_by IS NULL
   AND ($2::timestamptz IS NULL OR r.resolved_at >= $2::timestamptz)
   AND ($3::text[] IS NULL OR r.subject::text = ANY($3::text[]))
 ORDER BY r.resolved_at, r.id
"""

_LOCK_SQL = """
SELECT superseded_by IS NOT NULL AS superseded, human_review_required, verdict, review_reasons::text[] AS review_reasons,
       cardinality(verifier_reason_codes) > 0 AS verifier_boundary,
       student_id::text AS student_id, subject::text AS subject, attempt_id::text AS attempt_id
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

# 改判记录（0066；学习服务只读结论、总分等五列）。记录只经改判结案函数写、不能改，事务里再读一次即可
_REGRADE_SQL = "SELECT verdict, score_total FROM platform.review_regrade WHERE review_task_id = $1::uuid"

_REGRADE_COPY_SQL = """
INSERT INTO platform.grade_result (student_id, subject, attempt_id, attempt_occurred_at, verdict, rubric_version, score_total, max_total,
                                   calibrated, confidence, source_version, model_version, verifier_id, verifier_version,
                                   verifier_reason_codes, human_review_required, review_reasons, semantics, evidence_ids, source_request_id)
SELECT student_id, subject, attempt_id, attempt_occurred_at, $3, rubric_version, $4, max_total,
       calibrated, confidence, source_version, $5, NULL, NULL,
       '{}', false, '{}'::platform.review_reason[], semantics, evidence_ids, $2::uuid
  FROM platform.grade_result WHERE id = $1::uuid
RETURNING id::text
"""

_SUPERSEDE_SQL = "UPDATE platform.grade_result SET superseded_by = $2::uuid WHERE id = $1::uuid AND superseded_by IS NULL"


def skip_reason(row, task_reasons: Sequence[str], code: str = UPHELD, regrade=None) -> str | None:
    """None = 可以写替代判分；否则返回跳过的计数键（顺序即优先级）。regrade 是改判记录（只对需要改判有意义）。"""
    if row is None or row["superseded"]:
        return "skipped_superseded"
    if not row["human_review_required"]:
        return "skipped_not_pending"
    if code == REGRADE:
        if regrade is None:
            return "skipped_no_regrade"
    else:
        if row["verdict"] == "needs_review":
            return "skipped_needs_review"
        if row["verifier_boundary"]:
            return "skipped_verifier_boundary"
    if APPEAL in (row["review_reasons"] or ()) or APPEAL in (task_reasons or ()):
        return "skipped_appeal"
    return None


async def replace_one(pool: asyncpg.Pool, task_id: str, grade_id: str, task_reasons: Sequence[str],
                      code: str = UPHELD) -> tuple[str, tuple[str, str, str] | None]:
    """一条复核任务一个事务：锁原判分 → 判跳过 → 写替代判分 → 取代原判分。
    返回（计数键 written 或某个 skipped_*，写出时的（学生、学科、作答 ID），跳过时 None）。"""
    async with learning_tx(pool) as conn:
        row = await conn.fetchrow(_LOCK_SQL, grade_id)
        regrade = await conn.fetchrow(_REGRADE_SQL, task_id) if code == REGRADE else None
        why = skip_reason(row, task_reasons, code, regrade)
        if why is not None:
            return why, None
        if code == REGRADE:
            new_id = await conn.fetchval(_REGRADE_COPY_SQL, grade_id, task_id, regrade["verdict"], regrade["score_total"],
                                         REGRADE_MODEL_VERSION)
        else:
            new_id = await conn.fetchval(_COPY_SQL, grade_id, task_id)
        done = await conn.execute(_SUPERSEDE_SQL, grade_id, new_id)
        if done != "UPDATE 1":  # 已锁行且确认未被取代，不应发生；回滚，不留半条
            raise RuntimeError("supersede did not apply")
        return "written", (row["student_id"], row["subject"], row["attempt_id"])


async def _recompute(engine: MasteryEngine, student: str, subject: str, attempt_id: str) -> Counter:
    """替代判分已提交：另起事务重算这次作答涉及的单元（已有入口 after_ingest，与判分落库后相同）。
    没有该科配置时 after_ingest 只计 skipped_no_config。入口本身出错（读证据失败等）记一个失败，不影响已写出的判分。"""
    try:
        return await after_ingest(engine, student, subject, [attempt_id])
    except Exception:  # noqa: BLE001 — 只计数；次日对账补上
        return Counter(failed=1)


async def review_replace(pool: asyncpg.Pool, *, since: datetime | None = None, subjects: Sequence[str] | None = None,
                         engine: MasteryEngine | None = None) -> dict:
    async with learning_tx(pool) as conn:
        tasks = await conn.fetch(_TASKS_SQL, [UPHELD, REGRADE], since, list(subjects) if subjects else None)
    counts = {"written": 0, "failed": 0, **{k: 0 for k in SKIPS}}
    mastery: dict[str, Counter] = {}
    for t in tasks:
        try:
            key, written = await replace_one(pool, t["task_id"], t["grade_id"], t["task_reasons"], t["code"])
        except (asyncpg.PostgresError, RuntimeError):
            counts["failed"] += 1  # 库拒绝（例如结案人不是教研人员）：事务已回滚，下次再看
            continue
        counts[key] += 1
        if engine is not None and written is not None:
            student, subject, attempt_id = written
            mastery.setdefault(subject, Counter()).update(await _recompute(engine, student, subject, attempt_id))
    counts["candidates"] = len(tasks)
    counts["mastery"] = {s: dict(sorted(c.items())) for s, c in sorted(mastery.items())}
    counts["mastery_failed_units"] = sum(c.get("failed", 0) for c in mastery.values())
    return counts
