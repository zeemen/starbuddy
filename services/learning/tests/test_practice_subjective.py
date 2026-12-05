"""道法简答进再练与复测（specs/zhixing-practice-subjective PR 1，第八节验收）：库上端到端，一次性 Postgres。

本模块独占一个一次性 Postgres：合成道法地图（MORAL.SYP.*）、合成题目族与合成简答题（SYNP-01xx，合成题面里标 model_rubric、带 max_length）。
知识服务与知行适配器是按契约形状应答的假服务（沿用 tests/test_practice_service.py 的 Fakes，换成道法的题）：适配器的 grade 照道法简答
返回模型按 Rubric 的判分（主观维度，一律待复核）。复核以 upheld 结案经真实的 take / resolve_review_task（合成教研人员），
替代判分经真实的 review_replace（PR #91）。计量：缺省由 conftest 按核对依据代建；real_meter 用例自己写记录，测真实核对。
覆盖：
- 开关打开：道法错题 → next 出简答（带 max_length）→ 文本作答待复核、条目等复核、next 409 → upheld + review-replace → 下一轮 / 闭环；
- 作答校验：空白、超长、选择题形状、多余键一律 422，不调适配器、不落库；
- 计量：简答作答只认 AI 资源的预留（预留中），没有预留或只有自练计次都 409；
- 开关关着：道法条目照旧 unavailable / no_objective_candidate，不出简答；
- 复测：道法复测任务同样出简答、收文本、等复核；
- 判分后的过程诊断（开关打开）跟着判分口径走：简答认这道作答的预留（预留中、结算后重放都放行）。
全部合成数据（规则 8）。
"""
from __future__ import annotations

import json
import uuid
from dataclasses import replace

import asyncpg
import httpx
import pytest

from conftest import ADAPTER_CREDENTIAL, FIXTURE_SQL, SESSION_CREDENTIAL, WRITE_AUTH, _evidence, grade_body, meter_row, register_admin, \
    to_v1_body, unregister_admin
from learning import review_replace as RR
from learning.app import create_app
from learning.config import AdapterTarget
from learning.practice import config as PC
from pgharness import LOGIN_ROLE, EphemeralPG
from test_practice_service import (KNOWLEDGE, Api, Fakes, OFFSET, capture_practice_service, candidate_contract, clock,  # noqa: F401
                                   new_student, practice_settings, reset_clock)
from test_review_replace import regrade, resolve

pytestmark = pytest.mark.filterwarnings("ignore::DeprecationWarning")

ZPV = "5b8e1c52-0000-4000-8000-0000000d0001"
ZCVP = "e0000000-0000-4000-8000-0000000d00e1"
ZCV = {"region": "nanjing", "exam_year": 2027, "grade": 9, "textbook_version": "synp-2024", "subject": "zhixing", "content_version": "0.1.0"}
ZN = "MORAL.SYP.T1.N1"
LEVEL = "understand"
STAFF = "5b8e1c52-0000-4000-8000-0000000d05f1"
ZX = AdapterTarget("http://zhixing-adapter.invalid", ADAPTER_CREDENTIAL)
# (题号, 题目族)：都在 ZN / understand，都已准入、原创
ZITEMS = [("SYNP-0101", "fz-a"), ("SYNP-0102", "fz-b"), ("SYNP-0103", "fz-c"), ("SYNP-0104", "fz-d"), ("SYNP-0105", "fz-e")]
RUBRIC = "zhixing-syn-rubric@0.1.0"
RIGHT = "（合成）完整作答"      # 假判分：这句算对，其余算错（判分一律待复核）


