"""库上端到端（一次性 Postgres，全部迁移 + 合成数据）：每个任务经 `python -m scheduler --once <任务>` 的同一入口（cli.main）
以真实子进程调用所属服务已有的命令行，产生预期效果；重复运行幂等（第二轮计数为 0 或“已存在”）。
每个测试自己造数据（tests/seed.py 的 seed_*，随机 ID），断言只看自己的数据，与测试顺序无关（反序跑一遍同样通过）。
互斥：两个运行器并发同一任务只有一个执行（真实的会话级咨询锁）；另一实例持锁时 --once 跳过、不产生效果；锁连接被断开时立即杀子进程。
全部合成数据（规则 8），只连本机 Unix socket（规则 9）。"""
from __future__ import annotations

import asyncio
import io
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

import asyncpg
import pytest

import seed as SD
from scheduler import __main__ as cli
from scheduler.config import IDENTITIES, Job
from scheduler.runner import Runner, lock_key
from scheduler.schedule import parse_schedule

SVC = Path(__file__).resolve().parents[1]
ROOT = SVC.parents[1]
TESTS = Path(__file__).resolve().parent
UUID_ANY = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
PICKED = "('x' || substr(md5(g.id::text), 1, 8))::bit(32)::bigint < floor({ratio} * 4294967296)"


def _url(db, role: str) -> str:
    kw = db.connect_kwargs(role)
    return f"postgresql://{kw['user']}@/{kw['database']}?host={kw['host']}"


def environ(db) -> dict[str, str]:
    from pginsight import APP_ROLE, LEARNING_ROLE
    return {"SCHEDULER_ENV": "test", "SCHEDULER_DATABASE_URL": _url(db, SD.SCHEDULER_ROLE),
            "INSIGHT_ENV": "test", "INSIGHT_DATABASE_URL": _url(db, APP_ROLE),
            "LEARNING_ENV": "test", "LEARNING_DATABASE_URL": _url(db, LEARNING_ROLE),
            "LEARNING_MASTERY_CONFIG_AYA": str(ROOT / "services/learning/config/mastery/synthetic-test.json"),
            "REVIEW_CONSOLE_ENV": "test", "REVIEW_CONSOLE_KGE_DATABASE_URL": _url(db, SD.KGE_ROLE)}


def once(db, job: str, env: dict[str, str] | None = None) -> tuple[int, dict]:
    out = io.StringIO()
    e = env or environ(db)
    rc = cli.main(["--once", job], e, out=out)
    lines = out.getvalue().splitlines()
    assert len(lines) == 1, lines
    log = json.loads(lines[0])
    assert log["job"] == job and log["event"] == "job_run" and not UUID_ANY.search(lines[0])
    for v in e.values():
        assert v not in lines[0]
    return rc, log


def q(db, sql: str) -> str:
    return db.psql(sql).strip()


def _need_children() -> None:
    for svc in ("insight", "learning"):
        if not (ROOT / "services" / svc / ".venv/bin/python").exists():
            if os.environ.get("SCHEDULER_TEST_STRICT") == "1":
                raise AssertionError(f"缺 services/{svc}/.venv")
            pytest.skip(f"没有 services/{svc}/.venv（子进程解释器）")


@pytest.fixture
def db(schedulerdb):
    _need_children()
    return schedulerdb


# ---------------------------------------------------------------- 学习服务（specs/profile-page-weekly-compile）
# 周报前的学情档案页编译要调学习服务 POST /internal/v1/profile-page/ensure：这里在本机回环上起一个进程内的真实学习服务
# （learning.app.create_app，learning_app 角色连同一个一次性库，合成档案页配置），外面包一层记录器：记下每个请求的路径、
# 是否带洞察服务令牌、学生与学科（只在测试进程内存里，断言用）。调度器起的 insight.jobs 子进程经 INSIGHT_LEARNING_URL 连它
LEARNING_TOKEN = "synthetic-scheduler-insight-to-learning-0001"   # 合成令牌（≥ 32 字符），只在一次性环境里
LEARNING_BFF_TOKEN = "synthetic-scheduler-bff-to-learning-000001"


class Recorder:
    """ASGI 包装：记录 HTTP 请求（路径、令牌对不对、student_ref、subject、trigger），请求体原样转交"""

    def __init__(self, app) -> None:
        self.app = app
        self.calls: list[tuple[str, bool, str | None, str | None, str | None]] = []

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        chunks, more = [], True
        while more:
            m = await receive()
            chunks.append(m.get("body", b""))
            more = m.get("more_body", False)
        body = b"".join(chunks)
        try:
            doc = json.loads(body)
        except ValueError:
            doc = {}
        auth = dict(scope["headers"]).get(b"authorization", b"").decode()
        self.calls.append((scope["path"], auth == f"Bearer {LEARNING_TOKEN}", doc.get("student_ref"), doc.get("subject"), doc.get("trigger")))
        sent = False

        async def replay():
            nonlocal sent
            if not sent:
                sent = True
                return {"type": "http.request", "body": body, "more_body": False}
            return await receive()
        await self.app(scope, replay, send)


