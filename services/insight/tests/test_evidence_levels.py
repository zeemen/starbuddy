"""判断按证据等级把关（specs/sie-evidence-level-claims；Gate 0 硬 5“C 级识别内容不生成结论”，w13 B18 洞察服务侧）。
纯函数：C 级不进判断；“成立”至少要一条 A 级；等级未知按 B；已成立的判断失去全部 A 级证据时撤回。
库上：真实库里写合成证据（A、B、C）与合成掌握行，跑 sync_mastery_claims，核对 insight.claim 的证据与状态。全部合成数据。"""
from __future__ import annotations

from datetime import timedelta

import asyncpg
import pytest

from insight.claims import InputError, MasteryRow, apply_ops, grade_rows, plan_node_claims
from insight.store import InsightStore, create_pool
from pginsight import APP_ROLE, S1, TPL_MASTERY
from support import NODE_A, NODE_B, T0, eid, ids, make_policy, mrow, templates

SIGNED = make_policy(signed=True)
TPL = templates(SIGNED)
FIVE = (1, 2, 3, 4, 5)
STRONG = dict(gate="stable", conf=0.8)  # 合成阈值：门槛 ≥ stable、置信度 ≥ 0.7、证据 ≥ 5 条


def levels(a=(), b=(), c=()) -> dict[str, str]:
    return {**{eid(i): "A" for i in a}, **{eid(i): "B" for i in b}, **{eid(i): "C" for i in c}}


def plan(existing, rows, lvls, now=T0, policy=SIGNED):
    ops = plan_node_claims(existing, rows, policy, now, TPL, lvls)
    return ops, apply_ops(existing, ops, now, ids())


# ---------------------------------------------------------------- 纯函数

def test_c_level_evidence_never_enters_a_claim():
    ops, claims = plan([], [mrow(evidence=(1, 2, 3, 4, 5, 6), **STRONG)], levels(a=(1, 2, 3, 4, 5), c=(6,)))
    assert [o.to_status for o in ops] == ["established"]
    assert claims[0].evidence_ids == tuple(eid(i) for i in FIVE), "C 级证据不出现在判断里"
    # 全是 C 级：这个单元不生成判断
    assert plan([], [mrow(evidence=FIVE, **STRONG)], levels(c=FIVE))[0] == []


def test_b_only_stays_hypothesis_until_an_a_arrives():
    ops, claims = plan([], [mrow(evidence=FIVE, **STRONG)], levels(b=FIVE))
    assert [o.to_status for o in ops] == ["hypothesis"], "只有 B 级证据：其余条件都满足也只到假设"
    later = T0 + timedelta(days=1)
    with_a = mrow(basis=2, evidence=(1, 2, 3, 4, 5, 6), at=later, **STRONG)
    ops, _ = plan(claims, [with_a], levels(b=FIVE, a=(6,)), later)
    assert [(o.from_status, o.to_status, o.reason) for o in ops] == [("hypothesis", "established", "evidence_threshold")]


def test_unknown_level_counts_like_b():
    ops, claims = plan([], [mrow(evidence=FIVE, **STRONG)], {})
    assert [o.to_status for o in ops] == ["hypothesis"], "等级未知：能引用，不能单凭它成立"
    assert claims[0].evidence_ids == tuple(eid(i) for i in FIVE)
    assert [o.to_status for o in plan([], [mrow(evidence=FIVE, **STRONG)], {eid(1): None})[0]] == ["hypothesis"], "列为空同样按未知"


def test_c_counts_neither_towards_evidence_min_nor_a():
    # 五条里一条 C：剩四条，不到证据条数
    ops, _ = plan([], [mrow(evidence=FIVE, **STRONG)], levels(a=(1, 2, 3, 4), c=(5,)))
    assert [o.to_status for o in ops] == ["hypothesis"]


