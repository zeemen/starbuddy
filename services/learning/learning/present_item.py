"""从适配器取题面：插件 API 1.1.0 的 present_item（PLT-12，specs/present-item-contract/spec.md）。

开关：LEARNING_PRESENT_ITEM_SOURCE=adapter|synthetic（缺省 synthetic）。1.1.0 已于 2026-11-29 签字（specs/contract-v1.1-signoff），
adapter 不再要求候选契约开关；本模块构造时仍核对共享库放行 1.1.0。开关关闭时诊断与再练仍用合成题面，
行为与 PLT-12 之前逐字节一致（合成路径的代码一行未动，对拍测试见 tests/test_present_item.py）。

题面在返回 BFF 之前过两道白名单：
1. 适配器响应按契约 PresentItemResponse 校验，再用共享库 starbuddy_contract.present.project_presented_item 逐字段重建
   （答案类字段名、多余字段、超出受限富文本的内容一律整体拒绝）；
2. 本模块把重建后的题面转成诊断与再练的题面视图（ItemView），视图只有 format、stem（纯文字兜底）、options（键与纯文字）、
   rich（受限富文本：题干段落与选项片段），出口再由 clean_adapter_view 核一次键与形状。
题面不是关于学生的陈述（规则 11），不判分（规则 3），不计量（非消耗类，不带 usage_id）。请求用契约的 PresentItemContext：
不带学生 ID、不带幂等键，数据级别 L1（审查阻断 2）。题面与学生无关，按（学科, 题号, 内容版本）在进程内缓存，不同学生共用；
缓存条目 10 分钟过期（时钟可注入），过期后重新取。
缺省只放行版权状态为 original、licensed、public 的题面；unverified 与 restricted 都按没有题面（审查建议 5）。
LEARNING_SHOW_UNVERIFIED_SUBJECTS 列出的学科另放行 unverified（specs/aya-item-release，用户 2026-12-27 决定“题目不需要授权、全部放行”）；
题目自己的版权状态不改，仍如实标着未核实；restricted 任何时候都不放行。
简答（short_answer）转成题型 text（带字数上限 max_length），给道法诊断（specs/zhixing-diagnosis-session）与打开了简答进再练的
学科（specs/zhixing-practice-subjective）：present_view / present_cached 按调用方给的题型集合过滤，缺省只认 CLASSIC（单选、多选、填空）。
题库里没有可展示的题干（content_state = withheld）、版权未核或受限、调用方不收的题型、或适配器没有这个方法
（停在 1.0 的学科：CONTRACT_VERSION_UNSUPPORTED、404 INVALID_REQUEST、任何 501）时返回 None：调用方回 501
PRESENTER_UNAVAILABLE，平台不自行补写题面。按原因计数（metrics.ITEM_VIEW_MISSING，specs/present-item-contract lessons 待人确认 10）：
每次真正问过适配器（或请求不合契约）而得到“没有题面”时计一次，原因见 missing_reason / UPSTREAM_REASON；缓存命中不再计。
取题面是网络调用，不放在数据库事务与 advisory 锁里：事务内只用 present_cached 查缓存，没命中抛 ViewNotCached，
调用方回滚后在事务外 present_view 预取、再重做（审查建议 7；learning/diagnosis/service.py）。
"""
from __future__ import annotations

import json
import time
import uuid
from collections import OrderedDict
from collections.abc import Awaitable, Callable

import httpx

from starbuddy_contract.checks import ContractViolation
from starbuddy_contract.present import plain_text, project_presented_item

from . import metrics
from .adapter_client import call_adapter
from .config import AdapterTarget
from .contract import UnsupportedContractVersion, plugin_contract
from .diagnosis.presenter import CLASSIC, FORMATS, MAX_TEXT, ItemView
from .errors import IngestError

CONTRACT = "1.1.0"
TIMEOUT = 5.0
CACHE_SIZE = 4096
CACHE_TTL_SEC = 600.0  # 10 分钟
FORMAT_OF = {"single_choice": "single", "multi_choice": "multi", "fill_blank": "fill", "short_answer": "text"}
# 缺省能对学生展示的版权状态（审查建议 5）；unverified 只在按学科打开时展示（missing_reason 的 show_unverified），restricted 从不展示
SHOWABLE_LICENSES = frozenset({"original", "licensed", "public"})
VIEW_KEYS = frozenset({"format", "stem", "options", "rich", "max_length"})
RICH_KEYS = frozenset({"stem", "options"})
# 适配器拒绝时视为“这道题没有题面”的上游编码（其余失败按暂不可用处理，可重试）。CONTRACT_VERSION_UNSUPPORTED：
# 停在 1.0 的学科（例如文砺）不认 1.1.0（审查建议 8）
NOT_PRESENTABLE = frozenset({"ITEM_NOT_FOUND", "CONTENT_VERSION_NOT_FOUND", "DISCIPLINE_NOT_SUPPORTED", "METHOD_NOT_IMPLEMENTED",
                             "CONTRACT_VERSION_UNSUPPORTED"})
