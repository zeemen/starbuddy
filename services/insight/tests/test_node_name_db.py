"""节点名的库上核对（specs/sie-node-name-render）：以洞察服务应用身份（只继承 starbuddy_insight）读节点名，
只取已发布地图里 active 的节点；草稿地图、已停用节点取不到；没有 ID 时不查库。全部是合成数据（规则 8）。
学科用 zhixing、节点前缀 SYN.NN，与其他用例的合成地图（aya）错开（每个学科只能有一份已发布地图）。"""
from __future__ import annotations

import pytest

from insight.store import InsightStore, create_pool
from pginsight import APP_ROLE

pytestmark = pytest.mark.anyio

PUB = "5b8e1c52-0000-4000-8000-0000000a0e01"
DRAFT = "5b8e1c52-0000-4000-8000-0000000a0e02"
SEED = f"""
SET session_replication_role = replica;   -- 跳过地图发布守卫（只在测试库；同 test_kge04_db）
INSERT INTO kge.map_version (id, subject, standard_year, version, status, published_at) VALUES
  ('{PUB}', 'zhixing', 2022, '1.0.0', 'published', now() - interval '1 day'),
  ('{DRAFT}', 'zhixing', 2022, '1.1.0', 'draft', NULL);
INSERT INTO kge.knowledge_node (map_version_id, id, level, parent_id, kind, name, cognitive_levels, status) VALUES
  ('{PUB}', 'SYN.NN', 'domain', NULL, NULL, '（合成）领域', '{{}}', 'active'),
  ('{PUB}', 'SYN.NN.T', 'topic', 'SYN.NN', NULL, '（合成）主题', '{{}}', 'active'),
  ('{PUB}', 'SYN.NN.T.A', 'node', 'SYN.NN.T', 'kp', '（合成）节点名甲', '{{apply}}', 'active'),
  ('{PUB}', 'SYN.NN.T.OLD', 'node', 'SYN.NN.T', 'kp', '（合成）已停用节点', '{{apply}}', 'deprecated'),
  ('{DRAFT}', 'SYN.NN', 'domain', NULL, NULL, '（合成）领域', '{{}}', 'active'),
  ('{DRAFT}', 'SYN.NN.T', 'topic', 'SYN.NN', NULL, '（合成）主题', '{{}}', 'active'),
  ('{DRAFT}', 'SYN.NN.T.NEW', 'node', 'SYN.NN.T', 'kp', '（合成）草稿节点', '{{apply}}', 'active');
SET session_replication_role = origin;
"""


@pytest.fixture(scope="module")
def names_db(insightdb):
    insightdb.psql(SEED)
    return insightdb


async def test_insight_role_reads_only_published_active_names(names_db):
    pool = await create_pool(**names_db.connect_kwargs(APP_ROLE))
    try:
        store = InsightStore(pool)
        got = await store.node_names(["SYN.NN.T.A", "SYN.NN.T.OLD", "SYN.NN.T.NEW", "SYN.NN.T.MISSING"])
        assert got == {"SYN.NN.T.A": "（合成）节点名甲"}
        assert await store.node_names([]) == {}
        # 只为模板里有 {node_name} 的判断查
        assert await store.node_names_for([("{node_id}", "SYN.NN.T.A"), (None, "SYN.NN.T.A")]) == {}
        assert await store.node_names_for([("「{node_name}」", "SYN.NN.T.A")]) == {"SYN.NN.T.A": "（合成）节点名甲"}
    finally:
        await pool.close()
