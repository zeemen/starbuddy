"""复测切片：已准入的合成题走通真实调度复测（specs/e2e-retest-admitted-synthetic 方案 B；KGE-04 第二步待人确认 S）。

基线 20 名学生的数学证据全部不计入（诊断无判分 no_grade；联调的 6 道阿鸦题未准入 → 判分待复核 pending_review），所以基线到不了复测
（retest_via_retest_task 如实 0 次）。本切片在基线回放、全部断言与经 BFF 的计量切片都做完之后，在同一一次性库、同一学习服务连接池与
同一掌握引擎上补一段：

- 合成题：每个合成节点（mastery.py 的 MATH.E2E.T1.ALG / .GEO）4 道阿鸦填空题，题号 SYN-RT-*，题干与答案自拟（不取真实内容包，
  不升真实内容包里的任何题），来源 self_authored、授权 cleared、审核等级 Q2；
- 合成内容包副本：真实内容包原样 + 这些题（admitted），准入决定记录是合成占位（全零 sha256、合成导出编号），**不是真实准入依据**；
  副本运行时写在临时目录，经阿鸦自己的 indexPack 校验；
- 登记：起栈时（内容发布之前；发布后登记会静默写 0 行）经 tools/content-register/aya.ts 的 registrationSql 登记到阿鸦草稿内容版本
  （登记时最高 pending_review）；题不进基线学生的题单，基线计数不变；
- 准入：切片开始时由一名合成 staff 经发布闸门（迁移 0039：platform.sign_admission → change_admission）签到 admitted
  （pending_review → admitted），签完即停用；打标（每题自成一族）以超级用户在 replica 模式写进合成地图（同 mastery.py）；
- 阿鸦：另起一个阿鸦进程，只在它自己的进程环境里加 AYA_CONTENT_PACK 与候选版开关 STARBUDDY_ALLOW_CANDIDATE_CONTRACT=1
  （开关仅为读合成内容包副本；学习服务对它仍发 1.0.0）；不改 os.environ，基线阿鸦进程与它的“缺省按 1.0.0 工作”不变；
- 学习服务：同一连接池、同一掌握引擎（合成掌握配置）上另建一个只指向切片阿鸦的实例（进程内 ASGI，做法同 stack.py）；
  练习作答经 /internal/v1/grade，复测作答经进程内的同一个写入服务（ingest.purpose = retest，计量按题库自练计次核对），同基线；
- 复测：仍由 replay.RetestTaskScheduler 读 platform.retest_task（只认 open 且 reason ∈ scheduled / early），时钟推进到 due_at 后执行；
- 4 名合成学生（固定标签 R01–R04，ID 由标签派生，不进 students.csv / events.csv）：
  R01 同一节点两道不同的题独立做对 → 到“执行” → rung0 → 复测做对；R02 同 R01（另一节点），复测做错；
  R03 两道都用 3 级提示做对（> low_hint_max_level，且低于阿鸦 4 级降置信度的门槛）→ hint_heavy，只建 hint_followup，不执行（反例）；
  R04 两道都做错 → 没有复测轮任务（反例）。

返回值只含固定 ID、编码与计数（evidence.py 写 retest_slice.csv，checks.py 的 retest_via_admitted_slice 判定）。
缺依赖或题没登记上时整段跳过，retest_via_admitted_slice 标 skipped（LEARNING_TEST_STRICT=1 时判失败），口径同 bff_slice。
"""
from __future__ import annotations

import json
import re
import os
import shutil
import subprocess
import tempfile
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

from .cohort import CONTENT_VERSION, Attempt, Cohort, Step, Student, _t, sid
from .mastery import LEVEL, MAP_ID, NODES

