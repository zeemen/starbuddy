"""SIE-03 库上测试（一次性 Postgres，执行 bootstrap 角色与全部迁移 0001–0035，合成数据）+ 契约严格校验：
- 异议三路端到端：“我其实会”同一事务转待验证并登记 2 道验证任务（接口桩），验证支持 / 不支持 / 冲突三种结论的流转；
  提出人与请求 actor 必须一致，不属于、不可见、不存在、身份不符一律同一个 404 且不留任何写入；“那次只是失误”只记自述、不改判断；
  “数据有误”带原始事实进复核队列，事实更正后相关判断 100% 撤回并按判断生成重算；
- 预测：区间随证据变窄、考试当天零点起不能改、调度器冻结后库层拒绝修改（洞察服务调不了冻结函数）；
- 对账卡：区间外 → 偏差节点的判断转待验证、偏差方向只用四值、每句带判断 ID 且只引用对读者可见的判断；高于区间与渲染命中
  禁用推断词表时不出卡、整笔回滚；
- 触发规则：只写建议、去重；未签字不下发、库里没有签字登记也不下发；
- 导出与删除：经 0035 库函数（测试里以 BFF 角色调用）映射成契约形状；删除执行后该学生个人层零行、别的学生不受影响。
"""
from __future__ import annotations

import copy
import dataclasses
import json
import uuid
from datetime import timedelta
from pathlib import Path

import asyncpg
import pytest

from insight.claims import MasteryRow
from insight.policy import CONFIG_DIR
from insight.predict import NoMasterySource
from insight.scheduled import SchedulerRoleError, assert_scheduler_role, connect_scheduler, execute_due_erasures, freeze_due_predictions
from insight.service.contract import contract
from insight.shared import forbidden_matcher
from insight.sie03_policy import parse_sie03, synthetic_sie03
from insight.store import InsightStore, create_pool
from insight.store_sie03 import Sie03Store, Unavailable
from pginsight import APP_ROLE, BFF_ROLE, E, GB, LEARNING_ROLE, S3, TPL_MASTERY, TPL_TRANSFER
from sie03_seed import (AT4, E4, GC, LINK_C4, LINK_C5, M4, M5, S4, S5, SA4, SA5, SCHEDULER_ROLE, TEXT_PREDICT, TEXT_RECONCILE,
                        TEXT_RECONCILE_BAD, TPL_PREDICT, TPL_PREDICT_AGENT, TPL_RECONCILE, TPL_RECONCILE_BAD, reset)
from support import NODE_A, NODE_B, NODE_C, StaticVerifier, agent_ctx, call, front_ctx, make_policy, running_app
from test_db import db_now

ROOT = Path(__file__).resolve().parents[3]

pytestmark = pytest.mark.anyio
P = make_policy()
PS = make_policy(signed=True)
P3 = synthetic_sie03()
C = contract()
P3_PATH = CONFIG_DIR / "sie03.synthetic.json"
# 授权核对（生产里由 ActorVerifier 按绑定关系与 link_id 核对；缺省一律不通过）。(SA4, guardian, S4) 故意放行：
# 验证库函数与洞察服务的身份一致性核对是第二道（学生账号冒充家长照样 404）
VERIFIER = StaticVerifier({(SA4, "student", S4), (GC, "guardian", S4), (SA4, "guardian", S4), (SA5, "student", S5),
                           (GC, "guardian", S5)})


def mr(basis: int, node: str, gate: str, ev: tuple[int, ...], at, level: str = "apply", conf: float = 0.5, retest=None,
       student: str = S4, basis_id: str | None = None) -> MasteryRow:
    return MasteryRow(basis_id or M4[basis], student, "aya", node, level, gate, None, conf, tuple(E4[i] for i in ev),
                      "kge-mastery@0.1.0.syn", at, retest)


async def sync(db, rows, policy=P, student: str = S4):
    pool = await create_pool(**db.connect_kwargs(APP_ROLE))
    try:
        return await InsightStore(pool).sync_mastery_claims(student, rows, policy)
    finally:
        await pool.close()


class Ops:
    """测试里直接调 Sie03Store（服务内接口）"""

    def __init__(self, db) -> None:
        self.db = db

    async def __aenter__(self) -> Sie03Store:
        self.pool = await create_pool(**self.db.connect_kwargs(APP_ROLE))
        return Sie03Store(self.pool)

    async def __aexit__(self, *exc) -> None:
        await self.pool.close()


def q(db, sql: str) -> str:
    return db.psql(sql).strip()


def claim_of(db, node: str, key: str = TPL_MASTERY, student: str = S4, live: bool = True) -> str:
    cond = " AND status IN ('hypothesis', 'established', 'to_verify')" if live else ""
    return q(db, f"SELECT id FROM insight.claim WHERE student_id = '{student}' AND target_id = '{node}' AND template_key = '{key}'{cond} "
                 "ORDER BY created_at DESC LIMIT 1")


def dispute_body(ctx: dict, claim_id: str, kind: str) -> dict:
    return {"context": ctx, "claim_id": claim_id, "kind": kind}


def stu(key: str, student: str = S4, actor: str = SA4) -> dict:
    return front_ctx("student", actor, student, idempotency_key=key)


def gua(key: str, student: str = S4, actor: str = GC, link: str = LINK_C4) -> dict:
    return front_ctx("guardian", actor, student, link_id=link, idempotency_key=key)


def without_rid(body: dict) -> dict:
    b = copy.deepcopy(body)
    b.pop("request_id", None)
    return b


# ---------- 异议：我其实会 ----------
async def test_i_know_supported_end_to_end(sie03db):
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "execute", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now)])
    cid = claim_of(db, NODE_A)
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        body = dispute_body(stu("syn-dispute-iknow-0001"), cid, "i_know")
        r = await call(client, "insight.dispute", body, "bff")
        assert r.status_code == 200, r.text
        out = r.json()
        assert C.validate("InsightDisputeResponse", out) == []
        res = out["result"]
        assert out["evidence_ids"] == [E4[0], E4[1]]  # 被异议判断的证据（契约审查 8）
        assert res["next_step"] == "verification_scheduled" and len(res["verification_item_refs"]) == 2
        assert all(x.startswith("aya:stub-verify-") for x in res["verification_item_refs"])  # 接口桩（KGE-04 第二步前）
        did = res["dispute_id"]
        row = q(db, f"SELECT status || '|' || cardinality(verification_task_refs) || '|' || source_type || '|' || raised_by_role || '|' || "
                    f"extract(epoch FROM ('{res['verify_by']}'::timestamptz - created_at))::int FROM insight.dispute WHERE id = '{did}'")
        assert row == "verifying|2|self|student|86400"
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "to_verify"
        assert q(db, f"SELECT reason FROM insight.claim_history WHERE claim_id = '{cid}' ORDER BY at DESC LIMIT 1") == "dispute"
        # 幂等：同 key 同体（换 request_id）返回原结果；同 key 异体 409；换 key 同体：库里返回同一条未结束异议
        retry = copy.deepcopy(body)
        retry["context"]["request_id"] = str(uuid.uuid4())
        r2 = await call(client, "insight.dispute", retry, "bff")
        assert r2.status_code == 200 and r2.json() == out
        other = copy.deepcopy(retry)
        other["kind"] = "data_error"
        r3 = await call(client, "insight.dispute", other, "bff")
        assert r3.status_code == 409 and r3.json()["code"] == "IDEMPOTENCY_CONFLICT" and C.problem_errors(r3.json()) == []
        r4 = await call(client, "insight.dispute", dispute_body(stu("syn-dispute-iknow-0002"), cid, "i_know"), "bff")
        assert r4.status_code == 200 and r4.json()["result"] == res
    assert q(db, f"SELECT count(*) FROM insight.dispute WHERE claim_id = '{cid}'") == "1"

    # 验证结果以 KGE 掌握行回来：门槛高于判断所述 → 异议成立：原判断推翻，同一事务按新行重算出新判断（上调）
    later = await db_now(db)
    res = await sync(db, [mr(0, NODE_A, "stable", (0, 1, 4), later), mr(1, NODE_B, "execute", (2, 3), now)])
    assert res.settled == ((did, "supported"),)
    assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "refuted"
    assert q(db, f"SELECT status || '|' || result_note_code FROM insight.dispute WHERE id = '{did}'") == \
        "resolved_supported|verification_supported"
    new = claim_of(db, NODE_A)
    assert new != cid and q(db, f"SELECT status || '|' || (value ->> 'gate') FROM insight.claim WHERE id = '{new}'") == "hypothesis|stable"
    async with Ops(db) as ops:
        m = await ops.dispute_metrics(now - timedelta(minutes=5))
    assert m["i_know_total"] >= 1 and m["stub_scheduled"] >= 1 and m["valid"] is False and m["rate"] is None


# ---------- 幂等记录在库里（迁移 0070，sie-deletion-generation 3b） ----------
def idem_row(db, key: str, student: str = S4) -> str:
    return q(db, f"SELECT caller || '|' || tool || '|' || result_kind || '|' || result_id || '|' || extract(epoch FROM expires_at - created_at)::int "
                 f"|| '|' || length(request_digest) FROM insight.tool_idempotency WHERE student_id = '{student}' AND idempotency_key = '{key}'")


async def test_idempotency_record_survives_restart(sie03db):
    """换一个服务实例（相当于重启或多实例）：同 key 同体照样返回原结果、同 key 异体 409；记录只有指纹与结果 ID；
    过期之后同一个键按新请求处理（库里的天然幂等返回同一条未结束异议），记录随之刷新"""
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "execute", (0, 1), now)])
    cid = claim_of(db, NODE_A)
    key = "syn-idem-restart-0001"
    body = dispute_body(stu(key), cid, "one_off_slip")
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        r1 = await call(client, "insight.dispute", body, "bff")
        assert r1.status_code == 200, r1.text
    out = r1.json()
    did = out["result"]["dispute_id"]
    assert idem_row(db, key) == f"bff|insight.dispute|dispute|{did}|86400|64"
    cols = q(db, "SELECT string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns "
                 "WHERE table_schema = 'insight' AND table_name = 'tool_idempotency'")
    assert cols == "caller,tool,student_id,idempotency_key,request_digest,result_kind,result_id,created_at,expires_at"  # 不存响应内容
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:  # 新实例：进程内什么都没有
        retry = copy.deepcopy(body)
        retry["context"]["request_id"] = str(uuid.uuid4())
        r2 = await call(client, "insight.dispute", retry, "bff")
        assert r2.status_code == 200 and r2.json() == out
        other = copy.deepcopy(retry)
        other["kind"] = "data_error"
        r3 = await call(client, "insight.dispute", other, "bff")
        assert r3.status_code == 409 and r3.json()["code"] == "IDEMPOTENCY_CONFLICT" and C.problem_errors(r3.json()) == []
    assert q(db, f"SELECT count(*) FROM insight.dispute WHERE claim_id = '{cid}'") == "1"
    db.psql(f"SET session_replication_role = replica; UPDATE insight.tool_idempotency SET created_at = now() - interval '25 hours', "
            f"expires_at = now() - interval '1 hour' WHERE student_id = '{S4}' AND idempotency_key = '{key}';")
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        r4 = await call(client, "insight.dispute", other, "bff")  # 过期：不再 409，按新请求执行
        assert r4.status_code == 200, r4.text
        assert r4.json()["result"]["dispute_id"] != did and r4.json()["result"]["next_step"] == "open_fact_for_correction"
    assert idem_row(db, key).startswith(f"bff|insight.dispute|dispute|{r4.json()['result']['dispute_id']}|86400")
    assert q(db, f"SELECT expires_at > now() FROM insight.tool_idempotency WHERE student_id = '{S4}' AND idempotency_key = '{key}'") == "t"