def _seed() -> str:
    fam_id = {f: str(uuid.uuid5(uuid.UUID(ZPV), f)) for _, f in ZITEMS}
    sql = [f"""
SET session_replication_role = replica;  -- 一次性测试库：直接写合成地图、题目族与打标（发布与准入守卫只允许各自的闸门）
INSERT INTO kge.map_version (id, subject, standard_year, version, status, published_at)
  VALUES ('{ZPV}', 'zhixing', 2022, '1.0.0', 'published', '2026-09-01T00:00:00Z');
INSERT INTO kge.knowledge_node (map_version_id, id, level, parent_id, kind, name, cognitive_levels) VALUES
  ('{ZPV}', 'MORAL.SYP', 'domain', NULL, NULL, '（合成）领域', '{{}}'),
  ('{ZPV}', 'MORAL.SYP.T1', 'topic', 'MORAL.SYP', NULL, '（合成）主题', '{{}}'),
  ('{ZPV}', '{ZN}', 'node', 'MORAL.SYP.T1', 'kp', '（合成）道法节点', '{{understand}}');
INSERT INTO platform.curriculum_version (id, region, exam_year, grade, textbook_version, subject, content_version, map_version_id)
  VALUES ('{ZCVP}', 'nanjing', 2027, 9, 'synp-2024', 'zhixing', '0.1.0', '{ZPV}');
INSERT INTO platform.account (id, kind) VALUES ('{STAFF}', 'staff');
INSERT INTO platform.skill_node (subject, local_id, curriculum_version_id, label_code) VALUES ('zhixing', 'K-SYN-Z001', '{ZCVP}', 'K-SYN-Z001');
"""]
    for iid, fam in ZITEMS:
        sql.append(f"INSERT INTO kge.item_family (id, map_version_id, main_node_id, code) VALUES ('{fam_id[fam]}', '{ZPV}', '{ZN}', '{fam}');")
        sql.append(f"""INSERT INTO platform.item (subject, item_id, curriculum_version_id, admission, admitted_at, source_ref, source_type, license_status)
  VALUES ('zhixing', '{iid}', '{ZCVP}', 'admitted', now(), 'SYN-SRC-PRACTICE-Z', 'self_authored', 'cleared');""")
        sql.append(f"""INSERT INTO kge.item_tag (map_version_id, subject, item_id, main_node_id, node_ids, cognitive_level, family_id, source_kind,
                                 license_state, tag_review_status)
  VALUES ('{ZPV}', 'zhixing', '{iid}', '{ZN}', '{{}}', '{LEVEL}', '{fam_id[fam]}', 'original', 'original', 'approved');""")
    sql.append("SET session_replication_role = origin;")
    return "\n".join(sql)


@pytest.fixture(scope="module")
def zpg():
    import os
    try:
        db = EphemeralPG()
    except FileNotFoundError as e:
        if os.environ.get("LEARNING_TEST_STRICT") == "1":
            raise
        pytest.skip(str(e))
    db.start()
    db.psql(FIXTURE_SQL)
    db.psql(_seed())
    yield db
    db.stop()


@pytest.fixture(scope="module")
async def zpools(zpg):
    app_pool = await asyncpg.create_pool(**zpg.dsn(LOGIN_ROLE), min_size=1, max_size=20)
    admin = await asyncpg.create_pool(**zpg.dsn("postgres"), min_size=1, max_size=4)
    lock = await asyncpg.create_pool(**zpg.dsn(LOGIN_ROLE), min_size=0, max_size=4)
    register_admin(app_pool, admin)
    yield app_pool, admin, lock
    unregister_admin(app_pool)
    await lock.close()
    await app_pool.close()
    await admin.close()


@pytest.fixture
async def student(zpools) -> str:
    return await new_student(zpools[1])


# ---------- 假服务：道法的题与模型按 Rubric 的判分 ----------
def _zview(iid: str, fam: str) -> dict:
    return {"item_ref": f"zhixing:{iid}", "main_node_id": ZN, "cognitive_level": LEVEL, "license_state": "original", "family_code": fam}


