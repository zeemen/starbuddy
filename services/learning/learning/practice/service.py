"""再练服务：列表（queue）与出题（next）（spec 第 1、2、4 节）；作答见 answer.py。

- 不写任何表：条目与再练状态每次读时算出；票据不落库。对 BFF 只回单元、状态、轮次、时间与题面，
  不回掌握、置信度、证据 ID、错因（规则 3、11）。
- 选题：知识服务 item.similar（必要时 item.search 补足）→ 平台过滤（同节点同层次、未做过、未受限、已登记已准入）→
  客观题（验证器或确定性 Rubric 判分；配置 subjective_subjects 里的学科另收模型按 Rubric 判分的简答）→ 不同题目族优先 → generate_variation（插件 API v1.0，非消耗类，候选版开关签字前只在测试里开）→ 核对每道题都在交给它的那一档里、
  已登记、已准入，否则这一轮不可用（unavailable，不外露）→ 签发票据。
- 日志与计数只有状态、原因编码与耗时，不记学生 ID、作答与题面（规则 8）。
"""
from __future__ import annotations

import json
import logging
import re
import uuid
from collections import Counter
from dataclasses import dataclass, replace
from datetime import datetime, timezone
from typing import Any, Callable

import asyncpg
import httpx

from .. import meter as METER
from ..adapter_client import call_adapter
from ..checks import ContractViolation, verify_output
from ..config import AdapterTarget
from ..contract import UnsupportedContractVersion, plugin_contract
from ..diagnosis.presenter import CLASSIC
from ..diagnosis.source import SourceError
from ..errors import IngestError
from ..present_item import present_view
from ..service import IngestService
from . import queue as Q
from . import select as S
from . import store
from . import ticket as T
from .config import PracticeConfig
from .presenter import PracticePresenter
from .sources import KnowledgeCandidates, RequestMismatch

log = logging.getLogger("starbuddy.learning.practice")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
CONTRACT = "1.0.0"
SUBJECTIVE_FORMATS = CLASSIC | {"text"}   # 简答进再练的学科（配置 subjective_subjects）另收简答题面（specs/zhixing-practice-subjective）
VARIATION_TIMEOUT = 5.0


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def err(status: int, code: str, title: str, *, retryable: bool = False) -> IngestError:
    return IngestError(status, code, title, retryable=retryable)


def iso(t: datetime | None) -> str | None:
    return None if t is None else t.astimezone(timezone.utc).isoformat()


# 有提示阶梯的学科（specs/t5-tutoring 第二节第 1 条）：只有数学
HINT_SUBJECTS = frozenset({"aya"})


