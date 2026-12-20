"""经 BFF 的计量切片（specs/gate0-replay-via-bff 方案 B；w13 B06 ④）。

基线 20 名学生的回放直接调学习服务内部接口，写入前的计量记录由 learningtest.provision_meter 代建，所以基线的“计量零新增”
是没有经过 BFF 的零。本切片在基线回放与断言都做完之后、同一一次性库、同一套适配器上补一段真正经 BFF 的路径：

- 学习服务另起一个实例，经真实 HTTP 监听本机回环（uvicorn 线程，自己的连接池；会话令牌 = stack.LEARNING_SESSION_CREDENTIAL，
  合成题面 diagnosis_presenter = synthetic，只在 test 环境）；
- BFF 进程（做法同 starmap.py：一次性库上建 bff_app 角色、登记合成家长的 +999 登录号码、短信写进本机捕获文件、
  限流放宽的一份配置、进程组启动并按组清理），BFF_LEARNING_URL / 令牌指向上面的学习服务；
- 另建 5 名合成切片学生（每种作答模式 1 名，ID 由固定标签派生，不进 students.csv / events.csv），家长经短信验证码真实登录、
  经同意接口补两份合成同意、为孩子打开学生模式，学生会话开始数学（aya）诊断会话（预留 diagnosis_full）→ 探针与作答走完
  → 会话结束结算；同一幂等键重发开始 → 重放、不新增；中断模式的学生开始后放弃（没答题，预留释放、不扣）。

计量时钟：BFF 的宵禁按 platform.meter_now() 判断（缺省 22:00–06:00），联调在一天中任何时刻都可能运行，所以切片期间把一次性库的
meter_now() 换成固定的“北京时间当天 12:00”（同 services/bff/tests/harness.ts 的做法），结束时按原定义恢复；只在 pgharness.EphemeralPG
的一次性库 starbuddy_test 上做（规则 9）。订阅由超级用户以 starbuddy_bff 角色、合成家长身份调 meter_open_subscription 开通
（同 BFF 集成测试的 createFamily）；预留、结算、释放全部由 BFF 经计量函数完成，学习服务只核对。

返回值只含 ID 与计数（evidence.py 写 bff_slice.csv，checks.py 的 metering_via_bff 判定）；会话 ID、验证码、令牌都不进结果。
缺 BFF 依赖（services/bff 未 npm ci）时整段跳过，metering_via_bff 标 skipped（LEARNING_TEST_STRICT=1 时判失败）。
"""
from __future__ import annotations

import json
import shutil
import tempfile
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .checks import METERING_TABLES
from .cohort import PATTERNS, sid
from .starmap import BFF, ROOT, StarmapError, _base_env, _port, _port_open, _proc, _require_ephemeral, _tail, _wait

# httpx、学习服务包、uvicorn 与联调栈只在真正起切片时导入（evidence.py 只要 CSV_COLUMNS，星图单测不需要学习服务依赖）

SUBJECT = "aya"
RESOURCE = "diagnosis_full"
PLAN_SOURCE = "pilot_virtual"
COHORT_CODE = "gate0_bff_slice"
FIXTURE = ROOT / "services/learning/learning/diagnosis/fixtures/quad-synthetic.json"
PACK = ROOT / "adapters/aya/content/pack.json"
# 系统性缺口：会到“图象”为止，卡在顶点式（同 services/bff/tests/diagnosis.integration.test.ts 的合成学生）
GAP_MASTERED = frozenset({"MATH.SYN.BASIC.COORD", "MATH.SYN.EXPR.COMPLETE_SQ", "MATH.SYN.EQ.QUAD_SOLVE", "MATH.SYN.QUAD.CONCEPT",
                          "MATH.SYN.QUAD.GRAPH_BASIC"})
