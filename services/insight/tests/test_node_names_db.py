"""判断陈述显示节点名的库上测试（specs/statement-node-names；一次性 Postgres，全部迁移；合成数据）。

合成地图（已发布、数学）只有 NODE_A 有名称；判断策略把“知识掌握”指向一个用 {node_name} 的合成模板，“知识迁移”仍用 {node_id} 模板。
- insight.explain：NODE_A 的掌握判断渲染出节点名、不含编码，响应过契约；没有名称的节点 404（与“不存在”相同）；{node_id} 模板照旧是编码；
- 首份报告（jobs.first_report 与 insight.report 工具）：缺名的句子跳过（skipped_names），不记 render_failed、不整份阻断；一致性与禁用推断检查通过；
- 周报：落库的句子是带名称的最终文字，过 0036 句子守卫；缺名的句子不出现；
- 取名失败（库错误）：当作全部查不到，句子不出，不退回编码。
"""
from __future__ import annotations

import json
from datetime import timedelta

import asyncpg
import pytest

from insight import jobs
from insight.claims import MasteryRow
from insight.jobs import first_report
from insight.policy import synthetic_check_config
from insight.service.contract import contract
from insight.shared import forbidden_matcher
from insight.store import InsightStore, create_pool, node_names_or_empty
from insight.weekly import synthetic_weekly_check_config, synthetic_weekly_policy, week_of
from pginsight import APP_ROLE, E, M, S1, SA1
from support import NODE_A, NODE_B, NODE_C, StaticVerifier, call, front_ctx, make_policy, policy_doc, running_app

pytestmark = pytest.mark.anyio
MAP = "5b8e1c52-0000-4000-8000-0000000d0001"
NAME_A = "（合成）节点 A"
NAMED_KEY = "syn.math.node_named"
NAMED_TEXT = "【占位模板·节点名】{node_name}｜{level}｜{gate}"
C = contract()
VERIFIER = StaticVerifier({(SA1, "student", S1)})


def named_policy():
    doc = policy_doc()
    doc["templates"]["node_mastery"] = {"key": NAMED_KEY, "version": 1}
    return make_policy(templates=doc["templates"])


P = named_policy()


def row(i: int, node: str, gate: str, ev: tuple[int, ...], now) -> MasteryRow:
    return MasteryRow(M[i], S1, "aya", node, "apply", gate, 0.6, 0.5, tuple(E[j] for j in ev), "kge-mastery@0.1.0.syn", now)


def clean(db) -> None:
    db.psql(f"""SET session_replication_role = replica;
                DELETE FROM insight.weekly_report WHERE student_id = '{S1}';
                DELETE FROM platform.review_task WHERE source_kind = 'weekly_report';
                DELETE FROM insight.claim WHERE student_id = '{S1}';
                DELETE FROM kge.knowledge_node WHERE map_version_id = '{MAP}';
                DELETE FROM kge.map_version WHERE id = '{MAP}';""")


@pytest.fixture
async def named(insightdb):
    clean(insightdb)
    insightdb.psql(f"""INSERT INTO insight.claim_template (template_key, version, target_type, max_visibility, max_ttl, text_template, status,
                                                         reviewed_by, reviewed_at)
                       VALUES ('{NAMED_KEY}', 1, 'node', '{{agent,student,guardian}}', '60 days', '{NAMED_TEXT}', 'approved', 'test-reviewer', now())
                       ON CONFLICT DO NOTHING;
                       SET session_replication_role = replica;
                       INSERT INTO kge.map_version (id, subject, standard_year, version, status, published_at) VALUES
                         ('{MAP}', 'aya', 2022, '9.0.0', 'published', now() - interval '1 day');
                       INSERT INTO kge.knowledge_node (map_version_id, id, level, parent_id, kind, name, cognitive_levels) VALUES
                         ('{MAP}', 'MATH.SYN', 'domain', NULL, NULL, '（合成）领域', '{{}}'),
                         ('{MAP}', 'MATH.SYN.EQ', 'topic', 'MATH.SYN', NULL, '（合成）主题', '{{}}'),
                         ('{MAP}', '{NODE_A}', 'node', 'MATH.SYN.EQ', 'kp', '{NAME_A}', '{{apply}}');""")
    pool = await create_pool(**insightdb.connect_kwargs(APP_ROLE))
    store = InsightStore(pool)
    try:
        c = await asyncpg.connect(**insightdb.connect_kwargs("postgres"))
        try:
            now = await c.fetchval("SELECT now()")
        finally:
            await c.close()
        # NODE_A 执行（有名称）、NODE_B 稳定（没有名称）、NODE_C 迁移（没有名称；迁移判断用 {node_id} 模板）
        await store.sync_mastery_claims(S1, [row(0, NODE_A, "execute", (0, 1), now), row(1, NODE_B, "stable", (2, 3, 4), now),
                                             row(2, NODE_C, "transfer", (5, 6), now)], P)
        ids = {}
        for line in insightdb.psql(f"SELECT target_id || '|' || template_key || '|' || id FROM insight.claim WHERE student_id = '{S1}'").split():
            target, key, cid = line.split("|")
            ids[(target, key)] = cid
        yield store, ids
    finally:
        await pool.close()
        clean(insightdb)