def _profile_config():
    """学习服务的合成档案页配置，归节改用洞察服务合成策略的模板键（衔接短语取周报一致性检查的占位短语表；同 insight tests/test_kge04_db.py）"""
    from learning.mastery.config import CONFIG_DIR
    from learning.mastery.profile import parse_profile_config
    from support import make_policy
    p = make_policy()
    doc = json.loads((CONFIG_DIR / "profile-page.synthetic.json").read_text(encoding="utf-8"))
    check = json.loads((ROOT / "services" / "insight" / "config" / "weekly-check.synthetic.json").read_text(encoding="utf-8"))
    doc["sections"] = {p.templates["node_mastery"].key: {"by_gate": {"transfer": "mastered", "retain": "mastered"}, "default": "working_on"},
                       p.templates["node_transfer"].key: {"section": "mastered"}}
    doc["connectives"] = {k: check["connective_phrases"][0] for k in doc["connectives"]}
    return parse_profile_config(doc, check, env="test")


@pytest.fixture(scope="module")
def learning(schedulerdb):
    """本机回环上的进程内真实学习服务（uvicorn，独立线程与事件循环）；返回 (地址, 记录器)"""
    import socket
    import threading
    _need_children()
    for extra in (ROOT / "services" / "learning", ROOT / "packages" / "contracts" / "python"):
        if str(extra) not in sys.path:
            sys.path.insert(0, str(extra))
    import uvicorn
    from learning.app import create_app
    from learning.config import Settings as LearningSettings
    from learning.mastery.profile import ProfilePages
    from pginsight import LEARNING_ROLE
    with socket.socket() as sk:
        sk.bind(("127.0.0.1", 0))
        port = sk.getsockname()[1]
    box: dict = {}
    cfg = _profile_config()

    async def serve():
        pool = await asyncpg.create_pool(**schedulerdb.connect_kwargs(LEARNING_ROLE), min_size=1, max_size=4)
        try:
            app = create_app(LearningSettings(env="test", database_url="unused", service_credential=LEARNING_BFF_TOKEN,
                                              insight_client_credential=LEARNING_TOKEN), pool=pool, profile=ProfilePages(pool, cfg))
            box["recorder"] = rec = Recorder(app)
            box["server"] = server = uvicorn.Server(uvicorn.Config(rec, host="127.0.0.1", port=port, log_level="warning", lifespan="on"))
            await server.serve()
        finally:
            await pool.close()
    t = threading.Thread(target=lambda: asyncio.run(serve()), daemon=True)
    t.start()
    for _ in range(200):
        if box.get("server") is not None and box["server"].started:
            break
        time.sleep(0.05)
    else:
        raise AssertionError("进程内学习服务没有起来")
    yield f"http://127.0.0.1:{port}", box["recorder"]
    box["server"].should_exit = True
    t.join(10)


def with_learning(db, url: str) -> dict[str, str]:
    return {**environ(db), "INSIGHT_LEARNING_URL": url, "INSIGHT_LEARNING_TOKEN": LEARNING_TOKEN}