ROOT = Path(__file__).resolve().parents[3]
AYA = ROOT / "adapters/aya"
BASE_PACK = AYA / "content/pack.json"
REGISTER_SCRIPT = ROOT / "tools/e2e-cohort/node/aya-register.mts"
SUBJECT = "aya"
CANDIDATE_FLAG = "STARBUDDY_ALLOW_CANDIDATE_CONTRACT"
PLACEHOLDER_EXPORT = "SYN-EXPORT-RT-PLACEHOLDER"   # 合成占位：不是真实准入决定文件的导出编号
PLACEHOLDER_DIGEST = "sha256:" + "0" * 64          # 合成占位摘要：不是任何真实文件的摘要
STAFF = "5b8e1c52-e2e0-4c0f-8a5d-0000000005e1"      # 合成审核员（只在一次性库，签完即停用）
BASIS = "e2e_retest_slice_synthetic"
WRONG = "-999"
HINT_HEAVY_LEVEL = 3   # > low_hint_max_level（合成掌握配置为 2）→ hint_heavy；< 4：阿鸦 4 级起把置信度压到 0.5（会先被 low_confidence 挡掉）
ROUND_REASONS = ("scheduled", "early")   # 联调调度只执行这两种（replay.RetestTaskScheduler）

# （题号, 区域, 合成题干, 标准答案）：题干只记在这里说明“题是自拟的”，不进内容包（真实内容包 721 道题都没有题面字段，与它一致）
ITEMS: tuple[tuple[str, str, str, str], ...] = (
    ("SYN-RT-ALG-01", "algebra", "（合成）若 x + 2 = 5，则 x =", "3"),
    ("SYN-RT-ALG-02", "algebra", "（合成）若 2y = 14，则 y =", "7"),
    ("SYN-RT-ALG-03", "algebra", "（合成）当 a = 4 时，3a − 5 =", "7"),
    ("SYN-RT-ALG-04", "algebra", "（合成）若 m − 6 = 2，则 m =", "8"),
    ("SYN-RT-GEO-01", "geometry", "（合成）边长为 3 的正方形，周长 =", "12"),
    ("SYN-RT-GEO-02", "geometry", "（合成）长 5、宽 2 的长方形，面积 =", "10"),
    ("SYN-RT-GEO-03", "geometry", "（合成）三角形两个内角是 50° 和 60°，第三个内角的度数 =", "70"),
    ("SYN-RT-GEO-04", "geometry", "（合成）点 (2, 3) 到 x 轴的距离 =", "3"),
)
ITEM_IDS = tuple(i for i, _, _, _ in ITEMS)
ANSWER = {i: a for i, _, _, a in ITEMS}
NODE_OF_ITEM = {i: NODES[area] for i, area, _, _ in ITEMS}
ITEMS_OF_NODE = {node: [i for i in ITEM_IDS if NODE_OF_ITEM[i] == node] for node in NODES.values()}
# 能力视图（platform.skill_node）的挂靠：取真实内容包里同区域联调题的主测节点（只为满足内容包与登记的外键；掌握只看合成地图的打标）
ANCHOR = {"algebra": "Q-ALG-U02-D-001", "geometry": "Q-AXS-U02-D-001"}


@dataclass(frozen=True)
class Case:
    label: str
    case: str
    area: str
    correct: bool            # 两道练习题答对 / 答错
    hint: int                # 练习作答的提示等级
    retest_correct: bool     # 复测怎么答（只有到了复测轮才用到）


CASES = (
    Case("R01", "retest_correct", "algebra", True, 0, True),
    Case("R02", "retest_incorrect", "geometry", True, 0, False),
    Case("R03", "hint_heavy", "algebra", True, HINT_HEAVY_LEVEL, True),
    Case("R04", "practice_incorrect", "geometry", False, 0, True),
)
CASE_OF = {c.label: c for c in CASES}
HOW = {
    "retest_correct": "同一节点两道不同的题独立做对 → 到“执行” → rung0 复测 → 复测做对",
    "retest_incorrect": "同上（另一节点），复测做错",
    "hint_heavy": f"两道都用 {HINT_HEAVY_LEVEL} 级提示做对 → hint_heavy，只建 hint_followup，联调调度不执行（反例）",
    "practice_incorrect": "两道都做错 → 没有复测轮任务（反例）",
}


