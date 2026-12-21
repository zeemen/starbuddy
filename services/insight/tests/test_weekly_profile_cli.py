"""周报命令行接上学情档案页编译（specs/profile-page-weekly-compile，方案 A）：python -m insight.jobs weekly 设了学习服务的地址与令牌，
就在每个学生生成周报前、按周报可见学科调一次学习服务 POST /internal/v1/profile-page/ensure（trigger = weekly，洞察服务令牌）；
没设时不编译、不发任何请求；输出 profile_pages 计数与 profile_pages_trigger（on / off）。
学习服务变量的口径与服务配置是同一个函数（service.config.learning_endpoint）：同设同不设、令牌 ≥ 32 字符、https 或本机回环，
staging 另收内网 IPv4 的 http；不合规一律退出码 2，连库之前就拒绝（test 环境也核对）。
学习服务用 httpx.MockTransport 接口桩（真实学习服务的端到端在 tests/test_kge04_db.py）。全部合成数据（规则 8）。"""
from __future__ import annotations

import asyncio
import json
import uuid

import httpx
import pytest

from insight import jobs_cli, profile_pages
from insight.policy import CONFIG_DIR, load_policy
from insight.service.config import LearningEndpointError, learning_endpoint
from pginsight import APP_ROLE, M, S1

TOKEN = "synthetic-insight-to-learning-weekly-cli-0001"


def _url(db, role: str) -> str:
    kw = db.connect_kwargs(role)
    return f"postgresql://{kw['user']}@/{kw['database']}?host={kw['host']}"


# ---------------------------------------------------------------- 共用口径（不连库）
@pytest.mark.parametrize("env, url, ok", [
    ("dev", "http://127.0.0.1:8788", True), ("dev", "http://localhost:8788/", True), ("dev", "http://[::1]:8788", True),
    ("dev", "https://learning.example.cn", True), ("test", "http://127.0.0.1", True), ("staging", "https://learning.example.cn", True),
    ("staging", "http://172.28.0.10:8788", True), ("staging", "http://10.0.0.5", True), ("staging", "http://192.168.1.20:8788/", True),
    ("dev", "http://172.28.0.10:8788", False), ("test", "http://10.0.0.5:8788", False),      # 内网 IPv4 的 http 只收 staging
    ("staging", "http://8.8.8.8:8788", False), ("staging", "http://learning:8788", False),   # 公网、主机名
    ("staging", "http://172.28.0.10:8788/x", False), ("dev", "http://127.0.0.1:8788/x", False),  # 带路径
    ("staging", "http://010.0.0.5", False), ("dev", "http://localhost.example.cn", False), ("dev", "ftp://127.0.0.1", False),
    ("dev", "http://127.0.0.1:8788\n", False),
])
def test_learning_endpoint_url_rules(env, url, ok):
    if ok:
        assert learning_endpoint(url, TOKEN, env) == (url.rstrip("/"), TOKEN)
    else:
        with pytest.raises(LearningEndpointError, match="INSIGHT_LEARNING_URL 必须是 https"):
            learning_endpoint(url, TOKEN, env)


# 安全审查 S1、S5（2026-12-21）：https 与 http 走同一套 urlsplit 严格核对——不许 userinfo、路径、查询、片段、空白与控制字符，
# 主机不能为空，端口 1–65535（回环 http 的端口也一样）。https 的主机不设白名单（待人确认）
BAD_SHAPES = ["https://127.0.0.1@evil.com", "https://user:pass@evil.com", "https://user@evil.com", "https://evil.com/path?q#f",
              "https://evil.com/path", "https://evil.com/?q", "https://evil.com?", "https://evil.com#", "https://evil.com#f",
              "https://evil.com\nX", "https://evil.com\tX", "https://evil.com\x00", "https:// evil", " https://evil.com", "https://",
              "https://:8443", "https://h:0", "https://h:65536", "https://h:99999", "https://h:", "https://h:+1", "https://h:1x",
              "HTTPS://evil.com", "Https://evil.com", "https:/evil.com", "https:evil.com", "https://evil.com\\@x",
              "http://127.0.0.1:0", "http://127.0.0.1:65536", "http://127.0.0.1:123456", "http://127.0.0.1@evil.com",
              "http://LOCALHOST", "http://localhost/x", "http://[::1]:8788/?", "https://[::1]:x"]