# 上游拒绝 → 计数原因（not_presentable 为真时）：题号、内容版本、学科不认算 not_found；其余（方法不在、契约版本不认、未知路由、501）
# 都是“适配器没有 present_item”（停在 1.0 的学科）
UPSTREAM_REASON = {"ITEM_NOT_FOUND": "not_found", "CONTENT_VERSION_NOT_FOUND": "not_found", "DISCIPLINE_NOT_SUPPORTED": "not_found"}

ContentVersionOf = Callable[[str, str], Awaitable[dict | None]]


class ViewNotCached(Exception):
    """事务内查缓存没命中：调用方回滚、在事务外取题面后重做（不把网络调用放进事务与锁里）。"""

    def __init__(self, subject: str, item_id: str) -> None:
        super().__init__("item view is not cached")
        self.subject = subject
        self.item_id = item_id


def not_presentable(e: IngestError) -> bool:
    """适配器的这次拒绝是不是“这道题没有题面”（而不是暂时不可用）：已知编码、404 INVALID_REQUEST（未知路由）、任何 501。"""
    if e.upstream_code in NOT_PRESENTABLE or e.upstream_status == 501:
        return True
    return e.upstream_status == 404 and e.upstream_code == "INVALID_REQUEST"


def require_candidate() -> None:
    """present_item 只在 1.1.0 里有：共享库不收 1.1.0 时拒绝启用（启动即失败，不等到第一个请求）。
    1.1.0 已于 2026-11-29 签字，不再是候选版；以后若再有候选版的方法，同一处守门。"""
    try:
        plugin_contract(CONTRACT)
    except UnsupportedContractVersion:
        raise RuntimeError("LEARNING_PRESENT_ITEM_SOURCE=adapter 需要插件契约 1.1.0，共享库没有放行这一版") from None


def missing_reason(projected: dict, show_unverified: bool = False) -> str | None:
    """契约题面（已过共享库白名单）为什么不能展示；能展示返回 None。顺序：版权、题干缺失、题型（同一道题只计一个原因）。
    版权在前：契约规定受限的题不带题干（content_state 必为 withheld），先看题干就永远计不出 restricted。"""
    state = projected["license_state"]
    if state not in SHOWABLE_LICENSES and not (show_unverified and state == "unverified"):
        return "restricted" if state == "restricted" else "unverified"
    if projected["content_state"] != "complete":
        return "withheld"
    fmt = FORMAT_OF.get(projected["item_type"])
    if fmt is None:
        return "unsupported_type"
    if fmt == "text":
        af = projected["answer_format"]
        if af.get("kind") != "text" or "max_length" not in af:
            return "unsupported_type"  # 简答却不是文本作答、或没有字数上限
    return None


def count_missing(subject: str, reason: str) -> None:
    """“没有题面”按（学科、原因）计数；计数出任何错都只丢这一条，不影响取题面。"""
    try:
        metrics.ITEM_VIEW_MISSING.labels(subject=subject, outcome=reason).inc()
    except Exception:  # noqa: BLE001
        pass


def adapter_view(projected: dict, show_unverified: bool = False) -> ItemView | None:
    """契约题面（已过共享库白名单）→ 诊断与再练的题面视图。不能展示的返回 None（原因见 missing_reason）。"""
    if missing_reason(projected, show_unverified) is not None:
        return None
    fmt = FORMAT_OF[projected["item_type"]]
    stem = projected["stem"]
    view = ItemView(format=fmt, stem="\n".join(plain_text(p["runs"]) for p in stem))
    rich: dict = {"stem": [{"type": "paragraph", "runs": [dict(r) for r in p["runs"]]} for p in stem]}
    if fmt in ("single", "multi"):
        opts = projected.get("options") or []
        view["options"] = [{"key": o["key"], "text": plain_text(o["content"])} for o in opts]
        rich["options"] = [{"key": o["key"], "content": [dict(r) for r in o["content"]]} for o in opts]
    elif fmt == "text":
        view["max_length"] = min(projected["answer_format"]["max_length"], MAX_TEXT)   # 契约允许到 20000；平台与知行适配器都只收 4000 字
    view["rich"] = rich
    return clean_adapter_view(view)


