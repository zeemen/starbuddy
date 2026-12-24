"""由仓库里的默认版生成签字版（正式环境只认签字版）：写签字人与时间、生成模板登记 SQL、逐份核对、列出 SHA-256。

用法（在仓库根目录；需要各服务的 .venv，与 check.py 相同）：
  python3 deploy/signed-config/prepare.py --by "<签字人姓名或角色>" --at 2026-12-25T10:00:00+08:00 --out <仓库外的新目录>

- 签字是批准人的动作：--by 必须由批准人给出，没有缺省值，本脚本不替任何人签字。
- 只读 defaults/，只写 --out；--out 必须在仓库之外，且不存在或为空（签字版不进仓库）。不连库、不读密钥。
- 数值要改时先改 defaults/ 并升 config_version（经 PR），不在签字版上改。
- 生成的 claim-templates.sql 由人用高权限账号执行（staging-first-deploy.md 第 3.3 节第 4 步）。
任何一份核对不通过，退出码为 1。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DEFAULTS = HERE / "defaults"
TEMPLATES = "claim-templates.default.json"
KEY = re.compile(r"^[a-z][a-z0-9_]*(\.[a-z0-9_]+){1,4}$")
TARGETS = ("node", "skill", "metric", "exam", "preference")
AUDIENCES = ("agent", "student", "guardian")


class PrepareError(ValueError):
    """参数或默认版不合法：什么都不写。"""


def _signature(by: str, at: str) -> tuple[str, str]:
    by = by.strip()
    if not 1 <= len(by) <= 64 or any(ord(ch) < 32 for ch in by):
        raise PrepareError("--by 必须是 1–64 个字的签字人姓名或角色")
    try:
        ts = datetime.fromisoformat(at)
    except ValueError as e:
        raise PrepareError("--at 必须是 ISO 8601 时间") from e
    if ts.tzinfo is None:
        raise PrepareError("--at 必须带时区，例如 2026-12-25T10:00:00+08:00")
    return by, ts.isoformat()


def sign_json(text: str, by: str, at: str) -> str:
    doc = json.loads(text)
    if doc["synthetic"] is not False or doc["signed_by"] or doc["signed_at"]:
        raise PrepareError("默认版必须是 synthetic = false 且没有签字")
    doc["signed_by"], doc["signed_at"] = by, at
    if "$comment" in doc:
        doc["$comment"] = "由 deploy/signed-config/prepare.py 从默认版生成；取值依据见 specs/t3-default-configs/spec.md。"
    return json.dumps(doc, ensure_ascii=False, indent=2) + "\n"


def sign_yaml(text: str, by: str, at: str) -> str:
    """时间表按行替换签字两行，保留其余内容与注释。"""
    for key, value in (("signed_by", by), ("signed_at", at)):
        text, n = re.subn(rf'^{key}: ""$', lambda _: f"{key}: {json.dumps(value, ensure_ascii=False)}", text, flags=re.M)
        if n != 1:
            raise PrepareError(f"时间表里应恰好有一行空的 {key}")
    return text


def _sql(value: str | None) -> str:
    return "NULL" if value is None else "'" + value.replace("'", "''") + "'"


def templates_sql(doc: dict, by: str) -> str:
    """登记 SQL：只插入；同键同版本已存在时主键冲突、整个事务失败（已登记的版本不改）。"""
    rows = []
    for t in doc["templates"]:
        vis, days, text = t["max_visibility"], t["max_ttl_days"], t["text_template"]
        ok = (KEY.fullmatch(t["template_key"]) and isinstance(t["version"], int) and t["version"] >= 1
              and t["target_type"] in TARGETS and vis and set(vis) <= set(AUDIENCES) and isinstance(days, int) and 1 <= days <= 365
              and (text is None or 1 <= len(text) <= 500) and (text is not None or vis == ["agent"]))
        if not ok:
            raise PrepareError(f"模板 {t['template_key']} 不合法")
        rows.append(f"  ({_sql(t['template_key'])}, {t['version']}, {_sql(t['target_type'])}, '{{{','.join(vis)}}}', "
                    f"'{days} days', {_sql(text)}, 'approved', {_sql(by)}, now())")
    return ("-- 判断模板登记（deploy/signed-config/prepare.py 生成）。由人用高权限账号执行：psql -X -v ON_ERROR_STOP=1 -1 -f 本文件\n"
            "INSERT INTO insight.claim_template (template_key, version, target_type, max_visibility, max_ttl, text_template, status, "
            "reviewed_by, reviewed_at)\nVALUES\n" + ",\n".join(rows) + ";\n")


def build(by: str, at: str, defaults: Path = DEFAULTS) -> dict[str, str]:
    """签字版文件名 → 内容。纯函数（只读 defaults），全部生成成功才由 main 写盘。"""
    by, at = _signature(by, at)
    out: dict[str, str] = {}
    for p in sorted(defaults.glob("*.default.*")):
        text = p.read_text(encoding="utf-8")
        if p.name == TEMPLATES:
            out["claim-templates.sql"] = templates_sql(json.loads(text), by)
        elif p.suffix == ".json":
            out[p.name.replace(".default.", ".signed.")] = sign_json(text, by, at)
        else:
            out[p.name.replace(".default.", ".signed.")] = sign_yaml(text, by, at)
    return out


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="由默认版生成签字版")
    ap.add_argument("--by", required=True)
    ap.add_argument("--at", required=True)
    ap.add_argument("--out", required=True, type=Path)
    a = ap.parse_args(argv)
    out = a.out.resolve()
    try:
        if out == ROOT or ROOT in out.parents:
            raise PrepareError("--out 必须在仓库之外：签字版不进仓库")
        if out.exists() and (not out.is_dir() or any(out.iterdir())):
            raise PrepareError("--out 必须不存在或是空目录")
        files = build(a.by, a.at)
    except PrepareError as e:
        print(f"没有生成：{e}", file=sys.stderr)
        return 2
    out.mkdir(parents=True, exist_ok=True, mode=0o700)
    sys.path.insert(0, str(HERE))
    from check import check  # noqa: PLC0415  同目录的核对脚本
    bad = 0
    for name, text in files.items():
        p = out / name
        p.write_text(text, encoding="utf-8")
        status, msg = ("已生成（由人执行）", "") if name.endswith(".sql") else check(p)
        bad += status not in ("通过（已签字）", "已生成（由人执行）")
        print(f"{hashlib.sha256(text.encode()).hexdigest()}  {name}  {status}" + (f"——{msg}" if msg else ""))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
