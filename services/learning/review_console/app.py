"""审核台 v0 的 HTTP 接口（只供审核台前端，spec 冲刺 1 · PR 2）。

身份：staff 登录（PR 4，specs/release-gate-sprint4/pr4-staff-login.md）。前端服务端在请求头 x-review-session 里转交会话令牌，
这里经库函数 platform.staff_session_resolve 解析出 staff 账号；除登录接口外，没有有效会话一律 401。
本模块不接受请求里自报的账号；测试可以注入别的认证器。
接口只返回公共层内容与 staff 账号 ID；日志只记方法、路径模板、状态码与错误码。
"""
from __future__ import annotations

import datetime as dt
import json
import logging
import re
import unicodedata
import uuid
from contextlib import asynccontextmanager
from datetime import datetime
from decimal import Decimal
from typing import Any, Literal, Protocol

import asyncpg
from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError, ResponseValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, field_validator

from . import service
from learning import health, obs
from learning.db_timeouts import request_pool_kwargs
from learning.netpolicy import STAGING, check_db_tls

from .config import FEATURES, PagesSettings, ReviewSettings
from .errors import ReviewError
from .pages import MR_REVIEW_BASIS
from .responses import ROUTES as RESPONSES
from .spot_check import SPOT_CHECK_BASIS, SpotCheckSettings
from .store import KgeStore, ReviewStore, check_roles, db_error

log = logging.getLogger("starbuddy.review_console")


def _resp(route: str) -> dict[str, Any]:
    """每个接口的响应模型（review_console/responses.py 的 ROUTES）；漏登记的接口在建应用时就报 KeyError。
    exclude_unset：只输出服务层给了的键（与挂模型之前的输出逐字相同）。"""
    return {"response_model": RESPONSES[route], "response_model_exclude_unset": True}
SUBJECTS = ("wenli", "aya", "zhixing", "echo")
DIGEST = r"^[0-9a-f]{64}$"
BASIS = r"^[a-z0-9_]{1,48}$"


class StaffAuthenticator(Protocol):
    """约定（安全审查 B-7）：只能返回已登录会话里、核对过是 active staff 的账号 ID，否则返回 None。
    读接口与改草稿不经库里的 staff 核对，全靠这一步。CSRF 由前端负责（server action 同源校验、SameSite=Strict cookie）。"""

    async def __call__(self, request: Request) -> uuid.UUID | None: ...


SESSION_HEADER = "x-review-session"
MAX_BODY_BYTES = 64 * 1024  # 审核台请求体上限（契约审查 PR 4 S7）：最大的是节点编辑，远小于此
# 后端只给同机前端用：Host 必须是本机地址（挡 DNS 重绑定页面直接调登录接口去撞锁或爆破，安全审查 PR 4 建议 5）
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "[::1]"})


def host_name(host: str) -> str:
    """Host 头去掉端口：`127.0.0.1:8790` → `127.0.0.1`，`[::1]:8790` → `[::1]`。"""
    if host.startswith("["):
        return host[: host.find("]") + 1] if "]" in host else host
    return host.rsplit(":", 1)[0] if host.count(":") == 1 else host


def allowed_hosts(settings: ReviewSettings | None) -> frozenset[str]:
    """Host 头允许列表：本机地址；staging 下另收两个显式配置的内网 IPv4 字面量（LT-03）：
    - 监听地址 REVIEW_CONSOLE_HOST（Pod IP）：k8s 探针（kubelet 以 Pod IP 作 Host）；
    - REVIEW_CONSOLE_EXTRA_HOST（本服务 Service 的 clusterIP）：前端经 STARBUDDY_REVIEW_URL=http://<clusterIP>:8792 访问，Host 头是 clusterIP。
    不收别的内网地址与主机名（DNS 重绑定防护不变）；dev / test 只收本机。"""
    extra: set[str] = set()
    if settings is not None and settings.env == STAGING:
        if settings.host not in LOOPBACK_HOSTS:
            extra.add(settings.host)
        if settings.extra_host:
            extra.add(settings.extra_host)
    return LOOPBACK_HOSTS | frozenset(extra)


TOKEN = re.compile(r"^[0-9a-f]{64}$")
# 不需要会话的接口：只有登录
PUBLIC_ROUTES = {("POST", "/review/v0/auth/login")}
# 健康端点（LT-03；services/learning/openapi/health.v0.yaml）：不要会话，响应只含状态；仍过 Host 校验
# 业务端口上的 /metrics（LT-05，learning/obs.py）同口径放行会话检查，但只回 404（指标只在单独的指标端口 REVIEW_CONSOLE_METRICS_PORT）
HEALTH_ROUTES = {("GET", health.HEALTH_PATH), ("GET", health.READY_PATH), ("GET", obs.METRICS_PATH)}


def session_token(request: Request) -> str | None:
    t = request.headers.get(SESSION_HEADER, "")
    return t if TOKEN.match(t) else None


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class SignBody(_Strict):
    decision: Literal["approved", "rejected"]
    basis_code: str | None = Field(default=None, pattern=BASIS)
    expected_digest: str = Field(pattern=DIGEST)


class ChangeSignBody(_Strict):
    decision: Literal["approved", "rejected"]
    expected_digest: str = Field(pattern=DIGEST)


class PublishBody(_Strict):
    expected_digest: str = Field(pattern=DIGEST)


class SubmitBody(_Strict):
    """提交审核（迁移 0085）：带上看到的摘要，与当前不符就拒绝"""
    expected_digest: str = Field(pattern=DIGEST)


class RetireBody(_Strict):
    basis_code: str = Field(pattern=BASIS)


class ResolveBody(_Strict):
    resolution_code: str = Field(pattern=BASIS)