MAX_STEPS = 60
SHANGHAI = timezone(timedelta(hours=8))
CSV_COLUMNS = ["label", "student_id", "pattern", "outcome", "answers", "answer_replays", "start_replays", "start_key_refused",
               "abandon_replays",
               "reservations_settled", "reservations_released", "reservations_other", "ledger_reserve", "ledger_settle",
               "ledger_release", "ledger_other", "practice_log", "evidence_events"]
HOW = {
    "all_correct": "每题答对",
    "systematic_gap": "会到“图象”为止，顶点式及以后答错",
    "same_item_repeat": "每题答对，每题作答换新幂等键再交一次（BFF 认作重放）",
    "hint_dependent": "每题答对（BFF 诊断会话没有提示等级字段，提示依赖在这里无从体现）",
    "interrupted": "开始后不答题即放弃（预留释放）",
}


@dataclass(frozen=True)
class SliceStudent:
    label: str
    pattern: str
    student_id: str
    account_id: str
    guardian_id: str
    household_id: str
    phone: str


def slice_students() -> list[SliceStudent]:
    """每种作答模式 1 名，标签 B01–B05；ID 由固定标签派生（与基线 S01–S20 不重叠），号码用未分配的国家码 +999（与截图的 +99900009 0x 不同段）"""
    out = []
    for n, p in enumerate(PATTERNS, 1):
        label = f"B{n:02d}"
        out.append(SliceStudent(label=label, pattern=p, student_id=sid("bff-slice", "student", label),
                                account_id=sid("bff-slice", "student-account", label), guardian_id=sid("bff-slice", "guardian", label),
                                household_id=sid("bff-slice", "household", label), phone=f"+999000091{n:02d}"))
    return out


@dataclass
class SliceRecord:
    """一名切片学生的调用记录（只含计数与问题编码，不含会话 ID、题面、作答）"""
    label: str
    student_id: str
    pattern: str
    outcome: str = "not_started"          # completed / abandoned / not_started / unfinished
    answers: int = 0
    answer_replays: int = 0               # 刷同题：同一步换新幂等键再交，BFF 认作重放（idempotent-replayed: true）
    start_replays: int = 0                # 同一幂等键重发开始（开始后一次；完成的会话全部结束后再一次），都应是重放
    start_key_refused: int = 0            # 放弃（预留已释放）后同键重发开始：BFF 回 409 KEY_FAILED_PREVIOUSLY，不新预留
    abandon_replays: int = 0
    problems: list[str] = field(default_factory=list)


@dataclass
class SliceResult:
    skipped: str | None
    students: list[SliceStudent]
    records: list[SliceRecord] = field(default_factory=list)
    db: dict[str, dict] = field(default_factory=dict)          # student_id → 库里观察到的计数
    before: dict[str, int] = field(default_factory=dict)       # 开始调 BFF 之前（订阅已开）三张计量表的行数
    after: dict[str, int] = field(default_factory=dict)        # 全部调用之后
    replay_phase_delta: dict[str, int] = field(default_factory=dict)  # 末尾一轮“同键重发开始”前后三张计量表的增量（应为空）
    db_clients: dict = field(default_factory=dict)
    entitlement: dict[str, int] = field(default_factory=dict)  # 切片学生 diagnosis_full 额度桶合计（reserved 应回到 0）

    def rows(self) -> list[dict]:
        by = {r.student_id: r for r in self.records}
        out = []
        for s in self.students:
            r = by.get(s.student_id) or SliceRecord(s.label, s.student_id, s.pattern)
            d = self.db.get(s.student_id, {})
            res, led = d.get("reservations", {}), d.get("ledger", {})
            out.append({"label": s.label, "student_id": s.student_id, "pattern": s.pattern, "outcome": r.outcome, "answers": r.answers,
                        "answer_replays": r.answer_replays, "start_replays": r.start_replays, "start_key_refused": r.start_key_refused,
                        "abandon_replays": r.abandon_replays,
                        "reservations_settled": res.get("settled", 0), "reservations_released": res.get("released", 0),
                        "reservations_other": sum(v for k, v in res.items() if k not in ("settled", "released")),
                        "ledger_reserve": led.get("reserve", 0), "ledger_settle": led.get("settle", 0), "ledger_release": led.get("release", 0),
                        "ledger_other": sum(v for k, v in led.items() if k not in ("reserve", "settle", "release")),
                        "practice_log": d.get("practice_log", 0), "evidence_events": d.get("evidence_events", 0)})
        return out