GOOD_SHAPES = ["https://host", "https://host:8443/", "https://learning.example.cn", "https://host:1", "https://host:65535",
               "https://[::1]", "http://127.0.0.1:8788", "http://localhost/", "http://[::1]:8788", "http://127.0.0.1:65535/"]


@pytest.mark.parametrize("env", ["dev", "test", "staging"])
@pytest.mark.parametrize("url", BAD_SHAPES)
def test_learning_endpoint_rejects_unsafe_shapes(env, url):
    with pytest.raises(LearningEndpointError, match="INSIGHT_LEARNING_URL 必须是 https"):
        learning_endpoint(url, TOKEN, env)


@pytest.mark.parametrize("env", ["dev", "test", "staging"])
@pytest.mark.parametrize("url", GOOD_SHAPES)
def test_learning_endpoint_accepts_normal_shapes(env, url):
    assert learning_endpoint(url, TOKEN, env) == (url.rstrip("/"), TOKEN)


@pytest.mark.parametrize("url", BAD_SHAPES + ["http://172.28.0.10:8788"])
def test_service_settings_reject_unsafe_shapes(url):
    """服务启动走同一个函数：服务口径同样收紧"""
    from insight.service.config import Settings
    from support import CREDS
    with pytest.raises(LearningEndpointError):
        Settings.from_env({"INSIGHT_ENV": "dev", "INSIGHT_DATABASE_URL": "postgresql://unused", "INSIGHT_TOKEN_BFF": CREDS["bff"],
                           "INSIGHT_LEARNING_URL": url, "INSIGHT_LEARNING_TOKEN": TOKEN})


def test_staging_private_http_shapes():
    assert learning_endpoint("http://172.28.0.10:8788/", TOKEN, "staging") == ("http://172.28.0.10:8788", TOKEN)
    for url in ("http://172.28.0.10:0", "http://172.28.0.10:70000", "http://user@172.28.0.10", "http://172.28.0.10/x",
                "http://172.28.0.10?x", "http://8.8.8.8", "http://172.028.0.10"):
        with pytest.raises(LearningEndpointError):
            learning_endpoint(url, TOKEN, "staging")


def test_learning_clients_repr_hides_token():
    """安全审查 S7：两个学习服务客户端的 repr 不带令牌（异常追踪、调试日志里打出对象时不泄露）"""
    from insight.dispute import LearningVerificationScheduler
    for obj in (profile_pages.LearningProfilePages("http://127.0.0.1:8788", TOKEN), LearningVerificationScheduler("http://127.0.0.1:8788", TOKEN)):
        assert TOKEN not in repr(obj) and TOKEN not in str(obj) and "127.0.0.1:8788" in repr(obj) and obj.token == TOKEN


def test_learning_endpoint_pairing_and_token_length():
    for env in ("dev", "test", "staging"):
        assert learning_endpoint(None, None, env) is None and learning_endpoint("", "", env) is None
        for url, tok in (("http://127.0.0.1:8788", ""), ("", TOKEN), (None, TOKEN)):
            with pytest.raises(LearningEndpointError, match="必须同时设置或同时不设"):
                learning_endpoint(url, tok, env)
        with pytest.raises(LearningEndpointError, match="少于 32 个字符"):
            learning_endpoint("http://127.0.0.1:8788", "t" * 31, env)
        assert learning_endpoint("http://127.0.0.1:8788", "t" * 32, env) == ("http://127.0.0.1:8788", "t" * 32)