def _claims_student(db) -> dict[str, str]:
    """一个有对学生与家长可见的节点判断的合成学生（周报候选）：判断同步要求依据是该学生自己的当前掌握行，
    以超级用户在复制模式下写三条，只为夹具"""
    import uuid

    from pginsight import E
    from support import NODE_A, NODE_B, NODE_C
    s = SD.new_student(db)
    basis = [str(uuid.uuid4()) for _ in range(3)]
    db.psql("SET session_replication_role = replica;\n" + "\n".join(
        f"""INSERT INTO platform.mastery_estimate (id, student_id, subject, skill_local_id, state, p_mastery, confidence, algorithm_version,
              evidence_ids, is_current) VALUES ('{m}', '{s['student']}', 'aya', 'SYN-EX-0{i}', 'stable', 0.8, 0.8,
              'kge-mastery@0.1.0.syn', '{{{E[i]}}}', true);""" for i, m in enumerate(basis)))
    _sync_claims(db, s["student"], [(basis[0], NODE_A, "execute", (0, 1)), (basis[1], NODE_B, "stable", (2, 3, 4)),
                                    (basis[2], NODE_C, "transfer", (5, 6))])
    assert int(q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{s['student']}'")) >= 1, "夹具：有判断"
    return s


def test_meter_expire(db):
    s = SD.seed_expired_reservation(db)
    rc, log = once(db, "meter-expire")
    assert (rc, log["outcome"], log["level"]) == (0, "ok", "info"), log
    c = log["counts"]
    assert c["job"] == "meter-expire" and c["expired"] >= 1 and c["more_due"] is False
    assert q(db, f"SELECT state FROM platform.usage_reservation WHERE usage_id = '{s['usage']}'") == "expired"
    assert q(db, f"SELECT reserved FROM platform.entitlement WHERE id = '{s['ent']}'") == "0"
    assert q(db, f"SELECT count(*) FROM platform.usage_ledger WHERE usage_id = '{s['usage']}' AND kind = 'expire' AND actor = 'system'") == "1"
    rc, log = once(db, "meter-expire")
    assert rc == 0 and log["counts"]["expired"] == 0
    assert q(db, f"SELECT count(*) FROM platform.usage_ledger WHERE usage_id = '{s['usage']}' AND kind = 'expire'") == "1"


def test_meter_renew(db):
    s = SD.seed_due_trial(db)
    rc, log = once(db, "meter-renew")
    assert (rc, log["outcome"]) == (0, "ok"), log
    assert log["counts"]["job"] == "meter-renew" and log["counts"]["renewed"] >= 1
    assert q(db, f"SELECT status FROM platform.subscription WHERE id = '{s['sub']}'") == "ended"         # 试用到期结束
    assert q(db, f"SELECT status FROM platform.subscription WHERE id = '{s['live_sub']}'") == "active"   # 没到期的不动
    rc, log = once(db, "meter-renew")
    assert rc == 0 and log["counts"]["renewed"] == 0


def test_erasures(db):
    s = SD.seed_due_erasure(db)
    rc, log = once(db, "erasures")
    assert (rc, log["outcome"]) == (0, "ok") and log["counts"]["executed"] >= 1, log
    assert q(db, f"SELECT status FROM platform.erasure_request WHERE id = '{s['erase']}'") == "executed"
    assert q(db, f"SELECT status FROM platform.account WHERE id = '{s['account']}'") == "disabled"
    rc, log = once(db, "erasures")
    assert rc == 0 and log["counts"]["executed"] == 0


def test_freeze(db):
    s = SD.seed_due_prediction(db)
    rc, log = once(db, "freeze")
    assert (rc, log["outcome"]) == (0, "ok") and log["counts"]["frozen"] >= 1, log
    frozen_at = q(db, f"SELECT frozen_at FROM insight.exam_prediction WHERE id = '{s['pred']}'")
    assert frozen_at != ""
    rc, log = once(db, "freeze")
    assert rc == 0 and log["counts"]["frozen"] == 0
    assert q(db, f"SELECT frozen_at FROM insight.exam_prediction WHERE id = '{s['pred']}'") == frozen_at


def test_spot_check(db):
    s = SD.seed_grades(db, "wenli", 80)
    own = f"FROM platform.grade_result g WHERE g.student_id = '{s['student']}' AND {PICKED.format(ratio=0.1)}"
    want = int(q(db, f"SELECT count(*) {own}"))
    assert want >= 1
    rc, log = once(db, "spot-check")
    assert (rc, log["outcome"]) == (0, "ok"), log
    enq = log["counts"]["enqueued"]
    assert set(enq) == {"aya", "zhixing", "wenli"} and enq["wenli"] >= want
    assert q(db, f"SELECT count(*) {own} AND EXISTS (SELECT 1 FROM platform.review_task t WHERE t.source_kind = 'grade_result' "
                 f"AND t.source_id = g.id AND 'spot_check' = ANY (t.reasons::text[]))") == str(want)
    assert q(db, f"SELECT count(*) FROM platform.review_task WHERE student_id = '{s['student']}'") == str(want)  # 没抽中的不进队
    rc, log = once(db, "spot-check")
    assert rc == 0 and log["counts"]["enqueued"] == {"aya": 0, "zhixing": 0, "wenli": 0}


def test_model_call_purge(db):
    """模型调用记录留存删除（0060，specs/plt-model-call-log）：只删 180 天前的行，留存期内的都在；再跑一轮删 0 条"""
    tag = os.urandom(6).hex()
    refs = {k: f"left(md5('{tag}-{k}'), 16)" for k in ("old", "keep")}
    row = ("INSERT INTO platform.model_call_log (occurred_at, env, task, data_class, source_version, outcome, attempt_count, fallback,"
           " attempt_statuses, input_tokens, output_tokens, elapsed_ms, model_mismatch, usage_ref, idempotency_ref)"
           " VALUES (now() - interval '{age}', 'test', 'T2', 'L1', 'invalid', 'rejected', 0, false, '{{}}', 0, 0, 1, false, {ref}, {ref});")
    db.psql("SELECT platform.ensure_monthly_partitions('platform.model_call_log', (now() - interval '200 days')::date, 8);"
            + row.format(age="200 days", ref=refs["old"]) + row.format(age="179 days", ref=refs["keep"]))
    rc, log = once(db, "model-call-purge")
    assert (rc, log["outcome"], log["level"]) == (0, "ok", "info"), log
    c = log["counts"]
    assert c["job"] == "model-call-purge" and c["purged"] >= 1 and c["more_due"] is False
    assert q(db, f"SELECT count(*) FROM platform.model_call_log WHERE usage_ref = {refs['old']}") == "0"
    assert q(db, f"SELECT count(*) FROM platform.model_call_log WHERE usage_ref = {refs['keep']}") == "1"
    rc, log = once(db, "model-call-purge")
    assert rc == 0 and log["counts"]["purged"] == 0


def test_expire_affairs(db):
    a = SD.seed_affairs(db)
    rc, log = once(db, "expire-affairs")
    assert (rc, log["outcome"]) == (0, "ok"), log
    assert log["counts"]["retired"] >= 1 and log["counts"]["job"] == "expire-affairs"
    assert q(db, f"SELECT review_status FROM kge.current_affair WHERE id = '{a['old']}'") == "retired"
    assert q(db, f"SELECT review_status FROM kge.current_affair WHERE id = '{a['new']}'") == "published"
    assert q(db, f"SELECT basis_code FROM kge.content_review WHERE object_id = '{a['old']}'") == "expired_auto"
    rc, log = once(db, "expire-affairs")
    assert rc == 0 and log["counts"]["retired"] == 0
    assert q(db, f"SELECT count(*) FROM kge.content_review WHERE object_id = '{a['old']}'") == "1"


def _sync_claims(db, student: str, rows_spec) -> None:
    from insight.claims import MasteryRow
    from insight.store import InsightStore, create_pool
    from pginsight import APP_ROLE, E
    from support import make_policy

    async def go():
        pool = await create_pool(**db.connect_kwargs(APP_ROLE))
        try:
            async with pool.acquire() as c:
                now = await c.fetchval("SELECT now()")
            rows = [MasteryRow(basis, student, "aya", node, "apply", gate, 0.6, 0.5, tuple(E[j] for j in ev), "kge-mastery@0.1.0.syn", now)
                    for basis, node, gate, ev in rows_spec]
            await InsightStore(pool).sync_mastery_claims(student, rows, make_policy())
        finally:
            await pool.close()
    asyncio.run(go())


def test_weekly(db):
    from pginsight import M, S1
    from support import NODE_A, NODE_B, NODE_C
    _sync_claims(db, S1, [(M[0], NODE_A, "execute", (0, 1)), (M[1], NODE_B, "stable", (2, 3, 4)), (M[2], NODE_C, "transfer", (5, 6))])
    db.psql(f"""SET session_replication_role = replica;
        UPDATE insight.claim SET created_at = date_trunc('week', (now() AT TIME ZONE 'Asia/Shanghai') - interval '7 days') AT TIME ZONE 'Asia/Shanghai'
                                              + interval '2 days'
         WHERE student_id = '{S1}' AND template_key = 'syn.math.node_transfer';""")
    rc, log = once(db, "weekly")
    assert (rc, log["outcome"]) == (0, "ok"), log
    c = log["counts"]
    last_monday = q(db, "SELECT (date_trunc('week', (now() AT TIME ZONE 'Asia/Shanghai')::date) - interval '7 days')::date")
    assert c["job"] == "weekly" and c["week_start"] == last_monday and c["outcomes"]["failed"] == 0
    # 调度器环境没设学习服务（specs/profile-page-weekly-compile）：不编译档案页，计数为空
    assert c["profile_pages_trigger"] == "off" and c["profile_pages"] == {"ok": 0, "failed": 0}
    assert q(db, f"SELECT string_agg(audience || ':' || status, ',' ORDER BY audience) FROM insight.weekly_report "
                 f"WHERE student_id = '{S1}' AND week_start = '{last_monday}'") == "guardian:generated,student:generated"
    rc, log = once(db, "weekly")
    again = log["counts"]["outcomes"]
    assert rc == 0 and again["generated"] == 0 and again["withheld"] == 0 and again["exists"] >= 2 and log["counts"]["sampled"] == 0
    assert q(db, f"SELECT count(*) FROM insight.weekly_report WHERE student_id = '{S1}'") == "2"


def test_weekly_compiles_profile_pages_when_learning_configured(db, learning):
    """specs/profile-page-weekly-compile：调度器环境设了学习服务的地址与令牌，weekly 任务把它们传给 insight.jobs weekly，
    周报前按学生、按可见学科调学习服务 ensure（洞察服务令牌、trigger = weekly）；跑完 platform.profile_page 有该生该科一行，
    计数非空、profile_pages_trigger = on；再跑一轮判断没变不重编（仍是一行）。令牌与地址不出现在调度器日志（once 的泄露检查）"""
    url, rec = learning
    s = _claims_student(db)
    page = f"SELECT count(*) FROM platform.profile_page WHERE student_id = '{s['student']}' AND subject = 'aya'"
    assert q(db, page) == "0"
    n0 = len(rec.calls)
    rc, log = once(db, "weekly", with_learning(db, url))
    assert (rc, log["outcome"]) == (0, "ok"), log
    c = log["counts"]
    assert c["profile_pages_trigger"] == "on" and c["profile_pages"]["ok"] >= 1 and c["outcomes"]["failed"] == 0, c
    mine = [x for x in rec.calls[n0:] if x[2] == s["student"]]
    assert mine == [("/internal/v1/profile-page/ensure", True, s["student"], "aya", "weekly")]       # 每生每科一次，带洞察服务令牌
    assert all(x[0] == "/internal/v1/profile-page/ensure" and x[1] and x[4] == "weekly" for x in rec.calls[n0:])
    assert q(db, page) == "1"
    compiled = q(db, f"SELECT compiled_at FROM platform.profile_page WHERE student_id = '{s['student']}' AND subject = 'aya'")
    rc, log = once(db, "weekly", with_learning(db, url))
    assert rc == 0 and log["counts"]["profile_pages"]["ok"] >= 1 and log["counts"]["outcomes"]["generated"] == 0
    assert q(db, page) == "1"
    assert q(db, f"SELECT compiled_at FROM platform.profile_page WHERE student_id = '{s['student']}' AND subject = 'aya'") == compiled


def test_learning_vars_reach_only_declaring_jobs(db, learning):
    """weekly 与 disputes 声明了学习服务变量：地址不合规时子命令连库前拒绝（退出码 2 → refused）；没声明的 insight 任务（sweep）
    即使调度器环境里有同样的值也拿不到，照常跑。disputes 在 test 环境用接口桩撤练习（practice_cancel = on）。令牌不进日志"""
    url, _ = learning
    bad = {**with_learning(db, url), "INSIGHT_LEARNING_URL": "http://10.0.0.5:8788"}
    for job in ("weekly", "disputes"):
        rc, log = once(db, job, bad)
        assert (rc, log["outcome"], log["child_exit"]) == (2, "refused", 2), log
        assert "INSIGHT_LEARNING_URL" in log["reason"] and LEARNING_TOKEN not in json.dumps(log)
    rc, log = once(db, "sweep", bad)
    assert (rc, log["outcome"]) == (0, "ok"), log
    rc, log = once(db, "disputes", with_learning(db, url))
    assert (rc, log["outcome"]) == (0, "ok") and log["counts"]["practice_cancel"] == "on", log


def test_sweep(db):
    from pginsight import M_S2, S2
    from support import NODE_A
    _sync_claims(db, S2, [(M_S2, NODE_A, "execute", (0,))])
    db.psql(f"SET session_replication_role = replica; UPDATE insight.claim SET created_at = now() - interval '2 days', "
            f"updated_at = now() - interval '2 days', expires_at = now() - interval '1 minute' "
            f"WHERE student_id = '{S2}' AND status IN ('hypothesis', 'established');")
    own = int(q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{S2}' AND status IN ('hypothesis', 'established') "
                    f"AND expires_at <= now()"))
    assert own >= 1
    rc, log = once(db, "sweep")
    assert (rc, log["outcome"]) == (0, "ok") and log["counts"]["to_verify"] >= own, log
    assert q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{S2}' AND status IN ('hypothesis', 'established') "
                 f"AND expires_at <= now()") == "0"
    rc, log = once(db, "sweep")
    assert rc == 0 and log["counts"]["to_verify"] == 0


