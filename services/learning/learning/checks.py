"""平台侧核对：规则本身在共享库 starbuddy_contract.checks（与一致性测试共用，冲刺 1-A）。
这里只把 ContractViolation 转成学习服务的错误：整体拒绝、一行不写（502 ADAPTER_RESULT_REJECTED）。
"""
from __future__ import annotations

from starbuddy_contract import checks as _shared
from starbuddy_contract.checks import (  # noqa: F401  （供 service.py、store.py 使用）
    ADMISSION_RANK,
    RESPONSE_KINDS,
    ContractViolation,
    Verified,
    collect_refs,
    local_id,
    parse_time,
)

from .errors import rejected


def verify(method: str, request: dict, response: dict, **kw) -> Verified:
    try:
        return _shared.verify(method, request, response, **kw)
    except ContractViolation as e:
        raise rejected(str(e)) from None


# ---------- plan / teach / generate_variation（specs/t03-conformance-other-methods 第四节） ----------
VerifiedOutput = _shared.VerifiedOutput
_REF_KEYS = {"item_ref": "item", "skill_node": "node"}
_REFS_KEYS = {"item_refs": "item", "skill_nodes": "node"}


def output_refs(node: object) -> tuple[set[str], set[str]]:
    """响应里引用的题目与能力点（单数与 plan 的复数字段），只为查登记。还没过 schema，所以只收带学科前缀的字符串、
    遇到形状不对的值就跳过；形状由共享库的 schema 校验负责拒绝。"""
    items: set[str] = set()
    nodes: set[str] = set()

    def add(kind: str, v: object) -> None:
        if isinstance(v, str) and ":" in v:
            (items if kind == "item" else nodes).add(v)

    def walk(v: object) -> None:
        if isinstance(v, dict):
            for k, x in v.items():
                if k in _REF_KEYS:
                    add(_REF_KEYS[k], x)
                elif k in _REFS_KEYS and isinstance(x, list):
                    for r in x:
                        add(_REFS_KEYS[k], r)
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)

    walk(node)
    return items, nodes


async def verify_output(pool, method: str, request: dict, response: dict, *, prior_admission: dict[str, str] | None = None,
                        lenient_refs: bool = False) -> VerifiedOutput:
    """查平台登记后调共享库 verify_output（纯函数、不连库）。不通过抛 ContractViolation：调用方按各自现有的“不可用”路径处理，
    不在这里统一转成 502（plan 整科不可用、再练这一轮不可用、讲评课 502）。"""
    from . import store  # store 导入本模块（local_id），延迟导入避免循环

    items, nodes = output_refs(response)
    reg_items, reg_nodes = ({}, set())
    if items or nodes:
        reg_items, reg_nodes = await store.registered(pool, request["context"]["subject"], items, nodes)
    return _shared.verify_output(method, request, response, registered_items=reg_items, registered_nodes=reg_nodes,
                                 prior_admission=prior_admission, lenient_refs=lenient_refs)