@pytest.mark.parametrize("env", ["dev", "test", "staging"])
def test_service_settings_use_the_same_rule(env):
    """服务配置走同一个函数；另外保留“不能与调用方令牌相同”"""
    from insight.service.config import Settings
    from support import CREDS
    base = {"INSIGHT_ENV": env, "INSIGHT_DATABASE_URL": "postgresql://unused", "INSIGHT_TOKEN_BFF": CREDS["bff"]}
    for url in ("http://127.0.0.1:8788/", "https://learning.example.cn", "http://172.28.0.10:8788"):
        e = {**base, "INSIGHT_LEARNING_URL": url, "INSIGHT_LEARNING_TOKEN": TOKEN}
        try:
            want = learning_endpoint(url, TOKEN, env)
        except LearningEndpointError:
            with pytest.raises(LearningEndpointError):
                Settings.from_env(e)
            continue
        assert Settings.from_env(e).learning == want
    with pytest.raises(LearningEndpointError, match="不能与调用方令牌相同"):
        Settings.from_env({**base, "INSIGHT_LEARNING_URL": "https://learning.example.cn", "INSIGHT_LEARNING_TOKEN": CREDS["bff"]})


@pytest.fixture
def no_connect(monkeypatch):
    async def never(*_a, **_k):
        raise AssertionError("不应连库")
    import insight.store
    monkeypatch.setattr(insight.store, "create_pool", never)
    monkeypatch.setenv("INSIGHT_DATABASE_URL", "postgresql://u@localhost/x")


@pytest.mark.parametrize("env", ["test", "dev"])
@pytest.mark.parametrize("url, token, msg", [
    ("http://127.0.0.1:8788", "", "必须同时设置或同时不设"), ("", TOKEN, "必须同时设置或同时不设"),
    ("http://127.0.0.1:8788", "t" * 31, "少于 32 个字符"), ("http://10.0.0.5:8788", TOKEN, "必须是 https"),
    ("http://learning.example.cn:8788", TOKEN, "必须是 https"),
])
def test_weekly_learning_vars_checked_before_connect(env, url, token, msg, no_connect, monkeypatch, capsys):
    """只设一个、令牌过短、地址不合规：退出码 2，连库之前就拒绝；报错不带变量的值"""
    monkeypatch.setenv("INSIGHT_ENV", env)
    monkeypatch.setattr(jobs_cli, "_weekly_configs", lambda env: (object(), object()))  # 合成周报配置在 dev 不收：这里只看学习服务变量
    monkeypatch.setattr(jobs_cli, "load_policy", lambda *a, **k: object())
    monkeypatch.setenv("INSIGHT_LEARNING_URL", url)
    monkeypatch.setenv("INSIGHT_LEARNING_TOKEN", token)
    assert jobs_cli.main(["weekly"]) == 2
    err = capsys.readouterr().err
    assert msg in err and "Traceback" not in err and (not token or token not in err) and (not url or url not in err)


def test_profile_pages_factory(monkeypatch):
    """设了就构造 LearningProfilePages（地址去掉末尾 /、令牌原样）；没设返回 None；test 环境同样按变量决定（ensure 没有接口桩）"""
    for env in ("dev", "test"):
        monkeypatch.delenv("INSIGHT_LEARNING_URL", raising=False)
        monkeypatch.delenv("INSIGHT_LEARNING_TOKEN", raising=False)
        assert jobs_cli._profile_pages(env) is None
        monkeypatch.setenv("INSIGHT_LEARNING_URL", "http://127.0.0.1:8788/")
        monkeypatch.setenv("INSIGHT_LEARNING_TOKEN", TOKEN)
        t = jobs_cli._profile_pages(env)
        assert isinstance(t, profile_pages.LearningProfilePages) and (t.base_url, t.token) == ("http://127.0.0.1:8788", TOKEN)
    monkeypatch.setenv("INSIGHT_LEARNING_URL", "http://172.28.0.10:8788")
    with pytest.raises(jobs_cli.JobError):
        jobs_cli._profile_pages("dev")
    assert jobs_cli._profile_pages("staging").base_url == "http://172.28.0.10:8788"