def test_metrics(db):
    """中圈指标静默重算（SIE-05）以 insight 身份运行 insight.jobs metrics --all：有当前节点键掌握行、16 道带提示作答的学生
    第一轮新建一条只给 agent 看的提示依赖度判断（状态只到假设），学习持续性被 --skip 跳过；第二轮不再新建"""
    s = SD.seed_metric_inputs(db)
    own = f"FROM insight.claim WHERE student_id = '{s['student']}' AND target_type = 'metric'"
    assert q(db, f"SELECT count(*) {own}") == "0"
    rc, log = once(db, "metrics")
    assert (rc, log["outcome"], log["level"]) == (0, "ok", "info"), log
    c = log["counts"]
    assert c["job"] == "metrics" and c["students"] >= 1 and c["metric_results"] >= 1 and c["writes"].get("created", 0) >= 1
    assert c["missing_templates"] == [] and c["skipped_metrics"] == ["persistence"]
    # 只有提示依赖度：学习持续性本可出结果（有 30 天前的作答），但定时作业 --skip persistence 不重算它
    assert q(db, f"SELECT string_agg(target_id || ':' || status || ':' || visibility::text, ',') {own}") == \
        "hint_dependency:hypothesis:{agent}"
    assert q(db, f"SELECT value ->> 'v' {own}") == str(round((21 * 2 + 1 + 2 + 3 + 4) / 6 / 16, 4))
    rc, again = once(db, "metrics")
    assert rc == 0 and "created" not in again["counts"]["writes"], again
    assert q(db, f"SELECT count(*) {own}") == "1"