class ZFakes(Fakes):
    def knowledge(self, path: str, body: dict) -> httpx.Response:
        assert "student_ref" not in json.dumps(body)
        env = {"contract_version": "0.9.0", "evidence_ids": [], "confidence": 1, "source_version": "items:nanjing-2027-9@0.1.0",
               "human_review_required": False}
        if path == "/v0/item.similar":
            self._count("item.similar")
            items = [{"item": _zview(i, f), "relation": "similar"} for i, f in ZITEMS if f"zhixing:{i}" != body["item_ref"]]
            return httpx.Response(200, json={**env, "result": {"items": items}, "model_version": "algo:kge-item-similar@0.1.0"})
        if path == "/v0/item.search":
            self._count("item.search")
            return httpx.Response(200, json={**env, "result": {"items": [_zview(i, f) for i, f in ZITEMS]},
                                             "model_version": "algo:kge-item-search@0.1.0"})
        return httpx.Response(404, json={})

    def variation(self, body: dict) -> httpx.Response:
        self._count("generate_variation")
        self.variation_requests.append(body)
        excluded = set(body.get("exclude_item_refs", []))
        refs = [f["item_ref"] for f in body["item_family"] if f["item_ref"] not in excluded][:body["count"]]
        cands = [{"item_ref": r, "admission": "admitted", "content_version": dict(ZCV),
                  "match": {"same_skill_node": True, "same_error_category": False}} for r in refs]
        result: dict = {"candidates": cands}
        if not cands:
            result["empty_reason"] = "no_admitted_candidate"
        return httpx.Response(200, json={"contract_version": "1.0.0", "result": result, "evidence_ids": [], "confidence": 1.0,
                                         "source_version": "algo:zhixing-variant-select@0.1.0;items:syn-practice@0.0.1",
                                         "model_version": "algo:zhixing-variant-select@0.1.0", "human_review_required": False,
                                         "semantics": "formal"})

    async def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.host != "knowledge.invalid" and request.url.path.endswith("/grade"):
            self._count("grade")
            body = json.loads(request.content)
            return httpx.Response(200, content=json.dumps(zgrade(body)).encode(), headers={"content-type": "application/json"})
        return await super().handler(request)


def zgrade(body: dict) -> dict:
    """道法简答的合成判分：模型按 Rubric 判一个主观维度，一律待复核（human_review_required，subjective_dimension）。"""
    a, key = body["attempt"], body["context"]["idempotency_key"]
    right = a["response"].get("text") == RIGHT
    resp, _ = _evidence(key, a, "admitted", "zhixing:K-SYN-Z001")
    resp["attempt_id"] = a["attempt_id"]
    score = 3 if right else 1
    return {
        "contract_version": body["context"]["contract_version"], "evidence": [resp], "evidence_ids": [resp["evidence_id"]],
        "confidence": 0.4, "source_version": f"rubric:{RUBRIC};items:syn-practice@0.0.1",
        "model_version": "model:syn-a/syn-reasoner@2026-09-01", "human_review_required": True, "review_reasons": ["subjective_dimension"],
        "semantics": "practice",
        "result": {
            "verdict": "correct" if right else "incorrect", "rubric_version": body["rubric_version"],
            "score": {"total": score, "max_total": 3, "calibrated": False},
            "dimensions": [{"dimension_id": "p1", "score": score, "max_score": 3, "judged_by": "rubric_model", "subjective": True,
                            "confidence": 0.4, "evidence_ids": [resp["evidence_id"]]}],
            "error_attributions": [],
        },
    }


class ZApi(Api):
    async def queue(self, student, subject="zhixing", **kw):
        return await super().queue(student, subject, **kw)

    async def entries(self, student):
        r = await self.queue(student)
        assert r.status_code == 200, r.text
        return r.json()["entries"]

    async def next(self, student, entry_id, subject="zhixing"):
        return await super().next(student, entry_id, subject)

    async def answer(self, student, ticket, text=RIGHT, *, key=None, usage=None, subject="zhixing", extra=None, answer=None):
        return await super().answer(student, ticket, text, key=key, usage=usage, subject=subject, extra=extra, answer=answer)

    async def grade(self, student, item, text, hint=0):
        """平台作答（不经再练）：learning-internal v1 的 grade，道法简答（键盘通道）。"""
        b = to_v1_body(grade_body(student, item=item, text=text))
        b["context"]["subject"] = "zhixing"
        b["context"]["content_version"] = dict(ZCV)
        b["attempt"]["item_ref"] = f"zhixing:{item}"
        b["attempt"]["hint_level_used"] = hint
        b["attempt"]["occurred_at"] = clock().isoformat()
        b["rubric_version"] = RUBRIC
        r = await self.c.post("/internal/v1/grade", json={"request": b, "ingest": {"channel": "keypad"}}, headers=WRITE_AUTH)
        assert r.status_code == 200, r.text
        return r.json()


def zsettings(**over):
    base = dict(adapters={"zhixing": ZX}, knowledge=KNOWLEDGE)
    base.update(over)
    return practice_settings(**base)