def missing_prerequisites() -> str | None:
    if not shutil.which("node"):
        return "没有 node"
    if not (BFF / "node_modules/pg").exists():
        return "没有安装 BFF 依赖（cd services/bff && npm ci）"
    return None


# ---------------- 合成数据与计量时钟（只在一次性库） ----------------
async def seed(admin, pg, students: list[SliceStudent]) -> None:
    """BFF 登录角色（已存在则跳过，截图那一步也会建）+ 合成家庭、九年级学生档案、家长绑定、+999 号码、数学选科、试点订阅。
    同意不在这里建：家长登录后经 BFF 的同意接口补（与界面上同一条路由）。"""
    _require_ephemeral(pg)
    pg.psql("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bff_app') THEN "
            "CREATE ROLE bff_app LOGIN IN ROLE starbuddy_bff; END IF; END $$;")
    async with admin.acquire() as c, c.transaction():
        for s in students:
            await c.execute("INSERT INTO platform.account (id, kind) VALUES ($1::uuid, 'guardian'), ($2::uuid, 'student')",
                            s.guardian_id, s.account_id)
            await c.execute("INSERT INTO platform.household (id, created_by_account) VALUES ($1::uuid, $2::uuid)", s.household_id, s.guardian_id)
            await c.execute("INSERT INTO platform.pilot_household (household_id, cohort_code) VALUES ($1::uuid, $2)", s.household_id, COHORT_CODE)
            # 合成夹具只有九年级目标（八年级会 422 NO_TARGETS）
            await c.execute("""INSERT INTO platform.student_profile (id, account_id, household_id, grade, region, textbook_version, birth_year_month)
                               VALUES ($1::uuid, $2::uuid, $3::uuid, 9, 'nanjing', 'suke-2024', '2012-03-01')""",
                            s.student_id, s.account_id, s.household_id)
            await c.execute("""INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via)
                               VALUES ($1::uuid, $2::uuid, 'household_creator')""", s.guardian_id, s.student_id)
            await c.execute("INSERT INTO platform.account_contact (account_id, phone_e164, verified_at) VALUES ($1::uuid, $2, now())",
                            s.guardian_id, s.phone)
            await c.execute("INSERT INTO platform.subject_enrollment (student_id, subject) VALUES ($1::uuid, 'aya')", s.student_id)
    # 订阅：以 BFF 的库角色、合成家长身份开通（同 BFF 集成测试 createFamily）；计量时钟冻结之后开，额度周期覆盖冻结时刻
    for s in students:
        async with admin.acquire() as c, c.transaction():
            await c.execute("SET LOCAL ROLE starbuddy_bff")
            await c.execute("SELECT set_config('app.account_id', $1, true)", s.guardian_id)
            r = json.loads(await c.fetchval("SELECT platform.meter_open_subscription($1::uuid, $2)::text", s.student_id, PLAN_SOURCE))
            if r.get("outcome") != "opened":
                raise StarmapError(f"切片学生 {s.label} 的订阅没有开通：{r.get('outcome')}")


def frozen_meter_now() -> str:
    """北京时间当天 12:00（不在缺省宵禁内），RFC 3339"""
    today = datetime.now(SHANGHAI).date()
    return datetime(today.year, today.month, today.day, 12, 0, tzinfo=SHANGHAI).isoformat()