def test_mastery_sweep(db):
    """掌握对账以学习服务身份运行（LEARNING_MASTERY_CONFIG_* 按通配传入）：一次已判分、已打标的作答还没有掌握记录 →
    第一轮写出该节点 × 层次的掌握记录（未签字的合成配置最高到“稳定”）；第二轮不再新增记录"""
    s = SD.seed_answer(db)
    rows = f"FROM platform.mastery_estimate WHERE student_id = '{s['student']}' AND node_id = '{SD.NODE}'"
    assert q(db, f"SELECT count(*) {rows}") == "0"
    rc, log = once(db, "mastery-sweep")
    assert (rc, log["outcome"], log["level"]) == (0, "ok", "info"), log
    c = log["counts"]
    assert c["job"] == "mastery-sweep" and c["failed_units"] == 0 and c["stale_estimate"] == 0 and c["subjects"]["aya"]["students"] >= 1
    first = int(q(db, f"SELECT count(*) {rows}"))
    assert first >= 1 and q(db, f"SELECT count(*) {rows} AND is_current") == "1"
    assert q(db, f"SELECT cognitive_level {rows} AND is_current") == SD.LEVEL
    assert q(db, f"SELECT '{s['evidence']}' = ANY (evidence_ids::text[]) {rows} AND is_current") == "t"
    tasks = q(db, f"SELECT count(*) FROM platform.retest_task WHERE student_id = '{s['student']}'")
    rc, again = once(db, "mastery-sweep")
    assert rc == 0 and again["counts"]["failed_units"] == 0
    assert int(q(db, f"SELECT count(*) {rows}")) == first                                  # 第二轮没有新记录
    assert q(db, f"SELECT count(*) FROM platform.retest_task WHERE student_id = '{s['student']}'") == tasks