class RegradeBody(_Strict):
    """改判结案（迁移 0066，specs/review-regrade PR 3）：只改结论与总分，原因只收白名单码，不收自由文本。
    结论与总分是否一致、总分是否超过满分、原因码是否在白名单、是否看过原文，都由库函数 platform.resolve_review_task_regrade 核对"""
    verdict: Literal["correct", "partial", "incorrect"]
    score_total: float = Field(ge=0, le=10000, allow_inf_nan=False)
    reason_code: str = Field(pattern=BASIS)


class ReferralResolveBody(_Strict):
    """转介跟进结果（迁移 0095）：三种编码，不收自由文本；与 platform.referral_notice.outcome 的 CHECK 一致"""
    outcome: Literal["guardian_contacted", "other_channel", "false_alarm"]


FEEDBACK_STATUSES = ("new", "triaged", "closed")  # 与 platform.feedback.status 的 CHECK 一致（迁移 0059）


class FeedbackStatusBody(_Strict):
    status: Literal["new", "triaged", "closed"]


ADMISSIONS = Literal["source_unverified", "pending_review", "admitted", "rejected"]
SOURCE_REF = r"^[A-Za-z0-9][A-Za-z0-9._:\-]{0,63}$"  # 与迁移 0039 platform.item.source_ref 一致
ITEM_ID = r"^[A-Za-z0-9][A-Za-z0-9_.\-]{0,63}$"  # 与 platform.skill_local_id 域一致
COMMIT = r"^[0-9a-f]{40}$"
CITY = r"^[a-z][a-z0-9\-]{1,31}$"


class AdmissionSignBody(_Strict):
    subject: Literal["wenli", "aya", "zhixing", "echo"]
    item_id: str = Field(pattern=ITEM_ID)
    to_admission: ADMISSIONS
    decision: Literal["approved", "rejected"]
    review_level: str | None = Field(default=None, pattern=r"^Q[0-5]$")
    source_ref: str | None = Field(default=None, pattern=SOURCE_REF)
    source_type: Literal["unknown", "self_authored", "adapted", "textbook", "exam_paper", "reference_book"] | None = None
    license_status: Literal["unverified", "cleared", "denied"] | None = None
    expected_digest: str = Field(pattern=DIGEST)
    basis_code: str | None = Field(default=None, pattern=BASIS)


class AdmissionBatchItem(_Strict):
    item_id: str = Field(pattern=ITEM_ID)
    expected_digest: str = Field(pattern=DIGEST)


class AdmissionSignBatchBody(_Strict):
    """一起签准入（specs/math-content-opening 第八节）：只用于“批准为已准入”，来源、授权、等级这一批共用、都必须写明；
    每道题带自己的登记摘要、各留一条签字记录，有一道不合格整批不签。要驳回、改拒绝或来源不同的题，仍逐题签"""
    subject: Literal["wenli", "aya", "zhixing", "echo"]
    review_level: str = Field(pattern=r"^Q[0-5]$")
    source_ref: str = Field(pattern=SOURCE_REF)
    source_type: Literal["self_authored", "adapted", "textbook", "exam_paper", "reference_book"]
    license_status: Literal["cleared"]
    items: list[AdmissionBatchItem] = Field(min_length=1, max_length=200)
    basis_code: str | None = Field(default=None, pattern=BASIS)

    @field_validator("items")
    @classmethod
    def _distinct(cls, v: list[AdmissionBatchItem]) -> list[AdmissionBatchItem]:
        if len({i.item_id for i in v}) != len(v):
            raise ValueError("题目不能重复")
        return v


class AdmissionApplyBody(_Strict):
    review_ids: list[uuid.UUID] = Field(min_length=1, max_length=200)


class RecordSignBody(_Strict):
    # control_line：指标生控制线（迁移 0047，单独建表；两名不同 staff 签字发布，第二名批准时由 policy.sign_record 发布）
    object_type: Literal["source_document", "admission_line", "school", "control_line"]
    decision: Literal["approved", "rejected"]
    expected_digest: str = Field(pattern=DIGEST)


# 官方来源清单（迁移 0048）：主机名的规范化与合格判断全在库函数 policy.normalize_source_host（小写、去尾点、拒 IP / 通配符 /
# 端口 / 路径 / 只有公共后缀）；这里只挡长度与控制字符。说明写进公共层（policy.source_domain.issuer），不得填个人信息
SOURCE_HOST = r"^[^\x00-\x1f\x7f]{1,260}$"  # 首尾空白由库函数去掉


# 说明里不许出现的 Unicode 类别：Cc（控制字符，含 C1）、Cf（格式字符，含 U+202E 方向覆盖、零宽字符）、Zl、Zp（行、段分隔符）。
# 查原文（strip 会吃掉首尾的分隔符）；库里另加核对属迁移，不在这里
NOTE_FORBIDDEN_CATEGORIES = frozenset({"Cc", "Cf", "Zl", "Zp"})
NOTE_INVALID = "说明（发布机关）须为 1–64 个字，不能含控制字符、格式字符（如方向覆盖、零宽字符）或行段分隔符"


def note_has_forbidden(note: str) -> bool:
    return any(unicodedata.category(ch) in NOTE_FORBIDDEN_CATEGORIES for ch in note)


class SourceAddBody(_Strict):
    host: str = Field(pattern=SOURCE_HOST)
    note: str = Field(min_length=1, max_length=64)


class SourceRetireBody(_Strict):
    host: str = Field(pattern=SOURCE_HOST)


class PageSignBody(_Strict):
    page_id: str = Field(pattern=r"^[A-Z][A-Z0-9]{1,9}(\.[A-Z0-9][A-Z0-9_]{0,31}){1,4}$")
    page_commit: str = Field(pattern=COMMIT)
    decision: Literal["approved", "rejected"]


