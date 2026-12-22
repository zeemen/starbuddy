"""学习服务的一次性任务入口（不对外开放，不监听端口）。

  python -m learning.jobs mastery-sweep [--subject aya ...] [--now 2026-11-02T08:00:00+00:00]
  python -m learning.jobs admission-recompute --since 2026-11-02T08:00:00+00:00 [--subject aya ...]
  python -m learning.jobs review-replace [--since 2026-11-02T08:00:00+00:00] [--subject zhixing ...]

review-replace（specs/review-upheld-replacement-grade、specs/review-regrade；learning/review_replace.py）：复核任务以 upheld（维持原判）
或 regrade_required（需要改判，0066 起带改判记录）结案后，为仍是当前判分的原判分写一条不需复核的替代判分并取代原判分：维持原判照抄原判分，
需要改判的结论与总分取自改判记录；跳过学生申诉、已被取代、原本不需复核的，维持原判另跳过 needs_review 与验证器边界，需要改判另跳过没有改判记录的。--since 按结案时间筛，
缺省扫全部。掌握配置可选（specs/review-replace-mastery）：设了 LEARNING_MASTERY_CONFIG_<SUBJECT>（读取与校验同 mastery-sweep）时，
每写出一条就对那次作答调用已有的 after_ingest 重算掌握，没配的学科计 skipped_no_config；一科都没配时只写判分，不报错。
输出一行 JSON 计数（written、各 skipped_*、failed、candidates、mastery 按学科的重算计数、mastery_failed_units）；
有 failed（库拒绝，事务已回滚）或 mastery_failed_units（判分已写出，次日对账补上）退出码 1。

admission-recompute（4-G 第二部分 PR D）：审核台执行题目准入变化（platform.change_admission）后，读 platform.admission_change_log(since)
逐题调 recompute_item（KGE-04 已有的按题重算，不改算法）；since 取审核台返回的 recompute_since。库层处理判据（迁移 0059）在就
跳过退出、删除、没有有效同意的学生，计数多一个 skipped_not_allowed（按学生，有被跳过的才出现；specs/recompute-processing-gate）。
不进调度器：每日 mastery-sweep 会按题目当前的准入重算到，这条命令只用于要立即生效的时候（specs/admission-recompute-covered-by-sweep）。

掌握对账（KGE-04 第二步，specs/kge-04-mastery-step2/spec.md 第 2 节；learning/mastery/jobs.py）。以只继承 starbuddy_learning 的登录角色运行
（第一步待人确认 #7）；接入调度器等 ADR 03 / 10。环境变量：
  LEARNING_ENV                       dev | test（规则 9：不连 pilot 或生产）
  LEARNING_DATABASE_URL              asyncpg 连接串
  LEARNING_MASTERY_CONFIG_<SUBJECT>  该科掌握配置文件；未签字或合成配置只在 LEARNING_ENV=test 可加载（第一步 config.py）；
                                     文件里的 subject 必须与变量名的学科一致，否则直接报错退出
输出一行 JSON 计数（不含学生 ID 与证据内容）。--now 是注入时钟（只影响服务内的衰减与到期判断），只允许 LEARNING_ENV=test。
退出码：0 正常；1 有失败单元或 stale_estimate（已有记录的证据全部不再计入，待人确认 L）；2 用法或配置错误、没配任何学科、运行异常
（异常只输出错误类名，不输出消息：消息可能带出数据）。
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
from datetime import datetime
from typing import Mapping

import asyncpg

from .config import SERVICE_ENVS, mastery_config_paths
from .mastery import MasteryConfig, load_config
from .mastery.jobs import admission_recompute, mastery_sweep
from .mastery.recompute import MasteryEngine
from .review_replace import review_replace


JOBS = ("mastery-sweep", "admission-recompute", "review-replace")


class JobError(Exception):
    """用法或配置错误：退出码 2。"""


def _parse(argv: list[str]) -> argparse.Namespace:
    p = argparse.ArgumentParser(prog="python -m learning.jobs")
    sub = p.add_subparsers(dest="job", required=True)
    s = sub.add_parser("mastery-sweep", help="掌握对账：重算、衰减、复测任务缺补多撤、输出计数")
    s.add_argument("--subject", action="append", choices=("aya", "zhixing", "wenli", "echo"))
    s.add_argument("--now", help="注入时钟（带时区的 ISO 8601；只允许 LEARNING_ENV=test）")
    a = sub.add_parser("admission-recompute", help="准入变化后的按题重算：读 platform.admission_change_log，逐题调 recompute_item")
    a.add_argument("--since", required=True, help="起点（带时区的 ISO 8601；审核台执行准入后返回的 recompute_since）")
    a.add_argument("--subject", action="append", choices=("aya", "zhixing", "wenli", "echo"))
    a.add_argument("--now", help="注入时钟（带时区的 ISO 8601；只允许 LEARNING_ENV=test）")
    r = sub.add_parser("review-replace", help="复核维持原判或需要改判结案后写替代判分（不需复核），并取代原判分")
    r.add_argument("--since", help="只看这之后结案的复核任务（带时区的 ISO 8601）；缺省扫全部")
    r.add_argument("--subject", action="append", choices=("aya", "zhixing", "wenli", "echo"))
    return p.parse_args(argv)


def check_staging_db_url(url: str) -> None:
    """staging（LT-01 安全审查 S10；LT-03 决定记录（续）第 6 条）：复用审核台命令行的核对 local_only——verify-full + 固定 CA，
    主机只收内网 IPv4 字面量或连接前解析全为内网地址的托管库主机名"""
    from review_console.__main__ import local_only
    if not url:
        raise JobError("缺少 LEARNING_DATABASE_URL")
    try:
        local_only(url, "staging")
    except SystemExit:
        raise JobError("LEARNING_DATABASE_URL 在 staging 必须 verify-full + 固定 CA，且只指向内网 IPv4 或解析全为内网的托管库主机名") from None


async def check_staging_db_server(conn) -> None:
    from review_console.__main__ import check_server_local
    try:
        await check_server_local(conn, "staging")
    except SystemExit:
        raise JobError("连上的服务端不是回环或内网地址") from None


async def run(argv: list[str], environ: Mapping[str, str] | None = None, *, pool: asyncpg.Pool | None = None) -> dict:
    args = _parse(argv)
    e = dict(os.environ if environ is None else environ)
    mode = e.get("LEARNING_ENV", "")
    # staging（LT-01 决定记录第 5 条：调度器在 staging 调 mastery-sweep）：掌握配置照旧只收签字的（mastery.config.parse_config）
    if mode not in SERVICE_ENVS:
        raise JobError(f"LEARNING_ENV 必须是 {SERVICE_ENVS} 之一")
    if mode == "staging" and pool is None:
        check_staging_db_url(e.get("LEARNING_DATABASE_URL", ""))  # 连接前先核对主机（不读配置、不连库）
    now = None
    if getattr(args, "now", None):
        if mode != "test":
            raise JobError("--now 只允许 LEARNING_ENV=test")
        now = datetime.fromisoformat(args.now)
        if now.tzinfo is None:
            raise JobError("--now 必须带时区")
    since = None
    if args.job == "admission-recompute" or (args.job == "review-replace" and args.since):
        try:
            since = datetime.fromisoformat(args.since)
        except ValueError:
            raise JobError("--since 必须是带时区的 ISO 8601 时间") from None
        if since.tzinfo is None:
            raise JobError("--since 必须带时区")
    configs: dict[str, MasteryConfig] = {}
    for subject, path in sorted(mastery_config_paths(e).items()):
        cfg = load_config(path, env=mode)
        if cfg.subject != subject:
            raise JobError(f"LEARNING_MASTERY_CONFIG_{subject.upper()} 指向的是另一科的配置")
        configs[subject] = cfg
    if args.job == "review-replace":  # 掌握配置可选：一科都没配时只写判分
        return await _with_pool(e, mode, pool, lambda p: _review_replace(p, since, args.subject, configs))
    if not configs:
        raise JobError("没有配置任何学科的掌握配置（LEARNING_MASTERY_CONFIG_<SUBJECT>）：对账什么也不会做")
    own = pool is None
    if own:
        if not e.get("LEARNING_DATABASE_URL"):
            raise JobError("缺少 LEARNING_DATABASE_URL")
        pool = await asyncpg.create_pool(e["LEARNING_DATABASE_URL"], min_size=1, max_size=2)
    assert pool is not None
    try:
        if own and mode == "staging":
            async with pool.acquire() as conn:
                await check_staging_db_server(conn)
        engine = MasteryEngine(pool, configs)
        if args.job == "admission-recompute":
            counts = await admission_recompute(engine, since, subjects=args.subject, now=now)
            return {"job": "admission-recompute", "subjects": counts, "failed_units": len(engine.failed_units)}
        counts = await mastery_sweep(engine, subjects=args.subject, now=now)
        stale = sum(c.get("stale_estimate", 0) for c in counts.values())
        return {"job": "mastery-sweep", "subjects": counts, "failed_units": len(engine.failed_units), "stale_estimate": stale}
    finally:
        if own:
            await pool.close()


async def _with_pool(e: Mapping[str, str], mode: str, pool: asyncpg.Pool | None, job):
    own = pool is None
    if own:
        if not e.get("LEARNING_DATABASE_URL"):
            raise JobError("缺少 LEARNING_DATABASE_URL")
        pool = await asyncpg.create_pool(e["LEARNING_DATABASE_URL"], min_size=1, max_size=2)
    assert pool is not None
    try:
        if own and mode == "staging":
            async with pool.acquire() as conn:
                await check_staging_db_server(conn)
        return await job(pool)
    finally:
        if own:
            await pool.close()


async def _review_replace(pool: asyncpg.Pool, since: datetime | None, subjects: list[str] | None,
                          configs: Mapping[str, MasteryConfig]) -> dict:
    engine = MasteryEngine(pool, configs) if configs else None
    return {"job": "review-replace", **await review_replace(pool, since=since, subjects=subjects, engine=engine)}


def exit_code(out: dict) -> int:
    return 1 if (out.get("failed_units") or out.get("failed") or out.get("stale_estimate")
                 or out.get("mastery_failed_units")) else 0


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    job = argv[0] if argv and argv[0] in JOBS else "mastery-sweep"
    try:
        out = asyncio.run(run(argv))
    except JobError as e:
        print(f"{job}: {e}", file=sys.stderr)
        return 2
    except Exception as e:  # noqa: BLE001 — 只输出错误类名，不输出消息（可能带出数据）
        print(json.dumps({"job": job, "error_class": type(e).__name__[:48]}), file=sys.stderr)
        return 2
    print(json.dumps(out, ensure_ascii=False, sort_keys=True))
    return exit_code(out)


if __name__ == "__main__":
    sys.exit(main())