def test_review_replace(db):
    """复核结案后写出判分（specs/review-replace-schedule）以学习服务身份运行、不传掌握配置也能跑：一条已由教研以“维持原结果”结案的
    待复核判分 → 第一轮写出一条不需复核、来源是该复核任务的判分并取代原判分；第二轮不再写（幂等）"""
    s = SD.seed_resolved_review(db)
    cur = f"FROM platform.grade_result WHERE student_id = '{s['student']}' AND superseded_by IS NULL"
    assert q(db, f"SELECT id {cur}") == s["grade"]
    env = {k: v for k, v in environ(db).items() if not k.startswith("LEARNING_MASTERY_CONFIG_")}
    rc, log = once(db, "review-replace", env)
    assert (rc, log["outcome"], log["level"]) == (0, "ok", "info"), log
    c = log["counts"]
    assert c["job"] == "review-replace" and c["written"] >= 1 and c["failed"] == 0, c
    assert q(db, f"SELECT count(*) {cur}") == "1"
    assert q(db, f"SELECT human_review_required::text || ':' || source_request_id::text || ':' || (confidence = 0.4)::text {cur}") == \
        f"false:{s['task']}:true"
    assert q(db, f"SELECT superseded_by IS NOT NULL FROM platform.grade_result WHERE id = '{s['grade']}'") == "t"
    rc, again = once(db, "review-replace", env)
    assert rc == 0 and again["counts"]["failed"] == 0
    assert q(db, f"SELECT count(*) FROM platform.grade_result WHERE student_id = '{s['student']}'") == "2"        # 第二轮没有新判分


def test_review_replace_recomputes_mastery(db):
    """写出后立即重算掌握（specs/review-replace-mastery）：传掌握配置（与掌握对账相同）时，同一轮里替代判分写出、那次作答涉及的单元
    写出掌握记录；没有调掌握对账。第二轮没有新判分也不重算"""
    s = SD.seed_resolved_review(db)
    rows = f"FROM platform.mastery_estimate WHERE student_id = '{s['student']}' AND node_id = '{SD.NODE}'"
    assert q(db, f"SELECT count(*) {rows}") == "0"
    rc, log = once(db, "review-replace")
    assert (rc, log["outcome"], log["level"]) == (0, "ok", "info"), log
    c = log["counts"]
    assert c["written"] >= 1 and c["failed"] == 0 and c["mastery_failed_units"] == 0, c
    assert c["mastery"]["aya"]["units"] >= 1 and c["mastery"]["aya"]["written"] >= 1, c
    assert q(db, f"SELECT count(*) {rows} AND is_current") == "1"
    assert q(db, f"SELECT cognitive_level {rows} AND is_current") == SD.LEVEL
    rc, again = once(db, "review-replace")
    assert rc == 0 and again["counts"]["mastery"] == {}, again
    assert q(db, f"SELECT count(*) {rows}") == "1"


