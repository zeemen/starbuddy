"""命令行：洞察服务的定时任务入口（SIE-02b 第二步，spec“第二步补充”默认方案第 5 条，待人确认 S2-4 默认：只提供命令、不接生产调度）。

  INSIGHT_ENV=dev INSIGHT_DATABASE_URL=postgresql://...@localhost/... python -m insight.jobs sync (--student <uuid> ... | --all)
  INSIGHT_ENV=dev INSIGHT_DATABASE_URL=... python -m insight.jobs sweep [--limit 1000]
  INSIGHT_ENV=dev INSIGHT_DATABASE_URL=... python -m insight.jobs metrics (--student <uuid> ... | --all) [--skip <指标名> ...]
  INSIGHT_ENV=dev INSIGHT_DATABASE_URL=... python -m insight.jobs weekly [--week-start 2026-10-05]
  INSIGHT_ENV=dev INSIGHT_DATABASE_URL=... python -m insight.jobs predict (--student <uuid> ... | --all) [--limit N]
  INSIGHT_ENV=dev INSIGHT_DATABASE_URL=... python -m insight.jobs reconcile (--student <uuid> ... | --all) [--limit N]
  INSIGHT_ENV=dev INSIGHT_DATABASE_URL=... python -m insight.jobs triggers (--student <uuid> ... | --all) [--limit N]
  INSIGHT_ENV=dev INSIGHT_DATABASE_URL=... python -m insight.jobs disputes [--limit 1000]

- sync：判断生成接真实掌握（jobs.sync_mastery_from_db）：读该学生全部当前节点键掌握行，生成与流转判断；依据没变的不重写。调度器每小时跑
  （specs/t3b-formal-mode-gaps）。某个学生被核对拒收时该学生整笔回滚、计 failed，继续下一个；有拒收时退出码 1；
- sweep：每天的到期扫描（jobs.sweep）：到期的假设 / 成立判断转待验证；另兜底处理被录入人删除的考试记录遗留的考试判断与异议
  （jobs.sweep_deleted_exams，输出 deleted_exams：学生数、撤回的判断数、结案的异议数）；
- metrics：中圈指标静默重算（jobs.recompute_metrics）：结果只写 visibility = {agent} 的指标判断；题目打标注入要等待人确认 E，
  不注入时独立解题率与迁移差不出结果。--skip（可重复，SIE-05）：本次不算的指标，只收 metrics.py CALCULATORS 里的名字，
  其他名字退出码 2；被跳过的指标已有判断不动、照常到期。调度器的定时作业用 --skip persistence 暂不重算学习持续性
  （与迁移 0025“时间戳只用于降负触发”的关系待人确认）。
- weekly（PLT-13 第一步，specs/scheduler-plt13）：每周家长周报与学生成长手记（jobs.weekly_reports，不改其逻辑）：缺省为上一个已结束的周
  （上海时区，按数据库日期）；学生取“有对学生或家长可见的节点判断的全部学生”。判断策略同 sync（INSIGHT_POLICY），周报配置
  INSIGHT_WEEKLY_POLICY（缺省 config/weekly.synthetic.json）、一致性检查词表 INSIGHT_WEEKLY_CHECK（缺省 config/weekly-check.synthetic.json）；
  合成占位只允许 test，未签字的周报配置在 test 以外不生成（jobs.weekly_reports 的守卫）。学情档案页编译（specs/profile-page-weekly-compile）：
  同时设了 INSIGHT_LEARNING_URL 与 INSIGHT_LEARNING_TOKEN（与服务同一口径，见下）就在每个学生生成周报前、按周报可见学科调学习服务
  POST /internal/v1/profile-page/ensure（trigger = weekly，profile_pages.learning_profile_pages）；编译失败不阻塞周报、只计数（profile_pages）；
  都没设时不编译（与服务没配学习服务时同一行为）。test 环境同样按变量决定（ensure 没有接口桩；没设就不发任何请求）。
  输出另有 profile_pages_trigger（on / off：这一轮有没有触发编译）。重复运行同一周不重写；有学生被库里守卫拒收（failed）时退出码 1。
- predict（specs/sie-exam-predict-trigger）：考试预测（jobs.predict_plans，不改 Sie03Store.predict 的算法、模板、可见范围与冻结规则）：
  对当前、未到冻结时间、有范围的考试安排逐份生成或更新预测，写考试判断与 insight.exam_prediction 行（判断的可见范围取签字配置与模板上限的交集，本任务不改）；
  考试当天零点之后由调度器的 freeze 任务冻结，本任务不再改。配置 INSIGHT_SIE03（与洞察服务同一份签字配置）：test 以外必须设、
  合成占位只允许 test；可见范围为空在加载时即拒。连库后先核对预测模板已审核、可见范围与模板上限有交集（安全审查 F1 同一口径），
  否则整个任务退出码 2。
  --all 取“有这类考试安排的全部学生”；--limit 是本次最多处理的考试安排份数。输出按原因计数（written / updated /
  insufficient_evidence / window_closed / not_matching）。
- reconcile（specs/sie-exam-reconcile-trigger）：考后对账（jobs.reconcile_plans，不改 Sie03Store.reconcile_exam 的算法、阻断规则、模板与可见范围）：
  对预测已冻结、还没有对账卡、已录成绩的考试安排逐份生成对账判断与对账卡（判断的可见范围取签字配置与模板上限的交集，卡片读者再与之取交集，
  本任务不改）。一份安排有多条当前成绩时，分数全部相同用最早录入的那条，分数不同不对账（计 scores_disagree，规则 6）。逐节点得分率要等
  KGE-05，不传：偏差节点为空，高于区间仍阻断不出卡。配置 INSIGHT_SIE03 同 predict；连库后先核对对账模板已审核、卡片读者与可见范围有交集，
  否则整个任务退出码 2。--all 取“有这类考试安排的全部学生”；--limit 是本次最多处理的考试安排份数。输出按原因计数（written / exists /
  scores_disagree / not_matching），阻断按编码分项计（blocked）。
- triggers（specs/sie-triggers-evaluate-job）：触发规则定时评估（jobs.evaluate_students → Sie03Store.evaluate_triggers，规则、参数、去重不改）：
  逐个学生写建议（insight.intervention_log，status = suggested，只对 Agent 可见）；不下发（dispatch_triggers 要规则签字与编排层的
  result_ref，本命令不接）。规则参数读 INSIGHT_SIE03（同 predict）；评估不要求签字。--all 取“有成立或假设、未过期判断的全部学生”；
  --limit 是本次最多处理的学生数。输出按规则键分项计新增建议（suggestions）与被核对拒收的学生数（failed）；有拒收时退出码 1。
- disputes（specs/sie-dispute-sweep-job）：异议定时清理（jobs.sweep_disputes → Sie03Store.sweep_disputes，结案规则、观察天数、结论码不改）：
  观察期满或判断已终结的“那次只是失误”、判断已终结且事实没有更正的“数据有误”、判断已推翻而仍在验证中的“我其实会”（迁移 0091）各自结案。
  不按学生（按提出时间取最早的 --limit 条未结束异议），不过处理判据（结案只改异议状态，不生成判断）。配置 INSIGHT_SIE03 同 predict。
  结案后撤销“那次只是失误”还开着的练习（T28 PR 2）：test 用接口桩（与服务 default_scheduler 同一口径）；test 以外同时设了
  INSIGHT_LEARNING_URL 与 INSIGHT_LEARNING_TOKEN 就调学习服务，都没设时只结案、不撤。输出按结案方式计数，另有
  slip_practice_cancelled / slip_practice_cancel_failed 与 practice_cancel（on / off：这一轮能不能撤练习）。i_know_stuck 与撤销失败只计数、不改退出码。
- --limit：predict、reconcile、triggers 缺省不限，一次处理全部（specs/insight-jobs-no-starve：每轮都从头取，有上限时排在后面的
  会一直轮不到）；手工指定 1–100000 时才截断并记 truncated。sweep、disputes 缺省 1000。
- 学习服务变量（weekly 与 disputes 共用，specs/profile-page-weekly-compile 第二节 3）：口径就是服务配置的 service.config.learning_endpoint——
  同设同不设、令牌至少 32 字符、地址是 https 或本机回环的 http，staging 另收内网 IPv4 的 http；只设一个、令牌过短、地址不合规一律退出码 2
  （连库之前核对，test 环境也核对）。调度器的 insight 身份白名单收这两个变量，weekly 与 disputes 声明了它们（令牌只传给这两个子进程）。
--all 取“有当前节点键掌握行的全部学生”（platform.mastery_estimate，0028 已授洞察服务只读）。
LT-06：--all 与点名的学生、周报的候选，都只留库层处理判据 platform.student_processing_allowed 为真的（迁移 0059：已退出内部测试、
已删除、没有有效同意的学生不再同步、不算指标、不出周报）；判据函数不在时（0059 未执行）不过滤。
学习服务掌握重算完成后不直接调洞察服务（spec 默认方案第 5 条）；什么时候跑由人接调度（同 4-G 时政下架的做法）。

规则 9：只连本机数据库。连接前核对连接串里的全部主机（复用审核台命令行的 local_only：多主机写法、host 查询参数、
hostaddr / service 一律拒），连上之后再核对服务端地址（check_server_local）；连接池的登录角色只继承 starbuddy_insight
（store.create_pool 的角色断言）。INSIGHT_ENV 只收 dev、test；判断策略配置同服务（INSIGHT_POLICY，合成占位只允许 test）。
输出一行 JSON：任务名、学生数与按原因计的写入条数，不含学生 ID、判断 ID 或任何内容。退出码：0 正常；1 周报或触发规则评估有学生被拒收；
2 参数、环境或库拒绝。
注意：--student 传的学生 ID 会留在 shell 历史与进程列表（ps）里，只限本机合成库使用（规则 8）。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import sys
from collections import Counter
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Sequence

import asyncpg

from . import processing
from .policy import CONFIG_DIR, PolicyError, load_check_config, load_policy
from .service.config import SERVICE_ENVS, LearningEndpointError, learning_endpoint
from .shared import forbidden_matcher  # noqa: F401  先导入 shared：把 services/learning 加进 sys.path（复用审核台的本机核对）

UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
LOCAL_ONLY = "洞察服务定时任务只连本机数据库（localhost、回环地址或 Unix socket）"
STUDENTS_SQL = """SELECT DISTINCT m.student_id::text AS student_id FROM platform.mastery_estimate m
                   WHERE m.node_id IS NOT NULL AND m.is_current ORDER BY 1"""
# predict --all：有当前、未到冻结时间、有范围的考试安排的学生（与 jobs.PREDICT_PLANS_SQL 同一条件）
PLAN_STUDENTS_SQL = """SELECT DISTINCT r.student_id::text AS student_id FROM insight.exam_record r
                        WHERE r.raw_score IS NULL AND r.superseded_at IS NULL AND cardinality(r.scope_node_ids) > 0
                          AND insight.exam_freeze_at(r.exam_date) > now() ORDER BY 1"""
# reconcile --all：有“预测已冻结、还没有对账卡、已录当前成绩”的考试安排的学生（与 jobs.RECONCILE_PLANS_SQL 同一条件）
SCORED_STUDENTS_SQL = """SELECT DISTINCT p.student_id::text AS student_id FROM insight.exam_prediction p
                          JOIN insight.exam_record s ON s.plan_record_id = p.exam_record_id AND s.student_id = p.student_id
                         WHERE p.frozen_at IS NOT NULL AND s.raw_score IS NOT NULL AND s.superseded_at IS NULL
                           AND NOT EXISTS (SELECT 1 FROM insight.exam_reconciliation r WHERE r.prediction_id = p.id) ORDER BY 1"""
# triggers --all：有成立或假设、未过期判断的学生（Sie03Store.evaluate_triggers 只读这类判断）
CLAIM_STUDENTS_SQL = """SELECT DISTINCT c.student_id::text AS student_id FROM insight.claim c
                         WHERE c.status IN ('hypothesis', 'established') AND c.expires_at > now() ORDER BY 1"""
_ALL_SQL = {"predict": PLAN_STUDENTS_SQL, "reconcile": SCORED_STUDENTS_SQL, "triggers": CLAIM_STUDENTS_SQL}
_SIE03_CMDS = frozenset({*_ALL_SQL, "disputes"})  # 读 INSIGHT_SIE03 的子命令


class JobError(Exception):
    """参数、环境或本机核对不通过：不连库或中止，退出码 2"""


def _rephrase(e: SystemExit) -> JobError:
    """审核台命令行的核对以 SystemExit 报错（说明以时政下架任务的口吻写）；换成本命令的说明，保留具体原因"""
    from review_console.__main__ import NOT_LOCAL
    text = str(e.code)
    if text.startswith(NOT_LOCAL):
        return JobError(LOCAL_ONLY + text[len(NOT_LOCAL):])
    if "postgresql://" in text:
        return JobError("INSIGHT_DATABASE_URL 必须是 postgresql:// 连接串")
    return JobError(LOCAL_ONLY)


def check_local_url(url: str, env: str | None = None) -> str:
    """连接前：连接串里出现的与 asyncpg 实际会连的全部主机都必须是本机（review_console.__main__.local_only）；
    staging 另收内网 IPv4 字面量（LT-01 决定记录第 5 条）"""
    from review_console.__main__ import local_only
    try:
        return local_only(url, env)
    except SystemExit as e:
        raise _rephrase(e) from None


async def check_server(conn: Any, env: str | None = None) -> None:
    """连上之后：服务端地址为空（Unix socket）或回环地址（staging 另收内网 IPv4），否则中止（名字解析到别处、端口转发等）"""
    from review_console.__main__ import check_server_local
    try:
        await check_server_local(conn, env)
    except SystemExit as e:
        raise _rephrase(e) from None


def _env() -> tuple[str, str]:
    env = os.environ.get("INSIGHT_ENV", "")
    if env not in SERVICE_ENVS:
        raise JobError(f"INSIGHT_ENV 必须是 {SERVICE_ENVS} 之一；本命令不连接 pilot 或生产环境")
    url = os.environ.get("INSIGHT_DATABASE_URL", "")
    if not url:
        raise JobError("缺少 INSIGHT_DATABASE_URL")
    return env, check_local_url(url, env)


def _students(raw: Sequence[str] | None) -> list[str]:
    out = list(dict.fromkeys(s.lower() for s in raw or ()))
    if any(not UUID_RE.fullmatch(s) for s in out):
        raise JobError("--student 必须是 UUID")
    return out


def _skip(raw: Sequence[str] | None) -> tuple[str, ...]:
    from .metrics import METRIC_NAMES
    out = tuple(dict.fromkeys(raw or ()))
    if any(s not in METRIC_NAMES for s in out):
        raise JobError(f"--skip 只接受 {', '.join(METRIC_NAMES)}")
    return out


def _week_start(raw: str | None) -> date | None:
    if raw is None:
        return None
    try:
        d = date.fromisoformat(raw)
    except ValueError:
        raise JobError("--week-start 必须是 YYYY-MM-DD") from None
    if d.isoweekday() != 1:
        raise JobError("--week-start 必须是周一")
    return d


def _weekly_configs(env: str) -> tuple[Any, Any]:
    from .weekly import load_weekly_policy
    try:
        weekly = load_weekly_policy(Path(os.environ.get("INSIGHT_WEEKLY_POLICY") or CONFIG_DIR / "weekly.synthetic.json"), env=env)
        check = load_check_config(Path(os.environ.get("INSIGHT_WEEKLY_CHECK") or CONFIG_DIR / "weekly-check.synthetic.json"), env=env)
    except (PolicyError, OSError, ValueError) as e:
        raise JobError(f"周报配置不可用：{type(e).__name__}") from None
    return weekly, check


def _learning(env: str) -> tuple[str, str] | None:
    """INSIGHT_LEARNING_URL / INSIGHT_LEARNING_TOKEN：与服务配置同一个核对函数（learning_endpoint）；不合规转成退出码 2。
    都没设返回 None"""
    try:
        return learning_endpoint(os.environ.get("INSIGHT_LEARNING_URL"), os.environ.get("INSIGHT_LEARNING_TOKEN"), env)
    except LearningEndpointError as e:
        raise JobError(str(e)) from None


def _profile_pages(env: str) -> Any:
    """weekly 的学情档案页编译触发：设了学习服务就用 learning_profile_pages 构造（每个学生、每个可见学科调一次 ensure），
    没设返回 None（不编译、不发请求）。test 环境同样按变量决定：ensure 没有接口桩，没设就不连任何地址"""
    from .profile_pages import learning_profile_pages
    return learning_profile_pages(_learning(env))


async def _weekly(store: Any, conn_pool: Any, env: str, week: date | None, policy: Any, weekly: Any, check: Any,
                  profile_pages: Any = None) -> dict[str, Any]:
    from . import jobs
    from .store_sie03 import Unavailable
    from .weekly import week_of
    if week is None:
        async with conn_pool.acquire() as conn:
            today = await conn.fetchval("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date")
        week = week_of(today)[0] - timedelta(days=7)  # 上一个已结束的周
    from .store_weekly import check_week
    try:  # 只把周参数的核对（与 run_week 里同一个 check_week）转成参数错；周报生成过程中的 ValueError 按原样归类
        await check_week(store, week)
    except ValueError:
        raise JobError("周只接受已结束、35 天内的周一") from None
    try:
        run = await jobs.weekly_reports(store, week, policy, weekly, check, env=env, profile_pages=profile_pages)
    except Unavailable:
        raise JobError("周报配置未签字：test 以外不生成") from None
    statuses = ("generated", "withheld", "empty", "exists", "failed")
    return {"job": "weekly", "week_start": week.isoformat(), "students": len({o.student_id for o in run.outcomes}),
            "outcomes": {s: run.count(s) for s in statuses}, "sampled": run.sampled, "profile_pages": dict(run.profile_pages),
            "profile_pages_trigger": "on" if profile_pages is not None else "off"}


def _sie03_config(env: str) -> Any:
    """SIE-03 配置：test 以外必须显式设 INSIGHT_SIE03（与服务 F10 同口径）；合成占位只允许 test（sie03_policy 的守卫）"""
    from .policy import TEST_ENV
    from .sie03_policy import load_sie03
    raw = os.environ.get("INSIGHT_SIE03")
    if not raw and env != TEST_ENV:
        raise JobError("缺少 INSIGHT_SIE03：test 以外必须指向签字的 SIE-03 配置")
    try:
        return load_sie03(Path(raw or CONFIG_DIR / "sie03.synthetic.json"), env=env)
    except (PolicyError, OSError, ValueError) as e:
        raise JobError(f"SIE-03 配置不可用：{type(e).__name__}") from None


def _practice_scheduler(env: str) -> Any:
    """disputes 撤练习用的学习服务调度器：先按 learning_endpoint 核对变量（任何环境；不合规退出码 2）；test 用接口桩
    （与服务 default_scheduler 同一口径）；test 以外设了就用真实学习服务，都没设返回 None（只结案、不撤）"""
    from .dispute import LearningVerificationScheduler, StubVerificationScheduler
    from .policy import TEST_ENV
    learning = _learning(env)
    if env == TEST_ENV:
        return StubVerificationScheduler()
    return LearningVerificationScheduler(*learning) if learning is not None else None


async def _disputes(pool: Any, sie03: Any, scheduler: Any, limit: int) -> dict[str, Any]:
    from . import jobs
    from .store_sie03 import Sie03Store
    ops = Sie03Store(pool)
    counts = await jobs.sweep_disputes(ops, sie03, scheduler=scheduler, limit=limit)
    return {"job": "disputes", **counts, "practice_cancel": "on" if scheduler is not None else "off",
            "slip_practice_cancelled": ops.stats["slip_practice_cancelled"],
            "slip_practice_cancel_failed": ops.stats["slip_practice_cancel_failed"]}


async def _predict(pool: Any, sie03: Any, students: list[str], limit: int | None) -> dict[str, Any]:
    from . import jobs
    from .store_sie03 import Sie03Store, Unavailable
    ops = Sie03Store(pool)
    try:
        await jobs.check_prediction_ready(ops, sie03)
    except Unavailable:
        raise JobError("预测不可用：没有已审核的预测模板，或签字配置的 exam.prediction_visibility 与模板上限没有交集（至少要含 agent）") from None
    run = await jobs.predict_plans(ops, sie03, students, limit)
    return {"job": "predict", "students": len(students), **run}


async def _reconcile(pool: Any, sie03: Any, students: list[str], limit: int | None) -> dict[str, Any]:
    from . import jobs
    from .store_sie03 import Sie03Store, Unavailable
    ops = Sie03Store(pool)
    try:
        await jobs.check_reconcile_ready(ops, sie03)
    except Unavailable:
        raise JobError("对账不可用：没有已审核的对账模板，或签字配置的 exam.card_audience 与对账可见范围（reconcile_visibility ∩ 模板上限）没有交集") from None
    run = await jobs.reconcile_plans(ops, sie03, students, limit)
    return {"job": "reconcile", "students": len(students), **run}


async def _triggers(pool: Any, sie03: Any, students: list[str], limit: int | None) -> dict[str, Any]:
    from . import jobs
    from .store_sie03 import Sie03Store
    return {"job": "triggers", **await jobs.evaluate_students(Sie03Store(pool), sie03, students, limit)}


async def _run(cmd: str, students: list[str], all_students: bool, limit: int | None, week: date | None = None,
               skip: tuple[str, ...] = ()) -> dict[str, Any]:
    from . import jobs
    from .store import InsightStore, create_pool

    env, url = _env()
    policy = None
    if cmd in ("sync", "metrics", "weekly"):
        try:
            policy = load_policy(Path(os.environ.get("INSIGHT_POLICY") or CONFIG_DIR / "claims.synthetic.json"), env=env)
        except PolicyError as e:
            raise JobError(f"判断策略配置不可用：{e}") from None
    weekly_cfg = _weekly_configs(env) if cmd == "weekly" else None  # 连库之前先核对周报配置
    sie03 = _sie03_config(env) if cmd in _SIE03_CMDS else None  # 连库之前先核对 SIE-03 配置
    practice = _practice_scheduler(env) if cmd == "disputes" else None  # 连库之前先核对学习服务变量
    pages = _profile_pages(env) if cmd == "weekly" else None          # 同上（weekly 的档案页编译）
    pool = await create_pool(url)  # 角色断言：只继承 starbuddy_insight，否则关闭池并报错
    try:
        async with pool.acquire() as conn:
            await check_server(conn, env)
            if all_students:
                sql = _ALL_SQL.get(cmd, STUDENTS_SQL)
                students = [r["student_id"] for r in await conn.fetch(sql)]
            # 库层处理判据（LT-06 决定记录（续）第 4 条）：--all 与点名的学生都只留判据为真的（已退出、已删除、没有有效同意的不同步、不算指标）
            students = await processing.keep_allowed(conn, students)
        store = InsightStore(pool)
        if cmd == "sweep":
            from .store_sie03 import Sie03Store
            to_verify = await jobs.sweep(store, limit)
            # 兜底：考试记录被录入人删除后，BFF 通知洞察服务失败时遗留的考试判断与异议（specs/sie-guardian-item-deletion 第九节第 1 条）
            return {"job": "sweep", "to_verify": to_verify, "deleted_exams": await jobs.sweep_deleted_exams(Sie03Store(pool), limit)}
        if cmd == "weekly":
            assert weekly_cfg is not None
            return await _weekly(store, pool, env, week, policy, *weekly_cfg, profile_pages=pages)
        if cmd == "predict":
            assert sie03 is not None
            return await _predict(pool, sie03, students, limit)
        if cmd == "reconcile":
            assert sie03 is not None
            return await _reconcile(pool, sie03, students, limit)
        if cmd == "triggers":
            assert sie03 is not None
            return await _triggers(pool, sie03, students, limit)
        if cmd == "disputes":
            assert sie03 is not None
            return await _disputes(pool, sie03, practice, limit)
        reasons: Counter[str] = Counter()
        skipped = 0
        missing: set[str] = set()
        results = failed = 0
        for s in students:
            if cmd == "sync":
                try:
                    r = await jobs.sync_mastery_from_db(store, s, policy)
                except (ValueError, asyncpg.CheckViolationError):  # 同 jobs.evaluate_students：一个学生被拒收不拖住其他学生
                    failed += 1
                    continue
            else:
                metric_results, r = await jobs.recompute_metrics(store, s, policy, skip=skip)
                results += len(metric_results)
            reasons.update(op.reason for op in r.ops)
            skipped += r.skipped_rows
            missing.update(r.missing_templates)
        out: dict[str, Any] = {"job": cmd, "students": len(students), "writes": dict(sorted(reasons.items())),
                               "missing_templates": sorted(missing)}
        if cmd == "sync":
            out["skipped_rows"] = skipped
            out["failed"] = failed
        else:
            out["metric_results"] = results
            out["skipped_metrics"] = sorted(skip)
        return out
    finally:
        await pool.close()


ALL_HELP = {"sync": "有当前节点键掌握行的全部学生", "metrics": "有当前节点键掌握行的全部学生",
            "predict": "有当前、未到冻结时间的考试安排的全部学生",
            "reconcile": "有预测已冻结、还没有对账卡、已录成绩的考试安排的全部学生",
            "triggers": "有成立或假设、未过期判断的全部学生"}


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="python -m insight.jobs", description="洞察服务定时任务（只连本机数据库，不接生产调度）")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name, help_ in (("sync", "按当前节点键掌握行生成与流转判断"), ("metrics", "中圈指标静默重算（只写 agent 可见的指标判断）"),
                        ("predict", "考试预测：当前、未到冻结时间的考试安排逐份生成或更新预测（考试判断的可见范围取签字配置与模板上限的交集）"),
                        ("reconcile", "考后对账：预测已冻结、已录成绩的考试安排逐份生成对账判断与对账卡（多条成绩分数不同时不对账）"),
                        ("triggers", "触发规则评估：逐个学生写建议（只对 Agent 可见，不下发）")):
        sp = sub.add_parser(name, help=help_)
        g = sp.add_mutually_exclusive_group(required=True)
        g.add_argument("--student", action="append", help="学生 ID（可重复；会留在 shell 历史与进程列表里，只限本机合成库）")
        g.add_argument("--all", action="store_true", help=ALL_HELP[name])
        if name == "metrics":
            sp.add_argument("--skip", action="append", help="本次不算的指标（可重复；只收 metrics.py CALCULATORS 里的名字）")
        if name in _ALL_SQL:
            sp.add_argument("--limit", type=int, default=None,
                            help=f"本次最多处理的{'学生数' if name == 'triggers' else '考试安排份数'}（1–100000；缺省不限）")
    sw =sub.add_parser("sweep", help="到期扫描：到期的假设 / 成立判断转待验证；兜底撤回已删考试记录上的判断")
    sw.add_argument("--limit", type=int, default=1000)
    dp = sub.add_parser("disputes", help="异议定时清理：观察期满、判断已终结或已推翻的异议按已有规则结案（结案后尽力撤“那次只是失误”的练习）")
    dp.add_argument("--limit", type=int, default=1000, help="本次最多处理的未结束异议条数（1–100000，按提出时间取最早的）")
    wk = sub.add_parser("weekly", help="每周家长周报与学生成长手记（缺省上一个已结束的周）")
    wk.add_argument("--week-start", help="周一日期 YYYY-MM-DD（只接受已结束、35 天内的周）")
    a = p.parse_args(argv)
    try:
        if a.cmd in ("sweep", *_SIE03_CMDS) and a.limit is not None and not 1 <= a.limit <= 100_000:
            raise JobError("--limit 必须在 1–100000 之间")
        students = _students(getattr(a, "student", None))
        week = _week_start(getattr(a, "week_start", None))
        skip = _skip(getattr(a, "skip", None))
        out = asyncio.run(_run(a.cmd, students, bool(getattr(a, "all", False)), getattr(a, "limit", 1000), week, skip))
    except JobError as e:
        print(f"insight.jobs：{e}", file=sys.stderr)
        return 2
    except Exception as e:  # noqa: BLE001 库拒绝、角色断言不过等：只报错误类别与 SQLSTATE，不带消息原文（可能带数据）
        state = getattr(e, "sqlstate", "") or ""
        print(f"insight.jobs：执行失败（{type(e).__name__}{' ' + state if state else ''}）", file=sys.stderr)
        return 2
    sys.stdout.write(json.dumps(out, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n")
    return exit_code(out)


def exit_code(out: dict[str, Any]) -> int:
    """0 正常；1 周报有学生被拒收、判断生成或触发规则评估有学生被核对拒收"""
    if out["job"] == "weekly":
        return 1 if out["outcomes"]["failed"] else 0
    if out["job"] in ("sync", "triggers"):
        return 1 if out["failed"] else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