@pytest.mark.anyio
async def test_weekly_output_reports_trigger(monkeypatch):
    """输出：profile_pages 取自 WeeklyRun，profile_pages_trigger 只在传了触发器时为 on；触发器原样传给 jobs.weekly_reports"""
    from insight import jobs, store_weekly
    from insight.store_weekly import WeeklyRun
    seen = []

    async def fake(store, week, policy, weekly, check, *, env=None, profile_pages=None):
        seen.append(profile_pages)
        return WeeklyRun(week, (), 0, (("ok", 2), ("failed", 1)))

    async def fine(store, week):
        return None
    monkeypatch.setattr(jobs, "weekly_reports", fake)
    monkeypatch.setattr(store_weekly, "check_week", fine)
    from datetime import date
    trig = object()
    on = await jobs_cli._weekly(object(), object(), "test", date(2026, 12, 7), object(), object(), object(), profile_pages=trig)
    off = await jobs_cli._weekly(object(), object(), "test", date(2026, 12, 7), object(), object(), object())
    assert seen == [trig, None]
    assert on["profile_pages"] == {"ok": 2, "failed": 1} and on["profile_pages_trigger"] == "on"
    assert off["profile_pages_trigger"] == "off" and jobs_cli.exit_code({**on, "outcomes": {"failed": 0}}) == 0


# ---------------------------------------------------------------- 库上：一次性 Postgres + 学习服务接口桩
class FakeLearning:
    """学习服务 ensure 的接口桩：记录每次请求（学生、学科、触发点、令牌），按 status 应答"""

    def __init__(self, status: int = 200) -> None:
        self.status = status
        self.calls: list[tuple[str, str, str, str, str]] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.calls.append((request.url.path, request.headers.get("authorization", ""), body["student_ref"], body["subject"], body["trigger"]))
        if self.status != 200:
            return httpx.Response(self.status, json={"error": {"code": "SYNTHETIC"}})
        return httpx.Response(200, json={"subject": body["subject"], "outcome": "compiled", "check_status": "passed",
                                         "compiled_at": None, "compiler_version": "syn"})


@pytest.fixture
def wired(monkeypatch):
    """把 jobs_cli 构造出来的 LearningProfilePages 接到接口桩上（构造本身不换：地址与令牌照样来自环境变量与共用核对）"""
    fake = FakeLearning()
    real = profile_pages.learning_profile_pages

    def build(learning):
        t = real(learning)
        if t is not None:
            t.transport = httpx.MockTransport(fake.handler)
        return t
    monkeypatch.setattr(profile_pages, "learning_profile_pages", build)
    return fake


def _seed_claims(db) -> None:
    """S1 的三条节点判断（数学，对学生与家长可见）：周报的候选；做法同调度器端到端的 _sync_claims"""
    from insight.claims import MasteryRow
    from insight.store import InsightStore, create_pool
    from pginsight import E
    from support import NODE_A, NODE_B, NODE_C, make_policy

    async def go():
        pool = await create_pool(**db.connect_kwargs(APP_ROLE))
        try:
            async with pool.acquire() as c:
                now = await c.fetchval("SELECT now()")
            rows = [MasteryRow(basis, S1, "aya", node, "apply", gate, 0.6, 0.5, tuple(E[j] for j in ev), "kge-mastery@0.1.0.syn", now)
                    for basis, node, gate, ev in ((M[0], NODE_A, "execute", (0, 1)), (M[1], NODE_B, "stable", (2, 3, 4)),
                                                  (M[2], NODE_C, "transfer", (5, 6)))]
            await InsightStore(pool).sync_mastery_claims(S1, rows, make_policy())
        finally:
            await pool.close()
    asyncio.run(go())


def _candidates(db) -> list[str]:
    from insight.store import InsightStore, create_pool
    from insight.store_weekly import students_with_claims

    async def go():
        pool = await create_pool(**db.connect_kwargs(APP_ROLE))
        try:
            return await students_with_claims(InsightStore(pool))
        finally:
            await pool.close()
    return asyncio.run(go())


def _env(db, monkeypatch, learning: bool) -> None:
    monkeypatch.setenv("INSIGHT_ENV", "test")
    monkeypatch.setenv("INSIGHT_DATABASE_URL", _url(db, APP_ROLE))
    for k in ("INSIGHT_POLICY", "INSIGHT_WEEKLY_POLICY", "INSIGHT_WEEKLY_CHECK"):
        monkeypatch.delenv(k, raising=False)
    if learning:
        monkeypatch.setenv("INSIGHT_LEARNING_URL", "http://127.0.0.1:8788/")
        monkeypatch.setenv("INSIGHT_LEARNING_TOKEN", TOKEN)
    else:
        monkeypatch.delenv("INSIGHT_LEARNING_URL", raising=False)
        monkeypatch.delenv("INSIGHT_LEARNING_TOKEN", raising=False)