@pytest.fixture
async def zapp(zpools):
    """返回一个工厂：按需起应用（practice_config 可换成关着开关的配置文件）。"""
    app_pool, _, lock = zpools
    opened = []

    async def make(**over):
        fakes = ZFakes()
        app = create_app(zsettings(**over), pool=app_pool, transport=httpx.MockTransport(fakes.handler), practice_clock=clock,
                         practice_lock_pool=lock)
        ctx = app.router.lifespan_context(app)
        await ctx.__aenter__()
        c = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://learning.test")
        c.headers["authorization"] = f"Bearer {SESSION_CREDENTIAL}"
        opened.append((ctx, c))
        return ZApi(c, fakes, app)
    yield make
    for ctx, c in reversed(opened):
        await c.aclose()
        await ctx.__aexit__(None, None, None)


@pytest.fixture
async def zapi(zapp):
    return await zapp()


async def task_of(admin, student: str, item: str) -> str:
    return await admin.fetchval(
        """SELECT r.id::text FROM platform.review_task r JOIN platform.grade_result g ON g.id = r.source_id
            WHERE g.student_id = $1::uuid AND g.superseded_by IS NULL AND r.status <> 'resolved'
              AND g.attempt_id IN (SELECT attempt_id FROM platform.attempt WHERE student_id = $1::uuid AND item_id = $2)""", student, item)


async def uphold(zpools, student: str, item: str) -> dict:
    """这道题当前判分的复核任务以 upheld 结案，再跑一次 review-replace（只看本学生这一科）。"""
    app_pool, admin, _ = zpools
    t = await task_of(admin, student, item)
    assert t is not None
    await resolve(admin, t, "upheld", STAFF)
    return await RR.review_replace(app_pool, subjects=["zhixing"])


async def wrong_entry(api: ZApi, zpools, student: str) -> dict:
    """一道道法错题：平台作答（待复核）→ upheld + 替代判分 → 再练错题条目 due。"""
    s = await api.grade(student, "SYNP-0101", "（合成）不完整的作答")
    assert s["verdict"] == "incorrect" and s["human_review_required"] is True
    assert await api.entries(student) == []                                # 待复核的不算错题
    out = await uphold(zpools, student, "SYNP-0101")
    assert out["written"] == 1, out
    es = await api.entries(student)
    assert len(es) == 1, es
    return es[0]


async def table_counts(admin, student: str) -> dict:
    async with admin.acquire() as c:
        return {t: await c.fetchval(f"SELECT count(*) FROM platform.{t} WHERE student_id = $1::uuid", student)
                for t in ("attempt", "grade_result", "evidence_event", "review_task")}


# ---------- 开关打开：错 → 简答 → 等复核 → 维持原判 → 下一轮 / 闭环 ----------
async def test_wrong_text_item_pending_waits_then_replacement_counts(zapi, zpools, student):
    _, admin, _ = zpools
    e = await wrong_entry(zapi, zpools, student)
    assert (e["status"], e["round"], e["source"], e["source_item_ref"], e["empty_reason"]) == \
        ("due", 1, "wrong", "zhixing:SYNP-0101", None)
    assert "waiting_reason" not in e                                       # 只在 waiting 时出现
    r = await zapi.next(student, e["entry_id"])
    assert r.status_code == 200, r.text
    n = r.json()
    assert n["status"] == "ready" and n["item_ref"] == "zhixing:SYNP-0102"
    assert n["item"] == {"format": "text", "stem": "（合成道法题面 102）请简要作答。", "max_length": 300}
    # 文本作答：判分待复核，返回只有结论、待复核标记与条目新状态
    a = await zapi.answer(student, n["ticket"], "（合成）还是不完整")
    assert a.status_code == 200, a.text
    out = a.json()
    assert out == {"verdict": "incorrect", "pending_review": True,
                   "entry": {"entry_id": e["entry_id"], "status": "waiting", "round": 1, "next_round_at": None,
                             "waiting_reason": "pending_review"}}
    w = (await zapi.entries(student))[0]
    assert (w["status"], w["round"], w["next_round_at"], w["waiting_reason"]) == ("waiting", 1, None, "pending_review")
    r = await zapi.next(student, e["entry_id"])
    assert r.status_code == 409 and r.json()["code"] == "PRACTICE_NOT_DUE"
    grades = zapi.fakes.calls["grade"]
    # 维持原判 → 替代判分 incorrect：算一轮做错，第 2 轮按 round_delay_hours 开放
    assert (await uphold(zpools, student, "SYNP-0102"))["written"] == 1
    w = (await zapi.entries(student))[0]
    assert (w["status"], w["round"], w["waiting_reason"]) == ("waiting", 2, "round_delay") and w["next_round_at"] is not None
    OFFSET[0] = OFFSET[0] + PC.parse(PC.SYNTHETIC, env="test").round_delay_hours[1] * __import__("datetime").timedelta(hours=1)
    d = (await zapi.entries(student))[0]
    assert (d["status"], d["round"]) == ("due", 2) and "waiting_reason" not in d
    n2 = (await zapi.next(student, e["entry_id"])).json()
    assert n2["item_ref"] == "zhixing:SYNP-0103"
    a2 = (await zapi.answer(student, n2["ticket"], RIGHT)).json()
    assert a2["verdict"] == "correct" and a2["pending_review"] is True and a2["entry"]["status"] == "waiting"
    # 维持原判 → 替代判分 correct：闭环
    assert (await uphold(zpools, student, "SYNP-0103"))["written"] == 1
    assert (await zapi.entries(student))[0]["status"] == "closed"
    assert zapi.fakes.calls["grade"] == grades + 1                         # 等复核期间没有再调判分
    async with admin.acquire() as c:
        row = await c.fetchrow("""SELECT channel, evidence_level FROM platform.attempt WHERE student_id = $1::uuid AND item_id = 'SYNP-0103'""",
                               student)
    assert tuple(row) == ("keypad", "A")