def _sentences(report) -> list[dict]:
    return [s for sec in report["sections"] for s in sec["sentences"]]


async def test_explain_renders_node_name(insightdb, named):
    _, ids = named
    async with running_app(insightdb, policy=P, verifier=VERIFIER) as client:
        r = await call(client, "insight.explain", {"context": front_ctx("student", SA1, S1), "claim_id": ids[(NODE_A, NAMED_KEY)]}, "bff")
        assert r.status_code == 200, r.text
        assert C.validate("InsightExplainResponse", r.json()) == []
        text = r.json()["result"]["statement"]["text"]
        assert text == f"【占位模板·节点名】{NAME_A}｜apply｜execute" and NODE_A not in text
        missing = await call(client, "insight.explain", {"context": front_ctx("student", SA1, S1), "claim_id": "00000000-0000-4000-8000-0000000000ff"}, "bff")
        r = await call(client, "insight.explain", {"context": front_ctx("student", SA1, S1), "claim_id": ids[(NODE_B, NAMED_KEY)]}, "bff")
        assert r.status_code == 404                                            # 没有名称：不出这一句，不退回编码
        got, want = r.json(), missing.json()
        got.pop("request_id", None), want.pop("request_id", None)
        assert got == want
        r = await call(client, "insight.explain", {"context": front_ctx("student", SA1, S1),
                                                   "claim_id": ids[(NODE_C, P.templates["node_transfer"].key)]}, "bff")
        assert r.status_code == 200 and r.json()["result"]["statement"]["text"].count(NODE_C) == 1   # {node_id} 模板不变


async def test_first_report_skips_nameless_sentences(insightdb, named):
    store, ids = named
    cfg = synthetic_check_config()
    for audience in ("student", "guardian"):
        res = await first_report(store, S1, audience, P, cfg)
        assert res.ok, res.blocked
        assert res.skipped_names == 2                                          # NODE_B、NODE_C 的掌握判断没有名称
        sents = _sentences(res.report)
        assert [s["claim_id"] for s in sents] == [ids[(NODE_A, NAMED_KEY)], ids[(NODE_C, P.templates["node_transfer"].key)]]
        assert sents[0]["text"] == f"【占位模板·节点名】{NAME_A}｜apply｜execute"
        assert all(NODE_A not in s["text"] and NODE_B not in s["text"] for s in sents)
        assert res.report["check"] == "passed"


async def test_report_tool_shows_names(insightdb, named):
    _, ids = named
    async with running_app(insightdb, policy=P, verifier=VERIFIER) as client:
        r = await call(client, "insight.report", {"context": front_ctx("student", SA1, S1)}, "bff")
        assert r.status_code == 200, r.text
        assert C.validate("InsightReportResponse", r.json()) == []
        sents = _sentences(r.json()["result"])
        assert [s["claim_id"] for s in sents] == [ids[(NODE_A, NAMED_KEY)], ids[(NODE_C, P.templates["node_transfer"].key)]]
        assert sents[0]["text"] == f"【占位模板·节点名】{NAME_A}｜apply｜execute"


async def test_weekly_snapshot_stores_named_text(insightdb, named):
    store, ids = named
    c = await asyncpg.connect(**insightdb.connect_kwargs("postgres"))
    try:
        today = await c.fetchval("SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date")
    finally:
        await c.close()
    week = week_of(today)[0] - timedelta(days=7)
    run = await jobs.weekly_reports(store, week, P, synthetic_weekly_policy(), synthetic_weekly_check_config(), students=[S1], env="test")
    assert [(o.audience, o.status) for o in run.outcomes] == [("student", "generated"), ("guardian", "generated")]
    raw = insightdb.psql(f"SELECT sentences::text FROM insight.weekly_report WHERE student_id = '{S1}' AND audience = 'student'")
    sents = json.loads(raw)
    named_ids = {s["claim_id"]: s["text"] for s in sents}
    assert named_ids.get(ids[(NODE_A, NAMED_KEY)]) == f"【占位模板·节点名】{NAME_A}｜apply｜execute"   # 过了 0036 句子守卫
    assert ids[(NODE_B, NAMED_KEY)] not in named_ids                         # 没有名称：跳过，不让整份周报不出
    assert all(NODE_A not in t and NODE_B not in t for t in named_ids.values())


class BrokenPool:
    def acquire(self):
        raise asyncpg.PostgresConnectionError("synthetic outage")


async def test_name_lookup_failure_means_no_names():
    assert await node_names_or_empty(BrokenPool(), [("aya", NODE_A)]) == {}
    assert await node_names_or_empty(BrokenPool(), []) == {}