def freeze_meter_clock(pg) -> str:
    """把一次性库的 platform.meter_now() 换成固定时刻，返回原定义（pg_get_functiondef）供恢复。只在 EphemeralPG 上。"""
    _require_ephemeral(pg)
    original = pg.psql("SELECT pg_get_functiondef('platform.meter_now()'::regprocedure);")
    if "now()" not in original:
        raise StarmapError("platform.meter_now() 已被替换过（不是迁移 0009 的定义），切片不再改它")
    at = frozen_meter_now()
    pg.psql("CREATE OR REPLACE FUNCTION platform.meter_now() RETURNS timestamptz LANGUAGE sql STABLE SET search_path = pg_catalog "
            f"AS $f$ SELECT '{at}'::timestamptz $f$;")
    return original


def restore_meter_clock(pg, original: str) -> None:
    pg.psql(original.strip().rstrip(";") + ";")


async def snapshot(admin, ids: list[str]) -> dict[str, int]:
    async with admin.acquire() as c, c.transaction(readonly=True):
        return {t: await c.fetchval(f"SELECT count(*) FROM platform.{t} WHERE student_id = ANY($1::uuid[])", ids) for t in METERING_TABLES}


async def observe(admin, ids: list[str]) -> tuple[dict[str, dict], dict[str, int]]:
    """库里观察到的每名切片学生：预留按状态、带 usage_id 的流水按种类（周期授予不带 usage_id，不计）、自练计次、证据事件"""
    out: dict[str, dict] = {i: {"reservations": {}, "ledger": {}, "practice_log": 0, "evidence_events": 0} for i in ids}
    async with admin.acquire() as c, c.transaction(readonly=True):
        for r in await c.fetch("""SELECT student_id::text AS s, state::text AS k, count(*) AS n FROM platform.usage_reservation
                                   WHERE student_id = ANY($1::uuid[]) GROUP BY 1, 2""", ids):
            out[r["s"]]["reservations"][r["k"]] = int(r["n"])
        for r in await c.fetch("""SELECT student_id::text AS s, kind::text AS k, count(*) AS n FROM platform.usage_ledger
                                   WHERE student_id = ANY($1::uuid[]) AND usage_id IS NOT NULL GROUP BY 1, 2""", ids):
            out[r["s"]]["ledger"][r["k"]] = int(r["n"])
        for table, key in (("practice_log", "practice_log"), ("evidence_event", "evidence_events")):
            for r in await c.fetch(f"""SELECT student_id::text AS s, count(*) AS n FROM platform.{table}
                                         WHERE student_id = ANY($1::uuid[]) GROUP BY 1""", ids):
                out[r["s"]][key] = int(r["n"])
        ent = await c.fetchrow("""SELECT coalesce(sum(e.reserved), 0)::int AS reserved, coalesce(sum(e.settled), 0)::int AS settled
                                    FROM platform.entitlement e WHERE e.student_id = ANY($1::uuid[]) AND e.resource_type = $2""", ids, RESOURCE)
    return out, {"reserved": ent["reserved"], "settled": ent["settled"]}


# ---------------- 学习服务（真实 HTTP）与 BFF 进程 ----------------
class _LearningServer:
    def __init__(self, pg, adapter_url: str) -> None:
        import uvicorn
        from learning.app import create_app
        from learning.config import AdapterTarget, Settings
        from pgharness import LOGIN_ROLE

        from .stack import ADAPTER_TOKENS, LEARNING_CREDENTIAL, LEARNING_SESSION_CREDENTIAL, _Server
        settings = Settings(env="test", database_url=f"postgresql://{LOGIN_ROLE}@/{pg.db}?host={pg.work}",
                            service_credential=LEARNING_CREDENTIAL, session_credential=LEARNING_SESSION_CREDENTIAL,
                            diagnosis_presenter="synthetic", adapters={SUBJECT: AdapterTarget(adapter_url, ADAPTER_TOKENS[SUBJECT])})
        self.port = _port()
        self.server = _Server(uvicorn.Config(create_app(settings), host="127.0.0.1", port=self.port, lifespan="on", log_level="warning"))
        self.thread = threading.Thread(target=self.server.run, daemon=True)

    def __enter__(self) -> str:
        self.thread.start()
        deadline = time.time() + 30
        while not self.server.started:
            if time.time() > deadline or not self.thread.is_alive():
                raise StarmapError("切片用的学习服务没有启动")
            time.sleep(0.05)
        return f"http://127.0.0.1:{self.port}"

    def __exit__(self, *exc) -> None:
        self.server.should_exit = True
        self.thread.join(timeout=15)