def slice_students() -> list[Student]:
    """R01–R04：ID 由固定标签派生（与基线 S01–S20、BFF 切片 B01–B05 不重叠）；九年级（阿鸦内容包只有九年级）、只选数学"""
    out = []
    for c in CASES:
        practice = ITEMS_OF_NODE[NODES[c.area]][:2]
        steps = tuple(Step(f"rt-grade-{k + 1}", "grade", SUBJECT,
                           (Attempt(item, {"text": ANSWER[item] if c.correct else WRONG}, _t(5, k * 5), c.hint),))
                      for k, item in enumerate(practice))
        retest = {SUBJECT: {i: {"text": ANSWER[i] if c.retest_correct else WRONG} for i in ITEM_IDS}}
        out.append(Student(label=c.label, student_id=sid("retest-slice", "student", c.label),
                           account_id=sid("retest-slice", "student-account", c.label),
                           household_id=sid("retest-slice", "household", c.label), guardian_id=sid("retest-slice", "guardian", c.label),
                           grade=9, birth_year_month="2012-03-01", pattern=c.case, enrollment=(SUBJECT,), steps=steps,
                           retest_answers=retest))
    return out


def missing_prerequisites() -> str | None:
    if not shutil.which("node"):
        return "没有 node"
    if not (AYA / "node_modules/ajv").exists():
        return "没有安装阿鸦适配器依赖（cd adapters/aya && npm ci）"
    if not BASE_PACK.exists():
        return "没有阿鸦内容包"
    return None


# ---------------- 合成内容包副本 ----------------
def without_admission(base: dict) -> dict:
    """内容包的副本，去掉全部真实准入决定（不改输入）：合成题不与真实准入依据混在一份内容包里。与阿鸦 applyAdmissionDecisions(pack, null) 同口径。"""
    pack = json.loads(json.dumps(base))
    for it in pack["items"]:
        it.pop("admission_review", None)
        it.update(admission="source_unverified", source={"source_ref": None, "source_type": "unknown", "license_status": "unverified"})
    pack.update(admission_decisions=None, pack_version=re.sub(r"\.d[0-9a-f]{8}$", "", pack["pack_version"]))
    return pack


def synthetic_pack(base: dict) -> dict:
    """真实内容包（去掉真实准入）+ ITEMS 里的合成题（不改输入）；做法同 tools/loadtest/loadtest/writepath.py 的 synthetic_pack。"""
    pack = without_admission(base)
    have = {it["id"]: it for it in pack["items"]}
    anchor = {area: have[ref]["mainNodes"][0] for area, ref in ANCHOR.items()}
    for n, (item_id, area, _stem, answer) in enumerate(ITEMS, 1):
        if item_id in have:
            raise ValueError(f"真实内容包里已有 {item_id}")
        pack["items"].append({
            "id": item_id, "format": "fill", "answer": [answer], "mainNodes": [anchor[area]], "reviewStatus": "Q2", "admission": "admitted",
            "source": {"source_ref": f"SYN-SRC-RT-{n:04d}", "source_type": "self_authored", "license_status": "cleared"},
            "admission_review": {"review_level": "Q2", "review_ids": [sid("retest-slice", "review", item_id)]},
            "usage": "L", "estMinutes": 1, "hintPath": ["（合成提示）先读题，再写出结果。"],
        })
    # 合成占位（全零 sha256、合成导出编号）：不是真实准入依据；条数与副本里带审核依据的题数一致（阿鸦 indexPack 的口径）
    pack["admission_decisions"] = {"format": "aya-admission-decisions/1", "export_ref": PLACEHOLDER_EXPORT,
                                   "exported_at": "2026-12-20T00:00:00Z", "digest": PLACEHOLDER_DIGEST,
                                   "decisions": sum(1 for it in pack["items"] if it.get("admission_review"))}
    return pack