QUEUE_STATUSES = ("open", "in_progress", "resolved")
QUEUE_REASONS = ("subjective_dimension", "low_confidence", "verifier_boundary_case", "content_not_admitted", "ocr_low_confidence",
                 "dimension_unavailable", "student_appeal", "spot_check", "double_grading_disagreement",
                 "full_score_second_review", "profile_dispute", "process_observation")


class TagDecideBody(_Strict):
    """低置信工作单的处理（KGE-06）：accept 接受、reject 驳回、relabel 改标（接受 target_id 那条候选并驳回本条）"""
    decision: Literal["accept", "reject", "relabel"]
    target_id: uuid.UUID | None = None


class LoginBody(_Strict):
    login_name: str = Field(pattern=r"^[a-z][a-z0-9_.-]{2,31}$")
    password: str = Field(min_length=1, max_length=72)  # 字节数另在库里核对（bcrypt 只看前 72 字节）
    code: str = Field(pattern=r"^[0-9]{6}$")


class NodeEdit(_Strict):
    expected_digest: str = Field(pattern=DIGEST)
    name: str | None = Field(default=None, min_length=1, max_length=128)
    includes: list[str] | None = Field(default=None, max_length=32)
    excludes: list[str] | None = Field(default=None, max_length=32)
    examples: list[str] | None = Field(default=None, max_length=32)
    cognitive_levels: list[Literal["know", "understand", "apply", "synthesize"]] | None = Field(default=None, max_length=4)
    scope: Literal["required", "elective", "edition_ext", "exam_ext", "enrichment"] | None = None

    def fields(self) -> dict[str, Any]:
        d = self.model_dump(exclude_none=True, exclude={"expected_digest"})
        for k in ("includes", "excludes", "examples"):
            if k in d and any(not (1 <= len(x) <= 200) for x in d[k]):
                raise ReviewError(422, "INVALID_PARAMETER", "每条包含、不包含、题例 1–200 字")
        texts = [d.get("name") or ""] + [x for k in ("includes", "excludes", "examples") for x in d.get(k, [])]
        if any(CONTROL.search(t) for t in texts):  # NUL 等控制字符会让库报错并把入参写进日志（安全审查 B-6）
            raise ReviewError(422, "INVALID_PARAMETER", "不能含控制字符")
        return d


CONTROL = re.compile(r"[\x00-\x1f\x7f]")
NODE_ID = re.compile(r"^[A-Z][A-Z0-9]{1,9}(\.[A-Z0-9][A-Z0-9_]{0,31}){1,4}$")  # 与 kge.node_id 域一致


_UNSET: Any = object()