async def test_other_resolution_keeps_waiting_and_retry_is_rejected(zapi, zpools, student):
    _, admin, _ = zpools
    e = await wrong_entry(zapi, zpools, student)
    n = (await zapi.next(student, e["entry_id"])).json()
    assert (await zapi.answer(student, n["ticket"], "（合成）待复核")).status_code == 200
    # 同一张票据换个键再答：条目已在等复核，409（不再调判分）
    calls = zapi.fakes.calls["grade"]
    r = await zapi.answer(student, n["ticket"], "（合成）再答一次")
    assert r.status_code == 409 and r.json()["code"] == "PRACTICE_NOT_DUE"
    assert zapi.fakes.calls["grade"] == calls
    # 其他结案码（题目或 Rubric 有问题）：review-replace 不写，条目一直等复核（不设超时）
    t = await task_of(admin, student, "SYNP-0102")
    await resolve(admin, t, "content_issue", STAFF)
    assert (await RR.review_replace(zpools[0], subjects=["zhixing"]))["written"] == 0
    OFFSET[0] = __import__("datetime").timedelta(days=20)
    w = (await zapi.entries(student))[0]
    assert (w["status"], w["waiting_reason"]) == ("waiting", "pending_review")


async def test_regrade_correct_closes_waiting_entry(zapi, zpools, student):
    """再练里的简答待复核 → 复核人看原文后改判“正确”（满分）→ review-replace 按改判记录写判分 → 条目闭环（specs/review-regrade）。"""
    app_pool, admin, _ = zpools
    e = await wrong_entry(zapi, zpools, student)
    n = (await zapi.next(student, e["entry_id"])).json()
    a = (await zapi.answer(student, n["ticket"], "（合成）待复核")).json()
    assert a["verdict"] != "correct" and a["pending_review"] is True and a["entry"]["status"] == "waiting"
    t = await task_of(admin, student, "SYNP-0102")
    await regrade(admin, t, "correct", 3, "rubric_misapplied", STAFF)
    assert (await RR.review_replace(app_pool, subjects=["zhixing"]))["written"] == 1
    assert (await zapi.entries(student))[0]["status"] == "closed"


# ---------- 作答校验 ----------
@pytest.mark.parametrize("bad", [{"text": ""}, {"text": "  \n "}, {"text": "字" * 301}, {"choice": ["A"]}, {"text": "答", "work": "x"}, {"text": 3}])
async def test_text_answer_shape_rejected_without_grading_or_writes(zapi, zpools, student, bad):
    _, admin, _ = zpools
    e = await wrong_entry(zapi, zpools, student)
    n = (await zapi.next(student, e["entry_id"])).json()
    before, calls = await table_counts(admin, student), zapi.fakes.calls.get("grade", 0)
    r = await zapi.answer(student, n["ticket"], answer=bad)
    assert r.status_code == 422 and r.json()["code"] == "INVALID_ANSWER", r.text
    assert await table_counts(admin, student) == before and zapi.fakes.calls.get("grade", 0) == calls
    ok = await zapi.answer(student, n["ticket"], "字" * 300)              # 正好到上限：收
    assert ok.status_code == 200, ok.text