def write_pack(work: Path) -> Path:
    path = work / "aya-retest-slice-pack.json"
    path.write_text(json.dumps(synthetic_pack(json.loads(BASE_PACK.read_text(encoding="utf-8"))), ensure_ascii=False, sort_keys=True),
                    encoding="utf-8")
    return path


def _ids_sql() -> str:
    return "ARRAY[" + ", ".join(f"'{i}'" for i in ITEM_IDS) + "]::text[]"


def item_admissions(pg) -> dict[str, int]:
    out = pg.psql(f"SELECT coalesce(json_object_agg(a, n), '{{}}') FROM (SELECT admission::text AS a, count(*) AS n FROM platform.item "
                  f"WHERE subject = 'aya' AND item_id = ANY({_ids_sql()}) GROUP BY 1) t;")
    return {k: int(v) for k, v in json.loads(out.strip() or "{}").items()}


@dataclass
class Preparation:
    """起栈时（内容发布之前）的登记结果；note 非空 = 没登记上，切片跳过"""
    note: str | None = None
    registered: dict[str, int] = field(default_factory=dict)

    def register(self, pg) -> None:
        """以学习服务角色执行登记 SQL（同 stack.register_content）；只增不改，登记到阿鸦草稿内容版本，准入最高 pending_review"""
        why = missing_prerequisites()
        if why:
            self.note = why
            return
        try:
            with tempfile.TemporaryDirectory(prefix="e2e-retest-slice.") as tmp:
                path = write_pack(Path(tmp))
                sql = subprocess.run(["node", "--no-warnings", str(REGISTER_SCRIPT), str(path)], cwd=ROOT, check=True,
                                     capture_output=True).stdout.decode()
            pg.psql("SET ROLE starbuddy_learning;\n" + sql)
        except subprocess.CalledProcessError as e:
            self.note = f"切片题登记失败：{(e.stderr or b'').decode(errors='replace').strip()[-300:]}"
            return
        self.registered = item_admissions(pg)
        if self.registered != {"pending_review": len(ITEMS)}:
            # 例如同一会话库里阿鸦内容版本已被别的测试发布：登记只追加到草稿，静默写 0 行
            self.note = f"切片题没有登记进阿鸦草稿内容版本（库里：{self.registered or '无'}）"


# ---------------- 一次性库：打标与准入（只在 EphemeralPG） ----------------
def tag_sql() -> str:
    """每题自成一族（不写 family_id），主节点按区域、层次 apply；超级用户 replica 模式写进已发布的合成地图（同 mastery.seed_sql）"""
    tags = ",\n  ".join(f"('{MAP_ID}', 'aya', '{i}', '{NODE_OF_ITEM[i]}', '{LEVEL}', 'original', 'approved')" for i in ITEM_IDS)
    return f"""SET session_replication_role = replica;
INSERT INTO kge.item_tag (map_version_id, subject, item_id, main_node_id, cognitive_level, source_kind, tag_review_status) VALUES
  {tags};
SET session_replication_role = origin;
"""


def admission_sql() -> str:
    """合成审核员对每道切片题签准入（pending_review → admitted；来源已核、Q2、授权 cleared、合成来源编号）并执行（迁移 0039 发布闸门），
    签完停用。审核员账号已存在时置为有效后再用（同 db/seeds/dev/syn-publish-content.sql 的合成教研）。"""
    signs = ",\n  ".join(
        f"platform.sign_admission('aya', '{i}', 'admitted', 'approved', 'Q2', 'SYN-SRC-RT-{n:04d}', 'self_authored', 'cleared', "
        f"platform.item_admission_digest('aya', '{i}'), '{BASIS}')"
        for n, i in enumerate(ITEM_IDS, 1))
    return f"""INSERT INTO platform.account (id, kind) VALUES ('{STAFF}', 'staff') ON CONFLICT (id) DO UPDATE SET status = 'active';
SET ROLE starbuddy_review;
SELECT set_config('app.account_id', '{STAFF}', false);
SELECT platform.change_admission(ARRAY[
  {signs}]);
SELECT set_config('app.account_id', '', false);
RESET ROLE;
UPDATE platform.account SET status = 'disabled' WHERE id = '{STAFF}';
"""