async def test_idempotency_replay_of_missing_result_is_not_found(sie03db):
    """记录指向的异议已不存在（只可能来自人工清理，删除请求会连记录一起删）：重放按“不存在”回 404，不重新执行"""
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "execute", (0, 1), now)])
    cid = claim_of(db, NODE_A)
    body = dispute_body(stu("syn-idem-missing-0001"), cid, "one_off_slip")
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        assert (await call(client, "insight.dispute", body, "bff")).status_code == 200
        db.psql(f"SET session_replication_role = replica; DELETE FROM insight.dispute WHERE claim_id = '{cid}';")
        r = await call(client, "insight.dispute", body, "bff")
        assert r.status_code == 404 and C.problem_errors(r.json()) == []
    assert q(db, f"SELECT count(*) FROM insight.dispute WHERE claim_id = '{cid}'") == "0"

async def test_i_know_not_supported_needs_signed_policy(sie03db):
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "execute", (0, 1), now)])
    cid = claim_of(db, NODE_A)
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        r = await call(client, "insight.dispute", dispute_body(gua("syn-dispute-iknow-g001"), cid, "i_know"), "bff")
        assert r.status_code == 200 and C.validate("InsightDisputeResponse", r.json()) == []
    did = r.json()["result"]["dispute_id"]
    assert q(db, f"SELECT source_type || '|' || raised_by_role FROM insight.dispute WHERE id = '{did}'") == "guardian|guardian"
    later = await db_now(db)
    rows = [mr(0, NODE_A, "execute", (0, 1, 4), later)]
    res = await sync(db, rows, P)  # 未签字：不能回到成立，保持待验证
    assert res.settled == ((did, "pending_signoff"),)
    assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "to_verify"
    res = await sync(db, rows, PS)
    assert res.settled == ((did, "not_supported"),)
    assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "established"
    assert q(db, f"SELECT status || '|' || result_note_code FROM insight.dispute WHERE id = '{did}'") == \
        "resolved_unsupported|verification_not_supported"
    assert q(db, f"SELECT reason FROM insight.claim_history WHERE claim_id = '{cid}' ORDER BY at DESC LIMIT 1") == "verification_supported"


async def test_i_know_not_supported_needs_an_a_level_evidence(sie03db):
    """specs/sie-evidence-level-claims：原判断仍被支持，但新掌握行里只有 B 级证据 → 回不到成立（pending_evidence），不写"""
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "execute", (0, 1), now)])
    cid = claim_of(db, NODE_A)
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        r = await call(client, "insight.dispute", dispute_body(gua("syn-dispute-iknow-g002"), cid, "i_know"), "bff")
        assert r.status_code == 200
    did = r.json()["result"]["dispute_id"]
    later = await db_now(db)
    rows = [mr(0, NODE_A, "execute", (0, 1, 4), later)]
    ev = ", ".join(f"'{E4[i]}'" for i in (0, 1, 4))
    db.psql(f"SET session_replication_role = replica; UPDATE platform.evidence_event SET evidence_level = 'B' WHERE evidence_id IN ({ev});")
    try:
        res = await sync(db, rows, PS)
        assert res.settled == ((did, "pending_evidence"),)
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "to_verify"
        assert q(db, f"SELECT status FROM insight.dispute WHERE id = '{did}'") == "verifying"
    finally:
        db.psql(f"SET session_replication_role = replica; UPDATE platform.evidence_event SET evidence_level = 'A' WHERE evidence_id IN ({ev});")


async def test_i_know_conflict_stays_verifying(sie03db):
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(2, NODE_A, "stable", (4, 5), now)])
    cid = claim_of(db, NODE_A)
    async with Ops(db) as ops:
        from insight.dispute import StubVerificationScheduler
        out = await ops.raise_dispute(S4, cid, "i_know", "student", SA4, StubVerificationScheduler(), P3)
        res = await sync(db, [mr(2, NODE_A, "understand", (4, 5, 6), await db_now(db))])
        assert res.settled == ((out.dispute_id, "conflict"),)
        # 常规生命周期照走（验证不支持判断所述 → 推翻）；同步时异议仍在验证中
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "refuted"
        assert q(db, f"SELECT status FROM insight.dispute WHERE id = '{out.dispute_id}'") == "verifying"
        # T28 PR 3（迁移 0091）：定时清理以“验证低于判断所述”结案，不再计入 stuck；结案后再清理不重复处理
        counts = await ops.sweep_disputes(P3)
        assert counts["i_know_below_claim"] == 1 and counts["i_know_stuck"] == 0
        assert q(db, f"SELECT status || '|' || result_note_code || '|' || (resolved_at IS NOT NULL) FROM insight.dispute "
                     f"WHERE id = '{out.dispute_id}'") == "resolved_unsupported|verification_below_claim|true"
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "refuted"            # 判断不再改
        again = await ops.sweep_disputes(P3)
        assert again["i_know_below_claim"] == 0 and again["i_know_stuck"] == 0


async def test_i_know_below_claim_without_0091_falls_back_to_stuck(sie03db):
    """洞察服务新镜像先于迁移 0091 上线：守卫拒绝新流转，清理只把这条计入 stuck，其余异议照常处理（整轮不回滚）"""
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(2, NODE_A, "stable", (4, 5), now), mr(1, NODE_B, "execute", (2, 3), now)])
    cid, cid_b = claim_of(db, NODE_A), claim_of(db, NODE_B)
    down = (ROOT / "db" / "migrations" / "0091_insight__dispute_below_claim.down.sql").read_text(encoding="utf-8")
    up = (ROOT / "db" / "migrations" / "0091_insight__dispute_below_claim.up.sql").read_text(encoding="utf-8")
    async with Ops(db) as ops:
        from insight.dispute import StubVerificationScheduler
        out = await ops.raise_dispute(S4, cid, "i_know", "student", SA4, StubVerificationScheduler(), P3)
        slip = await ops.raise_dispute(S4, cid_b, "one_off_slip", "student", SA4, StubVerificationScheduler(), P3)
        await sync(db, [mr(2, NODE_A, "understand", (4, 5, 6), await db_now(db)), mr(1, NODE_B, "execute", (2, 3), now)])
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "refuted"
        db.psql(f"SET session_replication_role = replica; UPDATE insight.dispute SET created_at = now() - interval '15 days' "
                f"WHERE id = '{slip.dispute_id}';")
        db.psql(down)                                           # 只在一次性库：回到 0090 的流转表与守卫
        try:
            counts = await ops.sweep_disputes(P3)
        finally:
            db.psql(up)
    assert counts["i_know_below_claim"] == 0 and counts["i_know_stuck"] == 1 and counts["slip_recorded"] == 1
    assert q(db, f"SELECT status FROM insight.dispute WHERE id = '{out.dispute_id}'") == "verifying"
    assert q(db, f"SELECT status FROM insight.dispute WHERE id = '{slip.dispute_id}'") == "resolved_unsupported"


async def test_i_know_closing_needs_refuted_claim(sie03db):
    """只有“判断已推翻、异议仍在验证中”才以 verification_below_claim 结案：判断还在待验证时不动；判断被撤回（依据撤下）
    不是验证的结论，仍只计 stuck（没有对应的结案方式）"""
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(2, NODE_A, "stable", (4, 5), now)])
    cid = claim_of(db, NODE_A)
    async with Ops(db) as ops:
        from insight.dispute import StubVerificationScheduler
        out = await ops.raise_dispute(S4, cid, "i_know", "student", SA4, StubVerificationScheduler(), P3)
        counts = await ops.sweep_disputes(P3)                       # 判断待验证：不结案、不算 stuck
        assert counts["i_know_below_claim"] == 0 and counts["i_know_stuck"] == 0
        assert q(db, f"SELECT status FROM insight.dispute WHERE id = '{out.dispute_id}'") == "verifying"
        await sync(db, [])                                          # 依据撤下 → 判断撤回（不是推翻）
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "withdrawn"
        counts = await ops.sweep_disputes(P3)
        assert counts["i_know_below_claim"] == 0 and counts["i_know_stuck"] == 1
        assert q(db, f"SELECT status FROM insight.dispute WHERE id = '{out.dispute_id}'") == "verifying"


async def test_dispute_identity_and_existence_hiding(sie03db):
    db = sie03db
    reset(db)
    reset(db, (S5,))
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "execute", (0, 1), now),
                    dataclasses.replace(mr(1, NODE_B, "execute", (2, 3), now), subject="wenli", evidence_ids=(E[0],))])  # 文砺：只给 agent
    cid = claim_of(db, NODE_A)
    wenli = q(db, f"SELECT id FROM insight.claim WHERE student_id = '{S4}' AND subject = 'wenli'")
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        missing = await call(client, "insight.dispute", dispute_body(stu("syn-dispute-miss-0001"), str(uuid.uuid4()), "i_know"), "bff")
        assert missing.status_code == 404
        cases = [
            dispute_body(gua("syn-dispute-case-0001", actor=SA4), cid, "i_know"),           # 自称家长、实为学生账号：身份不符
            dispute_body(gua("syn-dispute-case-0002", actor=GB), cid, "data_error"),         # 没有绑定的家长
            dispute_body(stu("syn-dispute-case-0003", actor=SA5), cid, "i_know"),            # 别的学生的账号
            dispute_body(stu("syn-dispute-case-0004", student=S5, actor=SA5), cid, "i_know"),  # 判断不属于 student_ref
            dispute_body(stu("syn-dispute-case-0005"), wenli, "i_know"),                      # 判断对学生不可见
            dispute_body(gua("syn-dispute-case-0007"), wenli, "data_error"),                   # 不可见且事实定位不了：先 404（F3）
        ]
        for b in cases:
            r = await call(client, "insight.dispute", b, "bff")
            assert r.status_code == 404
            got, want = r.json(), missing.json()
            got.pop("request_id", None), want.pop("request_id", None)
            assert got == want and "detail" not in got
        # “那次只是失误”只能由学生本人提出：家长 → 契约校验不过
        r = await call(client, "insight.dispute", dispute_body(gua("syn-dispute-case-0006"), cid, "one_off_slip"), "bff")
        assert r.status_code == 400
    # 全部回滚：没有异议、没有复核任务、判断没动
    assert q(db, f"SELECT count(*) FROM insight.dispute WHERE student_id = '{S4}'") == "0"
    assert q(db, f"SELECT count(*) FROM platform.review_task WHERE student_id = '{S4}'") == "0"
    assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "hypothesis"


# ---------- 撤回异议（insight.dispute_withdraw，sie-deletion-generation 3c） ----------
def withdraw_body(ctx: dict, dispute_id: str) -> dict:
    return {"context": ctx, "dispute_id": dispute_id}