# ---------- 计量：简答只认 AI 资源的预留 ----------
@pytest.mark.real_meter
async def test_text_answer_requires_ai_reservation(zapi, zpools, student, meter_provisioned):
    _, admin, _ = zpools
    meter_provisioned.on = True                                            # 准备数据（错题、复核）时照常代建
    e = await wrong_entry(zapi, zpools, student)
    n = (await zapi.next(student, e["entry_id"])).json()
    meter_provisioned.on = False
    before = await table_counts(admin, student)
    r = await zapi.answer(student, n["ticket"], "（合成）没有预留")
    assert r.status_code == 409, r.text
    # 只有题库自练计次（客观题的口径）也不认
    usage, key = str(uuid.uuid4()), str(uuid.uuid4())
    await meter_row(admin, usage_id=usage, key=key, student=student, state="counted")
    r = await zapi.answer(student, n["ticket"], "（合成）只有计次", usage=usage, key=key)
    assert r.status_code == 409, r.text
    assert await table_counts(admin, student) == before
    # AI 资源的预留（预留中，method = grade）：收
    usage, key = str(uuid.uuid4()), str(uuid.uuid4())
    await meter_row(admin, usage_id=usage, key=key, student=student, method="grade", state="reserved")
    r = await zapi.answer(student, n["ticket"], "（合成）有预留", usage=usage, key=key)
    assert r.status_code == 200, r.text
    assert r.json()["pending_review"] is True


# ---------- 开关关着：道法照旧不出简答 ----------
async def test_switch_off_keeps_objective_only(zapp, zpools, student, tmp_path):
    doc = {**PC.SYNTHETIC, "subjective_subjects": []}
    p = tmp_path / "practice.json"
    p.write_text(json.dumps(doc), encoding="utf-8")
    on = await zapp()
    e = await wrong_entry(on, zpools, student)
    off = await zapp(practice_config=str(p))
    x = (await off.entries(student))[0]
    assert (x["status"], x["empty_reason"]) == ("unavailable", "no_objective_candidate") and "waiting_reason" not in x
    r = await off.next(student, e["entry_id"])
    assert r.json() == {"status": "unavailable", "empty_reason": "no_objective_candidate"}
    assert off.fakes.calls.get("generate_variation", 0) == 0
    # 开关打开时取到的简答票据，到了关着开关的服务上作答：取不到题面（不收 text），501，不送判分
    n = (await on.next(student, e["entry_id"])).json()
    r = await off.answer(student, n["ticket"], "（合成）关着开关作答")
    assert r.status_code == 501 and r.json()["code"] == "PRESENTER_UNAVAILABLE"
    assert off.fakes.calls.get("grade", 0) == 0


# ---------- 复测：道法复测任务出简答、收文本、等复核 ----------
async def test_retest_task_text_item_waits_for_review(zapp, zpools, student):
    _, admin, _ = zpools
    api = await zapp(retest_config="synthetic")
    s = await api.grade(student, "SYNP-0101", RIGHT)                       # 参照题：最近一次作答
    assert s["human_review_required"] is True
    assert (await uphold(zpools, student, "SYNP-0101"))["written"] == 1    # 先结掉：任务到期之后不再有待复核的作答
    async with admin.acquire() as c:
        await c.execute("""INSERT INTO platform.retest_task (student_id, subject, node_id, cognitive_level, reason, due_at)
                           VALUES ($1::uuid, 'zhixing', $2, $3, 'verify_in_platform', now() - interval '1 minute')""", student, ZN, LEVEL)
    q = await api.c.post("/internal/v1/retest/queue", json={"student_ref": student, "subject": "zhixing"})
    assert q.status_code == 200, q.text
    [e] = q.json()["entries"]
    assert (e["status"], e["kind"], e["empty_reason"]) == ("due", "verify", None) and "waiting_reason" not in e
    r = await api.c.post("/internal/v1/retest/next", json={"student_ref": student, "subject": "zhixing", "entry_id": e["entry_id"]})
    assert r.status_code == 200, r.text
    n = r.json()
    assert n["item"]["format"] == "text" and n["item"]["max_length"] == 300
    body = {"student_ref": student, "subject": "zhixing", "ticket": n["ticket"], "answer": {"text": ""},
            "idempotency_key": str(uuid.uuid4()), "usage_id": str(uuid.uuid4())}
    bad = await api.c.post("/internal/v1/retest/answer", json=body)
    assert bad.status_code == 422 and bad.json()["code"] == "INVALID_ANSWER"
    body.update(answer={"text": "（合成）复测作答"}, idempotency_key=str(uuid.uuid4()))
    a = await api.c.post("/internal/v1/retest/answer", json=body)
    assert a.status_code == 200, a.text
    assert a.json() == {"verdict": "incorrect", "pending_review": True,
                        "entry": {"entry_id": e["entry_id"], "status": "waiting", "waiting_reason": "pending_review"}}
    [w] = (await api.c.post("/internal/v1/retest/queue", json={"student_ref": student, "subject": "zhixing"})).json()["entries"]
    assert (w["status"], w["waiting_reason"], w["empty_reason"]) == ("waiting", "pending_review", None)
    r = await api.c.post("/internal/v1/retest/next", json={"student_ref": student, "subject": "zhixing", "entry_id": e["entry_id"]})
    assert r.status_code == 409 and r.json()["code"] == "RETEST_NOT_DUE"
    # 维持原判、写出替代判分：不再待复核，条目回到 due（任务关不关由 KGE-04 决定；道法没有掌握配置，任务仍开着）
    item = n["item_ref"].split(":", 1)[1]
    assert (await uphold(zpools, student, item))["written"] == 1
    [d] = (await api.c.post("/internal/v1/retest/queue", json={"student_ref": student, "subject": "zhixing"})).json()["entries"]
    assert d["status"] == "due" and "waiting_reason" not in d


