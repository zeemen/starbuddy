"""源题文件、计划与逐题输出的 JSON Schema（Draft 2020-12）与校验。消息只给位置与规则，不回显内容。"""
from __future__ import annotations

from typing import Any

from jsonschema import Draft202012Validator

SOURCE_FORMAT = "variant-source/1"
DRAFT_FORMAT = "variant-draft/1"
MAX_VARIANTS = 5

TRAP_CODE = r"^E-[A-Z]{2,4}-\d{3}$"
_STR = {"type": "string", "minLength": 1}


def _text(max_len: int) -> dict[str, Any]:
    return {"type": "string", "minLength": 1, "maxLength": max_len}


_TRAPS = {"type": "array", "items": {"type": "string", "pattern": TRAP_CODE}, "maxItems": 4, "uniqueItems": True}
_OPTIONS = {
    "type": "array", "minItems": 2, "maxItems": 6,
    "items": {"type": "object", "additionalProperties": False, "required": ["key", "content"],
              "properties": {"key": {"type": "string", "pattern": "^[A-F]$"}, "content": _text(200), "traps": _TRAPS}},
}
_WRONG_TRAPS = {
    "type": "array", "maxItems": 8,
    "items": {"type": "object", "additionalProperties": False, "required": ["pattern", "traps"],
              "properties": {"pattern": {"type": "array", "minItems": 1, "maxItems": 6, "items": _text(100)}, "traps": _TRAPS}},
}
_ANSWER = {"type": "array", "minItems": 1, "maxItems": 4, "items": _text(100)}

# 源题文件：只收公共字段；多一个键就拒绝（个人层字段混进来时 fail closed，而不是悄悄丢掉）
SOURCE_SCHEMA: dict[str, Any] = {
    "type": "object", "additionalProperties": False, "required": ["format", "subject", "synthetic", "traps", "items"],
    "properties": {
        "format": {"const": SOURCE_FORMAT},
        "subject": {"const": "aya"},
        "synthetic": {"type": "boolean"},
        "traps": {"type": "array", "minItems": 1, "items": {
            "type": "object", "additionalProperties": False, "required": ["code", "root_cause"],
            "properties": {"code": {"type": "string", "pattern": TRAP_CODE}, "root_cause": _text(40)}}},
        "items": {"type": "array", "minItems": 1, "items": {
            "type": "object", "additionalProperties": False,
            "required": ["item_ref", "format", "stem", "answer", "main_node", "license_status"],
            "properties": {
                "item_ref": {"type": "string", "pattern": r"^[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}$"},
                "format": {"enum": ["fill", "single"]},
                "stem": _text(600),
                "options": _OPTIONS,
                "answer": _ANSWER,
                "wrong_answer_traps": _WRONG_TRAPS,
                "main_node": {"type": "object", "additionalProperties": False, "required": ["id", "name"], "properties": {
                    "id": {"type": "string", "pattern": r"^[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}$"}, "name": _text(60),
                    "includes": {"type": "array", "items": _text(200)}, "excludes": {"type": "array", "items": _text(200)}}},
                "difficulty": {"type": "number", "minimum": 0, "maximum": 1},
                "license_status": {"enum": ["unverified", "licensed", "original", "public", "restricted"]},
            }}},
    },
}

PLAN_SCHEMA: dict[str, Any] = {
    "type": "object", "additionalProperties": False, "required": ["variants"],
    "properties": {"variants": {"type": "array", "minItems": 1, "maxItems": MAX_VARIANTS, "items": {
        "type": "object", "additionalProperties": False, "required": ["change", "keep", "target_difficulty"],
        "properties": {"change": _text(200), "keep": _text(200), "target_difficulty": {"enum": ["easier", "same", "harder"]}}}}},
}

_BASIS = {"oneOf": [
    {"type": "object", "additionalProperties": False, "required": ["kind", "expr"],
     "properties": {"kind": {"const": "identity"}, "expr": _text(400)}},
    {"type": "object", "additionalProperties": False, "required": ["kind", "equation", "variable"],
     "properties": {"kind": {"const": "substitution"}, "equation": _text(400), "variable": {"type": "string", "pattern": "^[a-z]$"}}},
    {"type": "object", "additionalProperties": False, "required": ["kind", "reason"],
     "properties": {"kind": {"const": "none"}, "reason": _text(200)}},
]}

ITEM_SCHEMA: dict[str, Any] = {
    "type": "object", "additionalProperties": False, "required": ["format", "stem", "answer", "answer_basis"],
    "properties": {"format": {"enum": ["fill", "single"]}, "stem": _text(600), "options": _OPTIONS, "answer": _ANSWER,
                   "wrong_answer_traps": _WRONG_TRAPS, "answer_basis": _BASIS},
}

_VALIDATORS = {name: Draft202012Validator(s) for name, s in
               (("source", SOURCE_SCHEMA), ("plan", PLAN_SCHEMA), ("item", ITEM_SCHEMA))}
for _v in _VALIDATORS.values():
    Draft202012Validator.check_schema(_v.schema)


def errors(kind: str, doc: Any) -> list[str]:
    """结构错误（位置 + 规则名），按位置排序；空表示通过"""
    out = []
    for e in _VALIDATORS[kind].iter_errors(doc):
        where = "$" + "".join(f"[{p}]" if isinstance(p, int) else f".{p}" for p in e.absolute_path)
        if e.validator == "required" and isinstance(e.instance, dict):
            missing = [k for k in e.validator_value if k not in e.instance]
            out.append(f"{where}: 缺少 {'、'.join(missing)}")
        else:
            out.append(f"{where}: 不符合 {e.validator}")
    return sorted(set(out))


def item_errors(doc: dict[str, Any], fmt: str) -> list[str]:
    """Schema 之外的题目形状规则：题型与源题一致；单选有选项、键唯一、答案恰好一个已有键；填空不带选项"""
    out: list[str] = []
    if doc["format"] != fmt:
        out.append("$.format: 与源题题型不一致")
    if doc["format"] == "single":
        keys = [o["key"] for o in doc.get("options", [])]
        if not keys:
            out.append("$.options: 单选题必须有选项")
        elif len(set(keys)) != len(keys):
            out.append("$.options: 选项键重复")
        if len(doc["answer"]) != 1 or doc["answer"][0] not in keys:
            out.append("$.answer: 单选题的答案必须恰好是一个已有选项键")
        if "wrong_answer_traps" in doc:
            out.append("$.wrong_answer_traps: 单选题的陷阱写在选项上")
    elif "options" in doc:
        out.append("$.options: 填空题不能有选项")
    return out