async def test_dispute_withdraw_only_by_raiser_and_only_while_open(sie03db):
    """只撤回本人提出、还没有结束的异议：别人（同一学生的家长、别的学生、不属于 student_ref、不存在）一律同一个 404 且不改任何行；
    撤回只结束异议单（判断仍待验证、验证任务引用不动）；同 key 重放、换 key 重试都回同一结果，同 key 异体 409；
    以其他方式结束的异议 409；家长撤回自己提出的异议，学生撤不了家长的"""
    db = sie03db
    reset(db)
    reset(db, (S5,))
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "execute", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now), mr(2, NODE_C, "execute", (4,), now)])
    cid, cid_b, cid_c = claim_of(db, NODE_A), claim_of(db, NODE_B), claim_of(db, NODE_C)
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        r = await call(client, "insight.dispute", dispute_body(stu("syn-withdraw-raise-0001"), cid, "i_know"), "bff")
        assert r.status_code == 200, r.text
        did = r.json()["result"]["dispute_id"]
        refs = q(db, f"SELECT verification_task_refs::text FROM insight.dispute WHERE id = '{did}'")
        missing = await call(client, "insight.dispute_withdraw", withdraw_body(stu("syn-withdraw-miss-0001"), str(uuid.uuid4())), "bff")
        assert missing.status_code == 404 and C.problem_errors(missing.json()) == []
        for b in [
            withdraw_body(gua("syn-withdraw-case-0001"), did),                           # 同一学生的家长：不是本人提出的
            withdraw_body(gua("syn-withdraw-case-0002", actor=SA4), did),                # 学生账号自称家长：身份对不上
            withdraw_body(stu("syn-withdraw-case-0003", actor=SA5), did),                # 别的学生的账号（再核对不通过）
            withdraw_body(stu("syn-withdraw-case-0004", student=S5, actor=SA5), did),    # 异议不属于 student_ref
        ]:
            got = await call(client, "insight.dispute_withdraw", b, "bff")
            assert got.status_code == 404
            g, w = got.json(), missing.json()
            g.pop("request_id", None), w.pop("request_id", None)
            assert g == w and "detail" not in g
        assert q(db, f"SELECT status FROM insight.dispute WHERE id = '{did}'") == "verifying"
        # 编排层不能撤回（契约只给 BFF）
        orch = await call(client, "insight.dispute_withdraw", withdraw_body(stu("syn-withdraw-orch-0001"), did), "orchestrator")
        assert orch.status_code == 403

        body = withdraw_body(stu("syn-withdraw-own-0001"), did)
        r = await call(client, "insight.dispute_withdraw", body, "bff")
        assert r.status_code == 200, r.text
        out = r.json()
        assert C.validate("InsightDisputeWithdrawResponse", out) == []
        assert out["result"]["dispute_id"] == did and out["result"]["status"] == "withdrawn" and out["evidence_ids"] == []
        assert q(db, f"SELECT status || '|' || result_note_code || '|' || (resolved_at = '{out['result']['withdrawn_at']}'::timestamptz) "
                     f"FROM insight.dispute WHERE id = '{did}'") == "withdrawn|withdrawn_by_raiser|true"
        # 只结束异议单：判断仍待验证，验证任务引用不动
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "to_verify"
        assert q(db, f"SELECT verification_task_refs::text FROM insight.dispute WHERE id = '{did}'") == refs
        assert idem_row(db, "syn-withdraw-own-0001") == f"bff|insight.dispute_withdraw|dispute|{did}|86400|64"
        retry = copy.deepcopy(body)
        retry["context"]["request_id"] = str(uuid.uuid4())
        assert (r2 := await call(client, "insight.dispute_withdraw", retry, "bff")).status_code == 200 and r2.json() == out
        r3 = await call(client, "insight.dispute_withdraw", withdraw_body(stu("syn-withdraw-own-0002"), did), "bff")
        assert r3.status_code == 200 and r3.json()["result"] == out["result"]  # 换 key：已被本人撤回 → 现状
        other = copy.deepcopy(retry)
        other["dispute_id"] = str(uuid.uuid4())
        r4 = await call(client, "insight.dispute_withdraw", other, "bff")
        assert r4.status_code == 409 and r4.json()["code"] == "IDEMPOTENCY_CONFLICT"
        # 撤回的异议之后不再参与“我其实会”的结案
        res = await sync(db, [mr(0, NODE_A, "stable", (0, 1, 5), await db_now(db)), mr(1, NODE_B, "execute", (2, 3), now),
                              mr(2, NODE_C, "execute", (4,), now)])
        assert did not in {d for d, _ in res.settled}
        assert q(db, f"SELECT status || '|' || result_note_code FROM insight.dispute WHERE id = '{did}'") == "withdrawn|withdrawn_by_raiser"

        # 以其他方式结束的（“那次只是失误”观察期满）：409，状态不变
        r = await call(client, "insight.dispute", dispute_body(stu("syn-withdraw-slip-0001"), cid_b, "one_off_slip"), "bff")
        slip = r.json()["result"]["dispute_id"]
        db.psql(f"SET session_replication_role = replica; UPDATE insight.dispute SET created_at = now() - interval '15 days' WHERE id = '{slip}';")
        async with Ops(db) as ops:
            assert (await ops.sweep_disputes(P3))["slip_recorded"] == 1
        closed = await call(client, "insight.dispute_withdraw", withdraw_body(stu("syn-withdraw-closed-0001"), slip), "bff")
        assert closed.status_code == 409 and C.problem_errors(closed.json()) == []
        assert q(db, f"SELECT status FROM insight.dispute WHERE id = '{slip}'") == "resolved_unsupported"

        # 家长提出的异议：学生撤不了（404），家长本人能撤
        r = await call(client, "insight.dispute", dispute_body(gua("syn-withdraw-graise-0001"), cid_c, "i_know"), "bff")
        assert r.status_code == 200, r.text
        gd = r.json()["result"]["dispute_id"]
        assert (await call(client, "insight.dispute_withdraw", withdraw_body(stu("syn-withdraw-gcase-0001"), gd), "bff")).status_code == 404
        g = await call(client, "insight.dispute_withdraw", withdraw_body(gua("syn-withdraw-gown-0001"), gd), "bff")
        assert g.status_code == 200 and g.json()["result"]["status"] == "withdrawn"
    assert q(db, f"SELECT status || '|' || raised_by_role FROM insight.dispute WHERE id = '{gd}'") == "withdrawn|guardian"


async def test_dispute_withdraw_replay_of_missing_dispute_is_not_found(sie03db):
    """幂等记录指向的异议已不存在：重放按“不存在”回 404，不重新执行"""
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "execute", (0, 1), now)])
    cid = claim_of(db, NODE_A)
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        did = (await call(client, "insight.dispute", dispute_body(stu("syn-wmiss-raise-0001"), cid, "one_off_slip"), "bff")).json()["result"]["dispute_id"]
        body = withdraw_body(stu("syn-wmiss-withdraw-0001"), did)
        assert (await call(client, "insight.dispute_withdraw", body, "bff")).status_code == 200
        db.psql(f"SET session_replication_role = replica; DELETE FROM insight.dispute WHERE id = '{did}';")
        r = await call(client, "insight.dispute_withdraw", body, "bff")
        assert r.status_code == 404 and C.problem_errors(r.json()) == []


# ---------- 异议：那次只是失误 ----------
async def test_one_off_slip_records_self_statement_only(sie03db):
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "execute", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now)])
    cid, cid_b = claim_of(db, NODE_A), claim_of(db, NODE_B)
    hist_before = q(db, f"SELECT count(*) FROM insight.claim_history WHERE claim_id = '{cid}'")
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        r = await call(client, "insight.dispute", dispute_body(stu("syn-dispute-slip-0001"), cid, "one_off_slip"), "bff")
        assert r.status_code == 200 and C.validate("InsightDisputeResponse", r.json()) == []
        res = r.json()["result"]
        assert res["next_step"] == "observe_followups" and set(res) == {"dispute_id", "next_step"}
        r = await call(client, "insight.dispute", dispute_body(stu("syn-dispute-slip-0002"), cid_b, "one_off_slip"), "bff")
        other = r.json()["result"]["dispute_id"]
    did = res["dispute_id"]
    # 只记学生自述：判断不变（没有新的历史），异议行来源 self；没有任何标签或评价列
    assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "hypothesis"
    assert q(db, f"SELECT count(*) FROM insight.claim_history WHERE claim_id = '{cid}'") == hist_before
    assert q(db, f"SELECT status || '|' || source_type FROM insight.dispute WHERE id = '{did}'") == "open|self"
    cols = set(q(db, "SELECT string_agg(column_name, ',') FROM information_schema.columns WHERE table_schema = 'insight' "
                     "AND table_name = 'dispute'").split(","))
    assert not {c for c in cols if any(w in c for w in ("label", "tag", "careless", "trait", "comment", "note_text"))}
    async with Ops(db) as ops:
        assert (await ops.sweep_disputes(P3))["slip_recorded"] == 0
        db.psql(f"SET session_replication_role = replica; UPDATE insight.dispute SET created_at = now() - interval '15 days' WHERE id = '{did}';")
        await sync(db, [mr(0, NODE_A, "execute", (0, 1), now)])  # NODE_B 的依据撤下 → 判断撤回
        counts = await ops.sweep_disputes(P3)
    assert counts["slip_recorded"] == 1 and counts["slip_rejected"] == 1
    assert q(db, f"SELECT status || '|' || result_note_code FROM insight.dispute WHERE id = '{did}'") == \
        "resolved_unsupported|self_statement_recorded"
    assert q(db, f"SELECT status || '|' || result_note_code FROM insight.dispute WHERE id = '{other}'") == "rejected|claim_no_longer_visible"
    assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "hypothesis"


# ---------- 异议：数据有误 ----------
async def test_data_error_fact_correction_withdraws_and_recomputes(sie03db):
    db = sie03db
    reset(db)
    now = await db_now(db)
    rows = [mr(0, NODE_A, "execute", (0, 1), now), mr(3, NODE_C, "transfer", (6, 7), now)]
    await sync(db, rows)
    c_mastery, c_transfer, a_mastery = claim_of(db, NODE_C), claim_of(db, NODE_C, TPL_TRANSFER), claim_of(db, NODE_A)
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        r = await call(client, "insight.dispute", dispute_body(gua("syn-dispute-data-0001"), c_mastery, "data_error"), "bff")
        assert r.status_code == 200, r.text
        assert C.validate("InsightDisputeResponse", r.json()) == []
        res = r.json()["result"]
        # 事实：判断证据里最近一条对上的作答
        assert res["next_step"] == "open_fact_for_correction" and res["fact_ref"] == f"attempt:{AT4[7]}"
        r = await call(client, "insight.dispute", dispute_body(gua("syn-dispute-data-0002"), a_mastery, "data_error"), "bff")
        confirm_id = r.json()["result"]["dispute_id"]
    did = res["dispute_id"]
    assert q(db, f"SELECT status || '|' || cardinality(reasons) FROM platform.review_task WHERE source_kind = 'claim' "
                 f"AND source_id = '{c_mastery}'") == "open|1"
    assert q(db, f"SELECT status FROM insight.claim WHERE id = '{c_mastery}'") == "hypothesis"  # 进队不改判断
    async with Ops(db) as ops:
        before = await ops.settle_fact_corrections(S4, rows, P)
        assert before.settled == ()  # 事实还没更正
        # 原录入通道更正事实（改判：新判分取代旧判分）——以超级用户模拟判分改判，只为夹具
        db.psql(f"""SET session_replication_role = replica;
          WITH old AS (SELECT id FROM platform.grade_result WHERE attempt_id = '{AT4[7]}' AND superseded_by IS NULL),
               ins AS (INSERT INTO platform.grade_result (student_id, subject, attempt_id, attempt_occurred_at, verdict, rubric_version,
                         score_total, max_total, calibrated, confidence, source_version, model_version, human_review_required, semantics,
                         evidence_ids, source_request_id)
                       SELECT student_id, subject, attempt_id, attempt_occurred_at, 'correct', rubric_version, 1, 1, true, 1, source_version,
                              model_version, false, semantics, ARRAY[gen_random_uuid()], gen_random_uuid()
                         FROM platform.grade_result WHERE id = (SELECT id FROM old) RETURNING id)
          UPDATE platform.grade_result SET superseded_by = (SELECT id FROM ins), superseded_at = now() WHERE id = (SELECT id FROM old);""")
        after_rows = [mr(0, NODE_A, "execute", (0, 1), now), mr(3, NODE_C, "transfer", (6, 7, 8), await db_now(db))]
        out = await ops.settle_fact_corrections(S4, after_rows, P)
        assert out.settled == ((did, "fact_corrected"),)
        # 相关判断 100% 撤回：同一依据行生成的知识掌握与知识迁移判断
        assert set(out.withdrawn_claims) == {c_mastery, c_transfer}
        assert q(db, f"SELECT string_agg(DISTINCT status::text, ',') FROM insight.claim WHERE id IN ('{c_mastery}', '{c_transfer}')") == "withdrawn"
        assert q(db, f"SELECT reason FROM insight.claim_history WHERE claim_id = '{c_mastery}' ORDER BY at DESC LIMIT 1") == "fact_corrected"
        # 重算：同一事务按判断生成重新生成
        assert out.sync is not None and {(o.unit[2], o.to_status) for o in out.sync.ops if o.claim_id is None} == \
            {(NODE_C, "hypothesis")}
        assert claim_of(db, NODE_C) not in ("", c_mastery) and claim_of(db, NODE_C, TPL_TRANSFER) not in ("", c_transfer)
        assert q(db, f"SELECT status || '|' || result_note_code FROM insight.dispute WHERE id = '{did}'") == "fact_corrected|fact_corrected"
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{a_mastery}'") == "hypothesis"
        # 复核结论“数据无误”：维持
        await ops.confirm_data(S4, confirm_id)
        assert q(db, f"SELECT status || '|' || result_note_code FROM insight.dispute WHERE id = '{confirm_id}'") == \
            "resolved_unsupported|data_confirmed"
        with pytest.raises(Exception):
            await ops.confirm_data(S4, confirm_id)


