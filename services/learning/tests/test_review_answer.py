"""审核台查看作答原文（specs/review-answer-view/spec.md 第三节第 4 条，PR 2）：
GET /review/v0/queue/{id}/answer 只对本人领取、尚未结案的判分复核任务返回原文；每次成功查看写一行审计；
响应不带学生 ID、不缓存；日志不含原文；迁移 0065 未执行时回 503。全部合成数据（规则 8）。"""
from __future__ import annotations

import logging
import uuid

from conftest import env, grade_body, to_v1_body
from review_loop import NON_STAFF, STAFF_A, STAFF_B, as_staff, console, find_task

ANSWER_LOGGER = "starbuddy.review_console"


async def _graded_task(api, client, student: str, text: str) -> tuple[str, str]:
    r = await api.post("/internal/v1/grade", json=env(to_v1_body(grade_body(student, text=text))))
    assert r.status_code == 200, r.text
    g = r.json()
    assert g["human_review_required"]
    task = await find_task(client, g["grade_result_id"], status="open")
    return task["id"], g["grade_result_id"]


async def _views(admin, task_id: str) -> list[str]:
    async with admin.acquire() as c:
        rows = await c.fetch("SELECT staff_account::text FROM platform.review_answer_view WHERE review_task_id = $1::uuid "
                             "ORDER BY viewed_at", task_id)
    return [r[0] for r in rows]


async def test_answer_only_for_own_taken_task(api, pools, pg, student, caplog):
    _, admin = pools
    text = f"合成作答-原文-{uuid.uuid4().hex[:8]}\n第二行 <script>alert(1)</script>"
    caplog.set_level(logging.DEBUG)
    async with console(pg) as client:
        tid, _ = await _graded_task(api, client, student, text)
        url = f"/review/v0/queue/{tid}/answer"

        assert (await client.get(url)).status_code == 401                              # 没有会话
        r = await client.get(url, headers=as_staff(NON_STAFF))                         # 不是教研
        assert r.status_code == 403 and r.json()["code"] == "FORBIDDEN"
        r = await client.get(url, headers=as_staff(STAFF_A))                           # 没领取
        assert r.status_code == 409 and r.json()["code"] == "RULE_VIOLATION", r.text
        assert "自己领取" in r.json()["detail"]
        r = await client.get(f"/review/v0/queue/{uuid.uuid4()}/answer", headers=as_staff(STAFF_A))
        assert r.status_code == 404 and r.json()["code"] == "NOT_FOUND"
        assert (await client.get("/review/v0/queue/not-a-uuid/answer", headers=as_staff(STAFF_A))).status_code == 422
        assert await _views(admin, tid) == []

        assert (await client.post(f"/review/v0/queue/{tid}/take", headers=as_staff(STAFF_A))).status_code == 200
        r = await client.get(url, headers=as_staff(STAFF_B))                           # 别人领取的
        assert r.status_code == 409 and r.json()["code"] == "RULE_VIOLATION"
        assert await _views(admin, tid) == []

        r = await client.get(url, headers=as_staff(STAFF_A))
        assert r.status_code == 200, r.text
        assert r.headers["cache-control"] == "no-store"
        body = r.json()
        assert body["text"] == text and body["choice"] is None and body["kind"] == "response_text"
        assert body["task_id"] == tid and body["subject"] == "aya" and body["item_id"] == "SYN-UNV"
        assert body["answered_at"]
        assert set(body) == {"task_id", "subject", "item_id", "answered_at", "kind", "text", "choice"}
        assert student not in r.text and "student" not in r.text                     # 不带学生身份
        assert await _views(admin, tid) == [str(STAFF_A)]
        assert (await client.get(url, headers=as_staff(STAFF_A))).status_code == 200   # 每次查看各记一行
        assert await _views(admin, tid) == [str(STAFF_A)] * 2

        # 列表与详情仍不含原文
        detail = (await client.get(f"/review/v0/queue/{tid}", headers=as_staff(STAFF_A))).text
        assert text not in detail and "合成作答-原文" not in detail

        # 放回之后不能再看
        assert (await client.post(f"/review/v0/queue/{tid}/release", headers=as_staff(STAFF_A))).status_code == 200
        assert (await client.get(url, headers=as_staff(STAFF_A))).status_code == 409
        # 再领、结案之后也不能再看
        assert (await client.post(f"/review/v0/queue/{tid}/take", headers=as_staff(STAFF_A))).status_code == 200
        r = await client.post(f"/review/v0/queue/{tid}/resolve", json={"resolution_code": "upheld"}, headers=as_staff(STAFF_A))
        assert r.status_code == 200, r.text
        assert (await client.get(url, headers=as_staff(STAFF_A))).status_code == 409
        assert await _views(admin, tid) == [str(STAFF_A)] * 2

    logged = "\n".join(rec.getMessage() + " " + repr(rec.__dict__) for rec in caplog.records)
    assert "合成作答-原文" not in logged                                               # 日志不含原文


async def test_answer_unavailable_without_migration_0065(api, pools, pg, student):
    """数据库没执行 0065（函数不存在）：回 503 ANSWER_VIEW_UNAVAILABLE，其余功能照常。"""
    _, admin = pools
    async with console(pg) as client:
        tid, _ = await _graded_task(api, client, student, "合成作答-503")
        assert (await client.post(f"/review/v0/queue/{tid}/take", headers=as_staff(STAFF_A))).status_code == 200
        async with admin.acquire() as c:
            await c.execute("ALTER FUNCTION platform.review_task_answer(uuid) RENAME TO review_task_answer_hidden")
        try:
            r = await client.get(f"/review/v0/queue/{tid}/answer", headers=as_staff(STAFF_A))
            assert r.status_code == 503 and r.json()["code"] == "ANSWER_VIEW_UNAVAILABLE", r.text
            assert "合成作答-503" not in r.text
            assert (await client.get(f"/review/v0/queue/{tid}", headers=as_staff(STAFF_A))).status_code == 200
        finally:
            async with admin.acquire() as c:
                await c.execute("ALTER FUNCTION platform.review_task_answer_hidden(uuid) RENAME TO review_task_answer")
        assert (await client.get(f"/review/v0/queue/{tid}/answer", headers=as_staff(STAFF_A))).status_code == 200
