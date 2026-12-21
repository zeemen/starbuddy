"""配置：全部来自环境变量，不写进仓库（做法同 services/knowledge/knowledge/service/config.py）。

只允许开发、测试与 staging 环境（CLAUDE.md 规则 9：不接触生产）。pilot 与生产的部署配置由人决定。
  INSIGHT_ENV                    dev | test | staging（staging：LT-01 决定记录第 1 条；合成占位配置照旧只允许 test，staging 须配签字配置；
                                 INSIGHT_HOST 只收 127.0.0.1 或内网 IPv4，INSIGHT_LEARNING_URL 另收内网 IPv4 的 http）
  INSIGHT_DATABASE_URL           asyncpg 连接串；登录角色只继承 starbuddy_insight（迁移 0010），不能是超级用户、不能有 BYPASSRLS、
                                 CREATEROLE、CREATEDB，不能继承其他应用角色或 pg_ 预置角色（启动时断言，不满足即拒绝启动）
  INSIGHT_TOKEN_BFF              BFF → 洞察服务的服务间令牌（≥ 32 字符）
  INSIGHT_TOKEN_ORCHESTRATOR     编排层 → 洞察服务
                                 两个令牌至少配一个、各不相同；令牌决定 caller（契约 InsightContext.caller 的两个取值），
                                 学生与家长没有令牌，只能经 BFF 按档案授权后间接访问（规则 5）
  INSIGHT_POLICY                 判断策略配置（JSON；缺省 config/claims.synthetic.json，合成占位只允许 test 环境）
  INSIGHT_REPORT_CHECK           首份报告一致性检查词表（缺省 config/report-check.synthetic.json，合成占位只允许 test 环境）
  INSIGHT_SIE03                  SIE-03 配置：异议、预测与对账、触发规则参数与占位文案（缺省 config/sie03.synthetic.json，合成占位只允许 test）
  INSIGHT_LEARNING_URL           学习服务地址（https 或本机回环，staging 另收内网 IPv4 的 http；口径见 learning_endpoint，insight.jobs 共用）：
                                 “我其实会”的验证任务经学习服务 POST /internal/v1/verification 建，周报前的学情档案页编译调 profile-page/ensure
  INSIGHT_LEARNING_TOKEN         洞察服务 → 学习服务验证任务接口的令牌（≥ 32 字符；学习服务侧 LEARNING_INSIGHT_CLIENT_TOKEN），与调用方令牌各不相同。
                                 两个都设才启用真实验证任务；只设一个拒绝启动。非 test 环境不设 = i_know 回 501；test 环境用接口桩
  INSIGHT_MONTHLY_PLAN           月度计划配置（PLT-14 第 2 步；JSON；缺省 config/monthly-plan.synthetic.json，合成占位只允许 test 环境）
                                 staging 下它同时是月度计划的开关（LT-01 决定记录第 9 条）：不设 = 不加载配置与模板库、生成接口回 501；
                                 设了照旧启动即校验（未签字拒绝启动）。dev / test 恒加载（行为不变）
  INSIGHT_MONTHLY_TEMPLATES      月度计划模板库（YAML；缺省 templates/monthly_plan.v0.yaml，未签字只允许 test 环境）
  INSIGHT_HOST                   监听地址，缺省 127.0.0.1；不接受 0.0.0.0、:: 等通配地址（只在服务内网监听，由平台侧网关转发）
  INSIGHT_PORT                   缺省 8791（契约 servers）
  INSIGHT_METRICS_PORT           指标监听端口（LT-05）：同一地址上只服务 GET /metrics；staging 缺省 9791，dev / test 只在设了时起；
                                 不能与 INSIGHT_PORT 相同（业务端口上的 /metrics 一律 404）
  INSIGHT_EXTRA_HOST             仅 staging：Host 允许列表另收的一个 RFC 1918 IPv4 字面量（k8s 里填本服务 Service 的 clusterIP；LT-03）
staging 下 INSIGHT_DATABASE_URL 必须带 sslmode=verify-full&sslrootcert=/run/rds-ca/ca.pem（CA 文件须存在），建池前核对（LT-03）。
"""
from __future__ import annotations

import ipaddress
import os
import re
import socket
from dataclasses import dataclass, field
from pathlib import Path

from ..monthly import TEMPLATE_PATH
from ..policy import CONFIG_DIR

