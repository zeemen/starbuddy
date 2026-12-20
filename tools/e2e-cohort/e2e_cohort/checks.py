"""断言（spec 设计要点 2：“同一学生模型”的可测定义）。

每条断言只读：在 READ ONLY 事务里查询，隔离断言另外 SET LOCAL ROLE starbuddy_bff 并设置 app.account_id（与 BFF 同一口径）。
同一套函数既用于合成联调（CI），也用于真实内测（RUNBOOK.md：只读连接、学生名单只有 ID、结果只入汇总）。
返回值只含 ID、计数与编码，不含作答、答案、维度分或模型原文。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

import asyncpg

CORE_SUBJECTS = ("aya", "wenli", "zhixing")
SUBJECT_TABLE_PREFIX = r"^(aya|wenli|zhixing|echo)_"
# 个人层：过渡期 platform.* 整体是个人层真相源（ADR 之前，CLAUDE.md 规则 2）；insight.* 只豁免白名单里的表
# （判断账本 0010/0032/0033/0034 与学生自述、家长观察等分表事实 0022/0025；跨科周报快照 0036 是判断的派生视图，登记在 0035 清单；
# 工具幂等记录 0070 只存请求指纹与结果 ID，同样登记在 0035 清单、随删除抹掉）。
# insight 里新增的表不在白名单时按“个人层以外”扫描。
PERSONAL_SCHEMA = "platform"
INSIGHT_PERSONAL_TABLES = (
    "claim", "claim_history", "dispute", "intervention_log", "exam_prediction", "exam_reconciliation",
    "self_report", "guardian_report", "exam_record", "onboarding_progress", "behavior_event", "confidence_probe",
    "weekly_report", "guardian_goal", "monthly_plan", "tool_idempotency",
)
SYSTEM_SCHEMAS = ("pg_catalog", "information_schema", "pg_toast")
# 标识学生、其作答或家庭的列名：出现在个人层以外的表上即为“第二份学生事实”的结构信号
STUDENT_KEY_COLUMNS = ("student_id", "student_ref", "attempt_id", "evidence_id", "grade_result_id", "household_id",
                       "guardian_account_id", "account_id", "user_id", "learner_id")
UUID_RE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
REGISTRY = "platform.personal_table_registry"  # 个人表清单（迁移 0035，草稿）
LEARNING_TABLES = ("evidence_event", "attempt", "grade_result", "skill_observation", "error_attribution")
# 个人表清单不存在时（0035 未执行的库）隔离断言回退到这 6 张表
FALLBACK_ISOLATION_TABLES = (("platform", "student_profile", "id = $1"),) + tuple(
    ("platform", t, "student_id = $1") for t in LEARNING_TABLES)
GRADE_FIELDS = ("evidence_ids", "confidence", "source_version", "model_version", "human_review_required")
METERING_TABLES = ("usage_reservation", "usage_ledger", "practice_log")
PERSONAL_COUNTED = LEARNING_TABLES + ("ingest_request", "evidence_registry")


def qi(name: str) -> str:
    """SQL 标识符转义（表名、列名都来自系统目录，仍按规则转义）"""
    return '"' + name.replace('"', '""') + '"'


def is_personal(schema: str, table: str) -> bool:
    return schema == PERSONAL_SCHEMA or (schema == "insight" and table in INSIGHT_PERSONAL_TABLES)


@dataclass(frozen=True)
class Member:
    student_id: str
    account_id: str
    household_id: str
    guardian_ids: tuple[str, ...]


@dataclass
class Population:
    members: list[Member]
    unlinked_guardian_ids: list[str] = field(default_factory=list)
    # 家长 → 其全部生效绑定的孩子（含名单外的孩子）；不给时按名单推出
    guardian_children: dict[str, set[str]] = field(default_factory=dict)

    @property
    def student_ids(self) -> list[str]:
        return [m.student_id for m in self.members]

    def children_of(self, guardian_id: str) -> set[str]:
        if guardian_id in self.guardian_children:
            return set(self.guardian_children[guardian_id])
        return {m.student_id for m in self.members if guardian_id in m.guardian_ids}

    @property
    def guardians(self) -> list[str]:
        return sorted({g for m in self.members for g in m.guardian_ids})


@dataclass
class Check:
    name: str
    passed: bool
    detail: dict

    def as_dict(self) -> dict:
        return {"name": self.name, "passed": self.passed, "detail": self.detail}

    @property
    def label(self) -> str:
        """摘要与命令行里的结果：通过但没有走到被检查的路径（detail.reached 为假，例如 0 次复测）时写明，不与真正走通混在一起"""
        if not self.passed:
            return "失败"
        if self.detail.get("skipped"):
            return "跳过（" + str(self.detail.get("reason", "未运行")) + "）"
        if self.detail.get("reached") is False:
            return f"通过（{self.detail.get('reached_count', 0)} 次，未走到）"
        return "通过"


async def registry_available(conn) -> bool:
    return bool(await conn.fetchval("SELECT to_regclass($1) IS NOT NULL", REGISTRY))


async def load_population(conn, student_ids: list[str]) -> Population:
    """真实内测用：按学生 ID 名单从库里读账号、家庭与生效的家长绑定（只读）；家长的应见集合取其全部生效绑定。"""
    async with conn.transaction(readonly=True):
        rows = await conn.fetch(
            """SELECT s.id::text AS sid, s.account_id::text AS acct, s.household_id::text AS hh,
                      coalesce(array_agg(l.guardian_account_id::text ORDER BY l.guardian_account_id)
                               FILTER (WHERE l.status = 'active'), '{}') AS guardians
                 FROM platform.student_profile s LEFT JOIN platform.guardian_student_link l ON l.student_id = s.id
                WHERE s.id = ANY($1::uuid[]) GROUP BY s.id ORDER BY s.id""", student_ids)
        members = [Member(r["sid"], r["acct"], r["hh"], tuple(r["guardians"])) for r in rows]
        guardians = sorted({g for m in members for g in m.guardian_ids})
        links = await conn.fetch(
            """SELECT guardian_account_id::text AS g, student_id::text AS s FROM platform.guardian_student_link
                WHERE status = 'active' AND guardian_account_id = ANY($1::uuid[])""", guardians)
    children: dict[str, set[str]] = {g: set() for g in guardians}
    for r in links:
        children[r["g"]].add(r["s"])
    return Population(members, guardian_children=children)


# ---------------- 1. 同一 student_id 下三科事件并存、互不覆盖 ----------------
async def check_coexistence(conn, pop: Population, expected_evidence: dict | None = None,
                            required: tuple[str, ...] = CORE_SUBJECTS) -> Check:
    """expected_evidence：{(student_id, subject): {evidence_id…}}（合成联调由回放摘要给出）；真实内测传 None，只查并存。"""
    async with conn.transaction(readonly=True):
        rows = await conn.fetch(
            """SELECT student_id::text AS sid, subject::text AS subject, array_agg(DISTINCT evidence_id::text) AS ids
                 FROM platform.evidence_event WHERE student_id = ANY($1::uuid[]) GROUP BY 1, 2""", pop.student_ids)
    have: dict[tuple[str, str], set[str]] = {(r["sid"], r["subject"]): set(r["ids"]) for r in rows}
    missing_subjects = sorted(f"{m.student_id}:{s}" for m in pop.members for s in required if (m.student_id, s) not in have)
    unexpected_subjects = sorted(f"{sid}:{s}" for (sid, s) in have if s not in CORE_SUBJECTS)
    lost, foreign = [], []
    if expected_evidence is not None:
        for (sid, subj), ids in sorted(expected_evidence.items()):
            gone = ids - have.get((sid, subj), set())
            if gone:
                lost.append({"student_id": sid, "subject": subj, "missing": len(gone)})
        for (sid, subj), ids in sorted(have.items()):
            extra = ids - expected_evidence.get((sid, subj), set())
            if extra:
                foreign.append({"student_id": sid, "subject": subj, "unexpected": len(extra)})
    ok = bool(pop.members) and not missing_subjects and not unexpected_subjects and not lost and not foreign
    return Check("coexistence", ok, {
        "students": len(pop.members), "students_with_all_core_subjects":
            sum(1 for m in pop.members if all((m.student_id, s) in have for s in required)),
        "missing_subjects": missing_subjects, "unexpected_subjects": unexpected_subjects,
        "evidence_lost": lost, "evidence_unexpected": foreign})


# ---------------- 1b. 三科都有经诊断写入的观察（道法为过程诊断，specs/zhixing-process-diagnose） ----------------
async def check_diagnose_observations(conn, pop: Population, diagnose_requests: dict,
                                      required: tuple[str, ...] = CORE_SUBJECTS) -> Check:
    """diagnose_requests：{(student_id, subject): {诊断请求的 request_id…}}（合成联调由回放给出）。
    每名学生每科至少一条来自诊断请求的能力观察；观察引用的证据都在库里、属于同一学生同一学科（不悬空、不跨学生）。"""
    async with conn.transaction(readonly=True):
        obs = await conn.fetch(
            """SELECT student_id::text AS sid, subject::text AS subject, source_request_id::text AS rid, evidence_ids::text[] AS ids
                 FROM platform.skill_observation WHERE student_id = ANY($1::uuid[])""", pop.student_ids)
        ev = await conn.fetch(
            """SELECT student_id::text AS sid, subject::text AS subject, array_agg(DISTINCT evidence_id::text) AS ids
                 FROM platform.evidence_event WHERE student_id = ANY($1::uuid[]) GROUP BY 1, 2""", pop.student_ids)
    have = {(r["sid"], r["subject"]): set(r["ids"]) for r in ev}
    by_subject: dict[str, int] = {}
    seen: set[tuple[str, str]] = set()
    dangling = 0
    for o in obs:
        key = (o["sid"], o["subject"])
        if o["rid"] not in diagnose_requests.get(key, set()):
            continue
        seen.add(key)
        by_subject[o["subject"]] = by_subject.get(o["subject"], 0) + 1
        dangling += len(set(o["ids"]) - have.get(key, set()))
    missing = sorted(f"{m.student_id}:{s}" for m in pop.members for s in required if (m.student_id, s) not in seen)
    ok = bool(pop.members) and not missing and dangling == 0
    return Check("diagnose_observations", ok, {
        "students": len(pop.members),
        "students_with_all_core_subjects": sum(1 for m in pop.members if all((m.student_id, s) in seen for s in required)),
        "observations_by_subject": dict(sorted(by_subject.items())), "missing": missing, "dangling_evidence_refs": dangling})


# ---------------- 2. 各科私有表无学生事实副本（schema 扫描） ----------------
async def _needles(conn, pop: Population) -> list[str]:
    """查找值：本批学生、其账号、家庭、家长账号，以及这批学生的全部证据 ID 与作答 ID。"""
    ids = set(pop.student_ids) | {m.account_id for m in pop.members} | {m.household_id for m in pop.members} | set(pop.guardians)
    ids |= {r[0] for r in await conn.fetch(
        "SELECT DISTINCT evidence_id::text FROM platform.evidence_event WHERE student_id = ANY($1::uuid[])", pop.student_ids)}
    ids |= {r[0] for r in await conn.fetch(
        "SELECT DISTINCT attempt_id::text FROM platform.attempt WHERE student_id = ANY($1::uuid[])", pop.student_ids)}
    return sorted(i for i in ids if i)


async def check_no_private_copies(conn, pop: Population) -> Check:
    async with conn.transaction(readonly=True):
        tables = await conn.fetch(
            """SELECT n.nspname AS schema, c.relname AS name
                 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f') AND NOT c.relispartition
                  AND n.nspname <> ALL($1::text[]) AND n.nspname NOT LIKE 'pg_temp%' AND n.nspname NOT LIKE 'pg_toast%'
                ORDER BY 1, 2""", list(SYSTEM_SCHEMAS))
        cols = await conn.fetch(
            """SELECT table_schema AS schema, table_name AS name, column_name AS col
                 FROM information_schema.columns WHERE table_schema <> ALL($1::text[]) ORDER BY 1, 2, ordinal_position""",
            list(SYSTEM_SCHEMAS))
        schemas = sorted({t["schema"] for t in tables})
        outside = {(t["schema"], t["name"]) for t in tables if not is_personal(t["schema"], t["name"])}
        # (0) 个人层里以学科名开头的表（aya_ / wenli_ / zhixing_ / echo_）：各科私有表不得放进平台个人层
        subject_named = sorted(f"{t['schema']}.{t['name']}" for t in tables
                               if t["schema"] in (PERSONAL_SCHEMA, "insight") and re.match(SUBJECT_TABLE_PREFIX, t["name"]))
        # (a) 结构：个人层以外的表不得有学生键列
        keyed = sorted(f"{c['schema']}.{c['name']}.{c['col']}" for c in cols
                       if (c["schema"], c["name"]) in outside and c["col"] in STUDENT_KEY_COLUMNS)
        # (b) 取值：个人层以外的表的任何一列（转成文本）里出现的 UUID 不得是本批学生相关的 ID
        needles = await _needles(conn, pop)
        by_table: dict[tuple[str, str], list[str]] = {}
        for c in cols:
            if (c["schema"], c["name"]) in outside:
                by_table.setdefault((c["schema"], c["name"]), []).append(c["col"])
        hits = []
        if needles:
            for (schema, name), names in sorted(by_table.items()):
                row_text = "lower(concat_ws('|', " + ", ".join(f"{qi(n)}::text" for n in names) + "))"
                n = await conn.fetchval(
                    f"""SELECT count(*) FROM {qi(schema)}.{qi(name)} t
                         WHERE EXISTS (SELECT 1 FROM regexp_matches({row_text}, '{UUID_RE}', 'g') m WHERE m[1] = ANY($1::text[]))""",
                    needles)
                if n:
                    hits.append({"table": f"{schema}.{name}", "rows": n})
        # (c) 个人层内：带 student_id 的基表都登记在个人表清单（0035）里，没有未登记的副本；清单不存在时标“待 0035”并跳过
        if await registry_available(conn):
            registry_status = "checked"
            unregistered = [r["t"] for r in await conn.fetch(
                f"""SELECT DISTINCT c.table_schema || '.' || c.table_name AS t
                     FROM information_schema.columns c JOIN pg_class k ON k.relname = c.table_name
                     JOIN pg_namespace n ON n.oid = k.relnamespace AND n.nspname = c.table_schema
                    WHERE c.table_schema IN ('platform', 'insight') AND c.column_name = 'student_id'
                      AND k.relkind IN ('r', 'p') AND NOT k.relispartition
                      AND NOT EXISTS (SELECT 1 FROM {REGISTRY} r WHERE r.nspname = c.table_schema AND r.relname = c.table_name)
                    ORDER BY 1""")]
        else:
            registry_status, unregistered = "pending_0035（个人表清单未建，跳过）", []
    ok = bool(needles) and not subject_named and not keyed and not hits and not unregistered
    return Check("no_private_copies", ok, {
        "schemas": schemas, "tables_outside_personal_layer": len(outside), "needles": len(needles),
        "subject_named_tables_in_personal_layer": subject_named,
        "student_key_columns_outside_personal_layer": keyed, "student_values_outside_personal_layer": hits,
        "registry": registry_status, "personal_tables_not_in_registry": unregistered})


# ---------------- 2b. 家长绑定都有来历 ----------------
async def check_guardian_links_backed(conn, pop: Population) -> Check:
    """本批学生的生效家长绑定里，既不是“学生所在家庭的创建人”、也没有对应“已使用邀请”的条数（只输出条数）。
    局限：平台没有“家庭成员”表，成员身份只能由创建人或被邀请推出；邀请本身是否发给了对的人不在库里（见 RUNBOOK 第 3 节）。"""
    async with conn.transaction(readonly=True):
        n = await conn.fetchval(
            """SELECT count(*) FROM platform.guardian_student_link l
                 JOIN platform.student_profile s ON s.id = l.student_id
                 JOIN platform.household h ON h.id = s.household_id
                WHERE l.status = 'active' AND l.student_id = ANY($1::uuid[])
                  AND NOT (l.granted_via = 'household_creator' AND h.created_by_account = l.guardian_account_id)
                  AND NOT (l.granted_via = 'invite' AND EXISTS (
                        SELECT 1 FROM platform.guardian_invite i
                         WHERE i.student_id = l.student_id AND i.used_by_account = l.guardian_account_id))""", pop.student_ids)
    return Check("guardian_links_backed", n == 0, {"unbacked_active_links": n})


# ---------------- 3. 判分溯源：每条 grade 结果带五个字段 ----------------
def check_grade_envelopes(records: list[dict]) -> Check:
    """契约边界：适配器返回给学习服务的每条 grade 结果（RecordingTransport 留在内存里的响应体）。"""
    bad = []
    n = 0
    for r in records:
        if r["method"] != "grade" or r["status"] != 200:
            continue
        n += 1
        b = r["body"] or {}
        problems = [f for f in GRADE_FIELDS if f not in b]
        if "evidence_ids" in b and not (isinstance(b["evidence_ids"], list) and b["evidence_ids"]):
            problems.append("evidence_ids_empty")
        if "confidence" in b and not (isinstance(b["confidence"], (int, float)) and 0 <= b["confidence"] <= 1):
            problems.append("confidence_range")
        if "human_review_required" in b and not isinstance(b["human_review_required"], bool):
            problems.append("human_review_required_type")
        for f in ("source_version", "model_version"):
            if f in b and not (isinstance(b[f], str) and b[f]):
                problems.append(f"{f}_empty")
        if problems:
            bad.append({"index": n, "problems": problems})
    return Check("grade_envelope_provenance", n > 0 and not bad, {"grade_responses": n, "incomplete": bad})


async def check_grade_rows(conn, pop: Population) -> Check:
    """落库侧：本批学生的每条 grade_result 五个字段非空，evidence_ids 全部是同一学生、同一学科的证据。"""
    async with conn.transaction(readonly=True):
        rows = await conn.fetch(
            """SELECT g.id::text AS id, g.subject::text AS subject,
                      (g.confidence IS NOT NULL AND g.source_version IS NOT NULL AND g.model_version IS NOT NULL
                       AND g.human_review_required IS NOT NULL AND cardinality(g.evidence_ids) >= 1) AS complete,
                      (SELECT count(*) FROM unnest(g.evidence_ids) x
                        WHERE NOT EXISTS (SELECT 1 FROM platform.evidence_event e
                                           WHERE e.evidence_id = x AND e.student_id = g.student_id AND e.subject = g.subject)) AS dangling
                 FROM platform.grade_result g WHERE g.student_id = ANY($1::uuid[])""", pop.student_ids)
    incomplete = sum(1 for r in rows if not r["complete"])
    dangling = sum(1 for r in rows if r["dangling"])
    by_subject: dict[str, int] = {}
    for r in rows:
        by_subject[r["subject"]] = by_subject.get(r["subject"], 0) + 1
    return Check("grade_rows_provenance", bool(rows) and not incomplete and not dangling,
                 {"grade_results": len(rows), "by_subject": dict(sorted(by_subject.items())),
                  "incomplete": incomplete, "evidence_not_same_student_subject": dangling})


# ---------------- 4. 整轮重跑：事件与计量零新增 ----------------
async def snapshot_counts(conn, pop: Population) -> dict:
    async with conn.transaction(readonly=True):
        out = {}
        for t in PERSONAL_COUNTED:
            out[t] = await conn.fetchval(f"SELECT count(*) FROM platform.{t} WHERE student_id = ANY($1::uuid[])", pop.student_ids)
        out["grade_dimension"] = await conn.fetchval(
            """SELECT count(*) FROM platform.grade_dimension d JOIN platform.grade_result g ON g.id = d.grade_result_id
                WHERE g.student_id = ANY($1::uuid[])""", pop.student_ids)
        for t in METERING_TABLES:
            out[t] = await conn.fetchval(f"SELECT count(*) FROM platform.{t} WHERE student_id = ANY($1::uuid[])", pop.student_ids)
    return out


RERUN_METERING_NOTE = ("基线 20 名学生的回放直接调学习服务内部接口、不经 BFF，写入前的计量记录由 learningtest.provision_meter 代建；"
                       "这里三张计量表的零新增是不经 BFF 的零。经 BFF 的预留、结算、释放与重放见 metering_via_bff")


def check_rerun(before: dict, after: dict, *, replayed: int, total: int, adapter_calls: int, first_run_keys_ok: bool) -> Check:
    delta = {k: after[k] - before[k] for k in sorted(before) if after[k] != before[k]}
    ok = not delta and replayed == total and adapter_calls == 0 and first_run_keys_ok
    return Check("rerun_zero_new_rows", ok, {"counts": dict(sorted(before.items())), "delta": delta, "metering_note": RERUN_METERING_NOTE,
                                              "rerun_requests": total, "replayed": replayed,
                                              "adapter_calls_during_rerun": adapter_calls,
                                              "every_request_has_usage_id_and_idempotency_key": first_run_keys_ok})


# ---------------- 4b. 经 BFF 的计量切片（specs/gate0-replay-via-bff） ----------------
def check_metering_via_bff(result, *, strict: bool = False) -> Check:
    """切片学生（bff_slice.py）的计量增量与调用一一对应：每名学生恰好 1 笔 diagnosis_full 预留（同键重发不新增），
    完成的会话结算（预留 settled、流水 reserve + settle），放弃的会话释放（released、reserve + release），没有别的流水种类与自练计次；
    结算数 = 完成会话数，释放数 = 放弃数；全部结束后同键重发开始那一轮三张计量表零新增；额度桶 reserved 回到 0；
    BFF 以 bff_app 连库、没有陌生连库角色；全部调用状态与重放标记符合预期。
    缺 BFF 依赖时整段跳过：标 skipped（strict 时判失败，同 LEARNING_TEST_STRICT 的口径）。"""
    if result.skipped:
        return Check("metering_via_bff", not strict, {"skipped": True, "reason": result.skipped, "strict": strict})
    rows = result.rows()
    problems = {r.label: list(r.problems) for r in result.records if r.problems}
    bad = []
    for row in rows:
        done = row["outcome"] == "completed"
        want = {"reservations_settled": int(done), "reservations_released": int(row["outcome"] == "abandoned"), "reservations_other": 0,
                "ledger_reserve": 1, "ledger_settle": int(done), "ledger_release": int(row["outcome"] == "abandoned"), "ledger_other": 0,
                "practice_log": 0}
        diff = {k: {"want": v, "got": row[k]} for k, v in want.items() if row[k] != v}
        if row["outcome"] not in ("completed", "abandoned"):
            diff["outcome"] = row["outcome"]
        if done and (row["answers"] == 0 or row["evidence_events"] == 0):
            diff["no_answers_written"] = True
        if diff:
            bad.append({"label": row["label"], "mismatch": diff})
    completed = sum(r["outcome"] == "completed" for r in rows)
    abandoned = sum(r["outcome"] == "abandoned" for r in rows)
    settled = sum(r["reservations_settled"] for r in rows)
    released = sum(r["reservations_released"] for r in rows)
    delta = {k: result.after.get(k, 0) - result.before.get(k, 0) for k in sorted(result.before)}
    expect_delta = {"practice_log": 0, "usage_ledger": completed * 2 + abandoned * 2, "usage_reservation": completed + abandoned}
    clients = result.db_clients
    ok = (not bad and not problems and bool(rows) and completed >= 1 and abandoned >= 1 and settled == completed and released == abandoned
          and delta == expect_delta and not result.replay_phase_delta and result.entitlement.get("reserved") == 0
          and result.entitlement.get("settled") == completed and clients.get("bff_app_connected") is True and not clients.get("unexpected"))
    return Check("metering_via_bff", ok, {
        "note": "另建 5 名合成切片学生（每种作答模式 1 名，不进 students.csv / events.csv，明细见 bff_slice.csv），家长短信验证码真实登录、"
                "经同意接口补合成同意、打开学生模式，经 BFF 开始数学诊断会话（预留 diagnosis_full）→ 探针与作答 → 结束结算；"
                "中断模式开始后放弃（预留释放）；同一幂等键重发开始为重放、不新增。BFF 经真实 HTTP 调本机回环上的学习服务，计量全部由 BFF 经计量函数完成；"
                "切片期间计量时钟固定在北京时间当天 12:00（避开宵禁），结束后恢复",
        "students": len(rows), "completed_sessions": completed, "abandoned_sessions": abandoned,
        "reservations_settled": settled, "reservations_released": released,
        "metering_delta": delta, "expected_metering_delta": expect_delta, "replay_phase_delta": dict(result.replay_phase_delta),
        "start_replays": sum(r["start_replays"] for r in rows), "start_key_refused_after_release": sum(r["start_key_refused"] for r in rows),
        "answer_replays": sum(r["answer_replays"] for r in rows), "abandon_replays": sum(r["abandon_replays"] for r in rows),
        "entitlement_diagnosis_full": dict(sorted(result.entitlement.items())), "db_clients": dict(sorted(clients.items())),
        "mismatches": bad, "call_problems": problems})


# 复测切片每名学生的预期（retest_slice.CASES 的 case 编码）：执行几次复测、复测判定、有没有复测轮任务、有没有 hint_followup
# closed：执行过的那条复测轮任务由学习服务在复测作答落库后的重算里关闭成什么（passed / failed）；open_tasks：结束时开着的任务应为 0 的用例
RETEST_SLICE_EXPECT = {
    "retest_correct": {"retests": 1, "verdict": "correct", "practice": "correct", "round_tasks": True, "hint_followup": False,
                       "closed": "passed", "no_open_tasks": True},
    "retest_incorrect": {"retests": 1, "verdict": "incorrect", "practice": "correct", "round_tasks": True, "hint_followup": False,
                         "closed": "failed", "no_open_tasks": False},
    "hint_heavy": {"retests": 0, "verdict": None, "practice": "correct", "round_tasks": False, "hint_followup": True,
                   "closed": None, "no_open_tasks": False},
    "practice_incorrect": {"retests": 0, "verdict": None, "practice": "incorrect", "round_tasks": False, "hint_followup": False,
                           "closed": None, "no_open_tasks": True},
}


def check_retest_via_admitted_slice(result, *, baseline_retests: int, strict: bool = False) -> Check:
    """复测切片（retest_slice.py，specs/e2e-retest-admitted-synthetic）：已准入的合成题上，复测由真实调度（platform.retest_task）驱动、
    经同一 grade 写入路径（ingest.purpose = retest）执行并计入掌握重放。逐名核对：
    - R01 / R02（走通）：两道练习都判对、有复测轮任务（scheduled / early）、恰好执行 1 次复测（rung0，200，scheduler = retest_task，
      purpose = retest），复测判定分别为对 / 错，复测证据计入重放，库里恰有 1 行 delayed_retest 作答，执行的那条复测轮任务被重算关闭为
      passed / failed（R01 结束时没有开着的任务；R02 复测做错后重算另排的 rung0 开着，不执行）；
    - R03（hint_heavy 反例）：有 hint_followup 任务、没有复测轮任务、没有执行复测、没有复测作答；
    - R04（做错反例）：两道练习都判错、没有复测轮任务与 hint_followup、结束时没有开着的任务、没有执行复测；
    - 切片题在库里全部 admitted；切片的每条 grade 响应与落库判分 human_review_required = false；全部调用 200；
    - 同一批请求、同一幂等键整轮重发：全部是重放、个人表与计量表零新增、不再调适配器；
    - 切片期间连库的只有学习服务登录角色与管理员；切片阿鸦进程拿不到数据库与供应商配置，候选版开关只在它自己的进程环境里
      （联调进程的 os.environ 里没有）；基线 retest_via_retest_task 照旧 0 次（基线不因切片而变）。
    缺依赖或切片题没登记上时整段跳过：标 skipped（strict 时判失败，口径同 metering_via_bff）。"""
    if result.skipped:
        return Check("retest_via_admitted_slice", not strict, {"skipped": True, "reason": result.skipped, "strict": strict})
    mismatches = []
    for o in sorted(result.outcomes, key=lambda o: o.label):
        want = RETEST_SLICE_EXPECT.get(o.case)
        if want is None:
            mismatches.append({"label": o.label, "unknown_case": o.case})
            continue
        diff: dict = {}
        if o.practice_calls != 2 or o.practice_ok != 2 or o.verdicts != {want["practice"]: 2}:
            diff["practice"] = {"calls": o.practice_calls, "ok": o.practice_ok, "verdicts": dict(sorted(o.verdicts.items()))}
        if bool(o.round_tasks) != want["round_tasks"]:
            diff["round_tasks"] = o.round_tasks
        if bool(o.hint_followup_tasks) != want["hint_followup"]:
            diff["hint_followup_tasks"] = o.hint_followup_tasks
        if len(o.retests) != want["retests"]:
            diff["retests"] = len(o.retests)
        for r in o.retests:
            bad = {k: r.get(k) for k, ok in (("status", r.get("status") == 200), ("scheduler", r.get("scheduler") == "retest_task"),
                                               ("purpose", r.get("purpose") == "retest"), ("rung", r.get("rung") == "rung0"),
                                               ("reason", r.get("reason") in ("scheduled", "early")),
                                               ("source_step", str(r.get("source_step", "")).startswith("retest_task:")),
                                               ("verdict", r.get("verdict") == want["verdict"]), ("counted", r.get("counted") is True))
                   if not ok}
            if bad:
                diff["retest"] = bad
        if want["closed"] is not None and o.round_task_status(want["closed"]) != 1:
            diff["round_task_closed"] = {"want": want["closed"], "tasks": dict(sorted(o.tasks.items()))}
        if want["no_open_tasks"] and o.open_tasks:
            diff["open_tasks"] = o.open_tasks
        if o.delayed_retest_evidence != want["retests"]:
            diff["retest_attempts"] = o.delayed_retest_evidence
        if o.grade_results != 2 + want["retests"] or o.grade_review_required:
            diff["grade_rows"] = {"grade_results": o.grade_results, "human_review_required": o.grade_review_required}
        if o.rerun_calls != 2 + want["retests"] or o.rerun_replayed != o.rerun_calls:
            diff["rerun"] = {"calls": o.rerun_calls, "replayed": o.rerun_replayed}
        if diff:
            mismatches.append({"label": o.label, "case": o.case, "mismatch": diff})
    n_items = sum(result.admissions.values())
    env = result.envelopes
    rr = result.rerun
    adapter = result.adapter
    executed = {o.label: len(o.retests) for o in sorted(result.outcomes, key=lambda o: o.label)}
    ok = (not mismatches and bool(result.outcomes) and {o.case for o in result.outcomes} == set(RETEST_SLICE_EXPECT)
          and n_items > 0 and result.admissions == {"admitted": n_items}
          and env.get("total", 0) == sum(o.grade_results for o in result.outcomes) and env.get("human_review_required") == 0
          and env.get("not_200") == 0 and not result.calls_failed
          and rr.get("requests", 0) > 0 and rr.get("replayed") == rr.get("requests") and not rr.get("delta") and rr.get("adapter_calls") == 0
          and "learning_app" in result.db_clients.get("users", []) and not result.db_clients.get("unexpected")
          and not adapter.get("env_leaks") and adapter.get("candidate_flag") is True and adapter.get("content_pack_env") is True
          and result.baseline_env_flag is False and baseline_retests == 0)
    return Check("retest_via_admitted_slice", ok, {
        "note": "另建 4 名合成切片学生（R01–R04，不进 students.csv / events.csv，明细见 retest_slice.csv），只做已准入的合成阿鸦题 SYN-RT-*"
                "（自拟题干与答案，经发布闸门签到 admitted；合成内容包副本的准入依据是全零占位摘要，不是真实准入依据）。"
                "切片阿鸦进程只在自己的进程环境里开候选版开关，仅为读合成内容包副本；基线阿鸦进程与断言不变。"
                "复测由 platform.retest_task 驱动（只执行 scheduled / early），时钟推进到 due_at 后经同一 grade 写入路径执行（ingest.purpose = retest）",
        "reached": result.retest_count > 0, "reached_count": result.retest_count, "retests_by_student": executed,
        "items_admitted": n_items, "item_admissions": dict(sorted(result.admissions.items())),
        "grade_envelopes": dict(sorted(env.items())), "rerun": {k: rr[k] for k in sorted(rr)},
        "db_clients": {k: result.db_clients[k] for k in sorted(result.db_clients)}, "slice_adapter": {k: adapter[k] for k in sorted(adapter)},
        "candidate_flag_in_cohort_process_env": result.baseline_env_flag, "baseline_retest_via_retest_task": baseline_retests,
        "mismatches": mismatches, "failed_calls": list(result.calls_failed)})


# ---------------- 5. 跨学生、跨家庭隔离（RLS 角色查询） ----------------
async def isolation_tables(conn) -> tuple[list[tuple[str, str, str]], str]:
    """逐表比对的表：个人表清单（0035）里的全部表与其“按学生过滤”的谓词；清单不存在时回退 6 张并标注。"""
    if await registry_available(conn):
        async with conn.transaction(readonly=True):
            rows = await conn.fetch(f"SELECT nspname::text AS s, relname::text AS t, student_predicate AS p FROM {REGISTRY} ORDER BY 1, 2")
        return [(r["s"], r["t"], r["p"]) for r in rows], "registry"
    return list(FALLBACK_ISOLATION_TABLES), "fallback_6_tables（个人表清单未建，待 0035）"


def _per_student_sql(schema: str, table: str, predicate: str) -> str:
    return (f"SELECT q.sid::text AS sid, (SELECT count(*) FROM {qi(schema)}.{qi(table)} WHERE {predicate.replace('$1', 'q.sid')}) AS n "
            "FROM unnest($1::uuid[]) AS q(sid)")


async def _counts(conn, sql: str, ids: list[str]) -> dict[str, int] | None:
    """在当前事务里按学生计数；没有权限（含只有部分列权限）返回 None，只回滚到保存点。"""
    try:
        async with conn.transaction():
            return {r["sid"]: r["n"] for r in await conn.fetch(sql, ids)}
    except asyncpg.InsufficientPrivilegeError:
        return None


async def _counts_as(conn, sqls: dict, ids: list[str], account_id: str | None, as_bff: bool) -> dict:
    """一个只读事务里跑完所有表：as_bff 时以 starbuddy_bff 身份、app.account_id = account_id（None = 不调用 set_config）。"""
    async with conn.transaction(readonly=True):
        if as_bff:
            await conn.execute("SET LOCAL ROLE starbuddy_bff")
            if account_id is not None:
                await conn.execute("SELECT set_config('app.account_id', $1, true)", account_id)
        return {key: await _counts(conn, sql, ids) for key, sql in sqls.items()}


async def _visible_students(conn, account_id: str | None) -> dict[str, set[str]]:
    """BFF 视角能看到的学生（不限名单）：档案与 5 张学习数据表，用来发现名单外学生的泄漏。
    BFF 连 student_id 列都读不到的表跳过（读不到就不会泄漏；0082 起证据与推断判分表都是这样，B17）。"""
    async with conn.transaction(readonly=True):
        readable = [t for t in LEARNING_TABLES
                    if await conn.fetchval("SELECT has_column_privilege('starbuddy_bff', $1, 'student_id', 'SELECT')", f"platform.{qi(t)}")]
        await conn.execute("SET LOCAL ROLE starbuddy_bff")
        if account_id is not None:
            await conn.execute("SELECT set_config('app.account_id', $1, true)", account_id)
        out = {"student_profile": {r[0] for r in await conn.fetch("SELECT id::text FROM platform.student_profile")}}
        for t in readable:
            out[t] = {r[0] for r in await conn.fetch(f"SELECT DISTINCT student_id::text FROM platform.{t}")}
    return out


async def check_isolation(conn, pop: Population) -> Check:
    """以 BFF 口径逐表比对：对名单里每名学生，查看者按该表的谓词能看到的行数；不该看到的学生行数 > 0 即违规。
    应见集合：学生本人 = 自己；家长 = 其全部生效绑定的孩子；按家庭关联的表（household 等）再放宽到同一家庭；
    未绑定家长、未登录（空账号与完全不设账号两种）= 空。另查名单外学生的泄漏（档案与 5 张学习数据表）。"""
    tables, source = await isolation_tables(conn)
    ids = pop.student_ids
    ours = set(ids)
    hh = {m.student_id: m.household_id for m in pop.members}
    sqls = {(s, t): (_per_student_sql(s, t, p), "household" in p) for s, t, p in tables}
    base = await _counts_as(conn, {k: v[0] for k, v in sqls.items()}, ids, None, as_bff=False)
    baseline = {k: v for k, v in base.items() if v is not None}
    skipped = sorted(".".join(k) for k, v in base.items() if v is None)
    bff_readable = {key for key in baseline
                    if await conn.fetchval("SELECT has_any_column_privilege('starbuddy_bff', $1, 'SELECT')", f"{qi(key[0])}.{qi(key[1])}")}

    viewers: list[tuple[str, str | None, set[str], set[str]]] = []  # (类别, 账号, 应见学生, 放宽到同家庭时的应见学生)
    for m in pop.members:
        same_hh = {s for s in ours if hh[s] == m.household_id}
        viewers.append(("student", m.account_id, {m.student_id}, same_hh))
    for g in pop.guardians:
        kids = pop.children_of(g)
        kid_hh = {hh[s] for s in kids & ours}
        viewers.append(("guardian", g, kids, kids | {s for s in ours if hh[s] in kid_hh}))
    for g in pop.unlinked_guardian_ids:
        viewers.append(("unlinked_guardian", g, set(), set()))
    viewers.append(("anonymous_empty", "", set(), set()))
    viewers.append(("anonymous_unset", None, set(), set()))

    violations, not_comparable = [], set()
    readable_sqls = {k: sqls[k][0] for k in sorted(bff_readable)}
    for kind, acct, allowed, allowed_hh in viewers:
        seen_counts = await _counts_as(conn, readable_sqls, ids, acct, as_bff=True)
        for key in sorted(bff_readable):
            by_household = sqls[key][1]
            got = seen_counts[key]
            if got is None:  # 只有部分列权限、谓词里的列读不到：记下，不算通过也不算违规
                not_comparable.add(".".join(key))
                continue
            ok_set = allowed_hh if by_household else allowed
            leaked = sorted(s for s, n in got.items() if n and s not in ok_set)
            if leaked:
                violations.append({"viewer": kind, "account_id": acct, "table": ".".join(key), "students_leaked": len(leaked)})
        seen = await _visible_students(conn, acct)
        for t, sids in seen.items():
            outsiders = sids - ours - allowed  # 名单外、也不是自己孩子的学生
            if outsiders:
                violations.append({"viewer": kind, "account_id": acct, "table": f"platform.{t}", "outsiders_visible": len(outsiders)})
    multi = sum(1 for g in pop.guardians if len(pop.children_of(g) & ours) > 1)
    ok = not violations and bool(bff_readable)
    return Check("isolation_rls", ok, {
        "table_source": source, "tables_compared": len(bff_readable), "tables_bff_cannot_read": len(baseline) - len(bff_readable),
        "tables_skipped_no_privilege": skipped,
        "tables_not_comparable_column_privilege": sorted(not_comparable), "students_checked": len(pop.members), "guardians_checked": len(pop.guardians),
        "guardians_with_multiple_children": multi, "unlinked_guardians_checked": len(pop.unlinked_guardian_ids),
        "anonymous_variants": ["empty_account", "unset_account"], "violations": violations})


# ---------------- 节点查询（证据聚合；KGE-04 第二步前没有掌握写库） ----------------
async def node_summary(conn, pop: Population) -> list[dict]:
    async with conn.transaction(readonly=True):
        rows = await conn.fetch(
            """WITH ev AS (
                 SELECT student_id, subject::text AS subject, coalesce(skill_local_id::text, '-') AS node,
                        count(DISTINCT evidence_id) AS evidence
                   FROM platform.evidence_event WHERE student_id = ANY($1::uuid[]) GROUP BY 1, 2, 3),
               ob AS (
                 SELECT student_id, subject::text AS subject, skill_local_id::text AS node,
                        count(*) FILTER (WHERE outcome = 'demonstrated') AS demonstrated,
                        count(*) FILTER (WHERE outcome = 'not_demonstrated') AS not_demonstrated,
                        count(*) FILTER (WHERE outcome NOT IN ('demonstrated', 'not_demonstrated')) AS other
                   FROM platform.skill_observation WHERE student_id = ANY($1::uuid[]) GROUP BY 1, 2, 3),
               me AS (
                 SELECT student_id, subject::text AS subject, skill_local_id::text AS node, state::text AS state
                   FROM platform.mastery_estimate WHERE student_id = ANY($1::uuid[]) AND is_current)
               SELECT coalesce(ev.student_id, ob.student_id)::text AS student_id, coalesce(ev.subject, ob.subject) AS subject,
                      coalesce(ev.node, ob.node) AS node, coalesce(ev.evidence, 0) AS evidence,
                      coalesce(ob.demonstrated, 0) AS demonstrated, coalesce(ob.not_demonstrated, 0) AS not_demonstrated,
                      coalesce(ob.other, 0) AS other, me.state
                 FROM ev FULL JOIN ob USING (student_id, subject, node)
                 LEFT JOIN me ON me.student_id = coalesce(ev.student_id, ob.student_id)
                             AND me.subject = coalesce(ev.subject, ob.subject) AND me.node = coalesce(ev.node, ob.node)
                ORDER BY 1, 2, 3""", pop.student_ids)
    return [{"student_id": r["student_id"], "subject": r["subject"], "node_id": r["node"], "evidence_count": r["evidence"],
             "observations_demonstrated": r["demonstrated"], "observations_not_demonstrated": r["not_demonstrated"],
             "observations_other": r["other"],
             "status": r["state"] or "evidence_only"} for r in rows]


async def event_counts(conn, pop: Population) -> list[dict]:
    """事件计数 × 科目 × 事件类型（来源方法 + 作答情境；复测 = grade + delayed_retest）。"""
    async with conn.transaction(readonly=True):
        rows = await conn.fetch(
            """SELECT student_id::text AS sid, subject::text AS subject, source_method AS method,
                      coalesce(evidence_kind, '-') AS evidence_kind, count(DISTINCT evidence_id) AS n
                 FROM platform.evidence_event WHERE student_id = ANY($1::uuid[]) GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4""",
            pop.student_ids)
    return [{"student_id": r["sid"], "subject": r["subject"], "event_type": f"{r['method']}/{r['evidence_kind']}", "count": r["n"]}
            for r in rows]
