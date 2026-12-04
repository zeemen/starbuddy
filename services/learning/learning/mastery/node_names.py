"""判断陈述里的节点名：取名口径与名称校验的唯一实现（specs/statement-node-names）。

对学生、家长可见的陈述要显示节点名、不显示节点编码；名称来自公共知识层（kge.knowledge_node.name，不是关于学生的陈述）。
学习服务（档案页）直接用本模块，洞察服务经 services/insight/insight/shared.py 只读引用（与 render.py、consistency.py 同一接法）。
纯标准库、不导入数据库驱动：fetch_node_names 只要求传入的连接有 asyncpg 风格的 fetch(sql, *args)。

- 取名口径（NODE_NAMES_SQL）：与 BFF services/bff/src/node-names.ts 的 PUBLISHED_NODE_NAMES_SQL 同一条件——该科已发布地图版本、
  节点 status = 'active'；本模块另取地图版本的学科，要求与判断的学科一致。同一 ID 查到不止一个名称、或学科对不上，都当作查不到。
  两边条件一致由 services/learning/tests/test_node_names.py 跨语言比对。节点在新版地图里停用后，旧判断的这一句不再显示，
  不回查 kge.id_migration（spec 待人确认 #4）。
- 名称校验（display_name）：去首尾空白后 1–128 字（kge.knowledge_node.name 的上限）；不含花括号（渲染规则与 0036 周报句子守卫都拒花括号）、
  控制字符与零宽等格式字符；单独过一次禁用推断词表，命中即当作没有可显示的名称（spec 待人确认 #3：这一句不显示，不整份阻断）。
- 查不到、校验不过、取名失败，都“没有名称”：用了 {node_name} 的那一句不显示，绝不退回编码。
"""
from __future__ import annotations

import unicodedata
from typing import Any, Callable, Iterable, Mapping, Sequence

Forbidden = Callable[[str], Sequence[str]]

MAX_NAME = 128
NODE_NAMES_SQL = (
    "SELECT n.id, n.name, v.subject::text AS subject FROM kge.knowledge_node n JOIN kge.map_version v ON v.id = n.map_version_id "
    "WHERE v.status = 'published' AND n.status = 'active' AND n.id = ANY ($1::text[])")
_BAD_CATEGORIES = frozenset({"Cc", "Cf", "Cs", "Co", "Cn", "Zl", "Zp"})


def display_name(name: Any, forbidden: Forbidden) -> str | None:
    """可显示的节点名；不可显示返回 None"""
    if not isinstance(name, str):
        return None
    name = name.strip()
    if not name or len(name) > MAX_NAME or "{" in name or "}" in name:
        return None
    if any(unicodedata.category(ch) in _BAD_CATEGORIES for ch in name):
        return None
    if forbidden(name):
        return None
    return name


async def fetch_node_names(conn: Any, wanted: Iterable[tuple[str | None, str]]) -> dict[str, str]:
    """按（判断的学科, 节点 ID）批量取名，返回 节点 ID → 原始名称（显示前由渲染规则再过 display_name）。
    学科为空、同一 ID 被要求属于不同学科、库里同一 ID 不止一行、学科对不上的，都不在结果里。库错误照常抛出，由调用方当作“全部查不到”"""
    subjects: dict[str, set[str | None]] = {}
    for subject, node_id in wanted:
        if isinstance(node_id, str) and node_id:
            subjects.setdefault(node_id, set()).add(subject)
    ids = sorted(i for i, s in subjects.items() if len(s) == 1 and None not in s)
    if not ids:
        return {}
    rows = await conn.fetch(NODE_NAMES_SQL, ids)
    found: dict[str, list[Mapping[str, Any]]] = {}
    for r in rows:
        found.setdefault(r["id"], []).append(r)
    out: dict[str, str] = {}
    for node_id in ids:
        hits = found.get(node_id) or []
        (want,) = subjects[node_id]
        if len(hits) == 1 and hits[0]["subject"] == want and isinstance(hits[0]["name"], str):
            out[node_id] = hits[0]["name"]
    return out


__all__ = ["Forbidden", "MAX_NAME", "NODE_NAMES_SQL", "display_name", "fetch_node_names"]
