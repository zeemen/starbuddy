"""正式模式走通（specs/t3b-formal-mode-gaps 第四节）：不用任何合成占位配置，只用 deploy/signed-config/defaults 的默认版签字后的内容。

T3 规格里的典型作答序列（诊断对 2 题、当天练对 1 题、3 天后变式对、14 天后复测对）→ 掌握重算 → 星亮 → 每小时的判断生成任务
（insight.jobs sync --all，真实命令行）→ 首份报告有内容、句子是节点名。同一序列去掉题型停在“执行”，即 0093 之前的情形。
作答时间以真实时钟倒推（判断生成与报告取库里的 now()）；全部合成数据（规则 8），签字人是测试占位，不是真实签字。
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone

import pytest
from learning.mastery import parse_config
from learning.mastery import recompute as R
from learning.mastery.api import star_map_nodes
from pgharness import ROOT
from test_mastery_db import LEVEL, MIN, N1, U1, V1, answer, current, item, mpg, mpools, student  # noqa: F401

INSIGHT, SERVICE = ROOT / "services/insight", ROOT / "services/learning"
for p in (ROOT / "deploy/signed-config", INSIGHT):
    if str(p) not in sys.path:
        sys.path.append(str(p))

import prepare  # noqa: E402
from insight import jobs, policy  # noqa: E402
from insight.store import InsightStore, create_pool  # noqa: E402

pytestmark = pytest.mark.filterwarnings("ignore::DeprecationWarning")
INSIGHT_ROLE = "formal_insight_app"
DAY = timedelta(days=1)
# （距今天数, 分钟, 题型, 作答情境）
SEQUENCE = [(18, 0, "single_choice", "independent"), (18, 5, "fill_blank", "independent"), (18, 180, "single_choice", "independent"),
            (15, 240, "fill_blank", "transfer"), (1, 300, "single_choice", "delayed_retest")]


@pytest.fixture(scope="module")
def signed(tmp_path_factory):
    """默认版签字后写到临时目录（签字版不进仓库）"""
    out = tmp_path_factory.mktemp("signed")
    for name, text in prepare.build("合成测试签字人", "2026-12-25T10:00:00+08:00").items():
        (out / name).write_text(text, encoding="utf-8")
    return out


async def play(app_pool, admin, cfg, student, *, typed: bool = True) -> list[str]:
    now = datetime.now(timezone.utc)
    eng, states = R.MasteryEngine(app_pool, {"aya": cfg}), []
    for i, (days, minutes, typ, kind) in enumerate(SEQUENCE):
        t = now - days * DAY + minutes * MIN
        it = await item(admin, "aya", V1, N1, family=f"{student[:8]}-formal{i}", item_type=typ if typed else None)
        await answer(admin, student, "aya", it, t, kind=kind, confidence=0.95)
        await R.recompute(eng, student, "aya", N1, LEVEL, now=t)
        states.append((await current(admin, student, U1))["state"])
    return states


def sync_all(mpg, signed) -> dict:
    env = {"PATH": os.environ["PATH"], "PYTHONPATH": f"{INSIGHT}:{SERVICE}", "INSIGHT_ENV": "dev",  # staging 只收带证书校验的内网地址；dev 同样拒收未签字与合成配置
           "INSIGHT_DATABASE_URL": f"postgresql://{INSIGHT_ROLE}@/{mpg.db}?host={mpg.work}",
           "INSIGHT_POLICY": str(signed / "claims.signed.json")}
    p = subprocess.run([sys.executable, "-m", "insight.jobs", "sync", "--all"], capture_output=True, text=True, env=env, timeout=60, cwd=INSIGHT)
    assert p.returncode == 0, p.stderr
    return json.loads(p.stdout)


async def test_formal_mode_lights_star_and_fills_first_report(mpg, mpools, student, signed):
    app_pool, admin = mpools
    cfg = parse_config(json.loads((signed / "mastery-aya.signed.json").read_text(encoding="utf-8")), env="staging")
    states = await play(app_pool, admin, cfg, student)
    assert states == ["understand", "execute", "stable", "transfer", "retain"]
    nodes = await star_map_nodes(app_pool, {"aya": cfg}, student, "aya")
    lit = {n["node_id"]: n["star_lit"] for n in nodes["nodes"]}
    assert lit[N1] is True and sum(lit.values()) == 1

    mpg.psql(f"CREATE ROLE {INSIGHT_ROLE} LOGIN IN ROLE starbuddy_insight;")
    mpg.psql((signed / "claim-templates.sql").read_text(encoding="utf-8"))
    pol = policy.load_policy(signed / "claims.signed.json", env="staging")
    chk = policy.load_check_config(signed / "report-check.signed.json", env="staging")
    pool = await create_pool(f"postgresql://{INSIGHT_ROLE}@/{mpg.db}?host={mpg.work}")
    try:
        store = InsightStore(pool)
        before = await jobs.first_report(store, student, "student", pol, chk)
        assert before.report is None and before.blocked == ("no_visible_claims",)
        out = sync_all(mpg, signed)
        assert out["failed"] == 0 and out["missing_templates"] == [] and sum(out["writes"].values()) >= 2
        for audience in ("student", "guardian"):
            r = await jobs.first_report(store, student, audience, pol, chk)
            assert r.blocked == () and r.report is not None, (audience, r)
            texts = [s["text"] for sec in r.report["sections"] for s in sec["sentences"]]
            assert texts == ["“（合成）节点一”：已有做对的作答记录", "“（合成）节点一”：变式题也已独立做对"]
        # 依据没变，下一小时再跑不重写
        assert sync_all(mpg, signed)["writes"] == {}
    finally:
        await pool.close()


async def test_without_item_type_stops_at_execute(mpools, student, signed):
    """没有登记题型（0093 之前登记的题）：不报错，照旧停在“执行”，星不亮"""
    app_pool, admin = mpools
    cfg = parse_config(json.loads((signed / "mastery-aya.signed.json").read_text(encoding="utf-8")), env="staging")
    states = await play(app_pool, admin, cfg, student, typed=False)
    assert states[-1] == "execute"


async def test_reads_without_item_type_column(mpg, mpools, student, signed):
    """库还没执行 0093 时读到空，不报错（部署顺序不受约束）；事务里去掉列，测完回滚"""
    from learning.mastery import store as S
    app_pool, admin = mpools
    it = await item(admin, "aya", V1, N1, family=f"{student[:8]}-nocol", item_type="fill_blank")
    await answer(admin, student, "aya", it, datetime.now(timezone.utc) - DAY)
    async with admin.acquire() as c:
        tx = c.transaction()
        await tx.start()
        try:
            assert [r.item_type for r in await S.load_rows(c, student, "aya")] == ["fill_blank"]
            await c.execute("ALTER TABLE platform.item DROP COLUMN item_type")
            assert [r.item_type for r in await S.load_rows(c, student, "aya")] == [None]
        finally:
            await tx.rollback()