# ---------------- 切片的阿鸦进程 ----------------
@contextmanager
def slice_adapter(pack_path: Path, work: Path):
    """只给这个进程 AYA_CONTENT_PACK 与候选版开关；其余环境同基线阿鸦（服务令牌、端口、PATH），不改 os.environ"""
    import httpx

    from .stack import ADAPTER_TOKENS, ADAPTERS, AdapterProc, _adapter_env, _port
    port = _port()
    env = {**_adapter_env(SUBJECT, port, ""), "AYA_CONTENT_PACK": str(pack_path), CANDIDATE_FLAG: "1"}
    log = work / "aya-retest-slice.log"
    with open(log, "wb") as out:
        proc = subprocess.Popen(["node", "--no-warnings", "src/main.ts"], cwd=ADAPTERS / SUBJECT, env=env, stdout=out, stderr=out)
    a = AdapterProc(SUBJECT, f"http://127.0.0.1:{port}", env, proc)
    try:
        deadline = time.time() + 30
        while True:
            try:
                r = httpx.get(f"{a.url}/plugin/v0/capabilities", headers={"authorization": f"Bearer {ADAPTER_TOKENS[SUBJECT]}"})
                if r.status_code == 200:
                    a.capabilities = r.json()
                    break
            except httpx.TransportError:
                pass
            if time.time() > deadline or proc.poll() is not None:
                raise RuntimeError("切片的阿鸦适配器没有启动：" + log.read_text(encoding="utf-8", errors="replace")[-800:])
            time.sleep(0.2)
        yield a
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


# ---------------- 结果 ----------------
CSV_COLUMNS = ["label", "student_id", "case", "node_id", "practice_calls", "practice_correct", "practice_incorrect", "grade_results",
               "grade_review_required", "round_tasks", "hint_followup_tasks", "other_tasks", "open_tasks", "tasks", "retests", "retest_item",
               "retest_rung", "retest_reason", "retest_verdict", "retest_counted", "retest_attempts", "rerun_replayed"]


@dataclass
class Outcome:
    """一名切片学生观察到的结果（只含固定 ID、编码与计数）"""
    label: str
    student_id: str
    case: str
    node_id: str
    practice_calls: int = 0
    practice_ok: int = 0                   # 200
    verdicts: dict[str, int] = field(default_factory=dict)          # 练习作答的判分结论
    grade_results: int = 0
    grade_review_required: int = 0
    tasks: dict[str, int] = field(default_factory=dict)             # "reason/rung/status" → 条数（全部任务，含已关闭的）
    retests: list[dict] = field(default_factory=list)               # 执行过的复测：item、rung、reason、status、purpose、scheduler、verdict、counted
    delayed_retest_evidence: int = 0      # 作答情境 delayed_retest 的作答行数（platform.attempt）
    rerun_calls: int = 0
    rerun_replayed: int = 0

    def _count(self, pred) -> int:
        return sum(n for k, n in self.tasks.items() if pred(k.split("/")[0]))

    @property
    def round_tasks(self) -> int:
        return self._count(lambda r: r in ROUND_REASONS)

    @property
    def hint_followup_tasks(self) -> int:
        return self._count(lambda r: r == "hint_followup")

    @property
    def other_tasks(self) -> int:
        return self._count(lambda r: r not in ROUND_REASONS and r != "hint_followup")

    @property
    def open_tasks(self) -> int:
        return sum(n for k, n in self.tasks.items() if k.endswith("/open"))

    def round_task_status(self, status: str) -> int:
        return sum(n for k, n in self.tasks.items() if k.split("/")[0] in ROUND_REASONS and k.endswith(f"/{status}"))

    def row(self) -> dict:
        r = self.retests[0] if len(self.retests) == 1 else {}
        return {"label": self.label, "student_id": self.student_id, "case": self.case, "node_id": self.node_id,
                "practice_calls": self.practice_calls, "practice_correct": self.verdicts.get("correct", 0),
                "practice_incorrect": self.verdicts.get("incorrect", 0), "grade_results": self.grade_results,
                "grade_review_required": self.grade_review_required, "round_tasks": self.round_tasks,
                "hint_followup_tasks": self.hint_followup_tasks, "other_tasks": self.other_tasks, "open_tasks": self.open_tasks,
                "tasks": ";".join(f"{k}={v}" for k, v in sorted(self.tasks.items())), "retests": len(self.retests),
                "retest_item": r.get("item", ""), "retest_rung": r.get("rung", ""), "retest_reason": r.get("reason", ""),
                "retest_verdict": r.get("verdict", ""), "retest_counted": "" if not r else str(bool(r.get("counted"))).lower(),
                "retest_attempts": self.delayed_retest_evidence, "rerun_replayed": f"{self.rerun_replayed}/{self.rerun_calls}"}


