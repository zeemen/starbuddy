"""转介跟进（specs/t6-referral-record PR 2，迁移 0095）：审核台的汇总、列表、领取、标记，以及查看监护人手机号
（specs/referral-contact，迁移 0096）五个接口，库上端到端。全部合成数据（规则 8）。

规则本身（谁能看、谁能标记、同一入口只有一条）由 db/tests/79zzk、79zzl 逐条核对；这里核对接口接对了：学生 ID 只在领取的响应里出现、
错误码、没执行迁移时 503、日志里没有学生 ID。
"""
from __future__ import annotations

import logging
import uuid

import asyncpg
import httpx
import pytest

from review_console.app import create_app

FO = uuid.UUID("95060000-0000-4000-8000-0000000000a1")    # 跟进人
FO2 = uuid.UUID("95060000-0000-4000-8000-0000000000a2")   # 另一名跟进人
ST = uuid.UUID("95060000-0000-4000-8000-0000000000a3")    # 没有权限的在职教研
STX = uuid.UUID("95060000-0000-4000-8000-0000000000a4")   # 停用的跟进人
GA = uuid.UUID("95060000-0000-4000-8000-0000000000b1")
AS = uuid.UUID("95060000-0000-4000-8000-0000000000b2")
AT = uuid.UUID("95060000-0000-4000-8000-0000000000b3")
HH = uuid.UUID("95060000-0000-4000-8000-0000000000c1")
S = uuid.UUID("95060000-0000-4000-8000-0000000000d1")
T = uuid.UUID("95060000-0000-4000-8000-0000000000d2")
A = "95060000-0000-4000-8000-000000000101"
B = "95060000-0000-4000-8000-000000000102"
BASE = "/review/v0/referrals"
PHONE = "+99900009506"

SEED = f"""
CREATE ROLE rf_kge_app LOGIN IN ROLE starbuddy_kge;
CREATE ROLE rf_sign_app LOGIN IN ROLE starbuddy_review;
INSERT INTO platform.account (id, kind, status) VALUES ('{FO}', 'staff', 'active'), ('{FO2}', 'staff', 'active'), ('{ST}', 'staff', 'active'),
  ('{STX}', 'staff', 'disabled'), ('{GA}', 'guardian', 'active'), ('{AS}', 'student', 'active'), ('{AT}', 'student', 'active');
INSERT INTO platform.staff_permission (staff_id, permission, granted_by) VALUES ('{FO}', 'referral_followup', 'synthetic-dba'),
  ('{FO2}', 'referral_followup', 'synthetic-dba'), ('{STX}', 'referral_followup', 'synthetic-dba');
INSERT INTO platform.household (id, created_by_account) VALUES ('{HH}', '{GA}');
INSERT INTO platform.student_profile (id, account_id, household_id, grade, region, birth_year_month) VALUES
  ('{S}', '{AS}', '{HH}', 8, 'nanjing', '2013-03-01'), ('{T}', '{AT}', '{HH}', 9, 'nanjing', '2012-03-01');
INSERT INTO platform.account_contact (account_id, phone_e164, verified_at) VALUES ('{GA}', '{PHONE}', now());
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES ('{GA}', '{S}', 'household_creator');
INSERT INTO platform.referral_notice (id, student_id, source, first_at, last_at, times) VALUES
  ('{A}', '{S}', 'practice_chat', '2031-03-01T08:00:00Z', '2031-03-01T09:00:00Z', 2),
  ('{B}', '{T}', 'entry', '2031-03-02T08:00:00Z', '2031-03-02T08:00:00Z', 1);
"""


def H(account: uuid.UUID) -> dict:
    return {"x-test-account": str(account)}


async def _auth(req):
    v = req.headers.get("x-test-account")
    return uuid.UUID(v) if v else None


@pytest.fixture(scope="module")
async def rf(pg):
    pg.psql(SEED)
    kp = await asyncpg.create_pool(**pg.dsn("rf_kge_app"), min_size=1, max_size=2)
    rp = await asyncpg.create_pool(**pg.dsn("rf_sign_app"), min_size=1, max_size=2)
    app = create_app(authenticate=_auth, pools=(kp, rp))   # 不带任何功能开关也有这五个接口
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://127.0.0.1") as client:
            yield client
    await kp.close()
    await rp.close()


async def test_overview_for_any_active_staff_without_student(rf):
    r = await rf.get(f"{BASE}/overview", headers=H(ST))
    assert r.status_code == 200, r.text
    v = r.json()
    assert (v["open"], v["untaken"], v["followers"]) == (2, 2, 2) and v["oldest_at"].startswith("2031-03-01T08:00:00")
    assert set(v) == {"open", "untaken", "oldest_at", "followers"}
    for who in (STX, GA):
        assert (await rf.get(f"{BASE}/overview", headers=H(who))).status_code == 403
    assert (await rf.get(f"{BASE}/overview")).status_code == 401


async def test_list_take_and_resolve_need_permission(rf):
    for who in (ST, STX, GA):
        for r in (await rf.get(BASE, headers=H(who)), await rf.post(f"{BASE}/{A}/take", headers=H(who)),
                  await rf.post(f"{BASE}/{A}/contact", headers=H(who)),
                  await rf.post(f"{BASE}/{A}/resolve", json={"outcome": "false_alarm"}, headers=H(who))):
            assert (r.status_code, r.json()["code"]) == (403, "FORBIDDEN")
            assert "detail" not in r.json() or r.json()["detail"] is None


