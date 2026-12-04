"""判断陈述取名口径与 BFF 列表取名口径一致（specs/statement-node-names 第五节设计要点 2；验收“跨语言口径测试”）。

学习服务 / 洞察服务的 learning/mastery/node_names.py 的 NODE_NAMES_SQL 与 BFF services/bff/src/node-names.ts 的
PUBLISHED_NODE_NAMES_SQL：查询条件逐字一致（已发布地图、节点 active、按 ID 批量），Python 一侧只多取地图版本的学科
（与判断的学科核对用）。任何一边改了条件，这里就失败，提醒两边一起改。
不在 test_mastery_*.py 里：掌握变异测试的临时目录只复制学习服务，读不到 BFF 源码。
"""
from __future__ import annotations

import re
from pathlib import Path

from learning.mastery.node_names import NODE_NAMES_SQL

REPO = Path(__file__).resolve().parents[3]
BFF = REPO / "services" / "bff" / "src" / "node-names.ts"
SUBJECT_COL = ", v.subject::text AS subject"


def _norm(sql: str) -> str:
    return re.sub(r"\s+", " ", sql).strip()


def test_python_and_bff_name_queries_have_same_conditions():
    m = re.search(r"PUBLISHED_NODE_NAMES_SQL\s*=\s*`([^`]*)`", BFF.read_text(encoding="utf-8"))
    assert m, "BFF 取名 SQL 常量找不到"
    assert SUBJECT_COL in NODE_NAMES_SQL
    assert _norm(NODE_NAMES_SQL.replace(SUBJECT_COL, "")) == _norm(m.group(1))