# ---------- 预测、冻结与对账 ----------
class StaticMastery:
    def __init__(self, rows) -> None:
        self._rows = list(rows)

    async def rows(self, student, subject, node_ids):
        return [r for r in self._rows if r.student_id == student and r.subject == subject and r.node_id in node_ids]


async def bff(db, account: str) -> asyncpg.Connection:
    c = await asyncpg.connect(**db.connect_kwargs(BFF_ROLE))
    await c.execute("SELECT set_config('app.account_id', $1, false)", account)
    return c


EXAM_MAP = "6d500000-0000-4000-8000-0000000000e1"  # 没有已发布数学地图时，录考试安排临时用的合成已发布版本（录完即删）


def ensure_exam_nodes(db, nodes: list[str]) -> bool:
    """迁移 0077：考试安排的范围节点必须在已发布数学地图里、知识点层。已有已发布地图就在它上面追加（ON CONFLICT DO NOTHING，
    与 test_kge04_db 同一合成主题 MATH.SYN.EQ）；没有就建一个临时已发布版本，返回 True 由调用方录完后删掉（不影响后面的模块各自建地图）"""
    created = q(db, "SELECT count(*) FROM kge.map_version WHERE subject = 'aya' AND status = 'published'") == "0"
    rows = ", ".join(f"((SELECT id FROM m), '{n}', 'node', '{n.rsplit('.', 1)[0]}', 'kp', '（合成）考试范围节点', '{{apply}}')" for n in nodes)
    db.psql(("SET session_replication_role = replica;"
             + (f"INSERT INTO kge.map_version (id, subject, standard_year, version, status, published_at) VALUES "
                f"('{EXAM_MAP}', 'aya', 2022, '0.0.5', 'published', now());" if created else "")
             + "WITH m AS (SELECT id FROM kge.map_version WHERE subject = 'aya' AND status = 'published') "
               "INSERT INTO kge.knowledge_node (map_version_id, id, level, parent_id, kind, name, cognitive_levels) VALUES "
               "((SELECT id FROM m), 'MATH.SYN', 'domain', NULL, NULL, '（合成）领域', '{}'), "
               "((SELECT id FROM m), 'MATH.SYN.EQ', 'topic', 'MATH.SYN', NULL, '（合成）主题', '{}'), "
             + rows + " ON CONFLICT DO NOTHING; SET session_replication_role = origin;"))
    return created


def drop_exam_map(db) -> None:
    db.psql(f"SET session_replication_role = replica; DELETE FROM kge.knowledge_node WHERE map_version_id = '{EXAM_MAP}'; "
            f"DELETE FROM kge.map_version WHERE id = '{EXAM_MAP}'; SET session_replication_role = origin;")


async def plan_exam(db, exam_type: str, day, full: int, nodes: list[str], student: str = S4) -> str:
    created = ensure_exam_nodes(db, nodes)
    c = await bff(db, GC)
    try:
        return str(await c.fetchval("SELECT insight.submit_exam_plan($1::uuid, 'aya', $2, $3::date, $4::numeric, $5::text[])",
                                    student, exam_type, day, full, nodes))
    finally:
        await c.close()
        if created:
            drop_exam_map(db)


async def score_exam(db, plan: str, raw: float, student: str = S4) -> str:
    c = await bff(db, GC)
    try:
        return str(await c.fetchval("SELECT insight.submit_exam_score($1::uuid, $2::uuid, $3::numeric)", student, plan, raw))
    finally:
        await c.close()


async def shanghai_today(db):
    c = await asyncpg.connect(**db.connect_kwargs("postgres"))
    try:
        return await c.fetchval("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date")
    finally:
        await c.close()


def exam_body(key: str, exam_type: str, day, full: int, nodes: list[str], student: str = S4) -> dict:
    return {"context": agent_ctx(student, idempotency_key=key),
            "exam": {"subject": "aya", "exam_type": exam_type, "exam_date": day.isoformat(), "full_score": full, "scope_node_ids": nodes}}


async def freeze_today(db, plan: str) -> int:
    """模拟到了考试当天：把考试安排的日期改成今天（超级用户 replica，只为夹具），再由调度器冻结"""
    db.psql(f"SET session_replication_role = replica; UPDATE insight.exam_record SET exam_date = "
            f"(now() AT TIME ZONE 'Asia/Shanghai')::date WHERE id = '{plan}';")
    conn = await connect_scheduler(**db.connect_kwargs(SCHEDULER_ROLE))
    try:
        return await freeze_due_predictions(conn)
    finally:
        await conn.close()


async def test_predict_replay_returns_current_state(sie03db):
    """预测的幂等重放（0070）：按记录里的预测 ID 回库重读——同一场考试冻结前被另一个 key 的预测更新过，重放返回更新后的当前值
    （同一条预测、同一条判断）；编排层的记录 caller = orchestrator"""
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "stable", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now)])
    tomorrow = await shanghai_today(db) + timedelta(days=1)
    await plan_exam(db, "monthly", tomorrow, 100, [NODE_A, NODE_B])
    few = StaticMastery([mr(0, NODE_A, "stable", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now)])
    many = StaticMastery([mr(0, NODE_A, "stable", tuple(range(0, 8)), now), mr(1, NODE_B, "execute", tuple(range(8, 16)), now)])
    first = exam_body("syn-idem-predict-0001", "monthly", tomorrow, 100, [NODE_A, NODE_B])
    async with running_app(db, verifier=VERIFIER, sie03=P3, mastery=few) as client:
        r1 = await call(client, "insight.predict", first)
        assert r1.status_code == 200, r1.text
    pid = r1.json()["result"]["prediction_id"]
    assert idem_row(db, "syn-idem-predict-0001") == f"orchestrator|insight.predict|prediction|{pid}|86400|64"
    async with running_app(db, verifier=VERIFIER, sie03=P3, mastery=many) as client:
        r2 = await call(client, "insight.predict", exam_body("syn-idem-predict-0002", "monthly", tomorrow, 100, [NODE_A, NODE_B]))
        assert r2.status_code == 200 and r2.json()["result"]["prediction_id"] == pid
        retry = copy.deepcopy(first)
        retry["context"]["request_id"] = str(uuid.uuid4())
        r3 = await call(client, "insight.predict", retry)
        assert r3.status_code == 200 and C.validate("InsightPredictResponse", r3.json()) == []
        assert r3.json() == r2.json()  # 同一条预测的当前值（证据更多、区间更窄），不是首次调用时的旧值
        assert r3.json()["result"]["high"] - r3.json()["result"]["low"] < r1.json()["result"]["high"] - r1.json()["result"]["low"]
        bad = copy.deepcopy(first)
        bad["exam"]["full_score"] = 120
        r4 = await call(client, "insight.predict", bad)
        assert r4.status_code == 409 and r4.json()["code"] == "IDEMPOTENCY_CONFLICT"

async def test_predict_freeze_and_reconcile_end_to_end(sie03db):
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "stable", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now)])
    node_a = claim_of(db, NODE_A)
    tomorrow = await shanghai_today(db) + timedelta(days=1)
    plan = await plan_exam(db, "monthly", tomorrow, 100, [NODE_A, NODE_B])
    few = StaticMastery([mr(0, NODE_A, "stable", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now)])
    many = StaticMastery([mr(0, NODE_A, "stable", tuple(range(0, 8)), now), mr(1, NODE_B, "execute", tuple(range(8, 16)), now)])
    async with running_app(db, verifier=VERIFIER, sie03=P3, mastery=few) as client:
        r = await call(client, "insight.predict", exam_body("syn-predict-0001", "monthly", tomorrow, 100, [NODE_A, NODE_B]))
        assert r.status_code == 200, r.text
        out = r.json()
        assert C.validate("InsightPredictResponse", out) == []
        res = out["result"]
        assert 0 <= res["low"] <= res["high"] <= 100 and res["interval_level"] == 0.8
        assert res["basis"] == {"node_count": 2, "evidence_count": 4} and set(out["evidence_ids"]) == {E4[i] for i in range(4)}
        freeze_at = q(db, f"SELECT extract(epoch FROM insight.exam_freeze_at('{tomorrow.isoformat()}'))::bigint")
        assert q(db, f"SELECT extract(epoch FROM '{res['frozen_at']}'::timestamptz)::bigint") == freeze_at  # 预定冻结时间
        cl = q(db, f"SELECT target_type || '|' || target_id || '|' || status || '|' || array_to_string(visibility, ',') || '|' || source_type "
                   f"FROM insight.claim WHERE id = '{res['claim_id']}'")
        assert cl == f"exam|{plan}|hypothesis|agent|inferred"
        assert q(db, f"SELECT claim_id || '|' || level || '|' || coalesce(frozen_at::text, '-') FROM insight.exam_prediction "
                     f"WHERE id = '{res['prediction_id']}'") == f"{res['claim_id']}|0.80|-"
        width_few = res["high"] - res["low"]
    async with running_app(db, verifier=VERIFIER, sie03=P3, mastery=many) as client:
        r = await call(client, "insight.predict", exam_body("syn-predict-0002", "monthly", tomorrow, 100, [NODE_A, NODE_B]))
        res2 = r.json()["result"]
        assert r.status_code == 200 and res2["prediction_id"] == res["prediction_id"] and res2["claim_id"] == res["claim_id"]
        assert res2["high"] - res2["low"] < width_few  # 证据多则窄
        assert q(db, f"SELECT reason FROM insight.claim_history WHERE claim_id = '{res['claim_id']}' ORDER BY at DESC LIMIT 1") == "revised"
        # 找不到考试安排 → 404；与安排不符 → 400；超出契约响应的分数上限 → 400
        r = await call(client, "insight.predict", exam_body("syn-predict-0003", "monthly", tomorrow + timedelta(days=1), 100, [NODE_A]))
        assert r.status_code == 404
        r = await call(client, "insight.predict", exam_body("syn-predict-0004", "monthly", tomorrow, 120, [NODE_A, NODE_B]))
        assert r.status_code == 400
        r = await call(client, "insight.predict", exam_body("syn-predict-0005", "monthly", tomorrow, 100, [NODE_A]))
        assert r.status_code == 400
        await plan_exam(db, "final", tomorrow, 200, [NODE_A])
        r = await call(client, "insight.predict", exam_body("syn-predict-0006", "final", tomorrow, 200, [NODE_A]))
        assert r.status_code == 400
    async with running_app(db, verifier=VERIFIER, sie03=P3, mastery=NoMasterySource()) as client:
        await plan_exam(db, "midterm", tomorrow, 100, [NODE_C])
        r = await call(client, "insight.predict", exam_body("syn-predict-0007", "midterm", tomorrow, 100, [NODE_C]))
        assert r.status_code == 409 and C.problem_errors(r.json()) == []  # 没有掌握行：证据不足，不编造区间

    # 冻结：洞察服务调不了冻结函数；调度器在考试当天零点后冻结；冻结后库层拒绝修改，predict 返回冻结的原结果
    ins = await asyncpg.connect(**db.connect_kwargs(APP_ROLE))
    try:
        await ins.execute("SET ROLE starbuddy_insight")
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await ins.fetchval("SELECT insight.freeze_due_predictions(now())")
        with pytest.raises(SchedulerRoleError):
            await assert_scheduler_role(ins)
    finally:
        await ins.close()
    assert await freeze_today(db, plan) == 1
    frozen = q(db, f"SELECT frozen_at IS NOT NULL FROM insight.exam_prediction WHERE id = '{res['prediction_id']}'")
    assert frozen == "t"
    ins = await asyncpg.connect(**db.connect_kwargs(APP_ROLE))
    try:
        await ins.execute("SET ROLE starbuddy_insight")
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await ins.execute(f"UPDATE insight.exam_prediction SET interval_low = 0 WHERE id = '{res['prediction_id']}'")
    finally:
        await ins.close()
    sch = await connect_scheduler(**db.connect_kwargs(SCHEDULER_ROLE))
    try:  # 调度器不能写判断（判断只由洞察服务写）
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await sch.execute("UPDATE insight.claim SET change_reason = 'revised'")
    finally:
        await sch.close()
    today = await shanghai_today(db)
    async with running_app(db, verifier=VERIFIER, sie03=P3, mastery=few) as client:
        r = await call(client, "insight.predict", exam_body("syn-predict-0008", "monthly", today, 100, [NODE_A, NODE_B]))
        assert r.status_code == 200 and C.validate("InsightPredictResponse", r.json()) == []
        assert (r.json()["result"]["low"], r.json()["result"]["high"]) == (res2["low"], res2["high"])  # 冻结后不重算

    # 成绩（按安排录入，远低于区间）→ 对账卡：偏差节点的判断转待验证，偏差方向只用四值，每句带判断 ID
    score = await score_exam(db, plan, 0)
    async with Ops(db) as ops:
        card = await ops.reconcile_exam(S4, score, P3, forbidden_matcher(), node_results={NODE_A: 0.0, NODE_B: 0.5})
        assert card.blocked is None and card.adjustments == ("claims_to_verify",) and card.moved_claims == (node_a,)
        again = await ops.reconcile_exam(S4, score, P3, forbidden_matcher())
        assert again.card_id == card.card_id  # 一条预测一张卡
    assert q(db, f"SELECT status FROM insight.claim WHERE id = '{node_a}'") == "to_verify"
    assert q(db, f"SELECT reason FROM insight.claim_history WHERE claim_id = '{node_a}' ORDER BY at DESC LIMIT 1") == "exam_deviation"
    row = json.loads(q(db, f"SELECT to_jsonb(r) FROM insight.exam_reconciliation r WHERE id = '{card.card_id}'"))
    assert row["in_interval"] is False and row["deviation_directions"] == ["diagnosis_optimistic"]
    assert row["deviation_nodes"] == [NODE_A] and row["audience"] == ["student", "guardian"]
    rc = {s["claim_id"] for s in row["sentences"]}
    assert len(rc) == 1 and len(row["sentences"]) == 2 and all(s["template_key"] == TPL_RECONCILE for s in row["sentences"])
    rc_id = rc.pop()
    assert q(db, f"SELECT array_to_string(visibility, ',') || '|' || status || '|' || (value ->> 'position') FROM insight.claim "
                 f"WHERE id = '{rc_id}'") == "agent,student,guardian|hypothesis|below"
    # 卡片的每个方向、每个偏差节点都能在判断账本（对账判断的 value）里找到（契约审查 M2）
    value = json.loads(q(db, f"SELECT value FROM insight.claim WHERE id = '{rc_id}'"))
    assert value["directions"] == row["deviation_directions"] and value["deviation_nodes"] == row["deviation_nodes"]
    assert all(s["direction"] in value["directions"] for s in row["sentences"] if "direction" in s)
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        for ref in (score, plan):
            r = await call(client, "insight.reconcile", {"context": agent_ctx(S4), "exam_record_id": ref})
            assert r.status_code == 200, r.text
            out = r.json()
            assert C.validate("InsightReconcileResponse", out) == []
            res = out["result"]
            assert res["within_interval"] is False and res["actual_score"] == 0 and res["deviation_directions"] == ["diagnosis_optimistic"]
            assert res["adjustments"] == ["claims_to_verify"] and res["deviation_nodes"] == [NODE_A]
            assert [s["claim_id"] for s in res["statements"]] == [rc_id]
            assert res["statements"][0]["text"] == TEXT_RECONCILE.replace("{position}", "below")
        r = await call(client, "insight.reconcile", {"context": agent_ctx(S5), "exam_record_id": score})
        assert r.status_code == 404  # 不属于 student_ref：与不存在相同
    # 库层：卡片的句子不能引用对读者不可见的判断（预测判断只给 agent）
    ins = await asyncpg.connect(**db.connect_kwargs(APP_ROLE))
    try:
        await ins.execute("SET ROLE starbuddy_insight")
        pred = await ins.fetchrow(f"SELECT id, claim_id FROM insight.exam_prediction WHERE exam_record_id = '{plan}'")
        with pytest.raises(asyncpg.CheckViolationError):
            await ins.execute(
                """INSERT INTO insight.exam_reconciliation (student_id, prediction_id, exam_record_id, in_interval, deviation_directions,
                     adjustments, audience, sentences, algorithm_version)
                   VALUES ($1::uuid, $2, $3::uuid, false, '{time_shortage}', '{none}', '{student}', $4::jsonb, 'sie-reconcile@0.1.0')""",
                S4, pred["id"], score, json.dumps([{"claim_id": str(pred["claim_id"]), "template_key": TPL_PREDICT}]))
    finally:
        await ins.close()