def _bff_env(pg, work: Path, port: int, origin: str, learning_url: str, inbox: Path) -> dict:
    from .stack import LEARNING_CREDENTIAL, LEARNING_SESSION_CREDENTIAL
    cfg = json.loads((BFF / "config/auth.json").read_text(encoding="utf-8"))
    for v in cfg["rate_limits"].values():  # 限流放宽（同 scripts/e2e.sh、starmap.py）；只在 STARBUDDY_ENV=test 时 BFF 才认
        v["limit"] = min(v["limit"] * 1000, 1000000)
    auth_cfg = work / "auth.json"
    auth_cfg.write_text(json.dumps(cfg), encoding="utf-8")
    return {**_base_env(), "STARBUDDY_ENV": "test", "PORT": str(port),
            "BFF_DATABASE_URL": f"postgresql://bff_app@/{pg.db}?host={pg.work}", "BFF_AUTH_CONFIG": str(auth_cfg),
            "BFF_SHELL_ORIGIN": origin, "BFF_SMS_CAPTURE_FILE": str(inbox),
            "BFF_LEARNING_URL": learning_url, "BFF_LEARNING_TOKEN": LEARNING_CREDENTIAL,
            "BFF_LEARNING_SESSION_TOKEN": LEARNING_SESSION_CREDENTIAL}


class _Bff:
    """经 HTTP 调 BFF 的薄客户端：带会话、CSRF 与来源头；不记录任何令牌或验证码"""

    def __init__(self, client: httpx.AsyncClient, base: str, origin: str, inbox: Path) -> None:
        self.client, self.base, self.origin, self.inbox = client, base, origin, inbox

    async def call(self, method: str, path: str, sess: dict | None = None, body: dict | None = None) -> httpx.Response:
        headers = {"origin": self.origin}
        if body is not None:
            headers["content-type"] = "application/json"
        if sess:
            headers["x-sb-session"], headers["x-csrf-token"] = sess["session_token"], sess["csrf_token"]
        return await self.client.request(method, f"{self.base}/bff/v0{path}", headers=headers,
                                         content=None if body is None else json.dumps(body))

    def code_for(self, phone: str, after: float) -> str:
        for _ in range(100):
            for line in reversed(self.inbox.read_text(encoding="utf-8").splitlines()):
                m = json.loads(line) if line.strip() else {}
                if m.get("phone") == phone and datetime.fromisoformat(m["at"].replace("Z", "+00:00")).timestamp() >= after:
                    return m["code"]
            time.sleep(0.1)
        raise StarmapError("短信捕获文件里没有验证码")

    async def login_student(self, s: SliceStudent) -> dict:
        """家长短信验证码登录 → 经同意接口补两份合成同意 → 打开学生模式（家长会话随之作废）"""
        t = time.time() - 1
        r = await self.call("POST", "/auth/otp/request", body={"phone": s.phone})
        if r.status_code != 202:
            raise StarmapError(f"{s.label} 验证码请求 {r.status_code}")
        r = await self.call("POST", "/auth/otp/verify", body={"phone": s.phone, "code": self.code_for(s.phone, t)})
        if r.status_code != 200 or r.json().get("account_kind") != "guardian":
            raise StarmapError(f"{s.label} 家长登录 {r.status_code}")
        guardian = r.json()
        for kind, doc in (("privacy_policy", "privacy-policy@synthetic-0"), ("guardian_consent_under14", "guardian-consent@synthetic-0")):
            r = await self.call("POST", f"/students/{s.student_id}/consents", guardian,
                                {"consent_type": kind, "document_version": doc, "decision": "granted"})
            if r.status_code != 201:
                raise StarmapError(f"{s.label} 同意 {kind} {r.status_code}")
        r = await self.call("POST", f"/students/{s.student_id}/student-session", guardian)
        if r.status_code != 200 or r.json().get("account_kind") != "student":
            raise StarmapError(f"{s.label} 打开学生模式 {r.status_code}")
        return r.json()