@dataclass
class PracticeService:
    pool: asyncpg.Pool
    ingest: IngestService
    client: httpx.AsyncClient
    cfg: PracticeConfig
    adapters: dict[str, AdapterTarget]
    ticket_secret: str
    presenter: PracticePresenter | None = None
    knowledge: KnowledgeCandidates | None = None
    clock: Callable[[], datetime] = utcnow
    stats: Counter = None  # type: ignore[assignment]
    # 作答串行锁（会话级咨询锁）专用的小连接池（审查 B2）：锁连接要在整个判分期间握着，放在业务池里会和 ingest 争连接，
    # 并发作答数达到业务池上限时互相等死。None = 与业务池相同（只供不并发的单测用；app 一律给独立的锁池）
    lock_pool: asyncpg.Pool | None = None
    # 讲评课目录（specs/lesson-catalog PR B；只用 by_item）：讲评课开着时由 app 接上，条目视图据此带讲这道原题的那节课；None = 不带
    lessons: Any = None
    # 再练提示（specs/t5-tutoring 第二节）：迁移 0094 的表在不在，由 app 启动时查一次；不在时要提示回 501、作答照旧报 0
    hints_ready: bool = False
    # 讲题对话（specs/t5-tutoring 第三节）：LEARNING_PRACTICE_CHAT；关着时对话一律 501，取题响应不带 chat
    chat_enabled: bool = False

    def __post_init__(self) -> None:
        if self.stats is None:
            self.stats = Counter()
        if self.lock_pool is None:
            self.lock_pool = self.pool

    def objective(self, subject: str) -> Callable[[str], bool] | None:
        """选题只留客观题（审查 S7）：题面提供者登记的判分方式是验证器或确定性 Rubric。没有题面提供者时不按判分方式过滤。
        简答进再练的学科（配置 subjective_subjects）另收模型按 Rubric 判分的题；判分方式未登记的题仍不出。"""
        p = self.presenter
        if p is None:
            return None
        allowed = S.SUBJECTIVE_GRADING if self.cfg.subjective(subject) else S.OBJECTIVE_GRADING
        return lambda item_id: p.grading(subject, item_id) in allowed

    def no_objective(self, subject: str) -> str:
        """判分方式过滤后没有候选时的原因：简答进再练的学科不再有“没有客观题”一说，报 no_candidate。"""
        return S.NO_CANDIDATE if self.cfg.subjective(subject) else S.NO_OBJECTIVE

    def formats(self, subject: str) -> frozenset[str]:
        """取题面时收的题型：简答进再练的学科另收 text（带 max_length），其余只收单选、多选、填空。"""
        return SUBJECTIVE_FORMATS if self.cfg.subjective(subject) else CLASSIC

    def meter_basis(self, subject: str, view: dict) -> METER.MeterBasis:
        """作答的计量核对：简答进再练的学科里的简答题按 AI 资源（BFF 预留 ai_active_time / grade，核对时是预留中）；
        其余照旧按题库自练计次（counted）。"""
        return METER.SUBJECTIVE if self.cfg.subjective(subject) and view.get("format") == "text" else METER.COUNTED

    # ---------- 工具 ----------
    def check_subject(self, student: str, subject: str) -> None:
        if not isinstance(student, str) or not UUID_RE.fullmatch(student):
            raise err(400, "INVALID_REQUEST", "student_ref must be a lowercase UUID")
        if subject not in self.cfg.subjects_enabled:
            raise err(400, "SUBJECT_NOT_SUPPORTED", "practice is not enabled for this subject")

    async def answer_hint_level(self, conn, student: str, subject: str, item_id: str, attempt_id: str) -> int:
        """作答要上报的提示等级（再练与复测共用）；提示表不在时没有给过提示，就是 0。"""
        return await store.answer_hint_level(conn, student, subject, item_id, attempt_id) if self.hints_ready else 0

    async def hintable(self, subject: str, item_id: str) -> bool:
        if not self.hints_ready or subject not in HINT_SUBJECTS:
            return False
        async with store.tx(self.pool) as conn:
            return await store.item_skill(conn, subject, item_id) is not None

    async def snapshot(self, student: str, subject: str, now: datetime) -> store.Snapshot:
        async with store.tx(self.pool) as conn:
            return await store.load(conn, student, subject, self.cfg, now)

    def entries(self, subject: str, snap: store.Snapshot, now: datetime, *, capped: bool = True) -> list[Q.Entry]:
        return Q.build(snap.attempts, snap.hint_tasks, snap.retest_due, self.cfg, now, capped=capped,
                       hold_pending=self.cfg.subjective(subject))

    def view(self, student: str, subject: str, e: Q.Entry, lessons: dict[str, dict] | None = None) -> dict:
        """对 BFF 的条目视图：只有单元、来源、状态、轮次、时间与原题引用；原题有讲评课时另带那节课的引用（lesson_ref）。"""
        source_ref = f"{subject}:{e.source_item_id}" if e.source_item_id else None
        out = {"entry_id": Q.entry_id(student, subject, e.unit), "node_id": e.unit.node_id, "cognitive_level": e.unit.cognitive_level,
               "source": e.source, "status": e.status, "round": e.round, "max_rounds": self.cfg.max_rounds,
               "source_item_ref": source_ref,
               "next_round_at": iso(e.next_round_at), "retest_due": e.retest_due, "same_family_only": e.same_family_only,
               "empty_reason": e.empty_reason}
        if e.waiting_reason is not None:
            out["waiting_reason"] = e.waiting_reason    # 只在简答进再练的学科里给（specs/zhixing-practice-subjective）
        if source_ref is not None and lessons and source_ref in lessons:
            out["lesson_ref"] = dict(lessons[source_ref])
        return out

    async def lesson_refs(self, subject: str) -> dict[str, dict]:
        """题目引用 → 讲评课引用；没接目录、目录暂时取不到都为空（不影响再练与复测本身）"""
        return await self.lessons.by_item(subject) if self.lessons is not None else {}

    # ---------- 列表 ----------
    async def queue(self, student: str, subject: str) -> dict:
        self.check_subject(student, subject)
        lessons = await self.lesson_refs(subject)  # 网络调用放在事务之外
        now = self.clock()
        async with store.tx(self.pool) as conn:
            snap = await store.load(conn, student, subject, self.cfg, now)
            entries = self.entries(subject, snap, now)
            due = [e for e in entries if e.status == "due"]
            cands, admission = await store.unit_candidates(conn, subject, snap.map_id, {e.unit for e in due})
        objective = self.objective(subject)
        out = []
        for e in entries:
            if e.status == "due" and e.source_item_id is None:
                # hint_followup 找不到提示后做对的那道题：不调适配器，这一轮不可用（审查 S5）
                e = replace(e, status="unavailable", empty_reason=S.NO_SOURCE_ITEM)
            elif e.status == "due":
                f = S.filter_candidates(cands, e.unit, source_item_id=e.source_item_id, exclude_item_ids=snap.recent_items,
                                        admission=admission, objective=objective, no_objective=self.no_objective(subject))
                if f.empty_reason is not None:
                    e = replace(e, status="unavailable", empty_reason=f.empty_reason)
                else:
                    e = replace(e, same_family_only=S.tier(f.kept, snap.used_families(e.unit),
                                                           prefer_new_family=self.cfg.prefer_new_family).same_family_only)
            out.append(e)
        self.stats.update(f"queue_{e.status}" for e in out)
        log.info(json.dumps({"event": "practice_queue", "subject": subject, "counts": dict(Q.counts(out))}, ensure_ascii=False))
        return {"subject": subject, "entries": [self.view(student, subject, e, lessons) for e in out]}

    # ---------- 出题 ----------
    def _unavailable(self, reason: str) -> dict:
        self.stats[f"unavailable_{reason}"] += 1
        log.info(json.dumps({"event": "practice_unavailable", "reason": reason}, ensure_ascii=False))
        return {"status": "unavailable", "empty_reason": reason}

    def require_presenter(self) -> PracticePresenter:
        if self.presenter is None:
            raise err(501, "PRACTICE_UNAVAILABLE", "no item presenter is configured (present_item is not signed off yet)")
        return self.presenter

    async def next(self, student: str, subject: str, eid: str) -> dict:
        self.check_subject(student, subject)
        presenter = self.require_presenter()
        if self.knowledge is None:
            raise err(501, "PRACTICE_UNAVAILABLE", "knowledge service is not configured")
        target = self.adapters.get(subject)
        if target is None:
            raise err(501, "PRACTICE_UNAVAILABLE", "no adapter is configured for this subject")
        if not isinstance(eid, str) or not UUID_RE.fullmatch(eid):
            raise err(404, "ENTRY_NOT_FOUND", "practice entry not found")
        now = self.clock()
        snap = await self.snapshot(student, subject, now)
        entry = Q.find(self.entries(subject, snap, now, capped=False), student, subject, eid)
        if entry is None:
            raise err(404, "ENTRY_NOT_FOUND", "practice entry not found")
        if entry.status != "due":
            raise err(409, "PRACTICE_NOT_DUE", "this practice entry is not open for a new round")
        picked = await self.pick(student, subject, snap, entry, presenter, target)
        if isinstance(picked, dict):
            return picked
        c, item_view, tier = picked
        unit = entry.unit
        t = T.Ticket(student=student, subject=subject, node_id=unit.node_id, cognitive_level=unit.cognitive_level, anchor=entry.anchor,
                     item_id=c.item_id, round=entry.round, issued_at=T.issued(now))
        self.stats["ticket_issued"] += 1
        hintable = await self.hintable(subject, c.item_id)
        return {"status": "ready", "entry_id": eid, "round": entry.round, "item_ref": c.item_ref, "item": dict(item_view),
                "ticket": T.issue(self.ticket_secret, t), "expires_at": iso(T.expires_at(t, self.cfg.ticket_ttl_minutes)),
                "same_family_only": tier.same_family_only,
                # 这道题能不能要提示：有提示阶梯的学科、迁移 0094 已执行、题目登记了主能力点；不能时不带这个键，前端不显示按钮
                **({"hints": True} if hintable else {}),
                # 能要提示、且打开了讲题对话：提示要到头或提交后没做对时可以和老师对话（能不能聊由 chat.py 再核）
                **({"chat": True} if hintable and self.chat_enabled else {})}

    async def pick(self, student: str, subject: str, snap: store.Snapshot, entry: Q.Entry, presenter: PracticePresenter,
                   target: AdapterTarget, *, require_new_family: bool = False) -> tuple[S.Candidate, dict, S.Tier] | dict:
        """为一个开着的条目选一道题：知识服务候选 → 平台过滤 → 题目族分档 → generate_variation → 核对 → 取题面。
        返回（题, 题面, 这一档），或不可用（{"status": "unavailable", ...}）。不签票据（调用方按自己的用途签）。
        require_new_family：只出学生在这个单元没做过的题目族（复测与验证题用，KGE-05：同族重做 KGE-04 记 repeat_family，
        既不计入也不判复测轮）；没有不同族的候选时这一轮不可用（no_new_family），不出同族题。"""
        unit = entry.unit
        used = snap.used_families(unit)
        source_item_id = entry.source_item_id
        if source_item_id is None:
            # hint_followup 找不到提示后做对的那道题：不调知识服务与适配器，这一轮不可用（审查 S5）
            return self._unavailable(S.NO_SOURCE_ITEM)
        objective = self.objective(subject)

        async def admitted(cs: list[S.Candidate]) -> dict[str, str]:
            async with store.tx(self.pool) as conn:
                return await store.admissions(conn, subject, (c.item_id for c in cs))

        def filtered(cs: list[S.Candidate], adm: dict[str, str]) -> S.Filtered:
            return S.filter_candidates(cs, unit, source_item_id=source_item_id, exclude_item_ids=snap.recent_items, admission=adm,
                                       objective=objective, no_objective=self.no_objective(subject))
        try:
            cands = await self.knowledge.similar(subject, source_item_id, snap.map_version)
            admission = await admitted(cands)
            # 过滤后（未做过、已准入、不受限、客观题）的不同题目族不够时，再用 item.search 补足
            if S.needs_search(filtered(cands, admission).kept, unit, used, self.cfg.variants_per_round):
                cands = S.merge(cands, await self.knowledge.search(subject, unit, snap.map_version))
                admission = await admitted(cands)
        except SourceError:
            raise err(503, "KNOWLEDGE_UNAVAILABLE", "knowledge service is unavailable", retryable=True) from None
        except RequestMismatch:
            raise err(500, "INTERNAL", "assembled knowledge request does not match the contract", retryable=True) from None
        category = None
        if entry.source == "wrong":
            async with store.tx(self.pool) as conn:
                code = await store.error_category(conn, student, subject, entry.anchor)
            category = self._error_category(subject, code)
        f = filtered(cands, admission)
        if f.empty_reason is not None:
            return self._unavailable(f.empty_reason)
        tier = S.tier(f.kept, used, prefer_new_family=self.cfg.prefer_new_family)
        if require_new_family:
            tier = S.tier(f.kept, used, prefer_new_family=True)
            if tier.same_family_only:
                return self._unavailable(S.NO_NEW_FAMILY)
        picks = await self._variation(target, student, subject, entry, tier, snap.recent_items, category, admission)
        if isinstance(picks, str):
            return self._unavailable(picks)
        chosen = None
        for c in picks:
            if (v := await present_view(presenter, subject, c.item_id, self.formats(subject))) is not None:
                chosen = (c, v)
                break
        if chosen is None or presenter.rubric_version(subject, chosen[0].item_id) is None:
            raise err(501, "PRESENTER_UNAVAILABLE", "no item view for the selected item")
        c, item_view = chosen
        return c, dict(item_view), tier

    def _error_category(self, subject: str, code: str | None) -> str | None:
        """错因编码只在存在、属于该科、且不属于敏感类时传给适配器。错因分类表读不到（文件缺失、格式坏）时不传、计数，
        不让出题失败（审查 S4：错因只是选题偏好，不是必需输入）。"""
        if code is None:
            return None
        try:
            codes = S.taxonomy_codes()
        except Exception as e:  # noqa: BLE001 分类表读不到就不传错因
            self.stats["taxonomy_unavailable"] += 1
            log.warning(json.dumps({"event": "practice_taxonomy_unavailable", "error_class": type(e).__name__[:48]}, ensure_ascii=False))
            return None
        return S.error_category_for_request(subject, code, codes)

    async def _variation(self, target: AdapterTarget, student: str, subject: str, entry: Q.Entry, tier: S.Tier, recent: frozenset[str],
                         category: str | None, admission: dict[str, str]) -> list[S.Candidate] | str:
        """调 generate_variation 并核对；返回合格的题（按适配器给的顺序），或不可用原因。"""
        try:
            contract = plugin_contract(CONTRACT)
        except UnsupportedContractVersion:
            raise err(501, "PRACTICE_UNAVAILABLE", "plugin contract 1.0.0 is not enabled on this service") from None
        ctx = {"request_id": str(uuid.uuid4()), "contract_version": CONTRACT, "subject": subject, "student_ref": student,
               "data_class": "L2", "idempotency_key": str(uuid.uuid4())}
        req = S.variation_request(context=ctx, subject=subject, source_item_id=entry.source_item_id, unit=entry.unit,
                                  offered=tier.offered, exclude_item_ids=recent, count=self.cfg.variants_per_round,
                                  error_category=category)
        if contract.validate("GenerateVariationRequest", req):
            raise err(500, "INTERNAL", "assembled variation request does not match the contract", retryable=True)
        try:
            data = await call_adapter(self.client, target, "generate_variation", req, VARIATION_TIMEOUT)
        except IngestError as e:
            # 超时、连不上、适配器自己说可重试：结果未知，503 让 BFF 稍后再试；其余（没实现、拒绝请求）这一轮不可用
            if e.retryable:
                raise err(503, "UPSTREAM_UNAVAILABLE", "adapter is unavailable", retryable=True) from None
            return S.ADAPTER_UNAVAILABLE
        # 平台侧核对（specs/t03-conformance-other-methods 第四节）：契约、证据引用、学科与登记、平台准入、不重复、不是原题或排除题、
        # 条数不超过 count；不过这一轮不可用。证据草稿不拒绝，也不落库（选题不产生证据）。再过下面的分档核对
        try:
            await verify_output(self.pool, "generate_variation", req, data)
        except ContractViolation:
            return S.ADAPTER_REJECTED
        result = data["result"]
        if not result["candidates"]:
            reason = result.get("empty_reason")
            return reason if reason in S.ADAPTER_EMPTY else S.ADAPTER_REJECTED
        picks = S.check_picks(result["candidates"], tier.offered, admission)
        if picks is None or not picks:
            return S.ADAPTER_REJECTED
        return picks

    def ticket_of(self, token: object, now: datetime, *, allow_expired: bool = False) -> T.Ticket:
        try:
            return T.verify(self.ticket_secret, token, now=now, ttl_minutes=self.cfg.ticket_ttl_minutes)
        except T.TicketError as e:
            if e.code == "TICKET_EXPIRED" and allow_expired:
                return T.verify(self.ticket_secret, token, now=now, ttl_minutes=10 ** 7)
            self.stats[e.code.lower()] += 1                     # ticket_invalid / ticket_expired（审查 S11）
            if e.code == "TICKET_EXPIRED":
                raise err(410, "TICKET_EXPIRED", "practice ticket has expired") from None
            raise err(403, "TICKET_INVALID", "practice ticket is not valid") from None
