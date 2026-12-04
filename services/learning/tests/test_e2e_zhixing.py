"""端到端（ADP-道法-01 验收）：学习服务 → 知行适配器（真实 HTTP 进程）→ 学习服务内部模型路由接口（假供应商）→ 平台库。

一道合成道法主观题逐点判分并写入平台：带 evidence_ids、confidence（主观维 ≤ 0.5）、真实 model_version、human_review_required。
适配器只知道路由接口的地址与令牌，不持有任何供应商信息。路由接口用 uvicorn 在本机回环上单独起一个实例（不进 lifespan），
模型路由注入 test 环境的假供应商，按作答原文返回预设的逐点判定 JSON。没有 node 或没装知行依赖时跳过（LEARNING_TEST_STRICT=1 时失败）。
全部合成数据（规则 8）。
"""
from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import threading
import time
import uuid
from pathlib import Path

import httpx
import pytest
import uvicorn

from conftest import CREDENTIAL, counts
from conftest import settings as make_settings
from learning.app import create_app
from learning.config import AdapterTarget
from review_loop import close_loop, console
from learning.model_router import DEFAULT_PATH, FakeProvider, MemorySink, ModelRouter, ProviderReply, Usage, load

ZX = Path(__file__).resolve().parents[3] / "adapters/zhixing"
ZX_ADAPTER = "synthetic-learning-to-zhixing-credential-01"
ZX_ROUTE = "synthetic-zhixing-to-learning-route-token-1"
ANSWER = "居民参与民主决策，体现了居民自治。"  # 合成作答：p1 核心术语、p2 可接受表述、p3 没有
CV = {"region": "nanjing", "exam_year": 2027, "grade": 9, "textbook_version": "bubian-2024", "subject": "zhixing", "content_version": "0.1.0"}


def _missing() -> str | None:
    if not shutil.which("node"):
        return "没有 node"
    if not (ZX / "node_modules/ajv").exists():
        return "没有安装知行适配器依赖（cd adapters/zhixing && npm ci）"
    return None


def _port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _span(text: str) -> tuple[int, int]:
    i = ANSWER.find(text)
    assert i >= 0
    return i, i + len(text)


def scripted_points() -> str:
    """假供应商的“模型输出”：只在作答原文里指证据位置，不含自由文本"""
    p1, p2 = _span("参与民主决策"), _span("居民自治")
    return json.dumps({"points": [
        {"point_id": "p1", "judgment": "full", "score_awarded": 2, "evidence_start": p1[0], "evidence_end": p1[1], "attribution": "none"},
        {"point_id": "p2", "judgment": "partial", "score_awarded": 1, "evidence_start": p2[0], "evidence_end": p2[1], "attribution": "zhuanhua_cuo"},
        {"point_id": "p3", "judgment": "miss", "score_awarded": 0, "evidence_start": None, "evidence_end": None, "attribution": "shenti_cuo"},
    ]}, ensure_ascii=False)


class _Server(uvicorn.Server):
    def install_signal_handlers(self) -> None:  # 在线程里跑
        pass


@pytest.fixture(scope="module")
def route_endpoint():
    """学习服务内部路由接口：单独实例，只用它的 /internal/v1/model/route；模型路由是 test 环境的假供应商"""
    cfg = load(DEFAULT_PATH, "test")
    seen: list[dict] = []

    async def grader(target, messages, key):
        seen.append({"api_name": target.api_name, "user": messages[-1]["content"]})
        return ProviderReply(output=scripted_points(), usage=Usage(100, 50), reported_model=target.api_name)

    router = ModelRouter(cfg, {v: FakeProvider(cfg.vendors[v], grader) for v in cfg.vendors}, sink=MemorySink())
    app = create_app(make_settings(route_clients={"zhixing": ZX_ROUTE}), model_router=router)
    port = _port()
    server = _Server(uvicorn.Config(app, host="127.0.0.1", port=port, lifespan="off", log_level="warning"))
    t = threading.Thread(target=server.run, daemon=True)
    t.start()
    deadline = time.time() + 10
    while not server.started:
        if time.time() > deadline:
            pytest.fail("路由接口没有启动")
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port}", seen
    server.should_exit = True
    t.join(timeout=10)