@dataclass
class RetestSliceResult:
    skipped: str | None
    students: list[Student]
    outcomes: list[Outcome] = field(default_factory=list)
    admissions: dict[str, int] = field(default_factory=dict)      # 切片题在 platform.item 的准入（签字之后）
    envelopes: dict[str, int] = field(default_factory=dict)       # 切片阿鸦 grade 响应：total / human_review_required / not_200
    rerun: dict = field(default_factory=dict)                     # 同键重发：requests、replayed、delta、adapter_calls
    db_clients: dict = field(default_factory=dict)
    adapter: dict = field(default_factory=dict)                   # 切片阿鸦进程：环境泄漏、候选版开关、能力声明版本
    baseline_env_flag: bool = False                               # 切片期间联调进程自己的 os.environ 里有没有候选版开关（应为 False）
    calls_failed: list[dict] = field(default_factory=list)

    def rows(self) -> list[dict]:
        return [o.row() for o in sorted(self.outcomes, key=lambda o: o.label)]

    @property
    def retest_count(self) -> int:
        return sum(len(o.retests) for o in self.outcomes)


# ---------------- 运行 ----------------
async def _db_facts(admin, ids: list[str]) -> tuple[dict[str, dict], set[str]]:
    out: dict[str, dict] = {i: {"tasks": {}, "grade_results": 0, "grade_review_required": 0, "delayed_retest": 0} for i in ids}
    async with admin.acquire() as c, c.transaction(readonly=True):
        for r in await c.fetch("""SELECT student_id::text AS s, reason::text AS reason, coalesce(rung::text, '') AS rung, status::text AS status,
                                          count(*) AS n FROM platform.retest_task WHERE student_id = ANY($1::uuid[]) GROUP BY 1, 2, 3, 4""", ids):
            out[r["s"]]["tasks"][f"{r['reason']}/{r['rung'] or '-'}/{r['status']}"] = int(r["n"])
        for r in await c.fetch("""SELECT student_id::text AS s, count(*) AS n, count(*) FILTER (WHERE human_review_required) AS hr
                                    FROM platform.grade_result WHERE student_id = ANY($1::uuid[]) GROUP BY 1""", ids):
            out[r["s"]]["grade_results"], out[r["s"]]["grade_review_required"] = int(r["n"]), int(r["hr"])
        # 复测作答：作答情境 delayed_retest 的作答行（一次复测 = 1 行作答；证据行另有验证器轨迹，按作答数更直观）
        for r in await c.fetch("""SELECT student_id::text AS s, count(*) AS n FROM platform.attempt
                                   WHERE student_id = ANY($1::uuid[]) AND evidence_kind = 'delayed_retest' GROUP BY 1""", ids):
            out[r["s"]]["delayed_retest"] = int(r["n"])
        active = {r[0] for r in await c.fetch(
            """SELECT DISTINCT usename::text FROM pg_stat_activity
                WHERE datname = current_database() AND backend_type = 'client backend' AND usename IS NOT NULL""")}
    return out, active


