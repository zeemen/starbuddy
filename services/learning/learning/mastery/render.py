"""判断 → 陈述文字：模板渲染规则的唯一实现（KGE-04 第二步 PR 4；第一步 spec 第 14 节“与洞察服务 RenderedStatement 同一套规则，不另写一套”）。

学情档案页（本服务）与洞察服务 RenderedStatement（services/insight/insight/render.py 经 shared.py 只读引用本模块）共用这一份。
纯标准库、不连库；改规则即同时改两边的对外文字，属模板与禁用推断相关的必停项。规则（模板渲染为主，不调模型）：
- 结论文字 = 已审核模板的 text_template，只把 {变量} 换成判断的 target_id（也可写 node_id）与 value 里的编码；
- 变量名只收 [a-z_]{1,32}，值只收编码（整数、两位小数的有限浮点数、形如 [A-Za-z0-9][A-Za-z0-9_.:-]{0,63} 的字符串；布尔不收）；
- 缺变量、值不是编码、渲染后还有花括号、去空白后为空或超过 300 字（RenderedStatement.text 的 maxLength）都不渲染（返回 None）；
- 渲染结果过禁用推断词表，命中即不渲染。
- {node_name}（specs/sie-node-name-render）：节点名只从调用方传入的 node_names（节点 ID → 名称）按 target_id 取，不读判断 value；
  名称是自由文字，不受编码规则限制，但必须非空、不超过 NODE_NAME_MAX 字、不含控制字符或花括号，否则按缺变量处理（整句不渲染，
  不退回编码）。不传 node_names 时行为与以前逐字一致。节点名的口径只有一份：NODE_NAMES_SQL（已发布地图里 active 的节点，
  与 BFF services/bff/src/node-names.ts 同一口径），各服务用自己的连接经 fetch_node_names 执行。

依赖方向只能是洞察服务读学习服务的纯函数模块（services/insight/insight/shared.py），学习服务不依赖洞察服务的代码。
"""
from __future__ import annotations

import math
import re
import unicodedata
from typing import Any, Callable, Iterable, Mapping, Sequence

VAR = re.compile(r"\{([a-z_]{1,32})\}")
CODE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:\-]{0,63}$")
MAX_TEXT = 300
NODE_NAME_MAX = 64   # 用户 2026-12-04 定（地图允许 128 字）

# 节点名（公共知识层，不是对学生的判断）：只取已发布地图里未停用的节点；与 BFF node-names.ts 同一口径
NODE_NAMES_SQL = (
    "SELECT n.id::text, n.name FROM kge.knowledge_node n JOIN kge.map_version v ON v.id = n.map_version_id "
    "WHERE v.status = 'published' AND n.status = 'active' AND n.id = ANY ($1::text[])"
)

Forbidden = Callable[[str], Sequence[str]]


def _code(v: Any) -> str | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        return f"{v:.2f}" if math.isfinite(v) else None
    if isinstance(v, str) and CODE.fullmatch(v):
        return v
    return None


def _node_name(v: Any) -> str | None:
    if not isinstance(v, str):
        return None
    name = v.strip()
    if not name or len(name) > NODE_NAME_MAX or "{" in name or "}" in name:
        return None
    if any(unicodedata.category(ch).startswith("C") for ch in name):   # 控制、格式、私用等字符（含换行）
        return None
    return name


def wants_node_name(text_template: str | None) -> bool:
    """模板里有 {node_name}：调用方据此决定要不要查节点名"""
    return bool(text_template) and "{node_name}" in text_template


def node_name_missing(text_template: str | None, target_id: str, node_names: Mapping[str, str] | None) -> bool:
    """模板要节点名而取不到合格的名字：报告与周报据此只去掉这一句（用户 2026-12-04 定），不算渲染失败"""
    return wants_node_name(text_template) and _node_name((node_names or {}).get(target_id)) is None


async def fetch_node_names(conn: Any, ids: Iterable[str]) -> dict[str, str]:
    """用调用方的连接按 NODE_NAMES_SQL 批量取名（本模块不建连接）；没有 ID 时不查库。"""
    unique = sorted({i for i in ids if isinstance(i, str) and i})
    if not unique:
        return {}
    return {r[0]: r[1] for r in await conn.fetch(NODE_NAMES_SQL, unique)}


def render_text(text_template: str | None, target_id: str, value: Mapping[str, Any], forbidden: Forbidden,
                *, node_names: Mapping[str, str] | None = None) -> str | None:
    if not text_template:
        return None
    variables = {"target_id": target_id, "node_id": target_id, **{k: v for k, v in value.items() if isinstance(k, str)}}
    missing = False

    def sub(m: re.Match[str]) -> str:
        nonlocal missing
        if m.group(1) == "node_name":   # 只从 node_names 取，判断 value 里的同名键不算
            name = _node_name((node_names or {}).get(target_id))
            if name is None:
                missing = True
                return ""
            return name
        code = _code(variables.get(m.group(1)))
        if code is None:
            missing = True
            return ""
        return code

    text = VAR.sub(sub, text_template)
    if missing or "{" in text or "}" in text:
        return None
    text = text.strip()
    if not text or len(text) > MAX_TEXT or forbidden(text):
        return None
    return text