def test_established_claim_losing_all_a_evidence_is_withdrawn():
    _, claims = plan([], [mrow(evidence=FIVE, **STRONG)], levels(a=FIVE))
    assert claims[0].status == "established"
    later = T0 + timedelta(days=1)
    # 同样的证据，后来全部降为 B（例如申诉降级）：成立的判断不能停在成立
    ops, after = plan(claims, [mrow(basis=2, evidence=FIVE, at=later, **STRONG)], levels(b=FIVE), later)
    assert [(o.from_status, o.to_status, o.reason) for o in ops][0] == ("established", "withdrawn", "fact_corrected")
    # 撤回之后按新掌握行重新生成：只到假设
    assert [c.status for c in after if c.status not in ("withdrawn",)] == ["hypothesis"]
    # 引用过的证据后来被判为 C（去掉后判断丢了它）：撤回
    ops, _ = plan(claims, [mrow(basis=2, evidence=FIVE, at=later, **STRONG)], levels(a=(1, 2, 3, 4), c=(5,)), later)
    assert ("established", "withdrawn", "fact_corrected") in [(o.from_status, o.to_status, o.reason) for o in ops]


def test_verification_supported_needs_an_a():
    _, claims = plan([], [mrow(evidence=FIVE, **STRONG)], levels(a=FIVE))
    expired = T0 + timedelta(days=400)
    ops, waiting = plan(claims, [mrow(evidence=FIVE, **STRONG)], levels(a=FIVE), expired)
    assert waiting[0].status == "to_verify"
    after = expired + timedelta(days=1)
    new = mrow(basis=2, evidence=(1, 2, 3, 4, 5, 6), at=after, **STRONG)
    ops, _ = plan(waiting, [new], levels(a=FIVE, b=(6,)) | {eid(i): "B" for i in FIVE}, after)
    assert "verification_supported" not in [o.reason for o in ops], "新证据只有 B 级：回不到成立"
    ops, _ = plan(waiting, [new], levels(a=(6,), b=FIVE), after)
    assert [o.reason for o in ops] == ["verification_supported"]


def test_grade_rows_shape_and_bad_levels():
    rows = [mrow(evidence=(1, 2, 3)), mrow(basis=2, node=NODE_B, evidence=(4,))]
    graded = grade_rows(rows, levels(a=(1,), b=(2,), c=(3, 4)))
    assert [(r.basis_id, r.evidence_ids, r.a_evidence) for r in graded] == [(rows[0].basis_id, (eid(1), eid(2)), 1)]
    assert mrow().a_evidence == 0, "没分级的行缺省没有 A 级证据（fail closed）"
    with pytest.raises(InputError):
        grade_rows(rows, {eid(1): "D"})
    with pytest.raises(TypeError):
        plan_node_claims([], rows, SIGNED, T0, TPL)  # 等级必须显式给出  # type: ignore[call-arg]


def test_same_input_same_ops():
    rows = [mrow(evidence=(1, 2, 3, 4, 5, 6), **STRONG), mrow(basis=2, node=NODE_B, evidence=FIVE, **STRONG)]
    lvls = levels(a=(1, 2), b=(3, 4, 5), c=(6,))
    assert plan_node_claims([], rows, SIGNED, T0, TPL, lvls) == plan_node_claims([], rows, SIGNED, T0, TPL, dict(reversed(lvls.items())))


# ---------------------------------------------------------------- 库上

S1_EXTRA_E = [f"e1e00000-0000-4000-8000-0000000000{i:02d}" for i in range(1, 9)]
S1_EXTRA_M = ["6de00000-0000-4000-8000-000000000001", "6de00000-0000-4000-8000-000000000002"]
LEVELS = ["A", "A", "A", "A", "C", "B", "B", "B"]


