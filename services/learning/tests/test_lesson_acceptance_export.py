"""讲评课验收清单 A 节证据导出 SQL 的库测试（specs/lesson-acceptance-auto-a 第二节第 5 条）。

在一次性测试库上跑 evals/lesson-acceptance/sql/export-a.readonly.sql（与人在 staging 执行的同一份文件、同样的 psql 变量）：
键盘作答不开提示记 independent、带提示等级记 hinted；输出正好是检查器的白名单，能被检查器接受；不在列表里的作答查不到；
查询只读，不留下任何行。全部合成数据（规则 8）。
"""
from __future__ import annotations

import hashlib
import json
import sys

from conftest import counts, grade_body
from pgharness import ROOT

SQL = ROOT / "evals/lesson-acceptance/sql/export-a.readonly.sql"
sys.path.insert(0, str(SQL.parents[1]))
import check as acceptance  # noqa: E402  evals/lesson-acceptance/check.py


def export(pg, attempt_ids: list[str], env: str = "local") -> dict:
    text = SQL.read_text(encoding="utf-8")
    r = pg._as_pg(f"{pg.pgbin}/psql", "-h", pg.work, "-U", "postgres", "-d", pg.db, "-X", "-q", "-tA",
                  "-v", "ON_ERROR_STOP=1", "-v", "ids={" + ",".join(attempt_ids) + "}", "-v", f"env={env}",
                  "-v", f"sql_sha256={hashlib.sha256(text.encode()).hexdigest()}", input=text.encode())
    return json.loads(r.stdout.decode())


async def test_export_reports_recorded_kinds(pg, pools, ingest, student):
    _, admin = pools
    plain, hinted, unlisted = grade_body(student), grade_body(student), grade_body(student)
    hinted["attempt"]["hint_level_used"] = 1
    ids = {}
    for name, body in (("plain", plain), ("hinted", hinted), ("unlisted", unlisted)):
        r = await ingest("grade", body)
        assert r.status_code == 200, r.text
        ids[name] = r.json()["attempt_ids"][0]
    before = await counts(admin, student)

    exp = export(pg, [ids["plain"], ids["hinted"]])
    rep = acceptance.Report()
    rows = acceptance.check_export(exp, rep)
    assert rep.ok, rep.problems   # 检查器接受：字段白名单、SQL 指纹、环境、时间格式
    assert set(exp) == acceptance.EXPORT_FIELDS and exp["row_count"] == 2
    assert set(rows) == {ids["plain"], ids["hinted"]}, "只查列出的作答"
    assert all(set(r) == acceptance.EXPORT_ROW_FIELDS for r in exp["rows"]), "不输出学生 ID、原文、判分与载荷"
    assert acceptance.recorded_kind(rows[ids["plain"]]) == ("independent", None)
    assert rows[ids["plain"]]["hint_level_used"] == 0
    assert acceptance.recorded_kind(rows[ids["hinted"]]) == ("hinted", None)
    assert rows[ids["hinted"]]["hint_level_used"] == 1
    assert student not in json.dumps(exp), "导出里没有学生 ID"
    assert await counts(admin, student) == before, "只读：不留下任何行"


async def test_export_of_unknown_ids_is_empty(pg):
    exp = export(pg, ["d0d0d0d0-0000-4000-8000-00000000d000"], env="staging")
    rep = acceptance.Report()
    assert acceptance.check_export(exp, rep) == {} and rep.ok, rep.problems
    assert exp["row_count"] == 0 and exp["rows"] == [] and exp["environment"] == "staging"