def test_exited_students_untouched_by_batch_jobs(db, learning):
    """LT-06 决定记录（续）第 4 条（跨服务）：家长让孩子退出内部测试之后，判分抽检、掌握对账、中圈指标、周报各跑一轮，
    这些学生没有任何新行（复核任务、掌握记录、复测任务、指标判断、周报 / 成长手记）；周报配了学习服务时也不为他们触发档案页编译
    （没有发给学习服务的请求、没有档案页）；同一轮里没退出的学生照常处理（判据只拦退出的）"""
    import uuid

    from pginsight import E
    from support import NODE_A, NODE_B, NODE_C
    spot, keep = SD.seed_grades(db, "zhixing", 80), SD.seed_grades(db, "zhixing", 80)
    answer = SD.seed_answer(db)
    metric = SD.seed_metric_inputs(db)
    weekly = SD.new_student(db)
    # 判断同步要求依据是该学生自己的当前掌握行：以超级用户在复制模式下写三条，只为夹具
    basis = [str(uuid.uuid4()) for _ in range(3)]
    db.psql("SET session_replication_role = replica;\n" + "\n".join(
        f"""INSERT INTO platform.mastery_estimate (id, student_id, subject, skill_local_id, state, p_mastery, confidence, algorithm_version,
              evidence_ids, is_current) VALUES ('{m}', '{weekly['student']}', 'aya', 'SYN-EX-0{i}', 'stable', 0.8, 0.8,
              'kge-mastery@0.1.0.syn', '{{{E[i]}}}', true);""" for i, m in enumerate(basis)))
    _sync_claims(db, weekly["student"], [(basis[0], NODE_A, "execute", (0, 1)), (basis[1], NODE_B, "stable", (2, 3, 4)),
                                         (basis[2], NODE_C, "transfer", (5, 6))])
    assert int(q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{weekly['student']}'")) >= 1, "夹具：退出前已有判断"
    db.psql(f"""SET session_replication_role = replica;
        UPDATE insight.claim SET created_at = date_trunc('week', (now() AT TIME ZONE 'Asia/Shanghai') - interval '7 days') AT TIME ZONE 'Asia/Shanghai'
                                              + interval '2 days'
         WHERE student_id = '{weekly['student']}' AND template_key = 'syn.math.node_transfer';""")
    for s in (spot, answer, metric, weekly):
        SD.exit_internal_test(db, s)
        assert q(db, f"SELECT platform.student_processing_allowed('{s['student']}')") == "f"
    claims_before = q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{weekly['student']}'")
    stay = _claims_student(db)                                               # 同一轮里没退出的周报候选
    picked = f"FROM platform.grade_result g WHERE g.student_id = '{spot['student']}' AND {PICKED.format(ratio=0.1)}"
    assert int(q(db, f"SELECT count(*) {picked}")) >= 1, "夹具：没退出的话会被抽中"

    rc, log = once(db, "spot-check")
    assert (rc, log["outcome"]) == (0, "ok"), log
    assert q(db, f"SELECT count(*) FROM platform.review_task WHERE student_id = '{spot['student']}'") == "0"
    assert int(q(db, f"SELECT count(*) FROM platform.review_task WHERE student_id = '{keep['student']}'")) >= 1, "没退出的照常抽"

    rc, log = once(db, "mastery-sweep")
    assert (rc, log["outcome"]) == (0, "ok"), log
    assert q(db, f"SELECT count(*) FROM platform.mastery_estimate WHERE student_id = '{answer['student']}'") == "0"
    assert q(db, f"SELECT count(*) FROM platform.retest_task WHERE student_id = '{answer['student']}'") == "0"

    rc, log = once(db, "metrics")
    assert (rc, log["outcome"]) == (0, "ok"), log
    assert q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{metric['student']}' AND target_type = 'metric'") == "0"

    # 周报两种都跑（specs/profile-page-weekly-compile）：没配学习服务时不编译、计数为空；配了时照常编译没退出的学生（计数非空），
    # 退出的学生没有周报、没有发给学习服务的请求、也没有档案页
    rc, log = once(db, "weekly")
    assert (rc, log["outcome"]) == (0, "ok"), log
    assert q(db, f"SELECT count(*) FROM insight.weekly_report WHERE student_id = '{weekly['student']}'") == "0"
    assert q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{weekly['student']}'") == claims_before
    assert log["counts"]["profile_pages_trigger"] == "off" and log["counts"]["profile_pages"] == {"ok": 0, "failed": 0}
    url, rec = learning
    n0 = len(rec.calls)
    rc, log = once(db, "weekly", with_learning(db, url))
    assert (rc, log["outcome"]) == (0, "ok"), log
    c = log["counts"]
    assert c["profile_pages_trigger"] == "on" and c["profile_pages"]["ok"] + c["profile_pages"]["failed"] >= 1, c
    sent = {x[2] for x in rec.calls[n0:]}
    assert stay["student"] in sent and weekly["student"] not in sent, "退出的学生不发给学习服务"
    assert q(db, f"SELECT count(*) FROM insight.weekly_report WHERE student_id = '{weekly['student']}'") == "0"
    assert q(db, f"SELECT count(*) FROM platform.profile_page WHERE student_id = '{weekly['student']}'") == "0"
    assert q(db, f"SELECT count(*) FROM platform.profile_page WHERE student_id = '{stay['student']}'") == "1"


# ---------------------------------------------------------------- 退出码映射（真实子进程）
def test_refused_identity_mismatch_and_wrong_role(db):
    """连接串的登录角色不是该身份：子进程的角色断言拒绝。insight.scheduled 退出码 2；审核台命令行以 SystemExit / 异常退出（退出码 1），
    在调度器里同样按“拒绝”记"""
    from pginsight import APP_ROLE
    rc, log = once(db, "freeze", {**environ(db), "SCHEDULER_DATABASE_URL": _url(db, APP_ROLE)})
    assert (rc, log["outcome"], log["level"], log["child_exit"]) == (2, "refused", "alert", 2)
    assert log["reason"] == "insight.scheduled InsufficientPrivilegeError 42501"   # SET ROLE 被拒：错误类别 + SQLSTATE，别的都不带
    rc, log = once(db, "expire-affairs", {**environ(db), "REVIEW_CONSOLE_KGE_DATABASE_URL": _url(db, APP_ROLE)})
    assert (rc, log["outcome"], log["level"], log["child_exit"]) == (2, "refused", "alert", 1)


# ---------------------------------------------------------------- 互斥与锁
FAKE = {"insight": (Path(sys.executable), TESTS)}


def _fake_job(name: str, *args: str) -> Job:
    return Job(name, parse_schedule("every 5m"), IDENTITIES["scheduler"], "fake_child", args, (), 60)


def test_two_instances_same_job_only_one_runs(db):
    """两个运行器（两个实例）并发同一任务：真实咨询锁，只有一个执行，另一个记 skipped_locked；结束后锁释放"""
    j = _fake_job("lock-probe", "sleep", "2")

    async def go():
        a = Runner(environ(db), out=io.StringIO(), interpreters=FAKE)
        b = Runner(environ(db), out=io.StringIO(), interpreters=FAKE)
        both = await asyncio.gather(a.run(j), b.run(j))
        after = await a.run(_fake_job("lock-probe", "exit", "0"))
        other = await b.run(_fake_job("other-job", "exit", "0"))
        return both, after, other
    both, after, other = asyncio.run(go())
    assert sorted(r.outcome for r in both) == ["ok", "skipped_locked"]
    assert after.outcome == "ok" and other.outcome == "ok"


def test_lock_connection_lost_kills_child(db):
    """子进程运行中锁连接被断开（锁随之释放）：探活发现后立即杀掉子进程组，记 lock_lost（alert），不等任务超时"""
    j = _fake_job("lock-lost-probe", "sleep", "30")

    async def go():
        r = Runner(environ(db), out=io.StringIO(), interpreters=FAKE, probe_seconds=0.3)
        task = asyncio.ensure_future(r.run(j))
        admin = await asyncpg.connect(**db.connect_kwargs("postgres"))
        try:
            for _ in range(50):
                await asyncio.sleep(0.2)
                n = await admin.fetchval("SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid "
                                         "WHERE l.locktype = 'advisory' AND a.application_name = $1", f"starbuddy-scheduler:{j.name}")
                if n:
                    break
            killed = await admin.fetchval("SELECT count(*) FROM (SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                                          "WHERE application_name = $1) x", f"starbuddy-scheduler:{j.name}")
        finally:
            await admin.close()
        t0 = asyncio.get_running_loop().time()
        res = await task
        return killed, res, asyncio.get_running_loop().time() - t0
    killed, res, waited = asyncio.run(go())
    assert killed == 1
    assert (res.outcome, res.exit_code, res.level) == ("lock_lost", 1, "alert") and waited < 10


def test_child_statement_timeout_applied(db):
    """传给子进程的连接串带 statement_timeout（任务超时的 90%）：asyncpg 把它当服务端设置，连上即生效"""
    from scheduler.config import load_config
    from scheduler.runner import preflight
    job = load_config().jobs["freeze"]
    env = preflight(job, environ(db), Runner(environ(db)).interpreter(job)[0])

    async def go():
        c = await asyncpg.connect(env["SCHEDULER_DATABASE_URL"])
        try:
            return await c.fetchval("SHOW statement_timeout")
        finally:
            await c.close()
    assert asyncio.run(go()) == "9min"                                     # 600 秒 × 90% = 540 秒


def test_once_skips_while_another_instance_holds_the_lock(db):
    """另一实例正持有 meter-expire 的锁（以调度器身份的连接持锁）：--once 跳过本轮，不产生效果；锁释放后再跑才处理"""
    s = SD.seed_expired_reservation(db)
    env = {**environ(db), "PATH": "/usr/bin:/bin", "PYTHONDONTWRITEBYTECODE": "1"}

    async def go():
        holder = await asyncpg.connect(**db.connect_kwargs(SD.SCHEDULER_ROLE))
        try:
            assert await holder.fetchval("SELECT pg_try_advisory_lock($1::bigint)", lock_key("meter-expire"))
            p = await asyncio.create_subprocess_exec(sys.executable, "-m", "scheduler", "--once", "meter-expire", cwd=str(SVC), env=env,
                                                     stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
            out, err = await asyncio.wait_for(p.communicate(), 120)
            return p.returncode, out.decode(), err.decode()
        finally:
            await holder.close()
    rc, out, err = asyncio.run(go())
    assert rc == 0, err
    assert json.loads(out)["outcome"] == "skipped_locked"
    assert q(db, f"SELECT state FROM platform.usage_reservation WHERE usage_id = '{s['usage']}'") == "reserved"
    p = subprocess.run([sys.executable, "-m", "scheduler", "--once", "meter-expire"], cwd=SVC, env=env, capture_output=True, text=True,
                       timeout=120)
    assert p.returncode == 0, p.stderr
    assert json.loads(p.stdout)["counts"]["expired"] >= 1
    assert q(db, f"SELECT state FROM platform.usage_reservation WHERE usage_id = '{s['usage']}'") == "expired"