def _seed(db) -> None:
    ev = ",\n".join(
        f"('{e}', now() - interval '{10 - i} days', '{S1}', 'aya', 'response_text', 'syn-item-{i + 1:03d}', 'admitted', "
        f"'{{\"text\": \"syn\"}}', 'grade', gen_random_uuid(), 'synthetic-insight-lv-{i:04d}', 'independent', '{lvl}', "
        f"'{'photo' if lvl != 'A' else 'keypad'}', 'objective')"
        for i, (e, lvl) in enumerate(zip(S1_EXTRA_E, LEVELS)))
    arr = lambda xs: "'{" + ",".join(xs) + "}'"  # noqa: E731
    db.psql(f"""SET session_replication_role = replica;
INSERT INTO platform.evidence_event (evidence_id, occurred_at, student_id, subject, kind, item_id, admission, payload, source_method,
  request_id, request_idempotency_key, evidence_kind, evidence_level, channel, source_type) VALUES
{ev};
INSERT INTO platform.mastery_estimate (id, student_id, subject, skill_local_id, state, p_mastery, confidence, algorithm_version,
  evidence_ids, is_current, superseded_by, superseded_at) VALUES
  ('{S1_EXTRA_M[0]}', '{S1}', 'aya', 'SYN-LV-01', 'stable', 0.8, 0.8, 'kge-mastery@0.1.0.syn', {arr(S1_EXTRA_E[:5] + S1_EXTRA_E[5:6])}, true, NULL, NULL),
  ('{S1_EXTRA_M[1]}', '{S1}', 'aya', 'SYN-LV-02', 'stable', 0.8, 0.8, 'kge-mastery@0.1.0.syn', {arr(S1_EXTRA_E[4:])}, true, NULL, NULL);
SET session_replication_role = origin;""")


def _cleanup(db) -> None:
    ids_ = ", ".join(f"'{e}'" for e in S1_EXTRA_E)
    ms = ", ".join(f"'{m}'" for m in S1_EXTRA_M)
    db.psql(f"""SET session_replication_role = replica;
DELETE FROM insight.claim_history WHERE claim_id IN (SELECT id FROM insight.claim WHERE student_id = '{S1}');
DELETE FROM insight.claim WHERE student_id = '{S1}';
DELETE FROM platform.mastery_estimate WHERE id IN ({ms});
DELETE FROM platform.evidence_event WHERE evidence_id IN ({ids_});
SET session_replication_role = origin;""")


@pytest.mark.anyio
async def test_db_sync_filters_c_and_needs_a(insightdb):
    _seed(insightdb)
    pool = await create_pool(**insightdb.connect_kwargs(APP_ROLE))
    try:
        c = await asyncpg.connect(**insightdb.connect_kwargs("postgres"))
        try:
            now = await c.fetchval("SELECT now()")
        finally:
            await c.close()
        # 行 1：A×4 + C + B（去掉 C 剩 5 条，含 A）→ 成立；行 2：C + B×3（去掉 C 剩 3 条 B）→ 假设
        rows = [MasteryRow(S1_EXTRA_M[0], S1, "aya", NODE_A, "apply", "stable", 0.8, 0.8, tuple(S1_EXTRA_E[:6]), "kge-mastery@0.1.0.syn", now),
                MasteryRow(S1_EXTRA_M[1], S1, "aya", NODE_B, "apply", "stable", 0.8, 0.8, tuple(S1_EXTRA_E[4:]), "kge-mastery@0.1.0.syn", now)]
        await InsightStore(pool).sync_mastery_claims(S1, rows, SIGNED)
        c = await asyncpg.connect(**insightdb.connect_kwargs("postgres"))
        try:
            got = {r["target_id"]: (r["status"], [str(e) for e in r["evidence_ids"]])
                   for r in await c.fetch(f"""SELECT target_id, status::text AS status, evidence_ids FROM insight.claim
                                               WHERE student_id = '{S1}' AND template_key = '{TPL_MASTERY}'""")}
        finally:
            await c.close()
        c_id = S1_EXTRA_E[4]
        assert got[NODE_A] == ("established", [e for e in S1_EXTRA_E[:6] if e != c_id])
        assert got[NODE_B] == ("hypothesis", S1_EXTRA_E[5:])
        assert all(c_id not in ev for _, ev in got.values()), "C 级证据不进任何判断"
    finally:
        await pool.close()
        _cleanup(insightdb)