async def counted_evidence(app_pool, ids: list[str], cfg) -> dict[str, set[str]]:
    """掌握重放（学习服务同一套读取层与重放，只读）里计入的证据 ID，按学生"""
    from datetime import datetime, timezone

    from learning.mastery import replay
    from learning.mastery import store as S
    from learning.mastery.evidence import Unit
    from learning.store import learning_tx

    out: dict[str, set[str]] = {i: set() for i in ids}
    now = datetime.now(timezone.utc)
    async with learning_tx(app_pool) as conn:
        ctx = await S.load_map(conn, SUBJECT)
        for i in ids:
            ev = await S.load_student(conn, i, SUBJECT, ctx)
            for u in ev.units():
                out[i] |= {eid for eid, _ in replay(ev.for_unit(Unit(u.node_id, u.cognitive_level)), u, cfg, now).counted}
    return out


async def run_retest_slice(st, pg, prep: Preparation) -> RetestSliceResult:
    students = slice_students()
    why = prep.note or missing_prerequisites()
    if why:
        return RetestSliceResult(skipped=why, students=students)
    from types import SimpleNamespace

    import httpx
    from learning.app import create_app
    from learning.config import AdapterTarget, Settings
    from learning.service import IngestService
    from pgharness import LOGIN_ROLE

    from . import checks as C
    from . import mastery as mastery_setup
    from .replay import RetestTaskScheduler, replay_cohort, rerun, seed_accounts
    from .runner import DB_ENV_MARKERS
    from .stack import ADAPTER_TOKENS, LEARNING_CREDENTIAL, ConnectionLog, RecordingTransport
    from .starmap import _require_ephemeral

    _require_ephemeral(pg)
    pg.psql(tag_sql())
    pg.psql(admission_sql())
    admissions = item_admissions(pg)
    if admissions != {"admitted": len(ITEMS)}:
        raise RuntimeError(f"切片题没有签到 admitted：{admissions}")
    cohort = Cohort(seed=0, students=tuple(students), unlinked_guardian_id=students[0].guardian_id)
    pop = C.Population([C.Member(s.student_id, s.account_id, s.household_id, (s.guardian_id,)) for s in students])
    ids = pop.student_ids
    await seed_accounts(st.admin, cohort)
    connlog = ConnectionLog(pg)
    flag_in_env = CANDIDATE_FLAG in os.environ
    with tempfile.TemporaryDirectory(prefix="e2e-retest-slice.") as tmp:
        work = Path(tmp)
        with slice_adapter(write_pack(work), work) as aya:
            transport = RecordingTransport()
            settings = Settings(env="test", database_url="unused", service_credential=LEARNING_CREDENTIAL,
                                adapters={SUBJECT: AdapterTarget(aya.url, ADAPTER_TOKENS[SUBJECT])})
            app = create_app(settings, pool=st.app_pool, transport=transport, mastery=st.mastery)
            async with app.router.lifespan_context(app):
                async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://learning.test", timeout=60) as client, \
                        httpx.AsyncClient(transport=transport, trust_env=False, follow_redirects=False) as adapter_client:
                    client.headers["authorization"] = f"Bearer {LEARNING_CREDENTIAL}"
                    sst = SimpleNamespace(api=client, admin=st.admin,
                                          ingest=IngestService(settings, st.app_pool, adapter_client, mastery=st.mastery))
                    scheduler = RetestTaskScheduler(st.app_pool, items_of_node=ITEMS_OF_NODE)
                    log = await replay_cohort(sst, cohort, st.model, scheduler)
                    first_calls = transport.calls
                    async with st.admin.acquire() as conn:
                        before = await C.snapshot_counts(conn, pop)
                    again = await rerun(sst, log)
                    async with st.admin.acquire() as conn:
                        after = await C.snapshot_counts(conn, pop)
                    rerun_adapter_calls = transport.calls - first_calls
        # 同 runner.check_adapters_isolated 的口径：适配器进程拿不到数据库连接信息与模型供应商配置
        adapter_info = {"env_leaks": sorted(k for k in aya.env if any(m in k.upper() for m in DB_ENV_MARKERS)
                                            or k.startswith("MODEL_") or "API_KEY" in k),
                        "candidate_flag": aya.env.get(CANDIDATE_FLAG) == "1", "content_pack_env": "AYA_CONTENT_PACK" in aya.env,
                        "capabilities_contract_version": aya.capabilities.get("contract_version")}
    logged = connlog.users()
    facts, active = await _db_facts(st.admin, ids)
    counted = await counted_evidence(st.app_pool, ids, mastery_setup.config())
    by_id = {s.student_id: s for s in students}
    outcomes = {s.student_id: Outcome(s.label, s.student_id, s.pattern, NODES[CASE_OF[s.label].area]) for s in students}
    for c in log.calls:
        o = outcomes[c.student_id]
        if c.purpose == "practice":
            o.practice_calls += 1
            o.practice_ok += int(c.status == 200)
            v = c.summary.get("verdict", "none") if c.status == 200 else f"status_{c.status}"
            o.verdicts[v] = o.verdicts.get(v, 0) + 1
    for r in log.retests:
        call = next(c for c in log.calls if c.student_id == r["student_id"] and c.purpose == "retest"
                    and c.step_id == f"retest-{r['node_id']}-{r['rung']}")
        outcomes[r["student_id"]].retests.append(
            {"item": r["item"], "rung": r["rung"], "reason": r["reason"], "status": r["status"], "scheduler": r["scheduler"],
             "source_step": r["source_step"], "purpose": call.purpose, "verdict": call.summary.get("verdict", ""),
             "counted": bool(set(call.summary.get("evidence_ids", [])) & counted[r["student_id"]])})
    for c in again:
        o = outcomes[c.student_id]
        o.rerun_calls += 1
        o.rerun_replayed += int(c.replayed and c.status == 200)
    for i, f in facts.items():
        o = outcomes[i]
        o.tasks, o.grade_results, o.grade_review_required, o.delayed_retest_evidence = (
            f["tasks"], f["grade_results"], f["grade_review_required"], f["delayed_retest"])
    grades = [r for r in transport.records if r["method"] == "grade"]
    return RetestSliceResult(
        skipped=None, students=students, outcomes=[outcomes[s.student_id] for s in students], admissions=admissions,
        # 复核标记必须明确是 false（缺字段也算不合格）
        envelopes={"total": len(grades),
                   "human_review_required": sum(1 for r in grades if (r["body"] or {}).get("human_review_required") is not False),
                   "not_200": sum(1 for r in grades if r["status"] != 200)},
        rerun={"requests": len(again), "replayed": sum(1 for c in again if c.replayed and c.status == 200),
               "delta": {k: after[k] - before[k] for k in sorted(before) if after[k] != before[k]}, "adapter_calls": rerun_adapter_calls},
        # 切片沿用联调栈的学习服务连接池（连接多半已开着，连接日志里未必有新登录），所以连接日志与结束时的 pg_stat_activity 并起来看
        # （只记并集：哪些连接是新开的随池子状态而变，并集是确定的）
        db_clients={"users": sorted(logged | active), "unexpected": sorted((logged | active) - {LOGIN_ROLE, "postgres"})},
        adapter=adapter_info, baseline_env_flag=flag_in_env,
        calls_failed=[{"label": by_id[c.student_id].label, "step": c.step_id, "status": c.status} for c in log.calls if c.status != 200])