ALLOWED_ENVS = ("dev", "test")
# LT-01 决定记录第 1 条：服务与调度器子命令另收 staging。staging 下合成占位配置照旧被各加载器拒绝（只允许 test），
# 监听地址与学习服务地址只收回环或内网 IPv4 字面量；pilot / 生产仍拒绝
STAGING = "staging"
SERVICE_ENVS = ALLOWED_ENVS + (STAGING,)
CALLERS = ("bff", "orchestrator")
_PRIVATE_V4 = tuple(ipaddress.IPv4Network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"))


def private_ipv4(host: str) -> bool:
    """RFC 1918 的 IPv4 字面量（点分十进制、不带前导零；主机名与旧式写法一律 False）"""
    try:
        ip = ipaddress.IPv4Address(host)
    except ValueError:
        return False
    return str(ip) == host and any(ip in n for n in _PRIVATE_V4)


class LearningEndpointError(RuntimeError):
    """INSIGHT_LEARNING_URL / INSIGHT_LEARNING_TOKEN 不合规（服务拒绝启动；insight.jobs 退出码 2）"""


_LEARNING_LOOPBACK = frozenset({"127.0.0.1", "localhost", "[::1]"})
# 主机部分：方括号 IPv6 字面量或 [A-Za-z0-9.-]；端口 1–5 位数字（范围另核 1–65535）。netloc 整段必须是这个形状：没有 userinfo（@）
_LEARNING_NETLOC = re.compile(r"(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?")
_LEARNING_BAD_CHARS = re.compile(r"[\s\x00-\x1f\x7f?#@\\]")


def learning_url_ok(url: str, env: str) -> bool:
    """INSIGHT_LEARNING_URL 的形状（安全审查 S1、S5）：urlsplit 严格核对，https 与 http 走同一套——
    整串没有空白、控制字符、?、#、@、反斜杠；scheme 只能是小写 https，或小写 http 且主机是本机回环（staging 另收 RFC 1918 内网 IPv4 字面量）；
    没有 userinfo；path 只能为空或 /，query、fragment 为空；主机不能为空；端口不写或在 1–65535。https 的主机不设白名单（待人确认）"""
    from urllib.parse import urlsplit
    if _LEARNING_BAD_CHARS.search(url):
        return False
    try:
        u = urlsplit(url)
        port = u.port
    except ValueError:
        return False
    if u.username is not None or u.password is not None or "@" in u.netloc:
        return False
    if u.path not in ("", "/") or u.query or u.fragment or not u.hostname:
        return False
    m = _LEARNING_NETLOC.fullmatch(u.netloc)
    if m is None or (m.group(2) is not None and (port is None or not 1 <= port <= 65535)):
        return False
    host = m.group(1)
    if url.startswith("https://") and u.scheme == "https":
        return True
    if not (url.startswith("http://") and u.scheme == "http"):
        return False
    staging_private = env == STAGING and private_ipv4(host)
    return host in _LEARNING_LOOPBACK or staging_private


def learning_endpoint(url: str | None, token: str | None, env: str) -> tuple[str, str] | None:
    """学习服务地址与令牌的唯一口径（specs/profile-page-weekly-compile 第二节 3）：服务配置（Settings.from_env）与
    insight.jobs 的 weekly（档案页编译）、disputes（撤练习）共用，不另写一套。
    - 两个变量同设同不设：都不设返回 None（不调学习服务）；只设一个拒绝；
    - 令牌至少 32 字符；
    - 地址形状见 learning_url_ok：https，或本机回环的 http（127.0.0.1、localhost、[::1]），staging 另收 RFC 1918 内网 IPv4 字面量的 http
      （LT-01 决定记录第 1 条）；都不许带 userinfo、路径、查询与片段，端口 1–65535。
    返回 (去掉末尾 / 的地址, 令牌)。报错只说哪个变量不合规，不带变量的值"""
    url, token = url or "", token or ""
    if bool(url) != bool(token):
        raise LearningEndpointError("INSIGHT_LEARNING_URL 与 INSIGHT_LEARNING_TOKEN 必须同时设置或同时不设")
    if not url:
        return None
    if len(token) < 32:
        raise LearningEndpointError("INSIGHT_LEARNING_TOKEN 少于 32 个字符")
    if not learning_url_ok(url, env):
        raise LearningEndpointError("INSIGHT_LEARNING_URL 必须是 https，或本机回环地址（staging 另收内网 IPv4）；不能带用户信息、路径、查询或片段")
    return url.rstrip("/"), token


# 连库 TLS（LT-03 决定记录（续）第 6 条；与 learning/netpolicy.py 同一口径，deploy/tests/test_health_shared.py 核对一致）
RDS_CA_PATH = "/run/rds-ca/ca.pem"


def db_tls_ok(url: str) -> bool:
    """sslmode 恰好一个且为 verify-full、sslrootcert 恰好一个且等于 RDS_CA_PATH，且这个文件存在"""
    from urllib.parse import parse_qs, urlsplit
    try:
        u = urlsplit(url)
        q = parse_qs(u.query, keep_blank_values=True)
    except ValueError:
        return False
    return (u.scheme in ("postgres", "postgresql") and q.get("sslmode") == ["verify-full"]
            and q.get("sslrootcert") == [RDS_CA_PATH] and os.path.isfile(RDS_CA_PATH))


def check_db_tls(url: str, env: str) -> None:
    if env == STAGING and not db_tls_ok(url):
        raise RuntimeError(f"INSIGHT_DATABASE_URL：staging 的连库串必须带 sslmode=verify-full&sslrootcert={RDS_CA_PATH}（且该 CA 文件存在）")


def parse_extra_host(raw: str | None, env: str) -> str | None:
    """INSIGHT_EXTRA_HOST（LT-03 契约审查阻断 2）：仅 staging；只收一个 RFC 1918 IPv4 字面量（k8s 里是本服务 Service 的 clusterIP，
    调用方经它访问时 Host 头就是它）；不设 = 只认监听地址"""
    if raw is None or raw == "":
        return None
    if env != STAGING:
        raise RuntimeError("INSIGHT_EXTRA_HOST 只有 staging 能设")
    if not private_ipv4(raw):
        raise RuntimeError("INSIGHT_EXTRA_HOST 只收一个 RFC 1918 内网 IPv4 字面量")
    return raw


def check_staging_host(host: str) -> str:
    """staging 的监听地址：127.0.0.1 或内网 IPv4 字面量（不收主机名、公网与通配地址）"""
    if host != DEFAULT_HOST and not private_ipv4(host):
        raise RuntimeError("INSIGHT_HOST 在 staging 只能是 127.0.0.1 或内网 IPv4 地址（RFC 1918）")
    return host
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8791
DEFAULT_METRICS_PORT = 9791  # LT-05：staging 的指标监听缺省端口（env-inventory 登记）
_WILDCARD = {"", "*", "0.0.0.0", "::", "[::]", "0:0:0:0:0:0:0:0"}


def _resolved(h: str) -> list[ipaddress.IPv4Address | ipaddress.IPv6Address]:
    """把监听地址解析成 IP：IP 字面量直接取；IPv4 旧式写法（"0"、"0x0" 等）按 inet_aton 取；主机名经 getaddrinfo"""
    bare = h[1:-1] if h.startswith("[") and h.endswith("]") else h
    try:
        return [ipaddress.ip_address(bare)]
    except ValueError:
        pass
    try:
        return [ipaddress.IPv4Address(socket.inet_aton(bare))]
    except OSError:
        pass
    try:
        infos = socket.getaddrinfo(bare, None, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError):
        raise RuntimeError("INSIGHT_HOST 无法解析：请配置具体地址") from None
    return [ipaddress.ip_address(str(info[4][0]).split("%", 1)[0]) for info in infos]


def check_host(host: str) -> str:
    """监听地址只能是具体地址；通配地址（含解析后是 0.0.0.0 / :: 的写法）一律拒绝"""
    h = host.strip()
    if h.lower() in _WILDCARD:
        raise RuntimeError("INSIGHT_HOST 不能是通配地址（0.0.0.0、:: 等）：只在服务内网监听，请配置具体地址")
    ips = _resolved(h)
    if not ips or any(ip.is_unspecified for ip in ips):
        raise RuntimeError("INSIGHT_HOST 不能是通配地址（解析结果是 0.0.0.0 或 ::）")
    return h


@dataclass(frozen=True)
class Settings:
    env: str
    database_url: str
    tokens: dict[str, str] = field(default_factory=dict)  # caller → 令牌
    policy_path: Path = CONFIG_DIR / "claims.synthetic.json"
    report_check_path: Path = CONFIG_DIR / "report-check.synthetic.json"
    sie03_path: Path = CONFIG_DIR / "sie03.synthetic.json"
    monthly_path: Path = CONFIG_DIR / "monthly-plan.synthetic.json"
    monthly_templates_path: Path = TEMPLATE_PATH
    host: str = DEFAULT_HOST
    port: int = DEFAULT_PORT
    learning: tuple[str, str] | None = None  # (学习服务地址, 验证任务接口令牌)；KGE-04 第二步 PR 3
    # 月度计划开关（LT-01 决定记录第 9 条）：dev / test 恒开（行为不变）；staging 只有显式设了 INSIGHT_MONTHLY_PLAN 才开
    monthly_enabled: bool = True
    extra_host: str | None = None  # LT-03：staging 另收的 Host（Service clusterIP）
    metrics_port: int | None = None  # LT-05：指标监听端口（None = 不起）

    @staticmethod
    def from_env(environ: dict[str, str] | None = None) -> "Settings":
        e = dict(os.environ if environ is None else environ)
        env = e.get("INSIGHT_ENV", "")
        if env not in SERVICE_ENVS:
            raise RuntimeError(f"INSIGHT_ENV 必须是 {SERVICE_ENVS} 之一；本服务不连接 pilot 或生产环境")
        marked = e.get("STARBUDDY_IMAGE_ENV")  # 镜像固化的环境标记（LT-01 安全审查 S10）：设了就必须与运行环境一致
        if marked is not None and marked != env:
            raise RuntimeError(f"镜像环境标记是 {marked}，运行环境却是 {env}：拒绝启动（STARBUDDY_IMAGE_ENV）")
        if env == STAGING and e.get("INSIGHT_CONTRACT_DIR"):
            raise RuntimeError("INSIGHT_CONTRACT_DIR 只给测试换契约目录：staging 拒绝启动（LT-01 契约审查 8）")
        database_url = e.get("INSIGHT_DATABASE_URL", "")
        if not database_url:
            raise RuntimeError("缺少 INSIGHT_DATABASE_URL")
        tokens: dict[str, str] = {}
        for caller in CALLERS:
            tok = e.get(f"INSIGHT_TOKEN_{caller.upper()}")
            if tok is None:
                continue
            if len(tok) < 32:
                raise RuntimeError(f"INSIGHT_TOKEN_{caller.upper()} 少于 32 个字符")
            tokens[caller] = tok
        if not tokens:
            raise RuntimeError("至少要配置一个调用方令牌（INSIGHT_TOKEN_BFF / _ORCHESTRATOR）")
        if len(set(tokens.values())) != len(tokens):
            raise RuntimeError("各调用方的令牌必须各不相同")
        learning = learning_endpoint(e.get("INSIGHT_LEARNING_URL"), e.get("INSIGHT_LEARNING_TOKEN"), env)
        if learning is not None and learning[1] in tokens.values():  # 服务独有的核对：命令行没有调用方令牌
            raise LearningEndpointError("INSIGHT_LEARNING_TOKEN 不能与调用方令牌相同")
        port_raw = e.get("INSIGHT_PORT", str(DEFAULT_PORT))
        if not port_raw.isdigit() or not 0 < int(port_raw) < 65536:
            raise RuntimeError("INSIGHT_PORT 不合法")
        host = check_host(e.get("INSIGHT_HOST", DEFAULT_HOST))
        if env == STAGING:
            check_staging_host(host)
        from .obs import metrics_port  # noqa: PLC0415
        mport = metrics_port(e.get("INSIGHT_METRICS_PORT"), env, DEFAULT_METRICS_PORT, "INSIGHT_METRICS_PORT", int(port_raw))
        return Settings(env=env, database_url=database_url, tokens=tokens, metrics_port=mport,
                        policy_path=Path(e.get("INSIGHT_POLICY") or CONFIG_DIR / "claims.synthetic.json"),
                        report_check_path=Path(e.get("INSIGHT_REPORT_CHECK") or CONFIG_DIR / "report-check.synthetic.json"),
                        sie03_path=Path(e.get("INSIGHT_SIE03") or CONFIG_DIR / "sie03.synthetic.json"),
                        monthly_path=Path(e.get("INSIGHT_MONTHLY_PLAN") or CONFIG_DIR / "monthly-plan.synthetic.json"),
                        monthly_templates_path=Path(e.get("INSIGHT_MONTHLY_TEMPLATES") or TEMPLATE_PATH),
                        host=host, port=int(port_raw), learning=learning,
                        monthly_enabled=env in ALLOWED_ENVS or bool(e.get("INSIGHT_MONTHLY_PLAN")),
                        extra_host=parse_extra_host(e.get("INSIGHT_EXTRA_HOST"), env))