def test_weekly_compiles_profile_pages_per_student_and_subject(insightdb, wired, monkeypatch, capsys):
    """配了学习服务：每个候选学生、每个周报可见学科恰好调一次 ensure（trigger = weekly，洞察服务令牌）；计数与 on；
    输出只有计数（没有学生 ID、地址与令牌）"""
    _seed_claims(insightdb)
    students = _candidates(insightdb)
    assert S1 in students, "夹具：S1 是周报候选"
    subjects = sorted(s for s in load_policy(CONFIG_DIR / "claims.synthetic.json", env="test").visible_subjects
                      if s in profile_pages.SUBJECTS)
    assert subjects, "夹具：至少一个可见学科"
    _env(insightdb, monkeypatch, learning=True)
    assert jobs_cli.main(["weekly"]) == 0
    out_text = capsys.readouterr().out
    out = json.loads(out_text)
    want = sorted((s, subj) for s in students for subj in subjects)
    assert sorted((c[2], c[3]) for c in wired.calls) == want                       # 每生每科一次，不多不少
    assert {(c[0], c[1], c[4]) for c in wired.calls} == {("/internal/v1/profile-page/ensure", f"Bearer {TOKEN}", "weekly")}
    assert out["profile_pages"] == {"ok": len(want), "failed": 0} and out["profile_pages_trigger"] == "on"
    assert TOKEN not in out_text and "8788" not in out_text and S1 not in out_text and len(out_text.splitlines()) == 1


def test_weekly_compile_failures_do_not_block(insightdb, wired, monkeypatch, capsys):
    """学习服务失败（500）：只计 failed，周报照常、退出码不变"""
    _seed_claims(insightdb)
    wired.status = 500
    _env(insightdb, monkeypatch, learning=True)
    assert jobs_cli.main(["weekly"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["profile_pages"]["ok"] == 0 and out["profile_pages"]["failed"] == len(wired.calls) >= 1
    assert out["profile_pages_trigger"] == "on" and out["outcomes"]["failed"] == 0


def test_weekly_without_learning_is_off_and_sends_nothing(insightdb, wired, monkeypatch, capsys):
    """没设学习服务：不编译、一个请求都不发（test 环境也一样：ensure 没有接口桩，不去连任何地址），profile_pages_trigger = off"""
    _seed_claims(insightdb)
    _env(insightdb, monkeypatch, learning=False)
    assert jobs_cli.main(["weekly"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert wired.calls == [] and out["profile_pages"] == {"ok": 0, "failed": 0} and out["profile_pages_trigger"] == "off"
    assert out["students"] >= 1


def test_weekly_learning_vars_reach_child_process(insightdb):
    """真实子进程：地址不合规时退出码 2（连库前），合规但学习服务连不上时只计 failed、周报照常（不阻塞）"""
    import os
    import subprocess
    import sys
    from pathlib import Path
    svc = Path(__file__).resolve().parents[1]
    base = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "PYTHONDONTWRITEBYTECODE": "1", "INSIGHT_ENV": "test",
            "INSIGHT_DATABASE_URL": _url(insightdb, APP_ROLE), "INSIGHT_LEARNING_TOKEN": TOKEN}

    def run(url: str) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, "-m", "insight.jobs", "weekly"], cwd=svc, capture_output=True, text=True,
                              env={**base, "INSIGHT_LEARNING_URL": url}, timeout=120)
    _seed_claims(insightdb)
    bad = run("http://10.0.0.5:8788")
    assert bad.returncode == 2 and "INSIGHT_LEARNING_URL" in bad.stderr and bad.stdout == "" and TOKEN not in bad.stderr
    # 本机回环上没有监听的端口：连接被拒，只计 failed
    import socket
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    p = run(f"http://127.0.0.1:{port}")
    assert p.returncode == 0, p.stderr
    out = json.loads(p.stdout)
    assert out["profile_pages_trigger"] == "on" and out["profile_pages"]["ok"] == 0 and out["profile_pages"]["failed"] >= 1
    assert TOKEN not in p.stdout + p.stderr and str(uuid.UUID(S1)) not in p.stdout