async def frozen_exam(db, exam_type: str, raw: float, mastery_rows) -> tuple[str, str]:
    tomorrow = await shanghai_today(db) + timedelta(days=1)
    plan = await plan_exam(db, exam_type, tomorrow, 100, [NODE_A, NODE_B])
    async with Ops(db) as ops:
        await ops.predict(S4, {"subject": "aya", "exam_type": exam_type, "exam_date": tomorrow.isoformat(), "full_score": 100,
                               "scope_node_ids": [NODE_A, NODE_B]}, mastery_rows, P3)
    assert await freeze_today(db, plan) == 1
    return plan, await score_exam(db, plan, raw)


async def test_reconcile_blocks_without_direction_or_on_forbidden_text(sie03db):
    db = sie03db
    reset(db)
    now = await db_now(db)
    rows = [mr(0, NODE_A, "execute", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now)]
    await sync(db, rows)
    counts = "SELECT (SELECT count(*) FROM insight.claim WHERE student_id = '{s}') || '|' || " \
             "(SELECT count(*) FROM insight.exam_reconciliation WHERE student_id = '{s}')".format(s=S4)
    _plan, above = await frozen_exam(db, "monthly", 100, rows)
    before = q(db, counts)
    async with Ops(db) as ops:
        out = await ops.reconcile_exam(S4, above, P3, forbidden_matcher(), node_results={NODE_A: 1.0})
        assert out.blocked == "no_direction_for_above_interval" and out.card_id is None
        assert q(db, counts) == before  # 整笔回滚：没有新判断、没有卡、偏差节点的判断没动
        ok = await ops.reconcile_exam(S4, above, P3, forbidden_matcher(), directions=["item_type_transfer"])
        assert ok.card_id and ok.adjustments == ("none",)
        # 禁用推断 0：对账判断的模板渲染命中词表 → 不出卡、整笔回滚
        d = json.loads(P3_PATH.read_text(encoding="utf-8"))
        d["exam"]["templates"]["reconcile"]["key"] = TPL_RECONCILE_BAD
        bad_cfg = parse_sie03(d, env="test")
        _p2, below = await frozen_exam(db, "midterm", 0, rows)
        before = q(db, counts)
        out = await ops.reconcile_exam(S4, below, bad_cfg, forbidden_matcher(), node_results={NODE_A: 0.0})
        assert out.blocked == "render_blocked" and q(db, counts) == before
        assert q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{S4}' AND status = 'to_verify'") == "0"
    fm = forbidden_matcher()
    assert fm(TEXT_PREDICT) == [] and fm(TEXT_RECONCILE) == [] and fm(TEXT_RECONCILE_BAD) != []


# ---------- 触发规则 ----------
async def ensure_s3_metric_claims(db) -> None:
    """S3 的中圈指标判断（降负规则的引用对象）：库里没有就按种子数据算一遍"""
    if not q(db, f"SELECT 1 FROM insight.claim WHERE student_id = '{S3}' AND target_type = 'metric' LIMIT 1"):
        pool = await create_pool(**db.connect_kwargs(APP_ROLE))
        try:
            tags = {("aya", f"syn-item-{i:03d}"): ("MATH.SYN.EQ.LINEAR", "apply") for i in range(1, 27)}
            await InsightStore(pool).recompute_metrics(S3, P, forbidden_matcher(), tags)
        finally:
            await pool.close()


def s3_reduce_load_metric_ids(db) -> set[str]:
    keys = ", ".join(f"'{k}'" for k in P3.triggers.reduce_load_metric_keys)
    return set(q(db, f"SELECT string_agg(id::text, ',') FROM insight.claim WHERE student_id = '{S3}' AND target_type = 'metric' "
                     f"AND status IN ('hypothesis', 'established') AND expires_at > now() "
                     f"AND split_part(target_id, '.', 1) IN ({keys})").split(","))


async def test_triggers_suggest_only_and_dispatch_needs_signoff(sie03db):
    db = sie03db
    reset(db)
    db.psql(f"SET session_replication_role = replica; DELETE FROM insight.intervention_log WHERE student_id = '{S3}';")
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "execute", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now, retest=now + timedelta(days=1))])
    # 由假设升为成立（证据够、策略已签字）：证据化鼓励的依据
    await sync(db, [mr(0, NODE_A, "stable", (0, 1, 2, 3, 4, 5), now, conf=0.8), mr(1, NODE_B, "execute", (2, 3), now, retest=now + timedelta(days=1))], PS)
    a, b = claim_of(db, NODE_A), claim_of(db, NODE_B)
    assert q(db, f"SELECT status FROM insight.claim WHERE id = '{a}'") == "established"
    async with Ops(db) as ops:
        got = await ops.evaluate_triggers(S4, P3)
        keys = {(s.rule_key, s.action, s.claim_ids) for _id, s in got}
        assert ("reminder.review_due", "plan_review_node", (b,)) in keys
        assert ("encourage.progress", "encourage_with_evidence", (a,)) in keys
        assert not any(k[0].startswith("reduce_load") for k in keys)  # S4 没有中圈指标判断：不降负
        assert await ops.evaluate_triggers(S4, P3) == []  # 去重
        assert q(db, f"SELECT string_agg(DISTINCT status || '@' || params_version, ',') FROM insight.intervention_log "
                     f"WHERE student_id = '{S4}'") == "suggested@syn-triggers@0.1.0"
        # 未签字：一律不下发
        with pytest.raises(Unavailable):
            await ops.dispatch_triggers(S4, P3)
        d = json.loads(P3_PATH.read_text(encoding="utf-8"))
        d.update(synthetic=False, signed_by="test-signer", signed_at="2026-09-30")
        signed = parse_sie03(d, env="test")
        # 配置已签字但库里没有签字登记：库层拒绝，整笔回滚
        with pytest.raises(Unavailable):
            await ops.dispatch_triggers(S4, signed)
        assert q(db, f"SELECT count(*) FROM insight.intervention_log WHERE student_id = '{S4}' AND status = 'dispatched'") == "0"
        db.psql("INSERT INTO insight.intervention_rule_signoff (rule_key, params_version, signed_by, signed_at) VALUES "
                "('reminder.review_due', 'syn-triggers@0.1.0', 'test-signer', now()), "
                "('encourage.progress', 'syn-triggers@0.1.0', 'test-signer', now()) ON CONFLICT DO NOTHING;")
        with pytest.raises(Unavailable):
            await ops.dispatch_triggers(S4, P3)  # 库里有签字登记，但配置未签字：服务这一道照样不下发
        assert q(db, f"SELECT count(*) FROM insight.intervention_log WHERE student_id = '{S4}' AND status = 'dispatched'") == "0"
        # 下发时再核判断：鼓励引用的判断已转待验证 → 库层拒绝
        db.psql(f"SET ROLE starbuddy_insight; UPDATE insight.claim SET status = 'to_verify', change_reason = 'expired' WHERE id = '{a}';")
        with pytest.raises(Unavailable):
            await ops.dispatch_triggers(S4, signed)
        db.psql(f"SET session_replication_role = replica; DELETE FROM insight.intervention_log WHERE student_id = '{S4}' "
                "AND rule_key = 'encourage.progress';")
        assert await ops.dispatch_triggers(S4, signed) == 1
        assert q(db, f"SELECT status FROM insight.intervention_log WHERE student_id = '{S4}'") == "dispatched"
        # 降负：S3 有中圈指标判断；最近一周“连错后退出”多于上一周 → 缩短、插熟悉题、询问原因
        await ensure_s3_metric_claims(db)
        db.psql(f"""INSERT INTO insight.behavior_event (student_id, kind, payload, occurred_at, recorded_by, idempotency_key) VALUES
          ('{S3}', 'exit_after_errors', '{{}}', now() - interval '1 day', 'orchestrator', gen_random_uuid()),
          ('{S3}', 'exit_after_errors', '{{}}', now() - interval '2 days', 'orchestrator', gen_random_uuid());""")
        try:
            got = await ops.evaluate_triggers(S3, P3)
            reduce = [s for _id, s in got if s.rule_key == "reduce_load.exit_after_errors"]
            assert {s.action for s in reduce} == {"shorten_task", "insert_familiar_item", "ask_reason"}
            assert all(set(s.claim_ids) == s3_reduce_load_metric_ids(db) for s in reduce)
        finally:
            db.psql(f"SET session_replication_role = replica; DELETE FROM insight.behavior_event WHERE student_id = '{S3}' "
                    f"AND kind = 'exit_after_errors'; DELETE FROM insight.intervention_log WHERE student_id = '{S3}';")
    # 学科服务（编排层、今日计划）可读，BFF 不可读
    for login, ok in ((LEARNING_ROLE, True), (BFF_ROLE, False)):
        c = await asyncpg.connect(**db.connect_kwargs(login))
        try:
            if ok:
                assert await c.fetchval(f"SELECT count(*) FROM insight.intervention_log WHERE student_id = '{S4}'") == 1
            else:
                with pytest.raises(asyncpg.InsufficientPrivilegeError):
                    await c.fetch("SELECT * FROM insight.intervention_log")
        finally:
            await c.close()