@pytest.fixture(scope="module")
def zhixing_adapter(pg, route_endpoint):
    why = _missing()
    if why:
        if os.environ.get("LEARNING_TEST_STRICT") == "1":
            pytest.fail(why)
        pytest.skip(why)
    sql = subprocess.run(["node", "--no-warnings", "../../tools/content-register/zhixing.ts"], cwd=ZX, check=True, capture_output=True).stdout
    pg.psql(sql.decode())
    port = _port()
    env = {"PATH": os.environ["PATH"], "ZHIXING_ADAPTER_SERVICE_TOKEN": ZX_ADAPTER, "PORT": str(port),
           "ZHIXING_ROUTE_URL": route_endpoint[0], "ZHIXING_ROUTE_TOKEN": ZX_ROUTE,
           "ZHIXING_CONTRACT_VERSION": "1.0.0"}  # 1.0.0 已签字：适配器不需候选版开关
    proc = subprocess.Popen(["node", "--no-warnings", "src/main.ts"], cwd=ZX, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    deadline = time.time() + 20
    while True:
        try:
            ok = httpx.get(f"http://127.0.0.1:{port}/plugin/v0/capabilities", headers={"authorization": f"Bearer {ZX_ADAPTER}"}).status_code == 200
        except httpx.TransportError:
            ok = False
        if ok:
            break
        if time.time() > deadline:
            proc.kill()
            pytest.fail("知行适配器没有启动")
        time.sleep(0.2)
    yield f"http://127.0.0.1:{port}", env
    proc.terminate()
    proc.wait(timeout=10)


@pytest.fixture(autouse=True)
def _no_candidate_switch(monkeypatch):
    # 插件契约 1.0.0、learning-internal v1 都已签字（LT-04 删除了 LEARNING_INTERNAL_V1）：候选版开关关着；计量记录由 conftest 代建
    monkeypatch.delenv("STARBUDDY_ALLOW_CANDIDATE_CONTRACT", raising=False)


@pytest.fixture
async def e2e_api(pools, zhixing_adapter):
    app_pool, _ = pools
    app = create_app(make_settings(adapters={"zhixing": AdapterTarget(zhixing_adapter[0], ZX_ADAPTER)}), pool=app_pool)
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://learning.test") as c:
            c.headers["authorization"] = f"Bearer {CREDENTIAL}"
            yield c


def zx_grade(student: str) -> dict:
    return {"request": {
        "context": {"request_id": str(uuid.uuid4()), "contract_version": "1.0.0", "subject": "zhixing", "student_ref": student,
                    "data_class": "L2", "usage_id": str(uuid.uuid4()), "idempotency_key": str(uuid.uuid4()), "content_version": dict(CV)},
        "attempt": {"attempt_id": str(uuid.uuid4()), "item_ref": "zhixing:synthetic-m3-01", "occurred_at": "2026-10-08T19:30:00+08:00",
                    "response": {"text": ANSWER}, "elapsed_sec": 300, "hint_level_used": 0},
        "rubric_version": "zhixing-synthetic@0.1.0"}, "ingest": {"channel": "keypad"}}


async def test_zhixing_subjective_item_graded_point_by_point_and_written(e2e_api, pools, student, route_endpoint, pg):
    _, admin = pools
    r = await e2e_api.post("/internal/v1/grade", json=zx_grade(student))
    assert r.status_code == 200, r.text
    s = r.json()
    assert s["subject"] == "zhixing" and s["human_review_required"] is True and s["semantics"] == "practice"
    assert s["evidence_ids"] and s["verdict"] in ("partial", "needs_review")
    n = await counts(admin, student)
    assert n["grade_result"] == 1 and n["grade_dimension"] >= 1 and n["evidence_event"] >= 1
    async with admin.acquire() as c:
        g = await c.fetchrow("SELECT model_version::text, rubric_version::text, human_review_required FROM platform.grade_result WHERE id = $1::uuid",
                             s["grade_result_id"])
        assert g["model_version"] == "model:fake-a/fake-reasoner@2026-09-01", "真实快照名来自模型路由，不是 routed"
        assert g["rubric_version"] == "zhixing-synthetic@0.1.0" and g["human_review_required"]
        dims = await c.fetch("SELECT judged_by::text, subjective, confidence FROM platform.grade_dimension WHERE grade_result_id = $1::uuid",
                             s["grade_result_id"])
        assert dims and all(d["judged_by"] == "rubric_model" and d["subjective"] and d["confidence"] <= 0.5 for d in dims)
        ev = await c.fetch("SELECT evidence_id::text FROM platform.evidence_event WHERE student_id = $1::uuid", student)
        assert {e["evidence_id"] for e in ev} == set(s["evidence_ids"])
    # 模型调用确实经学习服务的路由接口（T2 判分 Prompt 里带着作答原文），适配器没有别的出口
    assert route_endpoint[1] and ANSWER in route_endpoint[1][-1]["user"]
    # 统一复核队列闭环（冲刺 2-G）：主观维一律进队，staff 经审核台领取、结案；队列与详情不带作答原文
    async with console(pg) as client:
        done = await close_loop(client, source_id=s["grade_result_id"], student_id=student, subject="zhixing",
                                expect_reasons={"subjective_dimension"}, code="regrade_required")
        assert ANSWER not in str(done)


def test_adapter_env_has_no_vendor_config(zhixing_adapter):
    env = zhixing_adapter[1]
    assert not any(k.startswith("MODEL_") or "API_KEY" in k for k in env), "适配器进程不持有任何供应商地址或 Key"


# ---------- 过程诊断（mode = process，specs/zhixing-process-diagnose） ----------
PROCESS_ALGO = "zhixing-process-diag@0.1.0"


def zx_process(student: str, attempt: dict, **extra) -> dict:
    """对已判分的那道作答做过程诊断：作答原样带上（含平台的 attempt_id），既往证据由学习服务从库里取"""
    request = {"context": {"request_id": str(uuid.uuid4()), "contract_version": "1.0.0", "subject": "zhixing", "student_ref": student,
                           "data_class": "L2", "usage_id": str(uuid.uuid4()), "idempotency_key": str(uuid.uuid4()),
                           "content_version": dict(CV)},
               "mode": "process", "attempts": [dict(attempt)], **extra}
    return {"request": request, "ingest": {"channel": "keypad"}}


async def _graded(api, student: str) -> tuple[dict, dict]:
    body = zx_grade(student)
    r = await api.post("/internal/v1/grade", json=body)
    assert r.status_code == 200, r.text
    return body["request"]["attempt"], r.json()


async def _process_rows(admin, student: str) -> tuple[list, list, str]:
    async with admin.acquire() as c:
        obs = await c.fetch("""SELECT skill_local_id, outcome, algorithm_version, evidence_ids::text[] AS ids, source_request_id::text
                                 FROM platform.skill_observation WHERE student_id = $1::uuid AND algorithm_version = $2""",
                            student, PROCESS_ALGO)
        spans = await c.fetch("""SELECT evidence_id::text FROM platform.evidence_event
                                  WHERE student_id = $1::uuid AND kind = 'scoring_point_span'""", student)
        resp = await c.fetchval("SELECT response_evidence_id::text FROM platform.attempt WHERE student_id = $1::uuid", student)
    return obs, [s["evidence_id"] for s in spans], resp


async def test_process_diagnose_writes_observations_on_recorded_attempt(e2e_api, pools, student):
    _, admin = pools
    attempt, graded = await _graded(e2e_api, student)
    before = await counts(admin, student)
    body = zx_process(student, attempt)
    r = await e2e_api.post("/internal/v1/diagnose", json=body)
    assert r.status_code == 200, r.text
    s = r.json()
    assert s["method"] == "diagnose" and s["attempt_ids"] == [attempt["attempt_id"]]
    assert s["human_review_required"] is True and s["learner_model_updated"] is True and s["observation_count"] >= 1
    after = await counts(admin, student)
    # 引用已有作答：不新建作答行，作答证据与判分时那条相同、不重复写；只多了观察
    assert after["attempt"] == before["attempt"] == 1 and after["evidence_event"] == before["evidence_event"]
    assert after["grade_result"] == before["grade_result"] and after["skill_observation"] == before["skill_observation"] + s["observation_count"]
    obs, spans, resp = await _process_rows(admin, student)
    assert len(obs) == s["observation_count"] and spans
    assert s["evidence_ids"] == [resp]
    async with admin.acquire() as c:
        method = await c.fetchval("SELECT method FROM platform.ingest_request WHERE idempotency_key = $1",
                                  body["request"]["context"]["idempotency_key"])
    assert method == "diagnose"
    hit = set()
    for o in obs:
        assert resp in o["ids"], "每条观察都指向判分时落库的作答证据"
        assert set(o["ids"]) <= {resp, *spans}, "观察只引用库里本学生的证据"
        hit.update(set(o["ids"]) & set(spans))
        assert o["outcome"] in ("partial", "inconclusive")
    assert hit, "采分点片段由学习服务从库里取来，命中的节点引用了它们"
    # 同一幂等键重试：重放，不再写
    again = await e2e_api.post("/internal/v1/diagnose", json=body)
    assert again.status_code == 200 and again.json() == s
    assert await counts(admin, student) == after


NOT_RECORDED = "process diagnose attempts must be this student's recorded attempts in this subject"
DIFFERS = "process diagnose attempt differs from the recorded attempt"
EXPECT = {
    "调用方自带既往证据": (422, "process diagnose takes no prior_evidence; the platform supplies it"),
    "没有 attempt_id": (400, "request does not match the contract"),  # v1.0 作答必带 attempt_id；学习服务另有同样的检查
    "作答不存在": (422, NOT_RECORDED),
    "原文对不上": (422, DIFFERS),
    "时间对不上": (422, DIFFERS),
    "提示等级对不上": (422, DIFFERS),
    "别的学生": (422, NOT_RECORDED),
    "C 级作答": (422, "prior_evidence cites level C evidence, which does not enter the learner model"),
}


async def test_process_diagnose_rejects_unrecorded_or_altered_attempts(e2e_api, pools, student):
    _, admin = pools
    attempt, _ = await _graded(e2e_api, student)
    other = str(uuid.uuid4())
    async with admin.acquire() as c:  # 另一名合成学生（同一家庭外）：作答不是 ta 的
        acct, guardian, household = (str(uuid.uuid4()) for _ in range(3))
        await c.execute("INSERT INTO platform.account (id, kind) VALUES ($1::uuid, 'guardian'), ($2::uuid, 'student')", guardian, acct)
        await c.execute("INSERT INTO platform.household (id, created_by_account) VALUES ($1::uuid, $2::uuid)", household, guardian)
        await c.execute("""INSERT INTO platform.student_profile (id, account_id, household_id, grade, region, textbook_version, birth_year_month)
                           VALUES ($1::uuid, $2::uuid, $3::uuid, 9, 'nanjing', 'suke-2024', '2012-03-01')""", other, acct, household)
        from conftest import grant_consents
        await grant_consents(c, other, guardian)
    before = await counts(admin, student)
    no_id = {k: v for k, v in attempt.items() if k != "attempt_id"}
    cases = {
        "调用方自带既往证据": zx_process(student, attempt, prior_evidence=[]),
        "没有 attempt_id": zx_process(student, no_id),
        "作答不存在": zx_process(student, {**attempt, "attempt_id": str(uuid.uuid4())}),
        "原文对不上": zx_process(student, {**attempt, "response": {"text": ANSWER + "补一句"}}),
        "时间对不上": zx_process(student, {**attempt, "occurred_at": "2026-10-08T19:31:00+08:00"}),
        "提示等级对不上": zx_process(student, {**attempt, "hint_level_used": 1}),
        "别的学生": zx_process(other, attempt),
    }
    # 申诉重判的作答是 C 级：不进学习者模型，过程诊断也不能经它进入
    appeal = zx_grade(student)
    appeal["request"]["attempt"] |= {"attempt_id": str(uuid.uuid4()), "occurred_at": "2026-10-08T20:30:00+08:00"}
    appeal["request"]["appeal"] = True
    ra = await e2e_api.post("/internal/v1/grade", json=appeal)
    assert ra.status_code == 200, ra.text
    before = await counts(admin, student)
    cases["C 级作答"] = zx_process(student, appeal["request"]["attempt"])
    for name, body in cases.items():
        r = await e2e_api.post("/internal/v1/diagnose", json=body)
        assert (r.status_code, r.json()["title"]) == EXPECT[name], (name, r.status_code, r.text)
        async with admin.acquire() as c:
            assert not await c.fetchval("SELECT 1 FROM platform.ingest_request WHERE idempotency_key = $1",
                                        body["request"]["context"]["idempotency_key"]), name
    assert await counts(admin, student) == before
    assert (await counts(admin, other))["skill_observation"] == 0


async def test_zhixing_intake_passes_adapter_mode_error_through(e2e_api, pools, student):
    """适配器不支持的诊断模式：学习服务照现有转发（422 UPSTREAM_REJECTED，原错误码在 upstream_code），不落库。
    知行只支持 process，所以对它发 intake；阿鸦、文砺收到 process 时走的是同一条转发。"""
    _, admin = pools
    attempt, _ = await _graded(e2e_api, student)
    before = await counts(admin, student)
    body = zx_process(student, {**attempt, "attempt_id": str(uuid.uuid4()), "occurred_at": "2026-10-08T20:00:00+08:00"})
    body["request"]["mode"] = "intake"
    r = await e2e_api.post("/internal/v1/diagnose", json=body)
    assert r.status_code == 422, r.text
    assert r.json()["code"] == "UPSTREAM_REJECTED" and r.json()["upstream_code"] == "MODE_NOT_SUPPORTED"
    assert await counts(admin, student) == before


@pytest.mark.real_meter
async def test_process_diagnose_checks_metering_like_other_diagnoses(e2e_api, pools, student):
    from conftest import meter_row
    _, admin = pools
    grade = zx_grade(student)
    gctx = grade["request"]["context"]
    await meter_row(admin, usage_id=gctx["usage_id"], key=gctx["idempotency_key"], student=student, method="grade")
    assert (await e2e_api.post("/internal/v1/grade", json=grade)).status_code == 200
    body = zx_process(student, grade["request"]["attempt"])
    ctx = body["request"]["context"]
    before = await counts(admin, student)
    r = await e2e_api.post("/internal/v1/diagnose", json=body)
    assert r.status_code == 409 and r.json()["code"] == "IDEMPOTENCY_KEY_SEALED", r.text
    assert await counts(admin, student) == before
    body2 = zx_process(student, grade["request"]["attempt"])
    ctx = body2["request"]["context"]
    await meter_row(admin, usage_id=ctx["usage_id"], key=ctx["idempotency_key"], student=student, method="diagnose")
    r = await e2e_api.post("/internal/v1/diagnose", json=body2)
    assert r.status_code == 200, r.text


# ---------- 再练、复测判分后接着跑过程诊断（specs/zhixing-process-diagnose-trigger） ----------
from contextlib import asynccontextmanager  # noqa: E402

from learning import meter as METER  # noqa: E402
from learning import process_after as PAF  # noqa: E402
from learning.service import IngestService  # noqa: E402


def zx_counted_grade(student: str, purpose: str = "practice") -> dict:
    """与再练、复测同一写法的判分信封：进程内、按题库自练计次核对、用途由服务端写入、时间是 UTC 的 isoformat"""
    b = zx_grade(student)
    b["request"]["attempt"]["occurred_at"] = "2026-10-08T11:30:00+00:00"
    b["ingest"] = {"channel": "keypad", "purpose": purpose}
    return b


@asynccontextmanager
async def in_process(pools, zhixing_adapter, *, on: bool = True, budget: float = 3.0):
    app_pool, _ = pools
    async with httpx.AsyncClient() as client:
        yield IngestService(make_settings(adapters={"zhixing": AdapterTarget(zhixing_adapter[0], ZX_ADAPTER)},
                                          process_diagnose_after_grade=on, process_diagnose_budget_seconds=budget), app_pool, client)


async def _ingest_row(admin, key: str):
    async with admin.acquire() as c:
        return await c.fetchrow("SELECT method, status FROM platform.ingest_request WHERE idempotency_key = $1", key)


@pytest.mark.parametrize("purpose", ["practice", "retest"])
async def test_after_grade_runs_process_diagnose_on_that_answer(pools, zhixing_adapter, student, purpose):
    _, admin = pools
    g = zx_counted_grade(student, purpose)
    pkey = PAF.process_key(g["request"]["context"]["idempotency_key"])
    async with in_process(pools, zhixing_adapter) as svc:
        summary, replayed = await svc.ingest("grade", g, "1.0.0", meter=METER.COUNTED)
        assert not replayed
        before = await counts(admin, student)
        assert await PAF.after_grade(svc, g, summary, grade_basis=METER.COUNTED) == "ok"
        after = await counts(admin, student)
        # 引用这道作答：不新建作答行、不新增证据，只多了观察
        assert after["attempt"] == before["attempt"] == 1 and after["evidence_event"] == before["evidence_event"]
        assert after["grade_result"] == before["grade_result"] and after["skill_observation"] > before["skill_observation"]
        obs, spans, resp = await _process_rows(admin, student)
        assert obs and spans and all(resp in o["ids"] and set(o["ids"]) <= {resp, *spans} for o in obs)
        assert len({o["source_request_id"] for o in obs}) == 1 and obs[0]["source_request_id"] != g["request"]["context"]["request_id"]
        assert tuple(await _ingest_row(admin, pkey)) == ("diagnose", "succeeded")
        # 同一作答重放（BFF 用同一张票据、同一个键重试）：判分与过程诊断都回放，不再写
        again, replayed = await svc.ingest("grade", g, "1.0.0", meter=METER.COUNTED)
        assert replayed and again == summary
        assert await PAF.after_grade(svc, g, again, grade_basis=METER.COUNTED) == "dedup"
        assert await counts(admin, student) == after


async def test_after_grade_switch_off_runs_nothing(pools, zhixing_adapter, student):
    _, admin = pools
    g = zx_counted_grade(student)
    async with in_process(pools, zhixing_adapter, on=False) as svc:
        summary, _ = await svc.ingest("grade", g, "1.0.0", meter=METER.COUNTED)
        before = await counts(admin, student)
        assert await PAF.after_grade(svc, g, summary, grade_basis=METER.COUNTED) is None
    assert await counts(admin, student) == before
    assert await _ingest_row(admin, PAF.process_key(g["request"]["context"]["idempotency_key"])) is None


async def test_after_grade_failures_write_nothing_and_do_not_raise(pools, zhixing_adapter, student):
    """超时与平台拒收都只返回结果编码：观察一条不写（作答已落库，不受影响）"""
    _, admin = pools
    g = zx_counted_grade(student)
    async with in_process(pools, zhixing_adapter, budget=0.001) as svc:
        summary, _ = await svc.ingest("grade", g, "1.0.0", meter=METER.COUNTED)
        before = await counts(admin, student)
        assert await PAF.after_grade(svc, g, summary, grade_basis=METER.COUNTED) == "timeout"
    assert (await counts(admin, student))["skill_observation"] == before["skill_observation"]
    async with in_process(pools, zhixing_adapter) as svc:
        altered = json.loads(json.dumps(g))
        altered["request"]["attempt"]["response"]["text"] = ANSWER + "补一句"   # 与库里那次作答对不上：422
        altered["request"]["context"]["idempotency_key"] = str(uuid.uuid4())
        assert await PAF.after_grade(svc, altered, summary, grade_basis=METER.COUNTED) == "error"
    assert (await counts(admin, student))["skill_observation"] == before["skill_observation"]


@pytest.mark.real_meter
async def test_after_grade_rides_on_the_answer_count(pools, zhixing_adapter, student):
    """真实计量核对：只有判分那次的自练计次（counted），过程诊断自己没有任何计量记录，照样写入；
    判分那次的计次对不上（信封里换了 usage_id）就 409，一条不写"""
    from conftest import meter_row
    _, admin = pools
    graded = []
    async with in_process(pools, zhixing_adapter) as svc:
        for minute in ("11:30", "11:40"):
            g = zx_counted_grade(student)
            g["request"]["attempt"]["occurred_at"] = f"2026-10-08T{minute}:00+00:00"
            gctx = g["request"]["context"]
            await meter_row(admin, usage_id=gctx["usage_id"], key=gctx["idempotency_key"], student=student, state="counted")
            graded.append((g, (await svc.ingest("grade", g, "1.0.0", meter=METER.COUNTED))[0]))
        before = await counts(admin, student)
        (g1, s1), (g2, s2) = graded
        other = json.loads(json.dumps(g2))
        other["request"]["context"]["usage_id"] = str(uuid.uuid4())
        assert await PAF.after_grade(svc, other, s2, grade_basis=METER.COUNTED) == "error"
        assert await counts(admin, student) == before
        assert tuple(await _ingest_row(admin, PAF.process_key(g2["request"]["context"]["idempotency_key"]))) == ("diagnose", "failed")
        assert await PAF.after_grade(svc, g1, s1, grade_basis=METER.COUNTED) == "ok"
    assert (await counts(admin, student))["skill_observation"] > before["skill_observation"]


@pytest.mark.real_meter
async def test_after_grade_rides_on_the_subjective_reservation(pools, zhixing_adapter, student):
    """简答作答（specs/zhixing-process-diagnose-subjective-meter）：判分按 AI 预留（SUBJECTIVE）放行，过程诊断跟着判分口径走——
    判分时预留中（BFF 还没结算）照样写入；BFF 结算后同一作答重放，过程诊断回放、不再写；
    结算后才第一次跑到过程诊断的（上一次没写成）在 settled 上写入；预留已过期的 409，一条不写。
    同一笔预留按客观题口径（COUNTED）核对仍 409：这正是修之前的样子"""
    from conftest import meter_row
    _, admin = pools

    async def graded(svc, minute: str) -> tuple[dict, dict]:
        g = zx_counted_grade(student)
        g["request"]["attempt"]["occurred_at"] = f"2026-10-08T{minute}:00+00:00"
        gctx = g["request"]["context"]
        await meter_row(admin, usage_id=gctx["usage_id"], key=gctx["idempotency_key"], student=student, state="reserved")
        summary, replayed = await svc.ingest("grade", g, "1.0.0", meter=METER.SUBJECTIVE)
        assert not replayed
        return g, summary

    async def set_state(g: dict, state: str) -> None:
        async with admin.acquire() as c:
            await c.execute("SELECT learningtest.set_reservation($1::uuid, $2)", g["request"]["context"]["usage_id"], state)

    async with in_process(pools, zhixing_adapter) as svc:
        # 1. 预留中：按客观题口径核对 409（修之前的样子）；按判分口径写入；结算后重放，判分与过程诊断都回放
        g1, s1 = await graded(svc, "11:30")
        before = await counts(admin, student)
        assert await PAF.after_grade(svc, g1, s1, grade_basis=METER.COUNTED) == "error"
        assert await counts(admin, student) == before
        assert await PAF.after_grade(svc, g1, s1, grade_basis=METER.SUBJECTIVE) == "ok"
        after = await counts(admin, student)
        assert after["skill_observation"] > before["skill_observation"] and after["attempt"] == before["attempt"]
        pkey1 = PAF.process_key(g1["request"]["context"]["idempotency_key"])
        assert tuple(await _ingest_row(admin, pkey1)) == ("diagnose", "succeeded")
        await set_state(g1, "settled")
        again, replayed = await svc.ingest("grade", g1, "1.0.0", meter=METER.SUBJECTIVE)
        assert replayed and again == s1
        assert await PAF.after_grade(svc, g1, again, grade_basis=METER.SUBJECTIVE) == "dedup"
        assert await counts(admin, student) == after
        # 2. 结算之后才第一次跑到过程诊断（上一次没写成）：settled 放行
        g2, s2 = await graded(svc, "11:40")
        await set_state(g2, "settled")
        mid = await counts(admin, student)
        assert await PAF.after_grade(svc, g2, s2, grade_basis=METER.SUBJECTIVE) == "ok"
        assert (await counts(admin, student))["skill_observation"] > mid["skill_observation"]
        # 3. 预留已过期：409，一条不写
        g3, s3 = await graded(svc, "11:50")
        await set_state(g3, "expired")
        mid = await counts(admin, student)
        assert await PAF.after_grade(svc, g3, s3, grade_basis=METER.SUBJECTIVE) == "error"
        assert await counts(admin, student) == mid
        assert tuple(await _ingest_row(admin, PAF.process_key(g3["request"]["context"]["idempotency_key"]))) == ("diagnose", "failed")