def _answer_table() -> dict[str, tuple[str, dict]]:
    """题面 → （节点，阿鸦内容包里的题目）：合成学生的答案取自内容包（验证器自己的数据）"""
    pack = {i["id"]: i for i in json.loads(PACK.read_text(encoding="utf-8"))["items"]}
    return {f["stem"]: (f["node_id"], pack[f["item_id"]]) for f in json.loads(FIXTURE.read_text(encoding="utf-8"))["items"]}


def answer_for(table: dict, stem: str, pattern: str) -> dict:
    node, item = table[stem]
    correct = node in GAP_MASTERED if pattern == "systematic_gap" else True
    if item["format"] == "fill":
        return {"text": item["answer"][0] if correct else "-999"}
    if correct:
        return {"choice": list(item["answer"])}
    return {"choice": [next(o["key"] for o in item["options"] if o["key"] not in item["answer"])]}


def _replayed(r: httpx.Response) -> bool:
    return r.headers.get("idempotent-replayed") == "true"


async def drive(bff: _Bff, s: SliceStudent, sess: dict, table: dict) -> SliceRecord:
    rec = SliceRecord(s.label, s.student_id, s.pattern)
    base = f"/students/{s.student_id}/diagnosis/sessions"
    start = {"subject": SUBJECT, "idempotency_key": sid("bff-slice", s.label, "start")}
    r = await bff.call("POST", base, sess, start)
    if r.status_code != 201 or _replayed(r):
        rec.problems.append(f"start_{r.status_code}")
        return rec
    session = r.json()["session_id"]
    again = await bff.call("POST", base, sess, start)
    rec.start_replays += 1
    if again.status_code != 200 or not _replayed(again) or again.json().get("session_id") != session:
        rec.problems.append(f"start_replay_{again.status_code}")
    if s.pattern == "interrupted":
        body = {"idempotency_key": sid("bff-slice", s.label, "abandon")}
        r = await bff.call("POST", f"{base}/{session}/abandon", sess, body)
        if r.status_code != 200:
            rec.problems.append(f"abandon_{r.status_code}")
            return rec
        r = await bff.call("POST", f"{base}/{session}/abandon", sess, body)
        rec.abandon_replays += 1
        if r.status_code != 200 or not _replayed(r):
            rec.problems.append(f"abandon_replay_{r.status_code}")
        rec.outcome = "abandoned"
        return rec
    rec.outcome = "unfinished"
    for _ in range(MAX_STEPS):
        v = await bff.call("GET", f"{base}/{session}", sess)
        if v.status_code != 200:
            rec.problems.append(f"view_{v.status_code}")
            return rec
        view = v.json()
        if view.get("status") == "finished":
            rec.outcome = "completed"
            return rec
        step = view["step"]
        seq = step["seq"]
        pr = await bff.call("POST", f"{base}/{session}/probe", sess,
                            {"seq": seq, "prediction": "unsure", "asked_at": datetime.now(timezone.utc).isoformat(),
                             "idempotency_key": sid("bff-slice", s.label, "probe", seq)})
        if pr.status_code != 200:
            rec.problems.append(f"probe_{pr.status_code}")
            return rec
        body = {"seq": seq, "answer": answer_for(table, step["item"]["stem"], s.pattern),
                "elapsed_sec": 40 if step["kind"] == "adaptive" else 120, "idempotency_key": sid("bff-slice", s.label, "answer", seq)}
        if step["kind"] != "adaptive":
            body["work"] = f"合成过程：第 {seq} 步先列式再求解。"
        a = await bff.call("POST", f"{base}/{session}/answer", sess, body)
        if a.status_code != 200:
            rec.problems.append(f"answer_{a.status_code}")
            return rec
        rec.answers += 1
        if s.pattern == "same_item_repeat":
            a2 = await bff.call("POST", f"{base}/{session}/answer", sess, {**body, "idempotency_key": sid("bff-slice", s.label, "again", seq)})
            rec.answer_replays += 1
            if a2.status_code != 200 or not _replayed(a2):
                rec.problems.append(f"answer_replay_{a2.status_code}")
    rec.problems.append("not_finished")
    return rec