async def test_reduce_load_break_reads_real_activity(sie03db):
    """降负·中断（reduce_load.break）走真实的活动查询：最近一次活动取 behavior_event 的 session_start 与 platform.attempt
    的较晚者（180 天内）；距今满 break_days 天才出三条降负建议，引用中圈指标判断；不足就不出；当天再评估去重。
    不改种子数据的时间：按 S3 最近一次活动距今的整天数调 break_days（合成参数，只在本测试里用）"""
    db = sie03db
    reset(db)
    db.psql(f"SET session_replication_role = replica; DELETE FROM insight.intervention_log WHERE student_id = '{S3}';")
    await ensure_s3_metric_claims(db)
    metric_ids = s3_reduce_load_metric_ids(db)
    assert metric_ids
    last = f"""GREATEST((SELECT max(occurred_at) FROM insight.behavior_event WHERE student_id = '{S3}' AND kind = 'session_start'
                           AND occurred_at > now() - interval '180 days' AND occurred_at <= now()),
                        (SELECT max(occurred_at) FROM platform.attempt WHERE student_id = '{S3}'
                           AND occurred_at > now() - interval '180 days' AND occurred_at <= now()))"""
    gap = int(q(db, f"SELECT floor(extract(epoch FROM now() - {last}) / 86400)::int"))
    assert gap >= 1  # 种子：S3 最近的作答在约 1 天前，最近的 session_start 在 5 天前
    # 不足 break_days：不出中断建议（较晚的作答把较早的 session_start 盖过）
    waiting = dataclasses.replace(P3, triggers=dataclasses.replace(P3.triggers, break_days=gap + 1))
    breaks = "reduce_load.break"
    try:
        async with Ops(db) as ops:
            assert not [s for _id, s in await ops.evaluate_triggers(S3, waiting) if s.rule_key == breaks]
            due = dataclasses.replace(P3, triggers=dataclasses.replace(P3.triggers, break_days=gap))
            got = [s for _id, s in await ops.evaluate_triggers(S3, due) if s.rule_key.startswith("reduce_load")]
            assert {s.rule_key for s in got} == {breaks}  # 没有“连错后退出”事件：只有中断这一条规则
            assert sorted(s.action for s in got) == sorted(("shorten_task", "insert_familiar_item", "ask_reason"))
            assert all(set(s.claim_ids) == metric_ids for s in got)
            assert not [s for _id, s in await ops.evaluate_triggers(S3, due) if s.rule_key == breaks]  # dedup_days 内不重复
        assert q(db, f"SELECT string_agg(DISTINCT status || '@' || params_version, ',') FROM insight.intervention_log "
                     f"WHERE student_id = '{S3}' AND rule_key = '{breaks}'") == f"suggested@{P3.triggers.params_version}"
        assert q(db, f"SELECT count(*) FROM insight.intervention_log WHERE student_id = '{S3}' AND rule_key = '{breaks}'") == "3"
    finally:
        db.psql(f"SET session_replication_role = replica; DELETE FROM insight.intervention_log WHERE student_id = '{S3}';")


async def test_evaluate_students_job_writes_suggestions_only(sie03db):
    """触发规则定时评估（specs/sie-triggers-evaluate-job）：逐个学生写建议、当天再跑去重、只处理点名的学生、--limit 截断；
    全部是 suggested、不读写签字登记；某个学生被核对拒收时只回滚这一个、计 failed，其余照常"""
    from insight import jobs
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "execute", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now, retest=now + timedelta(days=1))])
    await sync(db, [mr(0, NODE_A, "stable", (0, 1, 2, 3, 4, 5), now, conf=0.8), mr(1, NODE_B, "execute", (2, 3), now, retest=now + timedelta(days=1))], PS)
    signoff = "SELECT count(*) FROM insight.intervention_rule_signoff"
    before = q(db, signoff)
    nobody = str(uuid.uuid4())
    log = f"SELECT count(*) FROM insight.intervention_log WHERE student_id = '{S4}'"
    async with Ops(db) as ops:
        none = await jobs.evaluate_students(ops, P3, [], 100)  # 点名为空（全部被处理判据滤掉）：一个也不处理
        assert none == {"students": 0, "truncated": False, "suggestions": {}, "failed": 0}
        capped = await jobs.evaluate_students(ops, P3, [nobody, S4], 1)  # 只处理前 limit 个：没有判断的学生不出建议
        assert capped == {"students": 1, "truncated": True, "suggestions": {}, "failed": 0}
        assert q(db, log) == "0"
        run = await jobs.evaluate_students(ops, P3, [nobody, S4], None)  # 不限：排在后面的学生也处理到
        assert run == {"students": 2, "truncated": False, "suggestions": {"encourage.progress": 1, "reminder.review_due": 1}, "failed": 0}
        assert q(db, log) == "2"
        again = await jobs.evaluate_students(ops, P3, [S4], 100)  # dedup_days 内不重复
        assert again["suggestions"] == {} and q(db, log) == "2"
        assert (await jobs.evaluate_students(ops, P3, [S4], 1))["truncated"] is False  # 正好 limit 个：没有截断
        assert q(db, f"SELECT string_agg(DISTINCT status, ',') FROM insight.intervention_log WHERE student_id = '{S4}'") == "suggested"

        class Refusing(Sie03Store):  # 模拟核对拒收（check_suggestions 的 ValueError、0033 守卫的 CheckViolationError）
            async def evaluate_triggers(self, student, params):
                if student == nobody:
                    raise ValueError("suggestion references a claim that is not usable")
                if student == S5:
                    raise asyncpg.CheckViolationError("intervention_claims_usable")
                return await super().evaluate_triggers(student, params)
        mixed = await jobs.evaluate_students(Refusing(ops.pool), P3, [nobody, S5, S4], 100)
        assert mixed["students"] == 3 and mixed["failed"] == 2 and mixed["suggestions"] == {}
    assert q(db, signoff) == before
    reset(db)


# ---------- 导出与删除（B15：不经洞察服务，BFF 直连 0035） ----------
async def test_export_and_erase_via_library_functions(sie03db):
    """导出与删除由 BFF 以家长会话直接调 0035 的库函数（specs/b15-export-erase-wiring）；洞察服务里这两个名字是未知工具（404）。
    这里以 BFF 角色走一遍库函数，再由洞察服务的调度器执行删除，核对判断账本随个人层清单一起删、别的学生不受影响"""
    db = sie03db
    reset(db, (S5,))
    now = await db_now(db)
    await sync(db, [MasteryRow(M5, S5, "aya", NODE_A, "apply", "execute", None, 0.5, (E4[0],), "kge-mastery@0.1.0.syn", now)], student=S5)
    s5_claim = claim_of(db, NODE_A, student=S5)
    async with Ops(db) as ops:
        from insight.dispute import StubVerificationScheduler
        await ops.raise_dispute(S5, s5_claim, "one_off_slip", "student", SA5, StubVerificationScheduler(), P3)
    s4_claims = q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{S4}'")
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        for tool in ("insight.export", "insight.erase"):
            r = await call(client, tool, {"context": gua(f"syn-{tool[8:]}-key-0001", S5, GC, LINK_C5)}, "bff")
            assert r.status_code == 404 and f"/v0/{tool}" not in {getattr(rt, "path", None) for rt in client.app.routes}
    c = await bff(db, GC)
    try:
        pkg = json.loads(await c.fetchval("SELECT platform.export_student_data($1::uuid)", S5))
        assert set(pkg["topics"]) and all(str(r.get("student_id", S5)) == S5 for rows in pkg["topics"].values() for r in rows)
        rid = await c.fetchval("SELECT platform.request_erasure($1::uuid)", S5)
        await c.fetchval("SELECT platform.confirm_erasure($1::uuid)", rid)
    finally:
        await c.close()
    c = await bff(db, GB)  # 没有绑定的家长
    try:
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await c.fetchval("SELECT platform.export_student_data($1::uuid)", S5)
    finally:
        await c.close()
    registry = q(db, "SELECT string_agg(DISTINCT erase_scope, ',' ORDER BY erase_scope) FROM platform.personal_table_registry "
                     "WHERE strategy = 'delete'")
    assert registry.split(",") == sorted(P3.erase_scopes)  # 配置里的删除范围仍与 0035 清单一致（B15 lessons：字段待下一版签字配置删）
    # 冷静期满（超级用户 replica 改时间，只为夹具）→ 调度器执行
    db.psql(f"SET session_replication_role = replica; UPDATE platform.erasure_request SET requested_at = now() - interval '9 days', "
            f"confirmed_at = now() - interval '8 days', cooling_off_until = now() - interval '1 day' WHERE id = '{rid}';")
    conn = await connect_scheduler(**db.connect_kwargs(SCHEDULER_ROLE))
    try:
        assert await execute_due_erasures(conn) == 1
    finally:
        await conn.close()
    pg = await asyncpg.connect(**db.connect_kwargs("postgres"))
    try:
        row = await pg.fetchrow("SELECT status, scopes FROM platform.erasure_request WHERE id = $1::uuid", rid)
    finally:
        await pg.close()
    assert row["status"] == "executed" and sorted(row["scopes"]) == registry.split(",")
    for sql in (f"SELECT count(*) FROM insight.claim WHERE student_id = '{S5}'", f"SELECT count(*) FROM insight.dispute WHERE student_id = '{S5}'",
                f"SELECT count(*) FROM insight.claim_history h WHERE h.claim_id = '{s5_claim}'"):
        assert q(db, sql) == "0"
    assert q(db, f"SELECT status FROM platform.account WHERE id = '{SA5}'") == "disabled"
    assert q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{S4}'") == s4_claims  # 别的学生不受影响