@pytest.mark.real_meter
@pytest.mark.parametrize("reason", ["verify_in_platform", "decay"])
async def test_retest_text_answer_requires_ai_reservation(zapp, zpools, student, meter_provisioned, reason):
    """复测作答同再练：道法简答只认 AI 资源的预留（预留中），只有自练计次也 409。
    衰减任务的用途是 retest（服务端按票据锚点写）：简答的计量依据要信任这个用途，否则有预留也 400（PR 2 安全审查发现）。"""
    _, admin, _ = zpools
    meter_provisioned.on = True                                            # 准备数据时照常代建
    api = await zapp(retest_config="synthetic")
    await api.grade(student, "SYNP-0101", RIGHT)
    assert (await uphold(zpools, student, "SYNP-0101"))["written"] == 1
    async with admin.acquire() as c:
        await c.execute("""INSERT INTO platform.retest_task (student_id, subject, node_id, cognitive_level, reason, due_at)
                           VALUES ($1::uuid, 'zhixing', $2, $3, $4, now() - interval '1 minute')""", student, ZN, LEVEL, reason)
    [e] = (await api.c.post("/internal/v1/retest/queue", json={"student_ref": student, "subject": "zhixing"})).json()["entries"]
    n = (await api.c.post("/internal/v1/retest/next", json={"student_ref": student, "subject": "zhixing", "entry_id": e["entry_id"]})).json()
    meter_provisioned.on = False

    async def answer(state: str | None) -> httpx.Response:
        usage, key = str(uuid.uuid4()), str(uuid.uuid4())
        if state is not None:
            await meter_row(admin, usage_id=usage, key=key, student=student, method="grade", state=state)
        return await api.c.post("/internal/v1/retest/answer", json={"student_ref": student, "subject": "zhixing", "ticket": n["ticket"],
                                                                   "answer": {"text": "（合成）复测作答"}, "idempotency_key": key,
                                                                   "usage_id": usage})
    before = await table_counts(admin, student)
    assert (await answer(None)).status_code == 409
    assert (await answer("counted")).status_code == 409
    assert await table_counts(admin, student) == before
    r = await answer("reserved")
    assert r.status_code == 200, r.text
    assert r.json()["pending_review"] is True


# ---------- 判分后的过程诊断跟着判分口径走（specs/zhixing-process-diagnose-subjective-meter） ----------
async def _settle(admin, usage: str) -> None:
    async with admin.acquire() as c:
        await c.execute("SELECT learningtest.set_reservation($1::uuid, 'settled')", usage)