async def test_follow_up_flow(rf, pg, caplog):
    caplog.set_level(logging.DEBUG)
    r = await rf.get(BASE, headers=H(FO))
    items = r.json()["items"]
    assert [(x["id"], x["source"], x["times"], x["taken"], x["mine"]) for x in items] == [
        (A, "practice_chat", 2, False, False), (B, "entry", 1, False, False)]
    assert str(S) not in r.text and str(T) not in r.text and all(x["student_ref"].startswith("s-") for x in items)
    r = await rf.post(f"{BASE}/{A}/resolve", json={"outcome": "false_alarm"}, headers=H(FO))
    assert (r.status_code, r.json()["code"], r.json()["detail"]) == (409, "RULE_VIOLATION", "先领取才能标记结果")
    r = await rf.post(f"{BASE}/{A}/contact", headers=H(FO))
    assert (r.status_code, r.json()["code"], r.json()["detail"]) == (409, "RULE_VIOLATION", "先领取才能查看监护人手机号")
    r = await rf.post(f"{BASE}/{A}/take", headers=H(FO))
    assert PHONE not in r.text, "领取本身不给手机号"
    assert r.status_code == 200 and r.json()["student_id"] == str(S) and r.json()["id"] == A
    assert r.headers["cache-control"] == "no-store"
    r = await rf.post(f"{BASE}/{A}/contact", headers=H(FO))
    assert (r.status_code, r.json(), r.headers["cache-control"]) == (200, {"id": A, "phones": [PHONE]}, "no-store")
    # 别的跟进人接手：先前的人不能再标记，看过的人都留着
    assert [(x["taken"], x["mine"]) for x in (await rf.get(BASE, headers=H(FO2))).json()["items"]] == [(True, False), (False, False)]
    assert (await rf.post(f"{BASE}/{A}/take", headers=H(FO2))).json()["student_id"] == str(S)
    assert (await rf.post(f"{BASE}/{A}/resolve", json={"outcome": "false_alarm"}, headers=H(FO))).status_code == 409
    assert (await rf.post(f"{BASE}/{A}/contact", headers=H(FO))).status_code == 409, "被接手后不能再看手机号"
    for body in ({"outcome": "depressed"}, {}, {"outcome": "false_alarm", "note": "合成备注"}):   # 不收自由文本
        assert (await rf.post(f"{BASE}/{A}/resolve", json=body, headers=H(FO2))).status_code == 422, body
    r = await rf.post(f"{BASE}/{A}/resolve", json={"outcome": "guardian_contacted"}, headers=H(FO2))
    assert (r.status_code, r.json()) == (200, {"status": "resolved"})
    assert [x["id"] for x in (await rf.get(BASE, headers=H(FO2))).json()["items"]] == [B]
    row = pg.psql(f"SELECT outcome || ':' || cardinality(seen_by) || ':' || jsonb_array_length(contact_views) FROM platform.referral_notice WHERE id = '{A}'")
    assert "guardian_contacted:2:1" in row
    for r in (await rf.post(f"{BASE}/{A}/take", headers=H(FO)), await rf.post(f"{BASE}/{A}/contact", headers=H(FO2)), await rf.post(f"{BASE}/{uuid.uuid4()}/take", headers=H(FO))):
        assert (r.status_code, r.json()["code"]) == (404, "NOT_FOUND")
    ours = "\n".join(x.getMessage() for x in caplog.records if x.name.startswith("starbuddy"))   # 测试客户端自己的日志不算
    assert "/review/v0/referrals/{referral_id}/take" in ours and str(S) not in ours and A not in ours and PHONE not in ours


async def test_missing_migration_is_503(rf, pg):
    """迁移没执行：四个接口都回 503 REFERRAL_UNAVAILABLE，不是笼统的 500"""
    pg.psql("ALTER FUNCTION platform.referral_overview() RENAME TO referral_overview_x;"
            "ALTER FUNCTION platform.referral_open_list() RENAME TO referral_open_list_x;"
            "ALTER FUNCTION platform.take_referral(uuid) RENAME TO take_referral_x;"
            "ALTER FUNCTION platform.resolve_referral(uuid, text) RENAME TO resolve_referral_x;")
    try:
        for r in (await rf.get(f"{BASE}/overview", headers=H(FO)), await rf.get(BASE, headers=H(FO)),
                  await rf.post(f"{BASE}/{B}/take", headers=H(FO)),
                  await rf.post(f"{BASE}/{B}/resolve", json={"outcome": "false_alarm"}, headers=H(FO))):
            assert (r.status_code, r.json()["code"]) == (503, "REFERRAL_UNAVAILABLE")
    finally:
        pg.psql("ALTER FUNCTION platform.referral_overview_x() RENAME TO referral_overview;"
                "ALTER FUNCTION platform.referral_open_list_x() RENAME TO referral_open_list;"
                "ALTER FUNCTION platform.take_referral_x(uuid) RENAME TO take_referral;"
                "ALTER FUNCTION platform.resolve_referral_x(uuid, text) RENAME TO resolve_referral;")


async def test_contact_without_active_guardian_and_without_migration(rf, pg):
    """没有有效绑定的监护人：空列表，不报错；只有 0096 没执行：说清是查看手机号没开通，领取照常"""
    assert (await rf.post(f"{BASE}/{B}/take", headers=H(FO))).status_code == 200
    r = await rf.post(f"{BASE}/{B}/contact", headers=H(FO))
    assert (r.status_code, r.json()) == (200, {"id": B, "phones": []})
    pg.psql("ALTER FUNCTION platform.referral_contact(uuid) RENAME TO referral_contact_x;")
    try:
        r = await rf.post(f"{BASE}/{B}/contact", headers=H(FO))
        assert (r.status_code, r.json()["code"]) == (503, "REFERRAL_UNAVAILABLE") and "0096" in r.json()["detail"]
        assert (await rf.post(f"{BASE}/{B}/take", headers=H(FO))).status_code == 200
    finally:
        pg.psql("ALTER FUNCTION platform.referral_contact_x(uuid) RENAME TO referral_contact;")