# ---------- 安全审查 F2、F4、F6 ----------
async def test_dispute_actor_checks_default_verifier_and_cache(sie03db):
    db = sie03db
    reset(db)
    now = await db_now(db)
    await sync(db, [mr(0, NODE_A, "execute", (0, 1), now)])
    cid = claim_of(db, NODE_A)
    body = dispute_body(stu("syn-dispute-cache-0001"), cid, "one_off_slip")
    from insight.service.tools import UnavailableVerifier
    # 授权核对不可用（ToolCore 的缺省）：一律不通过。create_app 的缺省 DbActorVerifier（0044）见 test_verify_actor_db.py
    async with running_app(db, sie03=P3, verifier=UnavailableVerifier()) as client:
        r = await call(client, "insight.dispute", body, "bff")
        assert r.status_code == 404
    v = StaticVerifier({(SA4, "student", S4)})
    async with running_app(db, verifier=v, sie03=P3) as client:
        r = await call(client, "insight.dispute", body, "bff")
        assert r.status_code == 200
        v.allowed.clear()  # 授权被撤销：同 key 同体的重试也要先重新核对 actor，不能直接回缓存（F6）
        retry = copy.deepcopy(body)
        retry["context"]["request_id"] = str(uuid.uuid4())
        r = await call(client, "insight.dispute", retry, "bff")
        assert r.status_code == 404 and "detail" not in r.json()
    # 非 test 环境没有注入真实验证任务接口：i_know 失败即关闭（501），不写任何东西；其他两路照常（F2）
    from insight.service.tools import ToolCore
    pool = await create_pool(**db.connect_kwargs(APP_ROLE))
    try:
        core = ToolCore(InsightStore(pool), C, P, forbidden_matcher(), VERIFIER, sie03=P3, ops=Sie03Store(pool))
        status, out = await core.call("insight.dispute", dispute_body(stu("syn-dispute-nosch-0001"), cid, "i_know"), "bff")
        assert status == 501 and out["code"] == "METHOD_NOT_IMPLEMENTED"
    finally:
        await pool.close()
    assert q(db, f"SELECT count(*) FROM insight.dispute WHERE kind = 'i_know' AND student_id = '{S4}'") == "0"
    assert q(db, f"SELECT status FROM insight.claim WHERE id = '{cid}'") == "hypothesis"


# ---------- 安全审查 F1、契约审查 M3 与 6 ----------
async def test_predict_visibility_final_claim_and_current_basis(sie03db):
    db = sie03db
    reset(db)
    now = await db_now(db)
    tomorrow = await shanghai_today(db) + timedelta(days=1)
    plan = await plan_exam(db, "monthly", tomorrow, 100, [NODE_A, NODE_B])
    bogus = mr(0, NODE_A, "retain", (10, 11, 12), now, basis_id=str(uuid.uuid4()))  # 不是库里的当前掌握行
    rows = [mr(0, NODE_A, "stable", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now), bogus]
    exam = {"subject": "aya", "exam_type": "monthly", "exam_date": tomorrow.isoformat(), "full_score": 100,
            "scope_node_ids": [NODE_A, NODE_B]}
    d = json.loads(P3_PATH.read_text(encoding="utf-8"))
    d["exam"]["templates"]["prediction"]["key"] = TPL_PREDICT_AGENT
    d["exam"]["prediction_visibility"] = ["student"]
    no_vis = parse_sie03(d, env="test")
    async with Ops(db) as ops:
        with pytest.raises(Unavailable):  # 配置与模板上限没有交集：不回退（F1）
            await ops.predict(S4, exam, rows, no_vis)
        assert q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{S4}' AND target_type = 'exam'") == "0"
        out = await ops.predict(S4, exam, rows, P3)
        assert out.evidence_count == 4 and E4[10] not in out.evidence_ids  # 只用当前掌握行（6）
        # 预测挂的判断已终结：再预测回 409，不另建判断（M3）
        db.psql(f"SET ROLE starbuddy_insight; UPDATE insight.claim SET status = 'to_verify', change_reason = 'expired' WHERE id = '{out.claim_id}';"
                f"UPDATE insight.claim SET status = 'refuted', change_reason = 'verification_refuted' WHERE id = '{out.claim_id}';")
        from insight.store_sie03 import Conflict
        with pytest.raises(Conflict):
            await ops.predict(S4, exam, rows[:2], P3)
    assert q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{S4}' AND target_type = 'exam'") == "1"
    assert q(db, f"SELECT claim_id FROM insight.exam_prediction WHERE exam_record_id = '{plan}'") == out.claim_id


# ---------- 考试记录被录入人删除（0072）之后：撤回考试判断、结案异议（specs/sie-guardian-item-deletion 第九节第 1 条） ----------
async def delete_exam(db, record: str, account: str = GC, student: str = S4) -> None:
    c = await bff(db, account)
    try:
        await c.execute("SELECT insight.delete_exam_record($1::uuid, $2::uuid)", student, record)
    finally:
        await c.close()


async def exam_deleted(client, body, caller: str | None = "bff"):
    from support import auth
    return await client.post("/internal/v1/exam-record/deleted", json=body, headers=auth(caller) if caller else {})


async def test_deleted_exam_record_retires_claims_and_settles_disputes(sie03db):
    db = sie03db
    reset(db)
    now = await db_now(db)
    rows = [mr(0, NODE_A, "execute", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now)]
    await sync(db, rows)
    node_a = claim_of(db, NODE_A)
    plan, score = await frozen_exam(db, "monthly", 0, rows)
    pred_claim = q(db, f"SELECT claim_id FROM insight.exam_prediction WHERE exam_record_id = '{plan}'")
    async with Ops(db) as ops:
        card = await ops.reconcile_exam(S4, score, P3, forbidden_matcher(), node_results={NODE_A: 0.0})
        assert card.card_id and card.moved_claims == (node_a,)
    rc = q(db, f"SELECT target_id || '|' || id FROM insight.claim WHERE student_id = '{S4}' AND target_type = 'exam' AND target_id = '{score}'")
    rc_claim = rc.split("|")[1]
    me = {"student_id": S4, "actor": {"role": "guardian", "actor_ref": GC}}
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        # 家长对对账判断提“数据有误”：事实指向成绩行
        r = await call(client, "insight.dispute", dispute_body(gua("syn-exam-del-0001"), rc_claim, "data_error"), "bff")
        assert r.status_code == 200, r.text
        assert r.json()["result"]["fact_ref"] == f"exam_record:{score}"
        did = r.json()["result"]["dispute_id"]
        assert q(db, f"SELECT status FROM insight.dispute WHERE id = '{did}'") == "verifying"
        # 记录还在：什么也不写（幂等）
        r = await exam_deleted(client, me)
        assert r.status_code == 200 and r.json() == {"withdrawn": 0, "settled": 0}
        # 鉴权：只收 BFF；actor 再核不通过与不存在同一个回答；请求体严格
        assert (await exam_deleted(client, me, "orchestrator")).status_code == 401
        assert (await exam_deleted(client, me, None)).status_code == 401
        r = await exam_deleted(client, {"student_id": S4, "actor": {"role": "student", "actor_ref": SA5}})
        assert r.status_code == 404 and r.json()["code"] == "CONTENT_VERSION_NOT_FOUND"
        for bad in ({"student_id": S4}, {**me, "record_id": score}, {"student_id": S4.upper(), "actor": me["actor"]},
                    {"student_id": S4, "actor": {"role": "agent", "actor_ref": GC}}, {"student_id": S4, "actor": {"role": "guardian"}}):
            assert (await exam_deleted(client, bad)).status_code == 400, bad

        # 录入人删掉成绩行：对账卡级联删除，判断与异议还在，等洞察服务处理
        await delete_exam(db, score)
        assert q(db, f"SELECT count(*) FROM insight.exam_reconciliation WHERE id = '{card.card_id}'") == "0"
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{rc_claim}'") == "hypothesis"
        r = await exam_deleted(client, me)
        assert r.status_code == 200 and r.json() == {"withdrawn": 1, "settled": 1}, r.text
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{rc_claim}'") == "withdrawn"
        assert q(db, f"SELECT reason FROM insight.claim_history WHERE claim_id = '{rc_claim}' ORDER BY at DESC LIMIT 1") == "fact_corrected"
        assert q(db, f"SELECT status || '|' || result_note_code FROM insight.dispute WHERE id = '{did}'") == "fact_corrected|fact_corrected"
        # 预测判断挂的是考试安排（还在）：不动；对账时转待验证的节点判断也不动（不可逆，按剩余证据下次重算）
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{pred_claim}'") == "hypothesis"
        assert q(db, f"SELECT status FROM insight.claim WHERE id = '{node_a}'") == "to_verify"
        r = await exam_deleted(client, me)
        assert r.status_code == 200 and r.json() == {"withdrawn": 0, "settled": 0}  # 重复调用幂等

    # 删掉考试安排但没通知洞察服务（模拟 BFF 调用失败）：每天的到期扫描兜底
    await delete_exam(db, plan)
    assert q(db, f"SELECT count(*) FROM insight.exam_prediction WHERE exam_record_id = '{plan}'") == "0"
    assert q(db, f"SELECT status FROM insight.claim WHERE id = '{pred_claim}'") == "hypothesis"
    async with Ops(db) as ops:
        counts = await ops.sweep_deleted_exams()
        assert counts == {"students": 1, "withdrawn": 1, "settled": 0}
        assert await ops.sweep_deleted_exams() == {"students": 0, "withdrawn": 0, "settled": 0}
    assert q(db, f"SELECT status FROM insight.claim WHERE id = '{pred_claim}'") == "withdrawn"
    assert q(db, f"SELECT reason FROM insight.claim_history WHERE claim_id = '{pred_claim}' ORDER BY at DESC LIMIT 1") == "fact_corrected"
    # 该学生已没有挂在考试记录上的未终结判断
    assert q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{S4}' AND target_type = 'exam' "
                 "AND status IN ('hypothesis', 'established', 'to_verify')") == "0"


async def test_data_error_on_deleted_exam_is_not_rejected_by_sweep(sie03db):
    """0072 的异议守卫把“记录已不存在”算作事实已更正；sweep_disputes 也要同样认定，不能把这类异议按 rejected 结案"""
    db = sie03db
    reset(db)
    now = await db_now(db)
    rows = [mr(0, NODE_A, "execute", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now)]
    await sync(db, rows)
    _plan, score = await frozen_exam(db, "monthly", 0, rows)
    async with Ops(db) as ops:
        await ops.reconcile_exam(S4, score, P3, forbidden_matcher(), node_results={NODE_A: 0.0})
    rc_claim = q(db, f"SELECT id FROM insight.claim WHERE student_id = '{S4}' AND target_type = 'exam' AND target_id = '{score}'")
    async with running_app(db, verifier=VERIFIER, sie03=P3) as client:
        r = await call(client, "insight.dispute", dispute_body(gua("syn-exam-del-0002"), rc_claim, "data_error"), "bff")
        did = r.json()["result"]["dispute_id"]
    await delete_exam(db, score)
    # 判断先由别的途径终结（这里以洞察服务身份撤回，只为夹具）：sweep_disputes 看到判断已终结、事实已更正 → 不按 rejected 结案
    db.psql(f"SET ROLE starbuddy_insight; UPDATE insight.claim SET status = 'withdrawn', change_reason = 'fact_corrected' WHERE id = '{rc_claim}';")
    async with Ops(db) as ops:
        assert (await ops.sweep_disputes(P3))["data_error_rejected"] == 0
        assert q(db, f"SELECT status FROM insight.dispute WHERE id = '{did}'") == "verifying"
        out = await ops.retire_deleted_exams(S4)
        assert out.settled == ((did, "fact_corrected"),) and out.withdrawn_claims == ()
    assert q(db, f"SELECT status || '|' || result_note_code FROM insight.dispute WHERE id = '{did}'") == "fact_corrected|fact_corrected"


