"""服务内接口（不对外开放，不在契约里）：判断生成、中圈指标重算、到期扫描、首份报告；SIE-03 的异议结案、对账卡生成、
触发规则评估与下发，以及调度器的预测冻结与删除执行（scheduled.py，用调度器自己的连接）；冲刺 5-H 的每周周报（weekly_reports）。

首份报告的对外形态（SIE-02b 第二步，lessons 待人确认 H 按默认）：契约草稿追加的工具 insight.report（service/tools.py）
经 report_inputs + build_first_report 取同一份结构化报告与两道检查；first_report 保留给服务内调用与测试。
触发时机（每次掌握重算后、每周、每天）由编排层与定时任务决定；命令行入口 `python -m insight.jobs sync|sweep|metrics`
（jobs_cli.py，只连本机数据库，不接生产调度，由人接调度）。
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Any, Mapping, Sequence

import asyncpg

from .claims import MasteryRow
from .dispute import VerificationScheduler
from .policy import Policy
from .predict import EXAM_TYPES, DbMasterySource, MasterySource
from .report import ReportClaim, ReportResult, build_first_report
from .scheduled import execute_due_erasures, freeze_due_predictions  # noqa: F401  调度器入口（starbuddy_scheduler 的连接）
from .shared import Forbidden, consistency, forbidden_matcher
from .sie03_policy import Sie03Policy
from .store import InsightStore, SyncResult
from .store_sie03 import (Conflict, InsufficientEvidence, Invalid, NotFound, ReconcileOutcome, SettleResult, Sie03Store, Unavailable,
                          WindowClosed)
from .triggers import Suggestion
from .profile_pages import ProfilePageTrigger
from .store_weekly import WeeklyRun, run_week
from .weekly import WeeklyPolicy


async def sync_mastery(store: InsightStore, student: str, rows: Sequence[MasteryRow], policy: Policy) -> SyncResult:
    return await store.sync_mastery_claims(student, rows, policy)


async def sync_mastery_from_db(store: InsightStore, student: str, policy: Policy) -> SyncResult:
    """判断生成接真实掌握（KGE-04 第二步 PR 3）：读该学生全部当前节点键掌握行（DbMasterySource，只认当前地图里的单元）后
    走同一个 sync_mastery——判断的生成、流转与“我其实会”的结案（i_know_outcome）都在这里发生。
    触发时机（学习服务重算之后、每天兜底）由编排层与定时任务决定；读掌握行与写判断不在同一事务里，读到的行若在写之前被更正，
    current_basis 核对会按“没有依据”处理（不写），下一次触发补上"""
    rows = await DbMasterySource(store.pool).all_rows(student)
    return await store.sync_mastery_claims(student, rows, policy)


async def recompute_metrics(store: InsightStore, student: str, policy: Policy, forbidden: Forbidden | None = None,
                            skip: Sequence[str] = ()):
    return await store.recompute_metrics(student, policy, forbidden or forbidden_matcher(), skip=skip)


async def sweep(store: InsightStore, limit: int = 1000) -> int:
    return await store.sweep_expired(limit)


async def report_inputs(store: InsightStore, student: str, audience: str) -> tuple[list[ReportClaim], datetime]:
    """首份报告的输入：数据库当前时间与该受众可见的节点判断（store.report_claims，与 0010 前端读取同一组条件）"""
    async with store.pool.acquire() as conn:
        now = await conn.fetchval("SELECT now()")
    return await store.report_claims(student, audience), now


async def first_report(store: InsightStore, student: str, audience: str, policy: Policy,
                       check_cfg: "consistency.CheckConfig", forbidden: Forbidden | None = None) -> ReportResult:
    """首份画像报告（学生版 / 家长版）。调用方（BFF）必须先按档案授权确认当前登录者是学生本人或有效绑定家长（规则 5）；
    这里按判断可见范围过滤，并跑一致性与禁用推断检查，任一不过返回阻断编码、不出报告。
    对外经契约工具 insight.report（洞察服务另按 actor 再核对授权，0044）"""
    claims, now = await report_inputs(store, student, audience)
    return build_first_report(claims, audience, policy, check_cfg, forbidden or forbidden_matcher(), now,
                              node_names=await report_node_names(store, claims))


async def report_node_names(store: InsightStore, claims: Sequence[ReportClaim]) -> dict[str, str]:
    """首份报告要用的节点名：只为模板里有 {node_name} 的判断查（specs/sie-node-name-render）"""
    return await store.node_names_for([(rc.claim.text_template, rc.claim.target_id) for rc in claims])


# ---------- SIE-03（specs/sie-03-dispute-reconcile，PR②） ----------
async def settle_fact_corrections(ops: Sie03Store, student: str, rows: Sequence[MasteryRow] | None, policy: Policy) -> SettleResult:
    """“数据有误”：原始事实已更正的异议 → 相关判断撤回、异议结案、按判断生成重算（rows = 更正后的当前掌握行）。
    触发时机：原录入通道更正事实之后（考试记录替换、判分改判），以及每天的兜底扫描"""
    return await ops.settle_fact_corrections(student, rows, policy)


async def confirm_data(ops: Sie03Store, student: str, dispute_id: str) -> None:
    """复核结论“数据无误”（0023 复核队列按“转洞察服务”结案后）：异议维持结案，判断不变"""
    await ops.confirm_data(student, dispute_id)


async def retire_deleted_exams(ops: Sie03Store, student: str) -> SettleResult:
    """考试记录被录入人删除（0072）之后：撤回以它为对象的考试判断、事实指向它的“数据有误”异议以 fact_corrected 结案
    （specs/sie-guardian-item-deletion 第九节第 1 条）。BFF 删除成功后经内部接口 POST /internal/v1/exam-record/deleted 调用"""
    return await ops.retire_deleted_exams(student)


async def sweep_deleted_exams(ops: Sie03Store, limit: int = 1000) -> dict[str, int]:
    """每天的兜底（insight.jobs sweep 一并执行）：补 BFF 通知失败的情况"""
    return await ops.sweep_deleted_exams(limit)


async def sweep_disputes(ops: Sie03Store, sie03: Sie03Policy, scheduler: VerificationScheduler | None = None,
                         limit: int = 1000) -> dict[str, int]:
    """scheduler 给了才撤销结案异议的失误练习（T28 PR 2）；不给只结案。limit：本次最多处理的未结束异议条数
    （命令行 insight.jobs disputes，specs/sie-dispute-sweep-job）"""
    return await ops.sweep_disputes(sie03, limit=limit, scheduler=scheduler)


async def dispute_metrics(ops: Sie03Store, since: datetime) -> dict[str, Any]:
    return await ops.dispute_metrics(since)


async def reconcile_exam(ops: Sie03Store, student: str, score_record_id: str, sie03: Sie03Policy, forbidden: Forbidden | None = None,
                         node_results: Mapping[str, float] | None = None, directions: Sequence[str] | None = None) -> ReconcileOutcome:
    """成绩（按考试安排录入）上传后生成对账卡；insight.reconcile 只读取结果。node_results / directions 来自上传解析（KGE-05），
    没有时偏差节点为空、低于区间默认“此前诊断偏乐观”，高于区间不出卡（待人确认）"""
    return await ops.reconcile_exam(student, score_record_id, sie03, forbidden or forbidden_matcher(), node_results, directions)


def _capped(rows: Sequence[Any], limit: int | None) -> tuple[list[Any], bool]:
    """按 limit 截断，返回（本次处理的, 是否截断）。None 是不限（命令行缺省，specs/insight-jobs-no-starve）：每轮都从头取，
    有上限时排在后面的会一直轮不到。库里取数用 _fetch_limit 多取一份，正好 limit 份时不误报截断"""
    return (list(rows), False) if limit is None else (list(rows[:limit]), len(rows) > limit)


def _fetch_limit(limit: int | None) -> int | None:
    """SQL 的 LIMIT：NULL 是不限"""
    return None if limit is None else limit + 1


# ---------- 考试预测定时任务（specs/sie-exam-predict-trigger） ----------
# 当前、未到冻结时间、有范围的考试安排（0034：raw_score 为空是安排，superseded_at 为空是当前版）。只读 ID、编码、日期与数字
PREDICT_PLANS_SQL = """
SELECT r.id::text AS id, r.student_id::text AS student_id, r.subject::text AS subject, r.exam_type::text AS exam_type,
       r.exam_date, r.full_score::float8 AS full_score, r.scope_node_ids::text[] AS scope_node_ids,
       EXISTS (SELECT 1 FROM insight.exam_prediction p WHERE p.exam_record_id = r.id) AS predicted
  FROM insight.exam_record r
 WHERE r.raw_score IS NULL AND r.superseded_at IS NULL AND cardinality(r.scope_node_ids) > 0
   AND insight.exam_freeze_at(r.exam_date) > now()
   AND ($1::uuid[] IS NULL OR r.student_id = ANY ($1::uuid[]))
 ORDER BY r.exam_date, r.student_id, r.id
 LIMIT $2"""
# 0022 exam_record.exam_type → 契约 ExamSpec.exam_type（predict.EXAM_TYPES 的反查；mock1 / mock2 都是 mock）
_CONTRACT_EXAM_TYPE = {t: k for k, ts in EXAM_TYPES.items() for t in ts}
PREDICT_REASONS = ("written", "updated", "insufficient_evidence", "window_closed", "not_matching")


async def check_prediction_ready(ops: Sie03Store, sie03: Sie03Policy) -> None:
    """跑之前核对一次：配置的预测可见范围与已审核模板的上限有交集，否则 Unavailable（与 Sie03Store.predict 同一口径，安全审查 F1），
    整个任务不逐个学生报错。可见范围为空在加载配置时已被拒（sie03_policy._audiences 要求非空）；没有已审核的模板同样 Unavailable"""
    ref = sie03.exam.prediction_template
    async with ops.pool.acquire() as conn:
        tpl = await Sie03Store._template(conn, ref.key, ref.version, "exam")
    if not Sie03Store._visibility(sie03.exam.prediction_visibility, tpl):
        raise Unavailable("prediction visibility")


async def predict_plans(ops: Sie03Store, sie03: Sie03Policy, students: Sequence[str] | None, limit: int | None,
                        mastery: MasterySource | None = None) -> dict[str, Any]:
    """对当前、未到冻结时间的考试安排逐份生成或更新预测（Sie03Store.predict，算法、模板、可见范围、冻结规则一律沿用）。
    students 为 None 时取全部有当前考试安排的学生，limit 为 None 时不限份数；调用方先过 processing.keep_allowed。只返回计数，不带学生 ID 与分数"""
    source = mastery or DbMasterySource(ops.pool)
    async with ops.pool.acquire() as conn:
        found = await conn.fetch(PREDICT_PLANS_SQL, None if students is None else list(students), _fetch_limit(limit))
    plans, truncated = _capped(found, limit)
    counts = dict.fromkeys(PREDICT_REASONS, 0)
    for p in plans:
        exam = {"subject": p["subject"], "exam_type": _CONTRACT_EXAM_TYPE[p["exam_type"]], "exam_date": p["exam_date"],
                "full_score": int(p["full_score"]), "scope_node_ids": list(p["scope_node_ids"])}
        rows = await source.rows(p["student_id"], p["subject"], exam["scope_node_ids"])
        try:
            out = await ops.predict(p["student_id"], exam, rows, sie03)
        except InsufficientEvidence:
            counts["insufficient_evidence"] += 1
        except WindowClosed:
            counts["window_closed"] += 1
        except (NotFound, Invalid, Conflict):  # 安排已变、分数超出契约范围、预测所挂判断已终结（M3）：不另建
            counts["not_matching"] += 1
        else:
            if out.frozen_at is not None:  # 跑到一半到了冻结时间：返回的是原结果，没有改
                counts["window_closed"] += 1
            else:
                counts["updated" if p["predicted"] else "written"] += 1
    return {"plans": len(plans), "truncated": truncated, "outcomes": counts}


# ---------- 考后对账定时任务（specs/sie-exam-reconcile-trigger） ----------
# 预测已冻结、还没有对账卡、至少有一条当前成绩的考试安排（成绩按 plan_record_id 挂在预测的安排上，0034）。
# 一份安排一行：当前成绩按录入先后排的 ID 与分数（分数转文本比较：numeric(5,1) 同值同文本）。只读 ID 与分数
RECONCILE_PLANS_SQL = """
SELECT p.id::text AS prediction_id, p.student_id::text AS student_id,
       array_agg(s.id::text ORDER BY s.created_at, s.id) AS score_ids,
       array_agg(s.raw_score::text ORDER BY s.created_at, s.id) AS scores
  FROM insight.exam_prediction p
  JOIN insight.exam_record s ON s.plan_record_id = p.exam_record_id AND s.student_id = p.student_id
 WHERE p.frozen_at IS NOT NULL AND s.raw_score IS NOT NULL AND s.superseded_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM insight.exam_reconciliation r WHERE r.prediction_id = p.id)
   AND ($1::uuid[] IS NULL OR p.student_id = ANY ($1::uuid[]))
 GROUP BY p.id, p.student_id
 ORDER BY min(s.created_at), p.id
 LIMIT $2"""
RECONCILE_REASONS = ("written", "exists", "scores_disagree", "not_matching")
# Sie03Store.reconcile_exam 的这几个阻断编码说的是成绩或安排在取出之后变了（成绩被替换或删、预测没了或还没冻结），计 not_matching；
# 其余阻断编码（高于区间没有方向、渲染被拦、读者为空等）按编码分项计
_RECONCILE_STALE = frozenset({"not_a_current_planned_score", "no_prediction", "prediction_not_frozen"})


def pick_score(score_ids: Sequence[str], scores: Sequence[str]) -> str | None:
    """一份安排有多条当前成绩时选哪条（第七节第 2 条）：分数全部相同用最早录入的那条；分数不同返回 None，这一份不对账
    （不替学生、家长二选一，也不取平均，规则 6）。score_ids 与 scores 按录入先后一一对应"""
    if not score_ids or len(score_ids) != len(scores) or len(set(scores)) != 1:
        return None
    return score_ids[0]


async def check_reconcile_ready(ops: Sie03Store, sie03: Sie03Policy) -> None:
    """跑之前核对一次：对账模板已审核，卡片读者（card_audience）与可见范围（reconcile_visibility ∩ 模板上限）有交集，
    否则 Unavailable，整个任务不逐个学生报错（与 Sie03Store.reconcile_exam 的 no_audience 同一口径）"""
    ref = sie03.exam.reconcile_template
    async with ops.pool.acquire() as conn:
        tpl = await Sie03Store._template(conn, ref.key, ref.version, "exam")
    vis = Sie03Store._visibility(sie03.exam.reconcile_visibility, tpl)
    if not any(a in vis for a in sie03.exam.card_audience):
        raise Unavailable("reconcile audience")


async def reconcile_one(ops: Sie03Store, sie03: Sie03Policy, plan: Mapping[str, Any], forbidden: Forbidden) -> str:
    """处理一份候选安排，返回计数原因（RECONCILE_REASONS 之一，或 "blocked:<阻断编码>"）。node_results / directions 都不传
    （逐节点得分率等 KGE-05）。已有卡（取出之后被别的运行写了）计 exists，不再调用"""
    score = pick_score(plan["score_ids"], plan["scores"])
    if score is None:
        return "scores_disagree"
    async with ops.pool.acquire() as conn:
        if await conn.fetchval("SELECT EXISTS (SELECT 1 FROM insight.exam_reconciliation WHERE prediction_id = $1::uuid)",
                               plan["prediction_id"]):
            return "exists"
    try:
        out = await ops.reconcile_exam(plan["student_id"], score, sie03, forbidden)
    except (NotFound, Invalid):  # 成绩已删、分数与区间对不上：不另建
        return "not_matching"
    if out.blocked in _RECONCILE_STALE:
        return "not_matching"
    if out.blocked is not None:
        return f"blocked:{out.blocked}"
    return "written"


async def reconcile_plans(ops: Sie03Store, sie03: Sie03Policy, students: Sequence[str] | None, limit: int | None,
                          forbidden: Forbidden | None = None) -> dict[str, Any]:
    """对预测已冻结、还没有对账卡、已录成绩的考试安排逐份生成对账判断与对账卡（Sie03Store.reconcile_exam，算法、阻断规则、
    模板、可见范围一律沿用）。students 为 None 时取全部，limit 为 None 时不限份数；调用方先过 processing.keep_allowed。只返回计数，不带学生 ID 与分数"""
    fm = forbidden or forbidden_matcher()
    async with ops.pool.acquire() as conn:
        rows = await conn.fetch(RECONCILE_PLANS_SQL, None if students is None else list(students), _fetch_limit(limit))
    plans, truncated = _capped(rows, limit)
    counts = dict.fromkeys(RECONCILE_REASONS, 0)
    blocked: dict[str, int] = {}
    for p in plans:
        reason = await reconcile_one(ops, sie03, p, fm)
        if reason.startswith("blocked:"):
            code = reason.removeprefix("blocked:")
            blocked[code] = blocked.get(code, 0) + 1
        else:
            counts[reason] += 1
    return {"plans": len(plans), "truncated": truncated, "outcomes": counts, "blocked": dict(sorted(blocked.items()))}


async def evaluate_triggers(ops: Sie03Store, student: str, sie03: Sie03Policy) -> list[tuple[str, Suggestion]]:
    """触发规则 v1：只写建议（suggested），给编排层与今日计划读（0033 授学习服务只读）"""
    return await ops.evaluate_triggers(student, sie03)


# ---------- 触发规则定时评估（specs/sie-triggers-evaluate-job） ----------
async def evaluate_students(ops: Sie03Store, sie03: Sie03Policy, students: Sequence[str], limit: int | None) -> dict[str, Any]:
    """逐个学生评估触发规则（Sie03Store.evaluate_triggers：规则、参数、去重一律沿用），只写建议，不下发。
    调用方先过 processing.keep_allowed；最多处理 limit 个学生（None 不限）。某个学生被核对拒收（check_suggestions 的 ValueError 或 0033 守卫的
    CheckViolationError）时该学生整笔回滚、计 failed，继续下一个。只返回计数，不带学生 ID 与判断 ID"""
    batch, truncated = _capped(students, limit)
    by_rule: dict[str, int] = {}
    failed = 0
    for s in batch:
        try:
            got = await ops.evaluate_triggers(s, sie03)
        except (ValueError, asyncpg.CheckViolationError):
            failed += 1
            continue
        for _id, sug in got:
            by_rule[sug.rule_key] = by_rule.get(sug.rule_key, 0) + 1
    return {"students": len(batch), "truncated": truncated, "suggestions": dict(sorted(by_rule.items())), "failed": failed}


async def dispatch_triggers(ops: Sie03Store, student: str, sie03: Sie03Policy, result_refs: Mapping[str, str] | None = None) -> int:
    """下发建议：配置未签字一律拒绝（store_sie03.Unavailable），库里再核签字登记"""
    return await ops.dispatch_triggers(student, sie03, result_refs)


# ---------- 冲刺 5-H 跨科周报 v0（specs/trust-ui-sprint5 设计要点 4；迁移 0036） ----------
async def weekly_reports(store: InsightStore, week_start: date, policy: Policy, weekly: WeeklyPolicy, check_cfg: "consistency.CheckConfig",
                         forbidden: Forbidden | None = None, students: Sequence[str] | None = None, env: str | None = None,
                         profile_pages: "ProfilePageTrigger | None" = None) -> WeeklyRun:
    """每周定时任务（建议每周一凌晨跑上一周）：按学生生成学生版成长手记与家长版周报（固定结构 + 衔接短语占位 + 判断渲染句，
    每句带 claim_id；客观栏标来源 objective），两道检查（陈述—判断一致性、禁用推断）任一不过即 withheld；没有可见判断的不写；
    同一周重复运行不重写。生成完按配置抽检（默认 10%、至少 5 份）进统一复核队列，抽检不阻断。
    students 缺省为“有对学生或家长可见的节点判断的全部学生”。只接受已结束的周。env 是服务的运行环境：周报配置未签字时 test 以外
    抛 Unavailable（没传按非 test）。某个学生某个受众被库里守卫拒收时记 failed 并继续。只在壳内展示（待人确认 #5），不发短信、推送。
    profile_pages（KGE-04 第二步 PR 4，待人确认 #6 默认）：每个学生生成前先调学习服务 ensure 编译学情档案页（trigger = weekly，
    insight 令牌）；由 profile_pages.learning_profile_pages(settings.learning) 构造，没配学习服务时为 None。失败不阻塞周报，只计数（WeeklyRun.profile_pages）"""
    return await run_week(store, week_start, policy, weekly, check_cfg, forbidden or forbidden_matcher(), students, env, profile_pages)


if __name__ == "__main__":  # python -m insight.jobs sync|sweep|metrics|weekly（只连本机数据库；见 jobs_cli.py）
    import sys

    from .jobs_cli import main
    sys.exit(main())