async def run_slice(st, pg) -> SliceResult:
    students = slice_students()
    why = missing_prerequisites()
    if why:
        return SliceResult(skipped=why, students=students)
    import httpx
    from pgharness import LOGIN_ROLE

    from .stack import SUBJECTS, ConnectionLog
    assert SUBJECT in SUBJECTS
    ids = [s.student_id for s in students]
    original = freeze_meter_clock(pg)
    try:
        await seed(st.admin, pg, students)
        before = await snapshot(st.admin, ids)
        table = _answer_table()
        connlog = ConnectionLog(pg)
        bff_port, origin = _port(), f"http://127.0.0.1:{_port()}"
        with tempfile.TemporaryDirectory(prefix="gate0-bff-slice.") as tmp, _LearningServer(pg, st.adapters[SUBJECT].url) as learning_url:
            work = Path(tmp)
            inbox = work / "sms-inbox.jsonl"
            inbox.touch(mode=0o600)
            log = work / "bff.log"
            with _proc(["node", "--no-warnings", "src/main.ts"], BFF, _bff_env(pg, work, bff_port, origin, learning_url, inbox), log) as proc:
                try:
                    _wait(lambda: _port_open(bff_port), "BFF ", 30, proc)
                except StarmapError:
                    print(_tail(log))
                    raise
                async with httpx.AsyncClient(timeout=60, trust_env=False) as client:
                    bff = _Bff(client, f"http://127.0.0.1:{bff_port}", origin, inbox)
                    sessions, records = {}, []
                    for s in students:
                        sessions[s.student_id] = await bff.login_student(s)
                        records.append(await drive(bff, s, sessions[s.student_id], table))
                    # 全部结束后：同一幂等键再发一次开始，应全部是重放、三张计量表零新增
                    mid = await snapshot(st.admin, ids)
                    for s, rec in zip(students, records):
                        if rec.outcome not in ("completed", "abandoned"):
                            continue
                        r = await bff.call("POST", f"/students/{s.student_id}/diagnosis/sessions", sessions[s.student_id],
                                           {"subject": SUBJECT, "idempotency_key": sid("bff-slice", s.label, "start")})
                        if rec.outcome == "completed":
                            rec.start_replays += 1
                            if r.status_code != 200 or not _replayed(r):
                                rec.problems.append(f"final_start_replay_{r.status_code}")
                        else:
                            # 预留已释放的键：BFF 拒绝（409 KEY_FAILED_PREVIOUSLY，“换新键重新开始”），不重放、也不新预留
                            rec.start_key_refused += 1
                            if r.status_code != 409 or r.json().get("code") != "KEY_FAILED_PREVIOUSLY":
                                rec.problems.append(f"released_key_restart_{r.status_code}")
                    after = await snapshot(st.admin, ids)
        users = connlog.users()
        db, entitlement = await observe(st.admin, ids)
        return SliceResult(skipped=None, students=students, records=records, db=db, entitlement=entitlement, before=before, after=after,
                           replay_phase_delta={k: after[k] - mid[k] for k in sorted(after) if after[k] != mid[k]},
                           db_clients={"bff_app_connected": "bff_app" in users,
                                       "unexpected": sorted(users - {"bff_app", LOGIN_ROLE, "postgres"})})
    finally:
        restore_meter_clock(pg, original)