@pytest.mark.real_meter
async def test_process_diagnose_rides_on_the_text_answer_reservation(zapp, zpools, student, meter_provisioned):
    """开关打开时，再练简答作答判分后的过程诊断按这道作答的 AI 预留核对：预留中（BFF 还没结算）放行，调到适配器；
    BFF 结算后同一作答重放：判分回放，过程诊断上一次被（假）适配器拒、这次在 settled 上重跑，同样放行。
    按客观题口径（只认 counted）核对的话，两次都 409、调不到适配器"""
    _, admin, _ = zpools
    meter_provisioned.on = True                                            # 准备数据时照常代建
    api = await zapp(process_diagnose_after_grade=True)
    e = await wrong_entry(api, zpools, student)
    n = (await api.next(student, e["entry_id"])).json()
    meter_provisioned.on = False
    usage, key = str(uuid.uuid4()), str(uuid.uuid4())
    await meter_row(admin, usage_id=usage, key=key, student=student, method="grade", state="reserved")
    calls = api.fakes.calls.get("diagnose", 0)
    r = await api.answer(student, n["ticket"], "（合成）有预留", usage=usage, key=key)
    assert r.status_code == 200 and r.json()["pending_review"] is True, r.text
    assert api.fakes.calls.get("diagnose", 0) == calls + 1, "过程诊断过了计量核对（预留中），调到了适配器"
    await _settle(admin, usage)
    again = await api.answer(student, n["ticket"], "（合成）有预留", usage=usage, key=key)
    assert again.status_code == 200 and again.headers["idempotent-replayed"] == "true" and again.json() == r.json()
    assert api.fakes.calls.get("diagnose", 0) == calls + 2, "结算后重放：过程诊断在 settled 上放行"


@pytest.mark.real_meter
async def test_retest_process_diagnose_rides_on_the_text_answer_reservation(zapp, zpools, student, meter_provisioned):
    """同再练：复测简答作答判分后的过程诊断按这道作答的 AI 预留核对（预留中、结算后重放都放行）"""
    _, admin, _ = zpools
    meter_provisioned.on = True
    api = await zapp(retest_config="synthetic", process_diagnose_after_grade=True)
    await api.grade(student, "SYNP-0101", RIGHT)
    assert (await uphold(zpools, student, "SYNP-0101"))["written"] == 1
    async with admin.acquire() as c:
        await c.execute("""INSERT INTO platform.retest_task (student_id, subject, node_id, cognitive_level, reason, due_at)
                           VALUES ($1::uuid, 'zhixing', $2, $3, 'verify_in_platform', now() - interval '1 minute')""", student, ZN, LEVEL)
    [e] = (await api.c.post("/internal/v1/retest/queue", json={"student_ref": student, "subject": "zhixing"})).json()["entries"]
    n = (await api.c.post("/internal/v1/retest/next", json={"student_ref": student, "subject": "zhixing", "entry_id": e["entry_id"]})).json()
    meter_provisioned.on = False
    usage, key = str(uuid.uuid4()), str(uuid.uuid4())
    await meter_row(admin, usage_id=usage, key=key, student=student, method="grade", state="reserved")
    body = {"student_ref": student, "subject": "zhixing", "ticket": n["ticket"], "answer": {"text": "（合成）复测作答"},
            "idempotency_key": key, "usage_id": usage}
    calls = api.fakes.calls.get("diagnose", 0)
    a = await api.c.post("/internal/v1/retest/answer", json=body)
    assert a.status_code == 200 and a.json()["pending_review"] is True, a.text
    assert api.fakes.calls.get("diagnose", 0) == calls + 1, "过程诊断过了计量核对（预留中），调到了适配器"
    await _settle(admin, usage)
    again = await api.c.post("/internal/v1/retest/answer", json=body)
    assert again.status_code == 200 and again.headers["idempotent-replayed"] == "true" and again.json() == a.json()
    assert api.fakes.calls.get("diagnose", 0) == calls + 2, "结算后重放：过程诊断在 settled 上放行"


def test_seed_matches_fixture():
    """种子里的题都在合成题面里登记为道法简答（model_rubric、text、max_length 300）。"""
    from learning.practice.presenter import load_items
    reg = {(it["subject"], it["item_id"]): it for it in load_items()["items"]}
    for iid, _ in ZITEMS:
        it = reg[("zhixing", iid)]
        assert (it["format"], it["grading"], it["max_length"], it["rubric_version"]) == ("text", "model_rubric", 300, RUBRIC)
    assert replace(PC.parse(PC.SYNTHETIC, env="test"), subjective_subjects=()).subjective("zhixing") is False
