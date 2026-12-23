"""计量过期与续期的分批循环有两份实现（specs/meter-loop-parity）：定时任务实际跑的是本服务的 _meter_loop，BFF 的
runExpiry / runRenewal 只有 BFF 的集成测试在用。两边照同一份用例表 services/bff/tests/meter-loop-cases.json 跑，
任何一边改了规则，那一边就失败。BFF 那一边是 services/bff/tests/meter-loop-parity.test.ts。不起库。
只比两边都有的行为；批次上限、批量范围与角色核对只有本服务有，见 test_scheduled_cli.py 的 test_meter_loop_semantics。"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest

from insight import scheduled

TABLE = json.loads((Path(__file__).resolve().parents[2] / "bff" / "tests" / "meter-loop-cases.json").read_text(encoding="utf-8"))
RUN = {"expire": scheduled.meter_expire_due, "renew": scheduled.meter_renew_due}
CMD = {"expire": "meter-expire", "renew": "meter-renew"}


class FakeConn:
    """依次返回 returns 里的条数；用完还来取就报错（不返回 0，免得多取一次看不出来）"""

    def __init__(self, returns: list[int]) -> None:
        self.returns, self.calls = returns, []

    async def fetchrow(self, sql, *args):  # 角色核对（assert_scheduler_role）
        return {"cur": scheduled.ROLE, "rolsuper": False, "rolbypassrls": False, "rolcreaterole": False, "rolcreatedb": False,
                "is_scheduler": True, "others": [], "predefined": []}

    async def fetchval(self, sql, *args):
        assert len(self.calls) < len(self.returns), "用例表里的返回值已用完，循环没有停"
        self.calls.append((sql, args))
        return self.returns[len(self.calls) - 1]


def test_table_is_not_empty():
    names = [c["name"] for c in TABLE["cases"]]
    assert len(names) >= 8 and len(set(names)) == len(names)
    assert any(c["batch"] is None for c in TABLE["cases"])


@pytest.mark.anyio
@pytest.mark.parametrize("case", TABLE["cases"], ids=lambda c: c["name"])
@pytest.mark.parametrize("job", ["expire", "renew"])
async def test_loop_follows_shared_table(job, case):
    conn = FakeConn(case["returns"])
    args = () if case["batch"] is None else (case["batch"],)
    assert await RUN[job](conn, *args) == (case["total"], case["calls"], False)
    assert len(conn.calls) == case["calls"]
    for sql, got in conn.calls:
        m = re.fullmatch(r"SELECT (platform\.\w+)\(\$1::integer\)", sql)
        assert m and m[1] == TABLE["functions"][job]
        assert got == (case["batch"] or TABLE["default_batch"],)


@pytest.mark.parametrize("job", ["expire", "renew"])
def test_command_line_default_batch(job, monkeypatch, capsys):
    """定时任务经命令行进来：不写 --batch 时的缺省批量、以及命令对应的库函数，也与用例表一致"""
    seen = {}

    async def fake_run(a, url, env=None):
        seen.update(cmd=a.cmd, batch=a.batch)
        return {"job": a.cmd}
    monkeypatch.setattr(scheduled, "_run", fake_run)
    assert scheduled.main([CMD[job]], {"SCHEDULER_ENV": "test", "SCHEDULER_DATABASE_URL": "postgresql://u@localhost/x"}) == 0
    capsys.readouterr()
    assert seen == {"cmd": CMD[job], "batch": TABLE["default_batch"]}
    assert scheduled.METER_FUNCS[CMD[job]] == TABLE["functions"][job]