# ---------- 考试预测定时任务 jobs.predict_plans（specs/sie-exam-predict-trigger） ----------
async def test_predict_plans_job_writes_updates_and_stops_at_freeze(sie03db):
    """定时任务逐份处理当前、未到冻结时间的考试安排：首次写、再跑更新同一行（证据多则窄）、没有掌握行计证据不足、只处理点名的学生、
    到了冻结时间不再取；预测判断只给 agent（与 insight.predict 同一实现）。可见范围与模板上限没有交集时先核对就报错，不写任何行"""
    from insight import jobs
    db = sie03db
    reset(db)
    now = await db_now(db)
    tomorrow = await shanghai_today(db) + timedelta(days=1)
    plan = await plan_exam(db, "monthly", tomorrow, 100, [NODE_A, NODE_B])
    other = await plan_exam(db, "mock1", tomorrow + timedelta(days=1), 120, [NODE_C])  # 范围节点没有掌握行
    nobody = str(uuid.uuid4())
    few = StaticMastery([mr(0, NODE_A, "stable", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now)])
    many = StaticMastery([mr(0, NODE_A, "stable", tuple(range(0, 8)), now), mr(1, NODE_B, "execute", tuple(range(8, 16)), now)])
    await sync(db, few._rows)  # 掌握行进判断账本的依据（预测只用库里的当前行，契约审查 6）
    d = json.loads(P3_PATH.read_text(encoding="utf-8"))
    d["exam"]["templates"]["prediction"]["key"] = TPL_PREDICT_AGENT
    d["exam"]["prediction_visibility"] = ["student"]
    no_vis = parse_sie03(d, env="test")
    d["exam"]["templates"]["prediction"]["key"] = "syn.exam.missing"
    no_tpl = parse_sie03(d, env="test")
    async with Ops(db) as ops:
        for bad in (no_vis, no_tpl):
            with pytest.raises(Unavailable):
                await jobs.check_prediction_ready(ops, bad)
        await jobs.check_prediction_ready(ops, P3)
        none = await jobs.predict_plans(ops, P3, [], 100, few)  # 点名为空（全部被处理判据滤掉）：一份也不处理
        assert none["plans"] == 0 and sum(none["outcomes"].values()) == 0
        assert (await jobs.predict_plans(ops, P3, [nobody], 100, few))["plans"] == 0  # 只处理点名的学生
        run = await jobs.predict_plans(ops, P3, [S4], None, few)  # 不限：全部安排都处理到
        assert run["plans"] == 2 and not run["truncated"]
        assert run["outcomes"] == {"written": 1, "updated": 0, "insufficient_evidence": 1, "window_closed": 0, "not_matching": 0}
        row = q(db, f"SELECT p.claim_id || '|' || array_to_string(c.visibility, ',') || '|' || (p.interval_high - p.interval_low) "
                    f"FROM insight.exam_prediction p JOIN insight.claim c ON c.id = p.claim_id WHERE p.exam_record_id = '{plan}'")
        claim_id, vis, width = row.split("|")
        assert vis == "agent"
        assert q(db, f"SELECT count(*) FROM insight.exam_prediction WHERE exam_record_id = '{other}'") == "0"
        await sync(db, many._rows)
        again = await jobs.predict_plans(ops, P3, [S4], 100, many)
        assert again["plans"] == 2 and again["outcomes"]["updated"] == 1 and again["outcomes"]["written"] == 0
        row2 = q(db, f"SELECT claim_id || '|' || (interval_high - interval_low) FROM insight.exam_prediction WHERE exam_record_id = '{plan}'")
        assert row2.split("|")[0] == claim_id and float(row2.split("|")[1]) < float(width)
        assert q(db, f"SELECT count(*) FROM insight.exam_prediction WHERE exam_record_id = '{plan}'") == "1"
        capped = await jobs.predict_plans(ops, P3, [S4], 1, many)
        assert capped["plans"] == 1 and capped["truncated"] and sum(capped["outcomes"].values()) == 1
        exact = await jobs.predict_plans(ops, P3, [S4], 2, many)  # 正好 limit 份：没有截断
        assert exact["plans"] == 2 and exact["truncated"] is False
        assert await freeze_today(db, plan) == 1
        frozen = q(db, f"SELECT interval_low || '|' || interval_high FROM insight.exam_prediction WHERE exam_record_id = '{plan}'")
        after = await jobs.predict_plans(ops, P3, [S4], 100, few)  # 到了冻结时间：不再取这份安排（只剩另一份）
        assert after["plans"] == 1 and after["outcomes"]["insufficient_evidence"] == 1
        assert q(db, f"SELECT interval_low || '|' || interval_high FROM insight.exam_prediction WHERE exam_record_id = '{plan}'") == frozen
    reset(db)


async def frozen_plan(db, exam_type: str, mastery_rows) -> tuple[str, float, float]:
    """考试安排 + 预测 + 冻结（还没录成绩）；返回安排 ID 与冻结的区间"""
    tomorrow = await shanghai_today(db) + timedelta(days=1)
    plan = await plan_exam(db, exam_type, tomorrow, 100, [NODE_A, NODE_B])
    contract_type = "mock" if exam_type.startswith("mock") else exam_type  # 契约 ExamSpec.exam_type（predict.EXAM_TYPES）
    async with Ops(db) as ops:
        out = await ops.predict(S4, {"subject": "aya", "exam_type": contract_type, "exam_date": tomorrow.isoformat(), "full_score": 100,
                                     "scope_node_ids": [NODE_A, NODE_B]}, mastery_rows, P3)
    assert await freeze_today(db, plan) == 1
    return plan, float(out.low), float(out.high)


async def test_reconcile_plans_job_writes_cards_and_skips_disagreeing_scores(sie03db):
    """对账定时任务（specs/sie-exam-reconcile-trigger）：只取预测已冻结、还没有对账卡、已录当前成绩的安排；区间内、低于区间出卡，
    高于区间按编码计阻断不写；两条成绩分数不同不对账，删掉一条后下一轮出卡；分数相同用最早录入的那条；未冻结的不取；已有卡不重复。
    对账模板未审核、卡片读者与可见范围没有交集时先核对就报错"""
    from insight import jobs
    db = sie03db
    reset(db)
    now = await db_now(db)
    rows = [mr(0, NODE_A, "execute", (0, 1), now), mr(1, NODE_B, "execute", (2, 3), now)]
    await sync(db, rows)
    d = json.loads(P3_PATH.read_text(encoding="utf-8"))
    d["exam"]["templates"]["reconcile"]["key"] = TPL_PREDICT_AGENT  # 模板上限只到 agent：卡片读者与可见范围的交集为空
    no_aud = parse_sie03(d, env="test")
    d["exam"]["templates"]["reconcile"]["key"] = "syn.exam.missing"
    no_tpl = parse_sie03(d, env="test")
    cards = f"SELECT count(*) FROM insight.exam_reconciliation WHERE student_id = '{S4}'"
    p_in, low, high = await frozen_plan(db, "monthly", rows)
    s_in = await score_exam(db, p_in, round((low + high) / 2, 1))
    p_below, low_b, _ = await frozen_plan(db, "midterm", rows)
    assert low_b > 0
    s_below = await score_exam(db, p_below, 0)
    p_above, _, high_a = await frozen_plan(db, "final", rows)
    assert high_a < 100
    s_above = await score_exam(db, p_above, 100)
    p_dis, _, _ = await frozen_plan(db, "mock1", rows)
    await score_exam(db, p_dis, 0)
    s_dis2 = await score_exam(db, p_dis, 5)
    p_same, _, _ = await frozen_plan(db, "other", rows)
    s_same1 = await score_exam(db, p_same, 0)
    await score_exam(db, p_same, 0)
    tomorrow = await shanghai_today(db) + timedelta(days=1)
    p_open = await plan_exam(db, "monthly", tomorrow, 100, [NODE_A, NODE_B])  # 有预测、没冻结：不取
    async with Ops(db) as ops:
        await ops.predict(S4, {"subject": "aya", "exam_type": "monthly", "exam_date": tomorrow.isoformat(), "full_score": 100,
                               "scope_node_ids": [NODE_A, NODE_B]}, rows, P3)
    s_open = await score_exam(db, p_open, 0)
    async with Ops(db) as ops:
        for bad in (no_aud, no_tpl):
            with pytest.raises(Unavailable):
                await jobs.check_reconcile_ready(ops, bad)
        await jobs.check_reconcile_ready(ops, P3)
        assert (await jobs.reconcile_plans(ops, P3, [], 100))["plans"] == 0  # 点名为空（全部被处理判据滤掉）
        assert (await jobs.reconcile_plans(ops, P3, [str(uuid.uuid4())], 100))["plans"] == 0  # 只处理点名的学生
        assert q(db, cards) == "0"
        capped = await jobs.reconcile_plans(ops, P3, [S4], 1)
        assert capped["plans"] == 1 and capped["truncated"] and capped["outcomes"]["written"] == 1  # 最早录成绩的一份：区间内
        run = await jobs.reconcile_plans(ops, P3, [S4], None)  # 不限：剩下的全部处理到
        assert run["plans"] == 4 and not run["truncated"]
        assert run["outcomes"] == {"written": 2, "exists": 0, "scores_disagree": 1, "not_matching": 0}
        assert run["blocked"] == {"no_direction_for_above_interval": 1}
        assert q(db, cards) == "3"
        exact = await jobs.reconcile_plans(ops, P3, [S4], 2)  # 还剩分数不同与被阻断的两份，正好 limit 份：没有截断
        assert exact["plans"] == 2 and exact["truncated"] is False
        card = lambda plan: json.loads(q(db, "SELECT to_jsonb(r) FROM insight.exam_reconciliation r JOIN insight.exam_prediction p "  # noqa: E731
                                             f"ON p.id = r.prediction_id WHERE p.exam_record_id = '{plan}'"))
        c_in, c_below, c_same = card(p_in), card(p_below), card(p_same)
        assert c_in["in_interval"] is True and c_in["deviation_directions"] == [] and c_in["exam_record_id"] == s_in
        assert c_below["in_interval"] is False and c_below["deviation_directions"] == ["diagnosis_optimistic"]
        assert c_below["exam_record_id"] == s_below and c_below["deviation_nodes"] == [] and c_below["adjustments"] == ["none"]
        assert c_same["exam_record_id"] == s_same1  # 分数相同：最早录入的那条
        for c in (c_in, c_below, c_same):
            assert c["audience"] == ["student", "guardian"]
        for plan in (p_above, p_dis, p_open):
            assert q(db, "SELECT count(*) FROM insight.exam_reconciliation r JOIN insight.exam_prediction p ON p.id = r.prediction_id "
                         f"WHERE p.exam_record_id = '{plan}'") == "0"
        assert q(db, f"SELECT count(*) FROM insight.claim WHERE student_id = '{S4}' AND status = 'to_verify'") == "0"
        again = await jobs.reconcile_plans(ops, P3, [S4], 100)  # 已有卡的不再取；高于区间、分数不同的照样计
        assert again["plans"] == 2 and again["outcomes"]["written"] == 0 and again["outcomes"]["scores_disagree"] == 1
        assert q(db, cards) == "3"
        await delete_exam(db, s_dis2)  # 录错的一方删掉之后，下一轮自动对账
        fixed = await jobs.reconcile_plans(ops, P3, [S4], 100)
        assert fixed["plans"] == 2 and fixed["outcomes"]["written"] == 1 and fixed["outcomes"]["scores_disagree"] == 0
        assert q(db, cards) == "4"
        # 取出之后别的运行已经写了卡：计 exists，不再调用；成绩取出之后被删：计 not_matching
        pred_in = q(db, f"SELECT id FROM insight.exam_prediction WHERE exam_record_id = '{p_in}'")
        pred_above = q(db, f"SELECT id FROM insight.exam_prediction WHERE exam_record_id = '{p_above}'")
        fm = forbidden_matcher()
        assert await jobs.reconcile_one(ops, P3, {"prediction_id": pred_in, "student_id": S4, "score_ids": [s_in],
                                                  "scores": ["1.0"]}, fm) == "exists"
        assert await jobs.reconcile_one(ops, P3, {"prediction_id": pred_above, "student_id": S4, "score_ids": [s_dis2],
                                                  "scores": ["5.0"]}, fm) == "not_matching"
        assert await jobs.reconcile_one(ops, P3, {"prediction_id": pred_above, "student_id": S4, "score_ids": [s_above],
                                                  "scores": ["100.0"]}, fm) == "blocked:no_direction_for_above_interval"
        # 成绩所挂的预测还没冻结（取出之后安排被改过）：reconcile_exam 的阻断 prediction_not_frozen 计 not_matching，不计阻断
        assert await jobs.reconcile_one(ops, P3, {"prediction_id": pred_above, "student_id": S4, "score_ids": [s_open],
                                                  "scores": ["0.0"]}, fm) == "not_matching"
    assert q(db, cards) == "4"
    reset(db)