def clean_adapter_view(view: dict) -> ItemView:
    """适配器题面视图的出口白名单（第二道）：键与形状不对就拒绝（不是静默丢弃）。"""
    if set(view) - VIEW_KEYS or not {"format", "stem", "rich"} <= set(view) or view["format"] not in FORMATS:
        raise ValueError("adapter item view has fields outside the whitelist")
    if not isinstance(view["stem"], str) or not view["stem"]:
        raise ValueError("adapter item view has no stem")
    rich = view["rich"]
    if not isinstance(rich, dict) or set(rich) - RICH_KEYS or "stem" not in rich:
        raise ValueError("adapter item view has a malformed rich stem")
    # 富文本部分再按契约白名单重建一次（与适配器响应同一份共享库代码），保证没有多余字段混进来
    probe = {"item_ref": "aya:x", "item_version": "x@1", "item_type": "fill_blank", "content_state": "complete",
             "answer_format": {"kind": "expression", "max_length": 1}, "license_state": "original", "stem": rich["stem"]}
    if view["format"] in ("single", "multi"):
        probe.update(item_type="single_choice" if view["format"] == "single" else "multi_choice", options=rich.get("options"),
                     answer_format={"kind": "choice", "min_choices": 1, "max_choices": 1})
        keys = [o.get("key") for o in view.get("options") or []]
        if keys != [o.get("key") for o in rich.get("options") or []] or any(set(o) != {"key", "text"} for o in view["options"]):
            raise ValueError("adapter item view options do not match")
    elif "options" in view or "options" in rich:
        raise ValueError("fill or text item view has options")
    if view["format"] == "text":
        n = view.get("max_length")
        if not isinstance(n, int) or isinstance(n, bool) or not 1 <= n <= MAX_TEXT:
            raise ValueError("text item view needs max_length within 1..4000")
        probe.update(item_type="short_answer", answer_format={"kind": "text", "max_length": n})
    elif "max_length" in view:
        raise ValueError("only text item views have max_length")
    try:
        cleaned = project_presented_item(probe)
    except ContractViolation:
        raise ValueError("adapter item view rich text is outside the whitelist") from None
    out = ItemView(format=view["format"], stem=view["stem"])
    if "options" in view:
        out["options"] = [{"key": o["key"], "text": o["text"]} for o in view["options"]]
    if view["format"] == "text":
        out["max_length"] = view["max_length"]
    out["rich"] = {"stem": cleaned["stem"], **({"options": cleaned["options"]} if "options" in cleaned else {})}
    return out


