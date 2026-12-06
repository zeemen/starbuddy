"""第一段 · 探索（确定性，不调模型）：读源题文件，挑出一道源题的公共字段，发给模型前再扫一遍个人信息。

源题文件（variant-source/1）只收公共字段，Schema 不允许多余的键；载入时整份文件扫个人层字段名与个人信息模式，
命中就拒绝（fail closed，规则 13），一个模型请求都不发。消息只给位置与模式名，不回显值。
"""
from __future__ import annotations

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from ..compiler.full import PERSONAL_FIELDS
from ..lint.checks import pii_hits
from . import schema


class VariantError(ValueError):
    """源题或流水线输入不合格（消息只含位置与规则）"""


def assert_public(value: Any, path: str = "$") -> None:
    """不得出现任何个人层字段名，任何字符串不得命中个人信息模式（递归）"""
    if isinstance(value, Mapping):
        for k, v in value.items():
            if str(k).lower() in PERSONAL_FIELDS:
                raise VariantError(f"变式题输入里出现个人层字段 {path}.{k}：拒绝（规则 13）")
            assert_public(v, f"{path}.{k}")
    elif isinstance(value, (list, tuple)):
        for i, v in enumerate(value):
            assert_public(v, f"{path}[{i}]")
    elif isinstance(value, str):
        hits = pii_hits(value)
        if hits:
            raise VariantError(f"变式题输入的 {path} 疑似个人信息（{'、'.join(hits)}）：拒绝（规则 13）")


def load_source(path: Path) -> dict[str, Any]:
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise VariantError("源题文件读不出或不是 JSON") from e
    return check_source(doc)


def check_source(doc: Any) -> dict[str, Any]:
    assert_public(doc)  # 先扫个人信息：多余的个人层键名也要按规则 13 报，而不是只报“多了一个键”
    errs = schema.errors("source", doc)
    if errs:
        raise VariantError("源题文件不合格：" + "；".join(errs[:5]))
    refs = [it["item_ref"] for it in doc["items"]]
    if len(set(refs)) != len(refs):
        raise VariantError("源题文件里题号重复")
    codes = {t["code"] for t in doc["traps"]}
    for it in doc["items"]:
        if schema.item_errors(it, it["format"]):
            raise VariantError(f"源题 {it['item_ref']} 的形状不合格")
        used = [c for o in it.get("options", []) for c in o.get("traps", [])]
        used += [c for w in it.get("wrong_answer_traps", []) for c in w["traps"]]
        if any(c not in codes for c in used):
            raise VariantError(f"源题 {it['item_ref']} 引用了陷阱表里没有的陷阱码")
    return doc


def source_item(doc: dict[str, Any], item_ref: str) -> dict[str, Any]:
    for it in doc["items"]:
        if it["item_ref"] == item_ref:
            return it
    raise VariantError(f"源题文件里没有 {item_ref}")


def public_payload(doc: dict[str, Any], item_ref: str) -> dict[str, Any]:
    """白名单逐字段挑出（来源状态不发给模型，只记进草稿）；陷阱只带这道题用到的与同一错因下的"""
    it = source_item(doc, item_ref)
    node = it["main_node"]
    payload: dict[str, Any] = {
        "subject": doc["subject"],
        "item_ref": it["item_ref"],
        "format": it["format"],
        "stem": it["stem"],
        "answer": list(it["answer"]),
        "main_node": {"id": node["id"], "name": node["name"], "includes": list(node.get("includes", [])),
                      "excludes": list(node.get("excludes", []))},
        "traps": [{"code": t["code"], "root_cause": t["root_cause"]} for t in doc["traps"]],
    }
    if it["format"] == "single":
        payload["options"] = [{"key": o["key"], "content": o["content"], "traps": list(o.get("traps", []))} for o in it["options"]]
    else:
        payload["wrong_answer_traps"] = [{"pattern": list(w["pattern"]), "traps": list(w["traps"])}
                                         for w in it.get("wrong_answer_traps", [])]
    if "difficulty" in it:
        payload["difficulty"] = it["difficulty"]
    assert_public(payload)
    return payload
