"""命令行 python -m insight.jobs sync|sweep|metrics（SIE-02b 第二步，spec“第二步补充”默认方案第 5 条，待人确认 S2-4）：
只连本机数据库（连接前核对全部主机、连上后核对服务端地址）、只以 starbuddy_insight 执行、INSIGHT_ENV 只收 dev / test；
输出一行 JSON，只有计数，不含学生或判断 ID。全部合成数据（规则 8）。"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

from insight import jobs_cli
from pginsight import APP_ROLE, LEARNING_ROLE, S1, S3
from test_db import reset

SVC = Path(__file__).resolve().parents[1]
UUID_ANY = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
BAD_URLS = ("postgresql://u@db.example.cn/x", "postgresql://u@10.0.0.5/x", "mysql://u@localhost/x",
            "postgresql://u@/x?host=db.example.cn", "postgresql://u@127.0.0.1:5432,db.example.cn:5432/x",
            "postgresql://u@localhost/x?hostaddr=10.0.0.5", "postgresql://u@localhost/x?service=synthetic-remote",
            "postgresql://u@[2001:db8::1]:5432/x", "postgresql://u@localhost.db.example.cn/x")


def _url(db, role: str) -> str:
    kw = db.connect_kwargs(role)
    return f"postgresql://{kw['user']}@/{kw['database']}?host={kw['host']}"


def _run(*args: str, env: dict[str, str]) -> subprocess.CompletedProcess:
    base = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "PYTHONDONTWRITEBYTECODE": "1"}
    return subprocess.run([sys.executable, "-m", "insight.jobs", *args], cwd=SVC, capture_output=True, text=True,
                          env={**base, **env}, timeout=120)


@pytest.mark.parametrize("url", BAD_URLS)
def test_non_local_url_refused_before_connect(url, monkeypatch, capsys):
    monkeypatch.setenv("INSIGHT_ENV", "test")
    monkeypatch.setenv("INSIGHT_DATABASE_URL", url)

    async def never(*_a, **_k):
        raise AssertionError("不应连库")
    import insight.store
    monkeypatch.setattr(insight.store, "create_pool", never)
    assert jobs_cli.main(["sweep"]) == 2
    err = capsys.readouterr().err
    assert ("洞察服务定时任务只连本机数据库" in err or "postgresql://" in err) and "时政" not in err and "Traceback" not in err


def test_env_and_arguments_checked(monkeypatch, capsys):
    monkeypatch.setenv("INSIGHT_DATABASE_URL", "postgresql://u@localhost/x")
    for env in ("pilot", "prod", ""):
        monkeypatch.setenv("INSIGHT_ENV", env)
        assert jobs_cli.main(["sweep"]) == 2
    assert "不连接 pilot 或生产环境" in capsys.readouterr().err
    monkeypatch.setenv("INSIGHT_ENV", "test")
    assert jobs_cli.main(["sync", "--student", "not-a-uuid"]) == 2
    assert jobs_cli.main(["sweep", "--limit", "0"]) == 2
    monkeypatch.delenv("INSIGHT_DATABASE_URL")
    assert jobs_cli.main(["sweep"]) == 2
    with pytest.raises(SystemExit):
        jobs_cli.main(["sync"])  # --student 与 --all 必须给一个（argparse）
    with pytest.raises(SystemExit):
        jobs_cli.main(["sync", "--all", "--student", S1])
    with pytest.raises(SystemExit):
        jobs_cli.main(["sync", "--all", "--skip", "persistence"])   # --skip 只属于 metrics


def test_metrics_skip_unknown_name_refused_before_connect(monkeypatch, capsys):
    """--skip 只收 metrics.py CALCULATORS 里的名字；其他名字退出码 2，不连库"""
    monkeypatch.setenv("INSIGHT_ENV", "test")
    monkeypatch.setenv("INSIGHT_DATABASE_URL", "postgresql://u@localhost/x")

    async def never(*_a, **_k):
        raise AssertionError("不应连库")
    import insight.store
    monkeypatch.setattr(insight.store, "create_pool", never)
    for bad in (["--skip", "self_initiated_sessions"], ["--skip", "persistence", "--skip", "Persistence"], ["--skip", ""]):
        assert jobs_cli.main(["metrics", "--all", *bad]) == 2
    assert "--skip 只接受" in capsys.readouterr().err
    assert jobs_cli._skip(["persistence", "persistence"]) == ("persistence",)
    assert jobs_cli._skip(None) == ()


@pytest.mark.anyio
@pytest.mark.parametrize("addr", ["10.0.0.5", "192.0.2.7", "2001:db8::1"])
async def test_connected_server_must_be_local(addr):
    class FakeConn:
        def __init__(self, a):
            self.a = a

        async def fetchval(self, sql):
            assert "inet_server_addr()" in sql
            return self.a
    for ok in (None, "127.0.0.1", "::1"):
        await jobs_cli.check_server(FakeConn(ok))
    with pytest.raises(jobs_cli.JobError, match="连上的服务端不是本机"):
        await jobs_cli.check_server(FakeConn(addr))


def test_jobs_run_on_local_db(insightdb):
    env = {"INSIGHT_ENV": "test", "INSIGHT_DATABASE_URL": _url(insightdb, APP_ROLE)}
    try:
        p = _run("sync", "--student", S1, env=env)
        assert p.returncode == 0, p.stderr
        out = json.loads(p.stdout)
        assert out["job"] == "sync" and out["students"] == 1 and isinstance(out["writes"], dict) and "skipped_rows" in out and out["failed"] == 0
        p = _run("sync", "--all", env=env)
        assert p.returncode == 0, p.stderr
        assert json.loads(p.stdout)["job"] == "sync"
        p = _run("sweep", "--limit", "10", env=env)
        assert p.returncode == 0, p.stderr
        assert set(json.loads(p.stdout)) == {"job", "to_verify", "deleted_exams"}
        assert set(json.loads(p.stdout)["deleted_exams"]) == {"students", "withdrawn", "settled"}
        p = _run("metrics", "--student", S3, env=env)
        assert p.returncode == 0, p.stderr
        m = json.loads(p.stdout)
        assert m["job"] == "metrics" and m["students"] == 1 and m["metric_results"] >= 1 and m["skipped_metrics"] == []
        # --skip persistence：学习持续性不算，其余照算
        p = _run("metrics", "--student", S3, "--skip", "persistence", env=env)
        assert p.returncode == 0, p.stderr
        sk = json.loads(p.stdout)
        assert sk["skipped_metrics"] == ["persistence"] and sk["metric_results"] == m["metric_results"] - 1
        # 输出只有计数：不含任何学生、判断或证据 ID
        for args in (("sync", "--student", S1), ("metrics", "--student", S3), ("sweep",)):
            q = _run(*args, env=env)
            assert q.returncode == 0 and not UUID_ANY.search(q.stdout) and len(q.stdout.splitlines()) == 1
        # 登录角色不是只继承 starbuddy_insight：拒绝执行，不带消息原文
        bad = _run("sweep", env={**env, "INSIGHT_DATABASE_URL": _url(insightdb, LEARNING_ROLE)})
        assert bad.returncode == 2 and "执行失败" in bad.stderr and "Traceback" not in bad.stderr
        # 合成占位的判断策略只允许 test 环境
        dev = _run("sync", "--student", S1, env={**env, "INSIGHT_ENV": "dev"})
        assert dev.returncode == 2 and "判断策略配置不可用" in dev.stderr
    finally:
        reset(insightdb)


def test_predict_job_on_local_db(sie03db, tmp_path):
    """predict（specs/sie-exam-predict-trigger）：只输出计数；没有掌握行的考试安排计证据不足、不写；test 以外必须设 INSIGHT_SIE03；
    预测模板与可见范围不可用时整个任务退出码 2、不写；--limit 只收 1–100000"""
    import asyncio
    from datetime import timedelta

    from sie03_seed import S4, TPL_PREDICT_AGENT, reset as reset_sie03
    from support import NODE_C
    from test_sie03_db import P3_PATH, plan_exam, shanghai_today
    db = sie03db
    env = {"INSIGHT_ENV": "test", "INSIGHT_DATABASE_URL": _url(db, APP_ROLE)}
    try:
        tomorrow = asyncio.run(shanghai_today(db)) + timedelta(days=1)
        asyncio.run(plan_exam(db, "monthly", tomorrow, 100, [NODE_C]))  # S4 在库里没有节点键掌握行
        p = _run("predict", "--all", env=env)
        assert p.returncode == 0, p.stderr
        out = json.loads(p.stdout)
        assert out["job"] == "predict" and out["students"] >= 1 and out["plans"] >= 1 and out["truncated"] is False
        assert set(out["outcomes"]) == {"written", "updated", "insufficient_evidence", "window_closed", "not_matching"}
        assert out["outcomes"]["insufficient_evidence"] >= 1
        assert not UUID_ANY.search(p.stdout) and len(p.stdout.splitlines()) == 1
        assert db.psql(f"SELECT count(*) FROM insight.exam_prediction WHERE student_id = '{S4}'").strip() == "0"
        q = _run("predict", "--student", S4, env=env)
        assert q.returncode == 0 and json.loads(q.stdout)["students"] == 1
        # test 以外不设 INSIGHT_SIE03：连库之前就拒绝
        dev = _run("predict", "--all", env={**env, "INSIGHT_ENV": "dev"})
        assert dev.returncode == 2 and "缺少 INSIGHT_SIE03" in dev.stderr
        # 合成占位的配置只允许 test
        dev2 = _run("predict", "--all", env={**env, "INSIGHT_ENV": "dev", "INSIGHT_SIE03": str(P3_PATH)})
        assert dev2.returncode == 2 and "SIE-03 配置不可用" in dev2.stderr
        # 可见范围与模板上限没有交集：退出码 2，不写
        d = json.loads(P3_PATH.read_text(encoding="utf-8"))
        d["exam"]["templates"]["prediction"]["key"] = TPL_PREDICT_AGENT
        d["exam"]["prediction_visibility"] = ["student"]
        cfg = tmp_path / "sie03.no-vis.json"
        cfg.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
        nv = _run("predict", "--all", env={**env, "INSIGHT_SIE03": str(cfg)})
        assert nv.returncode == 2 and "预测不可用" in nv.stderr and "Traceback" not in nv.stderr
        for bad in ("0", "100001"):
            assert _run("predict", "--all", "--limit", bad, env=env).returncode == 2
    finally:
        reset_sie03(db)


def test_reconcile_job_on_local_db(sie03db, tmp_path):
    """reconcile（specs/sie-exam-reconcile-trigger）：只输出计数；预测已冻结、录了成绩的安排出一张卡，再跑不重复；
    test 以外必须设 INSIGHT_SIE03；对账模板与读者不可用时整个任务退出码 2、不写；--limit 只收 1–100000"""
    import asyncio

    from sie03_seed import S4, TPL_PREDICT_AGENT, reset as reset_sie03
    from support import NODE_A
    from test_sie03_db import P3_PATH, db_now, frozen_plan, mr, score_exam, sync
    db = sie03db
    env = {"INSIGHT_ENV": "test", "INSIGHT_DATABASE_URL": _url(db, APP_ROLE)}
    cards = f"SELECT count(*) FROM insight.exam_reconciliation WHERE student_id = '{S4}'"
    try:
        reset_sie03(db)
        now = asyncio.run(db_now(db))
        rows = [mr(0, NODE_A, "execute", (0, 1), now)]
        asyncio.run(sync(db, rows))
        plan, low, _high = asyncio.run(frozen_plan(db, "midterm", rows))
        assert low > 0
        asyncio.run(score_exam(db, plan, 0))
        # 对账模板的上限只到 agent：卡片读者与可见范围没有交集，退出码 2，不写
        d = json.loads(P3_PATH.read_text(encoding="utf-8"))
        d["exam"]["templates"]["reconcile"]["key"] = TPL_PREDICT_AGENT
        cfg = tmp_path / "sie03.no-audience.json"
        cfg.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
        na = _run("reconcile", "--all", env={**env, "INSIGHT_SIE03": str(cfg)})
        assert na.returncode == 2 and "对账不可用" in na.stderr and "Traceback" not in na.stderr
        assert db.psql(cards).strip() == "0"
        # test 以外不设 INSIGHT_SIE03：连库之前就拒绝；合成占位的配置只允许 test
        dev = _run("reconcile", "--all", env={**env, "INSIGHT_ENV": "dev"})
        assert dev.returncode == 2 and "缺少 INSIGHT_SIE03" in dev.stderr
        dev2 = _run("reconcile", "--all", env={**env, "INSIGHT_ENV": "dev", "INSIGHT_SIE03": str(P3_PATH)})
        assert dev2.returncode == 2 and "SIE-03 配置不可用" in dev2.stderr
        for bad in ("0", "100001"):
            assert _run("reconcile", "--all", "--limit", bad, env=env).returncode == 2
        p = _run("reconcile", "--all", env=env)
        assert p.returncode == 0, p.stderr
        out = json.loads(p.stdout)
        assert out["job"] == "reconcile" and out["students"] >= 1 and out["plans"] >= 1 and out["truncated"] is False
        assert set(out["outcomes"]) == {"written", "exists", "scores_disagree", "not_matching"}
        assert out["outcomes"]["written"] >= 1 and isinstance(out["blocked"], dict)
        assert not UUID_ANY.search(p.stdout) and len(p.stdout.splitlines()) == 1
        assert db.psql(cards).strip() == "1"
        q = _run("reconcile", "--student", S4, env=env)  # 已有卡：不再取
        assert q.returncode == 0 and json.loads(q.stdout)["students"] == 1 and json.loads(q.stdout)["plans"] == 0
        assert db.psql(cards).strip() == "1"
    finally:
        reset_sie03(db)


def test_triggers_job_on_local_db(sie03db):
    """triggers（specs/sie-triggers-evaluate-job）：只输出计数；写建议、当天再跑去重；test 以外必须设 INSIGHT_SIE03；
    --limit 只收 1–100000；有学生被核对拒收时退出码 1"""
    import asyncio
    from datetime import timedelta

    from insight.jobs_cli import exit_code
    from sie03_seed import S4, reset as reset_sie03
    from support import NODE_A, NODE_B
    from test_sie03_db import PS, db_now, mr, sync
    db = sie03db
    env = {"INSIGHT_ENV": "test", "INSIGHT_DATABASE_URL": _url(db, APP_ROLE)}
    log = f"SELECT count(*) FROM insight.intervention_log WHERE student_id = '{S4}'"
    started = None
    try:
        reset_sie03(db)
        now = started = asyncio.run(db_now(db))
        asyncio.run(sync(db, [mr(0, NODE_A, "execute", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now, retest=now + timedelta(days=1))]))
        asyncio.run(sync(db, [mr(0, NODE_A, "stable", (0, 1, 2, 3, 4, 5), now, conf=0.8),
                              mr(1, NODE_B, "execute", (2, 3), now, retest=now + timedelta(days=1))], PS))
        dev = _run("triggers", "--all", env={**env, "INSIGHT_ENV": "dev"})
        assert dev.returncode == 2 and "缺少 INSIGHT_SIE03" in dev.stderr
        for bad in ("0", "100001"):
            assert _run("triggers", "--all", "--limit", bad, env=env).returncode == 2
        assert db.psql(log).strip() == "0"
        p = _run("triggers", "--student", S4, env=env)
        assert p.returncode == 0, p.stderr
        out = json.loads(p.stdout)
        assert out == {"job": "triggers", "students": 1, "truncated": False,
                       "suggestions": {"encourage.progress": 1, "reminder.review_due": 1}, "failed": 0}
        assert not UUID_ANY.search(p.stdout) and len(p.stdout.splitlines()) == 1
        a = _run("triggers", "--all", env=env)  # 当天再跑：去重，不再写
        assert a.returncode == 0 and json.loads(a.stdout)["students"] >= 1 and json.loads(a.stdout)["failed"] == 0
        assert db.psql(log).strip() == "2"
        assert exit_code({"job": "triggers", "failed": 1}) == 1 and exit_code({"job": "triggers", "failed": 0}) == 0
        assert exit_code({"job": "weekly", "outcomes": {"failed": 2}}) == 1 and exit_code({"job": "predict"}) == 0
    finally:
        reset_sie03(db)
        if started is not None:  # --all 也给别的合成学生写了建议：清掉本用例写的，免得影响别的用例
            db.psql(f"SET session_replication_role = replica; DELETE FROM insight.intervention_log WHERE created_at >= '{started.isoformat()}';")


def test_disputes_practice_scheduler_checked_before_connect(monkeypatch, capsys):
    """disputes（specs/sie-dispute-sweep-job）：test 以外必须设 INSIGHT_SIE03；--limit 只收 1–100000；学习服务两个变量
    按服务同一口径核对（service.config.learning_endpoint，specs/profile-page-weekly-compile）：只设一个、令牌过短、地址不是 https /
    本机回环（staging 另收内网 IPv4 的 http）一律退出码 2，不连库，test 环境也核对。test 用接口桩，dev 都不设时只结案（None）"""
    from insight.dispute import LearningVerificationScheduler, StubVerificationScheduler
    from insight.policy import CONFIG_DIR

    async def never(*_a, **_k):
        raise AssertionError("不应连库")
    import insight.store
    monkeypatch.setattr(insight.store, "create_pool", never)
    monkeypatch.setenv("INSIGHT_DATABASE_URL", "postgresql://u@localhost/x")
    monkeypatch.setenv("INSIGHT_ENV", "test")
    for bad in ("0", "100001"):
        assert jobs_cli.main(["disputes", "--limit", bad]) == 2
    assert "--limit 必须在 1–100000 之间" in capsys.readouterr().err
    monkeypatch.setenv("INSIGHT_ENV", "dev")
    assert jobs_cli.main(["disputes"]) == 2
    assert "缺少 INSIGHT_SIE03" in capsys.readouterr().err
    monkeypatch.setenv("INSIGHT_SIE03", str(CONFIG_DIR / "sie03.synthetic.json"))
    tok = "t" * 32
    bad_url = "必须是 https，或本机回环地址"
    for env in ("dev", "test"):
        for url, token, msg in (("http://127.0.0.1:8100", "", "必须同时设置或同时不设"), ("", tok, "必须同时设置或同时不设"),
                                ("http://127.0.0.1:8100", "t" * 31, "少于 32 个字符"),
                                ("http://10.0.0.5:8100", tok, bad_url), ("http://learning.example.cn", tok, bad_url),
                                ("http://localhost.example.cn:8100", tok, bad_url), ("http://127.0.0.1:8100/x", tok, bad_url)):
            monkeypatch.setenv("INSIGHT_LEARNING_URL", url)
            monkeypatch.setenv("INSIGHT_LEARNING_TOKEN", token)
            with pytest.raises(jobs_cli.JobError, match=msg):
                jobs_cli._practice_scheduler(env)
    for url in ("http://127.0.0.1:8100/", "https://learning.example.cn"):   # 与服务同一口径：https 也收（原先只收本机回环）
        monkeypatch.setenv("INSIGHT_LEARNING_URL", url)
        monkeypatch.setenv("INSIGHT_LEARNING_TOKEN", tok)
        real = jobs_cli._practice_scheduler("dev")
        assert isinstance(real, LearningVerificationScheduler) and real.base_url == url.rstrip("/") and real.token == tok
    assert isinstance(jobs_cli._practice_scheduler("test"), StubVerificationScheduler)  # test 一律接口桩
    monkeypatch.setenv("INSIGHT_LEARNING_URL", "http://172.28.0.10:8788")             # 内网 IPv4 的 http 只收 staging
    with pytest.raises(jobs_cli.JobError, match=bad_url):
        jobs_cli._practice_scheduler("dev")
    assert isinstance(jobs_cli._practice_scheduler("staging"), LearningVerificationScheduler)
    monkeypatch.delenv("INSIGHT_LEARNING_URL")
    monkeypatch.delenv("INSIGHT_LEARNING_TOKEN")
    assert jobs_cli._practice_scheduler("dev") is None
    monkeypatch.setenv("INSIGHT_LEARNING_URL", "http://10.0.0.5:8100")
    monkeypatch.setenv("INSIGHT_LEARNING_TOKEN", tok)
    monkeypatch.setattr(jobs_cli, "_sie03_config", lambda env: object())  # 合成配置在 dev 不收：这里只看学习服务变量的核对
    assert jobs_cli.main(["disputes"]) == 2  # 连库之前就拒绝
    err = capsys.readouterr().err
    assert bad_url in err and "10.0.0.5" not in err and tok not in err   # 报错不带变量的值


@pytest.mark.anyio
async def test_disputes_job_on_local_db(sie03db):
    """disputes：按已有规则结案（观察期满的“那次只是失误”、判断已推翻的“我其实会”），--limit 按提出时间截断、传到清理；
    只输出计数；test 用接口桩撤练习；再跑不重复结案"""
    from sie03_seed import S4, SA4, reset as reset_sie03
    from support import NODE_A, NODE_B
    from test_sie03_db import P3, Ops, claim_of, db_now, mr, q, sync
    from insight.dispute import StubVerificationScheduler
    db = sie03db
    env = {"INSIGHT_ENV": "test", "INSIGHT_DATABASE_URL": _url(db, APP_ROLE)}
    reset_sie03(db)
    try:
        now = await db_now(db)
        await sync(db, [mr(2, NODE_A, "stable", (4, 5), now), mr(1, NODE_B, "execute", (2, 3), now)])
        cid, cid_b = claim_of(db, NODE_A), claim_of(db, NODE_B)
        async with Ops(db) as ops:
            know = await ops.raise_dispute(S4, cid, "i_know", "student", SA4, StubVerificationScheduler(), P3)
            slip = await ops.raise_dispute(S4, cid_b, "one_off_slip", "student", SA4, StubVerificationScheduler(), P3)
        await sync(db, [mr(2, NODE_A, "understand", (4, 5, 6), await db_now(db)), mr(1, NODE_B, "execute", (2, 3), now)])
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "refuted"
        db.psql(f"SET session_replication_role = replica; UPDATE insight.dispute SET created_at = now() - interval '15 days' "
                f"WHERE id = '{slip.dispute_id}';")
        base = {"job": "disputes", "slip_rejected": 0, "data_error_rejected": 0, "i_know_stuck": 0,
                "practice_cancel": "on", "slip_practice_cancel_failed": 0}
        p = _run("disputes", "--limit", "1", env=env)  # 只取最早的一条：观察期满的“那次只是失误”
        assert p.returncode == 0, p.stderr
        assert not UUID_ANY.search(p.stdout) and len(p.stdout.splitlines()) == 1
        assert json.loads(p.stdout) == {**base, "slip_recorded": 1, "i_know_below_claim": 0, "slip_practice_cancelled": 1}
        status = "SELECT status || '|' || result_note_code FROM insight.dispute WHERE id = '{}'"
        assert q(db, status.format(slip.dispute_id)) == "resolved_unsupported|self_statement_recorded"
        assert q(db, f"SELECT status FROM insight.dispute WHERE id = '{know.dispute_id}'") == "verifying"
        p = _run("disputes", env=env)
        assert p.returncode == 0, p.stderr
        assert json.loads(p.stdout) == {**base, "slip_recorded": 0, "i_know_below_claim": 1, "slip_practice_cancelled": 0}
        assert q(db, status.format(know.dispute_id)) == "resolved_unsupported|verification_below_claim"
        again = _run("disputes", env=env)  # 再跑：没有可结的
        assert json.loads(again.stdout) == {**base, "slip_recorded": 0, "i_know_below_claim": 0, "slip_practice_cancelled": 0}
        assert jobs_cli.exit_code(json.loads(p.stdout)) == 0
        assert jobs_cli.exit_code({**base, "i_know_stuck": 3, "slip_practice_cancel_failed": 2}) == 0  # stuck、撤销失败只计数
    finally:
        reset_sie03(db)


@pytest.mark.anyio
async def test_disputes_output_reports_practice_cancel(monkeypatch):
    """disputes 的输出：没有学习服务调度器时 practice_cancel = off（调度器起的这一轮）；撤销计数取自 ops.stats"""
    from insight import jobs

    async def fake(ops, sie03, scheduler=None, limit=1000):
        assert limit == 7
        ops.stats["slip_practice_cancel_failed"] += 2
        ops.stats["slip_practice_cancelled"] += 1
        return {"slip_rejected": 0, "slip_recorded": 3, "data_error_rejected": 0, "i_know_below_claim": 0, "i_know_stuck": 1}
    monkeypatch.setattr(jobs, "sweep_disputes", fake)
    off = await jobs_cli._disputes(object(), object(), None, 7)
    assert off == {"job": "disputes", "slip_rejected": 0, "slip_recorded": 3, "data_error_rejected": 0, "i_know_below_claim": 0,
                   "i_know_stuck": 1, "practice_cancel": "off", "slip_practice_cancelled": 1, "slip_practice_cancel_failed": 2}
    on = await jobs_cli._disputes(object(), object(), object(), 7)
    assert on["practice_cancel"] == "on" and jobs_cli.exit_code(on) == 0


@pytest.mark.anyio
async def test_sync_isolates_a_rejected_student(insightdb, monkeypatch):
    """每小时的判断生成（specs/t3b-formal-mode-gaps）：一个学生被核对拒收或被库里守卫拒收，计 failed、继续下一个，退出码 1；
    别的库错误（例如连接断开）照旧中止整个任务"""
    import asyncpg

    from insight import jobs
    monkeypatch.setenv("INSIGHT_ENV", "test")
    monkeypatch.setenv("INSIGHT_DATABASE_URL", _url(insightdb, APP_ROLE))
    monkeypatch.delenv("INSIGHT_POLICY", raising=False)
    real, seen = jobs.sync_mastery_from_db, []

    def first_raises(exc):
        async def fake(store, student, policy):
            seen.append(student)
            if len(seen) == 1:
                raise exc
            return await real(store, student, policy)
        return fake
    try:
        for exc in (ValueError("syn"), asyncpg.CheckViolationError("syn")):
            seen.clear()
            monkeypatch.setattr(jobs, "sync_mastery_from_db", first_raises(exc))
            out = await jobs_cli._run("sync", [S1, S3], False, None)
            assert out["students"] == 2 and len(seen) == 2 and out["failed"] == 1 and jobs_cli.exit_code(out) == 1
        seen.clear()
        monkeypatch.setattr(jobs, "sync_mastery_from_db", first_raises(asyncpg.ConnectionDoesNotExistError("syn")))
        with pytest.raises(asyncpg.ConnectionDoesNotExistError):
            await jobs_cli._run("sync", [S1, S3], False, None)
    finally:
        reset(insightdb)


@pytest.mark.parametrize("cmd,default", [("triggers", None), ("predict", None), ("reconcile", None), ("sweep", 1000), ("disputes", 1000)])
def test_limit_defaults_to_unlimited_for_per_student_jobs(monkeypatch, cmd, default):
    """--limit 缺省（specs/insight-jobs-no-starve）：触发规则、考试预测、考后对账不限（None），免得排在后面的学生一直轮不到；
    手工指定时照传；sweep 与 disputes 仍是 1000"""
    seen = []

    async def fake(_cmd, _students, _all, limit, *_a):
        seen.append(limit)
        return {"job": cmd, "failed": 0}
    monkeypatch.setattr(jobs_cli, "_run", fake)
    argv = [cmd] if cmd in ("sweep", "disputes") else [cmd, "--all"]
    assert jobs_cli.main(argv) == 0 and jobs_cli.main([*argv, "--limit", "7"]) == 0
    assert seen == [default, 7]