class AdapterItemSource:
    """经适配器 present_item 取题面，带进程内缓存（题面与学生无关；同一内容版本下逐字节不变，契约 present_item 说明）。
    缓存键是（学科, 题号, 内容版本），条目 ttl 秒后过期（clock 可注入，测试用）。"""

    def __init__(self, client: httpx.AsyncClient, adapters: dict[str, AdapterTarget], content_version_of: ContentVersionOf,
                 *, show_unverified: frozenset[str] = frozenset(), timeout: float = TIMEOUT, cache_size: int = CACHE_SIZE,
                 ttl: float = CACHE_TTL_SEC,
                 clock: Callable[[], float] = time.monotonic) -> None:
        require_candidate()
        self.client = client
        self.adapters = dict(adapters)
        self.content_version_of = content_version_of
        self.show_unverified = show_unverified
        self.timeout = timeout
        self.cache_size = cache_size
        self.ttl = ttl
        self.clock = clock
        self._cache: OrderedDict[tuple[str, str, str], tuple[float, ItemView | None]] = OrderedDict()
        self.calls = 0  # 调适配器的次数（测试用）

    @staticmethod
    def _copy(view: ItemView | None) -> ItemView | None:
        return None if view is None else ItemView(json.loads(json.dumps(view)))

    async def _key(self, subject: str, item_id: str) -> tuple[tuple[str, str, str] | None, dict | None]:
        if subject not in self.adapters:
            return None, None
        cv = await self.content_version_of(subject, item_id)
        if cv is None:
            return None, None
        return (subject, item_id, json.dumps(cv, sort_keys=True)), cv

    def _lookup(self, key: tuple[str, str, str]) -> tuple[bool, ItemView | None]:
        hit = self._cache.get(key)
        if hit is None:
            return False, None
        if self.clock() >= hit[0]:
            del self._cache[key]  # 过期：重新取
            return False, None
        self._cache.move_to_end(key)
        return True, self._copy(hit[1])

    async def cached(self, subject: str, item_id: str) -> ItemView | None:
        """只查缓存（事务内用，不发网络请求）。没有这一科或内容版本 → None；缓存没命中 → ViewNotCached。"""
        key, _ = await self._key(subject, item_id)
        if key is None:
            return None
        found, view = self._lookup(key)
        if not found:
            raise ViewNotCached(subject, item_id)
        return view

    async def fetch(self, subject: str, item_id: str) -> ItemView | None:
        key, cv = await self._key(subject, item_id)
        if key is None or cv is None:
            return None
        found, view = self._lookup(key)
        if found:
            return view
        view = await self._call(self.adapters[subject], subject, item_id, cv)
        self._cache[key] = (self.clock() + self.ttl, view)
        self._cache.move_to_end(key)
        while len(self._cache) > self.cache_size:
            self._cache.popitem(last=False)
        return self._copy(view)

    async def _call(self, target: AdapterTarget, subject: str, item_id: str, cv: dict) -> ItemView | None:
        contract = plugin_contract(CONTRACT)
        item_ref = f"{subject}:{item_id}"
        # PresentItemContext：不带学生 ID、幂等键与计量 ID；不关联学生，L1
        req = {"context": {"request_id": str(uuid.uuid4()), "contract_version": CONTRACT, "subject": subject, "data_class": "L1"},
               "item_ref": item_ref, "content_version": dict(cv)}
        if contract.validate("PresentItemRequest", req):
            count_missing(subject, "invalid_request")
            return None  # 题号或内容版本不合契约（例如登记的内容版本不全）：这道题没有题面
        self.calls += 1
        try:
            data = await call_adapter(self.client, target, "present_item", req, self.timeout)
        except IngestError as e:
            if not_presentable(e):
                count_missing(subject, UPSTREAM_REASON.get(e.upstream_code or "", "not_implemented"))
                return None
            raise IngestError(503, "ITEM_VIEW_UNAVAILABLE", "item view is temporarily unavailable", retryable=True) from None
        if contract.validate("PresentItemResponse", data) or data.get("contract_version") != CONTRACT:
            raise IngestError(502, "ADAPTER_RESULT_REJECTED", "adapter item view does not match the contract")
        try:
            projected = project_presented_item(data.get("result"))
        except ContractViolation:
            raise IngestError(502, "ADAPTER_RESULT_REJECTED", "adapter item view is outside the whitelist") from None
        if projected["item_ref"] != item_ref:
            raise IngestError(502, "ADAPTER_RESULT_REJECTED", "adapter returned another item")
        show_unverified = subject in self.show_unverified
        reason = missing_reason(projected, show_unverified)
        if reason is not None:
            count_missing(subject, reason)
            return None
        try:
            return adapter_view(projected, show_unverified)
        except ValueError:
            raise IngestError(502, "ADAPTER_RESULT_REJECTED", "adapter item view is outside the whitelist") from None


def _accept(view: ItemView | None, formats: frozenset[str]) -> ItemView | None:
    """调用方不收的题型按没有题面处理（再练、复测只在简答进再练的学科里收 text）。"""
    return view if view is not None and view["format"] in formats else None


async def present_view(presenter, subject: str, item_id: str, formats: frozenset[str] = CLASSIC) -> ItemView | None:
    """诊断与再练取题面的唯一入口（在事务外调用）：适配器来源（有 fetch）走 present_item；否则是合成题面（同步，原样调用，行为不变）。"""
    fetch = getattr(presenter, "fetch", None)
    if fetch is not None:
        return _accept(await fetch(subject, item_id), formats)
    return _accept(presenter.present(subject, item_id), formats)


async def present_cached(presenter, subject: str, item_id: str, formats: frozenset[str] = CLASSIC) -> ItemView | None:
    """事务内取题面：适配器来源只查缓存（没命中抛 ViewNotCached，不发网络请求）；合成题面原样调用。"""
    cached = getattr(presenter, "cached", None)
    if cached is not None:
        return _accept(await cached(subject, item_id), formats)
    return _accept(presenter.present(subject, item_id), formats)