def create_app(settings: ReviewSettings | None = None, authenticate: StaffAuthenticator | None = None,
               pools: tuple[asyncpg.Pool, asyncpg.Pool] | None = None, pages_settings: PagesSettings | None = _UNSET,
               spot_settings: SpotCheckSettings | None = None, features: frozenset[str] | None = None,
               internal_test: bool | None = None) -> FastAPI:
    """pages_settings：编译页面入口的配置；缺省取 settings.pages（测试可直接注入）。spot_settings：事后抽检配置，缺省取 settings.spot_check；
    都没有时抽检接口回 503 SPOT_CHECK_UNCONFIGURED（种子必须由配置给出，仓库里没有缺省种子）。
    features：KGE-06 的功能开关（tag_worklist、revision_preflight），缺省取 settings.features；注入连接池的测试缺省全关。
    关着的功能不注册接口（404），与开关打开前零差异。
    internal_test：LT-06 反馈与退出状态三个接口，缺省取 settings.internal_test；注入连接池的测试缺省关。"""
    state: dict[str, Any] = {}
    internal_on = bool(internal_test if internal_test is not None else (settings.internal_test if settings is not None else False))
    enabled = frozenset(features if features is not None else (settings.features if settings is not None else frozenset()))
    unknown = enabled - set(FEATURES)
    if unknown:
        raise RuntimeError("未知的审核台功能开关")

    async def session_auth(request: Request) -> uuid.UUID | None:
        token = session_token(request)
        if token is None:
            return None
        who = await state["review"].resolve(token)
        if who is None:
            return None
        request.state.login_name = who[1]
        return who[0]

    auth = authenticate or session_auth

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        lp = None
        if pools is not None:
            kp, rp, own = pools[0], pools[1], False
        else:
            s = settings or ReviewSettings.from_env()
            # LT-03 决定记录（续）第 6 条：staging 两个连库串都必须 verify-full + 固定 CA，建池之前拒绝
            check_db_tls(s.kge_database_url, s.env, "REVIEW_CONSOLE_KGE_DATABASE_URL")
            check_db_tls(s.review_database_url, s.env, "REVIEW_CONSOLE_REVIEW_DATABASE_URL")
            # 超时与兜底（specs/db-call-timeouts，与学习服务同一组数值）：语句 10 秒、事务闲置 15 秒；登录专用池另有 5 秒语句超时，不变
            kp = await asyncpg.create_pool(s.kge_database_url, min_size=1, max_size=5, **request_pool_kwargs())
            rp = await asyncpg.create_pool(s.review_database_url, min_size=1, max_size=3, **request_pool_kwargs())
            # 登录专用：同一个签字登录角色，单独两条连接，语句 5 秒超时
            lp = await asyncpg.create_pool(s.review_database_url, min_size=1, max_size=2,
                                           server_settings={"statement_timeout": "5000"})
            own = True
        await check_roles(kp, rp)
        state["kge"], state["review"] = KgeStore(kp), ReviewStore(rp, lp)
        state["pages"] = pages_settings if pages_settings is not _UNSET else (
            settings.pages if settings is not None else (ReviewSettings.from_env().pages if pools is None else None))
        state["spot"] = spot_settings or (settings.spot_check if settings is not None else (
            ReviewSettings.from_env().spot_check if pools is None else None))
        state["ready_pools"] = (kp, rp)  # 就绪探针（LT-03）：角色核对通过之后才放进来
        yield
        state.pop("ready_pools", None)
        if own:
            await kp.close()
            await rp.close()
            if lp is not None:
                await lp.close()

    app = FastAPI(lifespan=lifespan, openapi_url=None, docs_url=None, redoc_url=None)
    hosts = allowed_hosts(settings)

    async def ready_probe() -> bool:
        pair = state.get("ready_pools")
        return pair is not None and all([await health.pool_alive(p) for p in pair])

    cached = health.register(app, ready_probe)

    @app.middleware("http")
    async def guard(request: Request, call_next):
        if (request.method, request.url.path) in HEALTH_ROUTES and host_name(request.headers.get("host", "")) in hosts:
            return await call_next(request)  # 健康端点：不要会话、不记访问日志（探针每 10 秒一次）；Host 不对照常走下面回 421
        status, code = 500, "INTERNAL"
        try:
            if host_name(request.headers.get("host", "")) not in hosts:
                raise ReviewError(421, "MISDIRECTED")
            declared = request.headers.get("content-length", "")
            if (declared and (not declared.isdigit() or int(declared) > MAX_BODY_BYTES)) or \
                    "chunked" in request.headers.get("transfer-encoding", "").lower():
                raise ReviewError(413, "TOO_LARGE")
            if (request.method, request.url.path) not in PUBLIC_ROUTES:
                staff = await auth(request)
                if staff is None:
                    raise ReviewError(401, "UNAUTHENTICATED")
                request.state.staff = staff
            resp = await call_next(request)
            status, code = resp.status_code, "-"
            return resp
        except ReviewError as e:
            status, code = e.status, e.code
            return JSONResponse(e.problem(), status_code=e.status, media_type="application/problem+json")
        finally:
            route = request.scope.get("route")
            # LT-05：统一结构化日志（只有方法、路由模板、状态码、错误码；不记路径参数与请求体）
            log.info(json.dumps({"event": "review_request", "method": request.method if request.method in obs.METHODS else "other",
                                 "route": getattr(route, "path", "unmatched"), "status": status, "code": code}, ensure_ascii=False))

    # 指标（LT-05）：GET /metrics 与请求指标；中间件在上面的会话中间件之后加入，处在最外层（Host 不对、未登录被拒的请求也计数）
    obs.register(app, "review-console", pools=lambda: list(state.get("ready_pools") or ()), ready=cached)

    @app.exception_handler(ReviewError)
    async def _review_error(request: Request, e: ReviewError):
        return JSONResponse(e.problem(), status_code=e.status, media_type="application/problem+json")

    @app.exception_handler(asyncpg.PostgresError)
    async def _pg_error(request: Request, e: asyncpg.PostgresError):
        err = db_error(e)
        return JSONResponse(err.problem(), status_code=err.status, media_type="application/problem+json")

    @app.exception_handler(asyncpg.InterfaceError)
    async def _pg_interface(request: Request, e: asyncpg.InterfaceError):
        return JSONResponse(ReviewError(500, "INTERNAL").problem(), status_code=500, media_type="application/problem+json")

    @app.exception_handler(ResponseValidationError)
    async def _bad_response(request: Request, e: ResponseValidationError):
        # 返回值与响应模型不符（多出的键、缺字段、类型或枚举不对；specs/review-console-responses）：只记路由模板与出错位置、类型，不记值
        route = getattr(request.scope.get("route"), "path", "unmatched")
        where = sorted({(".".join(str(x) for x in err.get("loc", ())[1:]), err.get("type", "")) for err in e.errors()})[:20]
        log.error(json.dumps({"event": "review_response_invalid", "route": route, "detail": [f"{w} {t}" for w, t in where]}, ensure_ascii=False))
        return JSONResponse(ReviewError(500, "INTERNAL").problem(), status_code=500, media_type="application/problem+json")

    @app.exception_handler(RequestValidationError)
    async def _invalid(request: Request, e: RequestValidationError):
        # 不回显请求内容
        return JSONResponse(ReviewError(422, "INVALID_PARAMETER").problem(), status_code=422, media_type="application/problem+json")

    def _subject(subject: str) -> str:
        if subject not in SUBJECTS:
            raise ReviewError(422, "INVALID_PARAMETER", "未知学科")
        return subject

    @app.post("/review/v0/auth/login", **_resp("POST /review/v0/auth/login"))
    async def login(body: LoginBody):
        # 失败一律同一个 401：不区分没有这个人、口令错、码错、已锁定、账号停用（库里就不区分）
        token = await state["review"].login(body.login_name, body.password, body.code)
        if token is None:
            raise ReviewError(401, "LOGIN_FAILED")
        return {"token": token}

    @app.post("/review/v0/auth/logout", **_resp("POST /review/v0/auth/logout"))
    async def logout(request: Request):
        token = session_token(request)
        if token is not None:
            await state["review"].logout(token)
        return {"status": "logged_out"}

    @app.get("/review/v0/auth/me", **_resp("GET /review/v0/auth/me"))
    async def me(request: Request):
        return {"account_id": str(request.state.staff), "login_name": getattr(request.state, "login_name", None)}

    @app.get("/review/v0/map-versions", **_resp("GET /review/v0/map-versions"))
    async def list_versions(subject: str):
        from .snapshot import norm
        return {"items": norm(await state["kge"].list_versions(_subject(subject)))}

    @app.get("/review/v0/map-versions/{version_id}/diff", **_resp("GET /review/v0/map-versions/{version_id}/diff"))
    async def diff(version_id: uuid.UUID, request: Request):
        staff = request.state.staff
        subs = await state["review"].submitters(staff, "map_version", version_id)
        return await service.diff_view(state["kge"], version_id, subs, staff)

    @app.patch("/review/v0/map-versions/{version_id}/nodes/{node_id}", **_resp("PATCH /review/v0/map-versions/{version_id}/nodes/{node_id}"))
    async def edit_node(version_id: uuid.UUID, node_id: str, body: NodeEdit, request: Request):
        if not NODE_ID.match(node_id):
            raise ReviewError(422, "INVALID_PARAMETER", "节点 ID 格式不对")
        digest = await state["kge"].edit_node(version_id, node_id, body.fields(), body.expected_digest)
        # 0085（specs/b12-review-two-person lessons 偏差 1）：在审核台改稿的人自动成为改后内容的提交人，不能再签自己的改动。
        # 改稿与提交是两笔事务：提交失败（间隙里又被改过、0085 未执行）不撤销已保存的修改，只是不带提交时间
        out: dict[str, Any] = {"digest": digest}
        try:
            out["submitted_at"] = (await state["review"].submit_version(request.state.staff, version_id, digest)).isoformat()
        except ReviewError:
            pass   # 修改已保存；界面按差异视图里的提交状态提示“还没有提交”
        return out

    @app.post("/review/v0/map-versions/{version_id}/submit", **_resp("POST /review/v0/map-versions/{version_id}/submit"))
    async def submit(version_id: uuid.UUID, body: SubmitBody, request: Request):
        at = await state["review"].submit_version(request.state.staff, version_id, body.expected_digest)
        return {"submitted_at": at.isoformat()}

    @app.post("/review/v0/map-versions/{version_id}/sign", **_resp("POST /review/v0/map-versions/{version_id}/sign"))
    async def sign(version_id: uuid.UUID, body: SignBody, request: Request):
        rid = await state["review"].sign_version(request.state.staff, version_id, body.decision, body.basis_code, body.expected_digest)
        return {"review_id": str(rid)}

    @app.post("/review/v0/map-changes/{change_id}/sign", **_resp("POST /review/v0/map-changes/{change_id}/sign"))
    async def sign_change(change_id: uuid.UUID, body: ChangeSignBody, request: Request):
        return {"status": await state["review"].sign_change(request.state.staff, change_id, body.decision, body.expected_digest)}

    @app.post("/review/v0/map-versions/{version_id}/publish", **_resp("POST /review/v0/map-versions/{version_id}/publish"))
    async def publish(version_id: uuid.UUID, body: PublishBody, request: Request):
        at = await state["review"].publish(request.state.staff, version_id, body.expected_digest)
        return {"published_at": at.isoformat()}

    @app.post("/review/v0/map-versions/{version_id}/retire", **_resp("POST /review/v0/map-versions/{version_id}/retire"))
    async def retire(version_id: uuid.UUID, body: RetireBody, request: Request):
        await state["review"].retire(request.state.staff, version_id, body.basis_code)
        return {"status": "retired"}

    # ---------- 统一复核队列（冲刺 2-G） ----------
    @app.get("/review/v0/queue", **_resp("GET /review/v0/queue"))
    async def queue(request: Request, subject: str | None = None, status: str | None = None, reason: str | None = None,
                    limit: int = 50, before: datetime | None = None, before_id: uuid.UUID | None = None):
        if subject is not None:
            _subject(subject)
        if (status is not None and status not in QUEUE_STATUSES) or (reason is not None and reason not in QUEUE_REASONS) \
                or not 1 <= limit <= 200 or (before_id is not None and before is None):
            raise ReviewError(422, "INVALID_PARAMETER")
        if before is not None and before.tzinfo is None:  # 不带时区的时间会被当成 UTC（安全审查 N3）
            raise ReviewError(422, "INVALID_PARAMETER", "before 必须带时区")
        items = await state["review"].queue(request.state.staff, subject, status, reason, limit, before, before_id)
        # 游标是 (创建时间, id)：同一刻批量进队的任务不会被跳过（安全审查 S2）
        nxt = {"before": items[-1]["created_at"], "before_id": items[-1]["id"]} if len(items) == limit else None
        return {"items": items, "next": nxt}

    @app.get("/review/v0/queue/resolution-codes", **_resp("GET /review/v0/queue/resolution-codes"))
    async def resolution_codes(request: Request):
        return {"items": await state["review"].resolution_codes(request.state.staff)}

    @app.get("/review/v0/queue/regrade-reasons", **_resp("GET /review/v0/queue/regrade-reasons"))
    async def regrade_reasons(request: Request):
        # 改判原因码白名单（迁移 0066 的 platform.review_regrade_reason）；未执行 0066 时 503 REGRADE_UNAVAILABLE
        return {"items": await state["review"].regrade_reasons(request.state.staff)}

    @app.get("/review/v0/queue/{task_id}", **_resp("GET /review/v0/queue/{task_id}"))
    async def queue_task(task_id: uuid.UUID, request: Request):
        return await state["review"].task_detail(request.state.staff, task_id)

    @app.get("/review/v0/queue/{task_id}/answer", **_resp("GET /review/v0/queue/{task_id}/answer"))
    async def task_answer(task_id: uuid.UUID, request: Request, response: Response):
        # 查看作答原文（specs/review-answer-view PR 2）：每次调用库里都记一行查看审计；不缓存，原文不进日志
        response.headers["Cache-Control"] = "no-store"
        return await state["review"].task_answer(request.state.staff, task_id)

    @app.post("/review/v0/queue/{task_id}/take", **_resp("POST /review/v0/queue/{task_id}/take"))
    async def take(task_id: uuid.UUID, request: Request):
        await state["review"].take_task(request.state.staff, task_id)
        return {"status": "in_progress"}

    @app.post("/review/v0/queue/{task_id}/release", **_resp("POST /review/v0/queue/{task_id}/release"))
    async def release(task_id: uuid.UUID, request: Request):
        await state["review"].release_task(request.state.staff, task_id)
        return {"status": "open"}

    @app.post("/review/v0/queue/{task_id}/resolve", **_resp("POST /review/v0/queue/{task_id}/resolve"))
    async def resolve_task(task_id: uuid.UUID, body: ResolveBody, request: Request):
        await state["review"].resolve_task(request.state.staff, task_id, body.resolution_code)
        return {"status": "resolved"}

    @app.post("/review/v0/queue/{task_id}/regrade", **_resp("POST /review/v0/queue/{task_id}/regrade"))
    async def regrade_task(task_id: uuid.UUID, body: RegradeBody, request: Request):
        # 改判结案（specs/review-regrade PR 3）：库函数同一事务写改判记录并以 regrade_required 结案；
        # 改判后的判分由学习服务的 review-replace 写（PR 2），这里不写判分
        await state["review"].regrade_task(request.state.staff, task_id, body.verdict, Decimal(str(body.score_total)), body.reason_code)
        return {"status": "resolved"}

    # ---------- 编译页面（冲刺 3）：只读，列待审合并请求与对账状态，链接到托管平台网页 ----------
    @app.get("/review/v0/pages", **_resp("GET /review/v0/pages"))
    async def pages_list():
        return await service.pages_view(state["kge"], state["pages"])

    @app.post("/review/v0/pages/sign", **_resp("POST /review/v0/pages/sign"))
    async def sign_page(body: PageSignBody, request: Request):
        """页面签字入口（PR A 待人确认 1 的默认：审核人在审核台逐个签）：只能签托管平台导出里某个合并请求的头提交，
        风险取合并请求上的标注；同一账号对同一页面同一提交只能签一次（库函数核对）。"""
        mr = service.page_head(state["pages"], body.page_id, body.page_commit)
        service.check_not_author(state["pages"], mr, request.state.staff)  # 提交方不能自签；作者判不出时从严拒绝
        rid = await state["review"].sign_page(request.state.staff, body.page_id, body.page_commit, body.decision, mr.risk, MR_REVIEW_BASIS)
        return {"review_id": str(rid), "risk_level": mr.risk}

    # ---------- 低风险合并窗口的事后抽检（冲刺 4，spec 第 2 节）：固定种子抽样，结果记页面审核记录（依据 spot_check） ----------
    @app.get("/review/v0/spot-checks", **_resp("GET /review/v0/spot-checks"))
    async def spot_checks(day: dt.date | None = None):
        today = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()
        d = day or today
        if d > today:
            raise ReviewError(422, "INVALID_PARAMETER", "不能抽检将来的日期")
        return await service.spot_check_view(state["kge"], state["pages"], state["spot"], d)

    @app.post("/review/v0/spot-checks/sign", **_resp("POST /review/v0/spot-checks/sign"))
    async def spot_check_sign(body: PageSignBody, request: Request):
        mr = service.spot_check_target(state["pages"], body.page_id, body.page_commit)
        service.check_not_author(state["pages"], mr, request.state.staff)  # 提交方不能抽检自己的合并
        rid = await state["review"].sign_page(request.state.staff, body.page_id, body.page_commit, body.decision, "low", SPOT_CHECK_BASIS)
        return {"review_id": str(rid)}

    # ---------- 内容版本与题目准入（冲刺 4，spec 第 7 节；迁移 0039、0042） ----------
    @app.get("/review/v0/content-versions", **_resp("GET /review/v0/content-versions"))
    async def content_versions(subject: str):
        return await service.content_versions_view(state["kge"], _subject(subject))

    @app.get("/review/v0/content-versions/{cv}/diff", **_resp("GET /review/v0/content-versions/{cv}/diff"))
    async def content_diff(cv: uuid.UUID, request: Request):
        staff = request.state.staff
        subs = await state["review"].submitters(staff, "content_version", cv)
        return await service.content_view(state["kge"], cv, subs, staff)

    @app.post("/review/v0/content-versions/{cv}/submit", **_resp("POST /review/v0/content-versions/{cv}/submit"))
    async def content_submit(cv: uuid.UUID, body: SubmitBody, request: Request):
        at = await state["review"].submit_content_version(request.state.staff, cv, body.expected_digest)
        return {"submitted_at": at.isoformat()}

    @app.post("/review/v0/content-versions/{cv}/sign", **_resp("POST /review/v0/content-versions/{cv}/sign"))
    async def content_sign(cv: uuid.UUID, body: SignBody, request: Request):
        rid = await state["review"].sign_content_version(request.state.staff, cv, body.decision, body.basis_code, body.expected_digest)
        return {"review_id": str(rid)}

    @app.post("/review/v0/content-versions/{cv}/publish", **_resp("POST /review/v0/content-versions/{cv}/publish"))
    async def content_publish(cv: uuid.UUID, body: PublishBody, request: Request):
        at = await state["review"].publish_content_version(request.state.staff, cv, body.expected_digest)
        return {"published_at": at.isoformat()}

    @app.post("/review/v0/content-versions/{cv}/retire", **_resp("POST /review/v0/content-versions/{cv}/retire"))
    async def content_retire(cv: uuid.UUID, body: RetireBody, request: Request):
        await state["review"].retire_content_version(request.state.staff, cv, body.basis_code)
        return {"status": "retired"}

    @app.post("/review/v0/admission/sign", **_resp("POST /review/v0/admission/sign"))
    async def admission_sign(body: AdmissionSignBody, request: Request):
        rid = await state["review"].sign_admission(request.state.staff, body.model_dump())
        return {"review_id": str(rid)}

    @app.post("/review/v0/admission/sign-batch", **_resp("POST /review/v0/admission/sign-batch"))
    async def admission_sign_batch(body: AdmissionSignBatchBody, request: Request):
        ids = await state["review"].sign_admission_batch(request.state.staff, body.model_dump())
        return {"review_ids": [str(i) for i in ids]}

    @app.post("/review/v0/admission/apply", **_resp("POST /review/v0/admission/apply"))
    async def admission_apply(body: AdmissionApplyBody, request: Request):
        """执行准入变化（platform.change_admission）。之后的掌握重算由学习服务按执行记录做（KGE-04 learning.mastery.recompute.recompute_item）：
        审核台的两个库身份都不能写个人层，所以这里不直接重算，只返回重算的起点；学习服务以
        `python -m learning.jobs admission-recompute --since <recompute_since>` 读 platform.admission_change_log 逐题重算。"""
        n, since = await state["review"].change_admission(request.state.staff, list(body.review_ids))
        return {"applied": n, "recompute_since": since.isoformat(),
                "recompute": "python -m learning.jobs admission-recompute --since " + since.isoformat()}

    # ---------- 考情政策线（冲刺 4，spec 第 8 节；迁移 0041） ----------
    @app.get("/review/v0/policy", **_resp("GET /review/v0/policy"))
    async def policy_list(city: str | None = None):
        if city is not None and not re.fullmatch(CITY, city):
            raise ReviewError(422, "INVALID_PARAMETER", "城市编码格式不对")
        return await service.policy_list_view(state["kge"], city)

    @app.get("/review/v0/policy/schemes/{scheme}", **_resp("GET /review/v0/policy/schemes/{scheme}"))
    async def policy_scheme(scheme: uuid.UUID):
        return await service.policy_view(state["kge"], scheme)

    @app.post("/review/v0/policy/schemes/{scheme}/sign", **_resp("POST /review/v0/policy/schemes/{scheme}/sign"))
    async def policy_scheme_sign(scheme: uuid.UUID, body: ChangeSignBody, request: Request):
        return {"approvals": await state["review"].sign_scheme(request.state.staff, scheme, body.decision, body.expected_digest)}

    @app.post("/review/v0/policy/schemes/{scheme}/publish", **_resp("POST /review/v0/policy/schemes/{scheme}/publish"))
    async def policy_scheme_publish(scheme: uuid.UUID, body: PublishBody, request: Request):
        at = await state["review"].publish_scheme(request.state.staff, scheme, body.expected_digest)
        return {"published_at": at.isoformat()}

    @app.post("/review/v0/policy/records/{object_id}/sign", **_resp("POST /review/v0/policy/records/{object_id}/sign"))
    async def policy_record_sign(object_id: uuid.UUID, body: RecordSignBody, request: Request):
        st = await state["review"].sign_record(request.state.staff, body.object_type, object_id, body.decision, body.expected_digest)
        return {"status": st}

    # ---------- 官方来源清单（specs/policy-decisions-v0.9.1 第 4 节，迁移 0048）：列表、新增（或重新启用）、下线 ----------
    # 只给有 staff 权限 policy_source_admin 的账号（由 DBA 授予）：没有权限的 staff 三个接口都是 403 SOURCE_ADMIN_REQUIRED。
    # 新增与下线经库函数 policy.add_source_domain / retire_source_domain（再核对 active staff 与权限、规范化主机名、写操作记录）；
    # 清单行只下线不删除。说明（发布机关）写进公共层，不得填个人信息。
    async def _source_admin(request: Request) -> uuid.UUID:
        staff = request.state.staff
        if not await state["review"].is_source_admin(staff):
            raise ReviewError(403, "SOURCE_ADMIN_REQUIRED")
        return staff

    @app.get("/review/v0/policy/sources", **_resp("GET /review/v0/policy/sources"))
    async def policy_sources(request: Request):
        await _source_admin(request)
        from .snapshot import norm
        return {"items": norm(await state["kge"].source_domains())}

    @app.post("/review/v0/policy/sources", **_resp("POST /review/v0/policy/sources"))
    async def policy_source_add(body: SourceAddBody, request: Request):
        staff = await _source_admin(request)
        note = body.note.strip()
        if not note or note_has_forbidden(body.note):
            raise ReviewError(422, "INVALID_PARAMETER", NOTE_INVALID)
        host = await state["review"].add_source_domain(staff, body.host, note)
        return {"host": host, "status": "active"}

    @app.post("/review/v0/policy/sources/retire", **_resp("POST /review/v0/policy/sources/retire"))
    async def policy_source_retire(body: SourceRetireBody, request: Request):
        staff = await _source_admin(request)
        host = await state["review"].retire_source_domain(staff, body.host)
        return {"host": host, "status": "retired"}

    @app.get("/review/v0/records", **_resp("GET /review/v0/records"))
    async def records(subject: str):
        return {"items": await service.version_record(state["kge"], _subject(subject))}

    # ---------- KGE-06 封测周修订支持（specs/kge06-weekly-revision）：开关默认关，关着不注册 ----------
    if "revision_preflight" in enabled:
        @app.get("/review/v0/map-versions/{version_id}/preflight", **_resp("GET /review/v0/map-versions/{version_id}/preflight"))
        async def preflight(version_id: uuid.UUID, request: Request):
            """修订发布预检：结构性 / 非结构性、应升的版本号段、要几人签、版本号是否合发布规则。只给建议，不签字、不发布。"""
            subs = await state["review"].submitters(request.state.staff, "map_version", version_id)
            return await service.preflight_view(state["kge"], version_id, subs)

    if "tag_worklist" in enabled:
        @app.get("/review/v0/tag-candidates", **_resp("GET /review/v0/tag-candidates"))
        async def tag_candidates(subject: str, map_version_id: uuid.UUID | None = None, limit: int = 50,
                                 after_confidence: Decimal | None = None, after_id: uuid.UUID | None = None):
            """低置信工作单：待处理的打标候选（经知识服务身份读，0024 授权），置信度升序、游标翻页。"""
            if not 1 <= limit <= service.WORKLIST_MAX or (after_confidence is None) != (after_id is None) \
                    or (after_confidence is not None
                        and (not after_confidence.is_finite() or not Decimal(0) <= after_confidence <= Decimal(1))):
                raise ReviewError(422, "INVALID_PARAMETER")
            after = (after_confidence, after_id) if after_id is not None else None
            return await service.worklist_view(state["kge"], _subject(subject), map_version_id, limit, after)

        @app.post("/review/v0/tag-candidates/{candidate_id}/decide", **_resp("POST /review/v0/tag-candidates/{candidate_id}/decide"))
        async def tag_decide(candidate_id: uuid.UUID, body: TagDecideBody, request: Request):
            """接受 / 驳回 / 改标。结论只经签字身份调 kge.decide_tag_candidate（库里核对 active staff，处理人记进
            platform.tag_candidate_signoff）；改标先经知识服务身份核对两条候选同版本同题同角色、都待处理。"""
            staff = request.state.staff
            if body.decision == "relabel":
                if body.target_id is None:
                    raise ReviewError(422, "INVALID_PARAMETER", "改标要指定换成哪一条候选")
                service.check_relabel(await state["kge"].tag_candidate(candidate_id), await state["kge"].tag_candidate(body.target_id))
                status = await state["review"].relabel_tag(staff, candidate_id, body.target_id)
            else:
                if body.target_id is not None:
                    raise ReviewError(422, "INVALID_PARAMETER", "只有改标才指定目标候选")
                status = await state["review"].decide_tag(staff, candidate_id, "accepted" if body.decision == "accept" else "rejected")
            return {"status": status, "decision": body.decision, "decided_by": str(staff)}

    # ---------- 转介跟进（specs/t6-referral-record，迁移 0095）：没有开关——记录一直在写，页面不能藏着；库函数不存在时 503 ----------
    @app.get("/review/v0/referrals/overview", **_resp("GET /review/v0/referrals/overview"))
    async def referral_overview(request: Request):
        """在职教研都能看的汇总：没跟进与没领取的条数、最早时间、指定了几个跟进人；不含学生。"""
        return await state["review"].referral_overview(request.state.staff)

    @app.get("/review/v0/referrals", **_resp("GET /review/v0/referrals"))
    async def referral_list(request: Request):
        """没跟进完的转介记录（最早的在前，至多 200 条）：只给有跟进权限的在职教研；学生只给不透明指针。"""
        return {"items": await state["review"].referral_list(request.state.staff)}

    @app.post("/review/v0/referrals/{referral_id}/take", **_resp("POST /review/v0/referrals/{referral_id}/take"))
    async def referral_take(referral_id: uuid.UUID, request: Request, response: Response):
        """领取（别人领取的可以接手，自己领取的可以再看）：这一次响应里给学生 ID，库里记下领取人与看过的人；不缓存。"""
        response.headers["Cache-Control"] = "no-store"
        return await state["review"].take_referral(request.state.staff, referral_id)

    @app.post("/review/v0/referrals/{referral_id}/contact", **_resp("POST /review/v0/referrals/{referral_id}/contact"))
    async def referral_contact(referral_id: uuid.UUID, request: Request, response: Response):
        """监护人手机号（迁移 0096）：只给当前领取人、只在没跟进完时；每看一次库里记一条；不缓存。没有有效绑定时是空列表。"""
        response.headers["Cache-Control"] = "no-store"
        return await state["review"].referral_contact(request.state.staff, referral_id)

    @app.post("/review/v0/referrals/{referral_id}/resolve", **_resp("POST /review/v0/referrals/{referral_id}/resolve"))
    async def referral_resolve(referral_id: uuid.UUID, body: ReferralResolveBody, request: Request):
        """标记跟进结果：只有当前领取人能标记，标记后不能改（库函数核对）。"""
        await state["review"].resolve_referral(request.state.staff, referral_id, body.outcome)
        return {"status": "resolved"}

    # ---------- LT-06 内部成员测试运营（specs/launch-lt06-internal-test-ops）：开关默认关，关着不注册（依赖迁移 0059） ----------
    if internal_on:
        @app.get("/review/v0/feedback", **_resp("GET /review/v0/feedback"))
        async def feedback_list(request: Request, status: str | None = None, limit: int = 50,
                                before: datetime | None = None, before_id: uuid.UUID | None = None):
            """反馈只读列表：新到旧、(创建时间, id) 游标翻页；学生只给不透明指针。反馈文本只回给页面，不进日志与指标。"""
            if (status is not None and status not in FEEDBACK_STATUSES) or not 1 <= limit <= 200 \
                    or (before_id is not None and before is None):
                raise ReviewError(422, "INVALID_PARAMETER")
            if before is not None and before.tzinfo is None:
                raise ReviewError(422, "INVALID_PARAMETER", "before 必须带时区")
            items = await state["review"].feedback_list(request.state.staff, status, limit, before, before_id)
            nxt = {"before": items[-1]["created_at"], "before_id": items[-1]["id"]} if len(items) == limit else None
            return {"items": items, "next": nxt}

        @app.post("/review/v0/feedback/{feedback_id}/status", **_resp("POST /review/v0/feedback/{feedback_id}/status"))
        async def feedback_status(feedback_id: uuid.UUID, body: FeedbackStatusBody, request: Request):
            """只改状态（new / triaged / closed）；库函数核对 active staff，记改的人与时间。"""
            return {"status": await state["review"].feedback_set_status(request.state.staff, feedback_id, body.status)}

        @app.get("/review/v0/internal-test/exits", **_resp("GET /review/v0/internal-test/exits"))
        async def internal_test_exits(request: Request, limit: int = 100):
            """退出测试的档案：退出时间、撤回的同意类型、同意是否仍有效、删除请求状态（学生只给不透明指针）。"""
            if not 1 <= limit <= 500:
                raise ReviewError(422, "INVALID_PARAMETER")
            return {"items": await state["review"].internal_test_exits(request.state.staff, limit)}

    return app
