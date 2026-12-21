#!/usr/bin/env python3
"""员工 TOTP 注册助手（审核台 staff 凭据，specs/staff-totp-enroll-helper，方案 A）。

只在执行人本机运行：生成 TOTP 密钥，在终端给教研的验证器 App 显示 base32 密钥、otpauth:// 链接与（装了 qrcode 时）字符画二维码，
并写出一份权限 0600 的 psql 脚本；SQL 由人自己在 staging 执行。助手不连接任何数据库、不写日志、不读取任何真实凭据。

  new    --login <登录名> --account <staff 账号 UUID> --out <脚本路径> [--force] [--allow-non-tty]
  reset  --account <staff 账号 UUID> [--login <登录名>] --out <脚本路径> [--force] [--allow-non-tty]
  check  --script <脚本路径>          输入 App 上当前的 6 位码，只回答“一致 / 不一致”（建议先核对再执行 SQL）
  shred  --script <脚本路径>          覆写后删除脚本（SQL 执行完之后）

口令不经助手：脚本里用 psql 的 \\prompt 让教研本人输入（两次一致才执行）。
十六进制密钥只出现在脚本文件里，不打印到标准输出或标准错误；标准输出不是终端时默认拒绝展示密钥（--allow-non-tty 放行）。
脚本执行者只认超级用户；连接须走 TLS（连接串 sslmode=verify-full），脚本另在服务端核对，不满足时以非零退出码中止。
TOTP 与迁移 0020 的 platform.staff_totp 同一公式：RFC 6238，HMAC-SHA1、30 秒步长、6 位；核对时前后各容 1 步。
只用标准库；qrcode（BSD-3-Clause，锁在 requirements.lock）可选，没装时照常工作、提示手动录入。
"""
from __future__ import annotations

import argparse
import base64
import errno
import hashlib
import hmac
import os
import re
import secrets
import stat
import struct
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, TextIO
from urllib.parse import quote

ISSUER = "StarBuddy-staging"     # spec 第六节 4：App 里能区分环境
PERIOD = 30                      # 秒；与 platform.staff_login 的 floor(epoch / 30) 一致
DIGITS = 6
WINDOW = 1                       # 前后各容 1 步（与 staff_login 的 generate_series(v_step - 1, v_step + 1) 一致）
SECRET_BYTES = 20                # 0020 的约束是 16–64 字节；RFC 6238 的 SHA1 建议 20 字节
SCRIPT_MAGIC = "-- staff-enroll-script v1"

# 与迁移 0020 的格式检查一致：staff_credential.login 的 CHECK、staff_login 的入参检查
LOGIN_RE = re.compile(r"[a-z][a-z0-9_.-]{2,31}")
UUID_RE = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
CODE_RE = re.compile(r"[0-9]{6}")
SECRET_LINE_RE = re.compile(r"\\set secret '([0-9a-f]{32,128})'")
MAGIC_BYTES = (SCRIPT_MAGIC + "\n").encode("ascii")   # --force 与 shred 同一口径：文件以这一行开头才算本助手的脚本

# 先关本会话的服务器日志（迁移 0020 用法注释的三条 + services/learning/README.md 部署要求的两条参数日志 + 抽样日志两条
# + 调试打印三条 + auto_explain、pgaudit 各一条），都在任何含口令或密钥的语句之前执行。auto_explain / pgaudit 没装时
# 是占位变量，SET 不报错（一次性库 PG16 实测）；装了时这两项是超级用户参数，执行者只认超级用户（见下）。
# 设置失败时 ON_ERROR_STOP 让脚本停下，不会带着日志继续
LOG_OFF = (
    "SET log_statement = 'none';",
    "SET log_min_error_statement = 'panic';",
    "SET log_min_duration_statement = -1;",
    "SET log_parameter_max_length = 0;",
    "SET log_parameter_max_length_on_error = 0;",
    "SET log_min_duration_sample = -1;",
    "SET log_transaction_sample_rate = 0;",
    "SET debug_print_parse = off;",
    "SET debug_print_rewritten = off;",
    "SET debug_print_plan = off;",
    "SET auto_explain.log_min_duration = -1;",
    "SET pgaudit.log = 'none';",
)
# 关日志之后固定本会话的 search_path：之后的表、函数、运算符只从 pg_catalog（与显式限定的 platform.）解析，
# 不会被执行者默认 search_path 里同名的对象截走口令或密钥
SEARCH_PATH = "SET search_path = pg_catalog, pg_temp;"
# 连接须走 TLS：本连接在 pg_stat_ssl 里 ssl 为真，或是 Unix socket（inet_server_addr() 为 NULL，一次性库走这条）。
# 只核对“加密了”，证书校验（sslmode=verify-full）在客户端，README 与输出提示写明
TLS_CHECK = ("SELECT ssl OR pg_catalog.inet_server_addr() IS NULL AS sb_secure FROM pg_catalog.pg_stat_ssl "
             "WHERE pid OPERATOR(pg_catalog.=) pg_catalog.pg_backend_pid() \\gset")
CONNECT_HINT = '"host=<staging 主机> dbname=<库名> user=<超级用户> sslmode=verify-full sslrootcert=<CA 证书>"'


class UsageError(Exception):
    """参数或输入不对：打印原因，退出码 2"""


# ---------------------------------------------------------------- TOTP（RFC 6238 / RFC 4226）

def totp(secret: bytes, step: int) -> str:
    """第 step 个时间步的 6 位码；与 platform.staff_totp(bytea, bigint) 同一公式（int8send 即 8 字节大端有符号整数）"""
    h = hmac.new(secret, struct.pack(">q", step), hashlib.sha1).digest()
    o = h[19] & 15
    value = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]
    return str(value % 10 ** DIGITS).zfill(DIGITS)


def time_step(now: float) -> int:
    return int(now // PERIOD)


def code_matches(secret: bytes, code: str, now: float) -> bool:
    """当前时间前后各容 1 步；逐个常数时间比较，不提前返回"""
    step = time_step(now)
    hit = False
    for s in range(step - WINDOW, step + WINDOW + 1):
        hit |= hmac.compare_digest(totp(secret, s), code)
    return hit


# ---------------------------------------------------------------- 给验证器 App 的内容

def base32_secret(secret: bytes) -> str:
    """无 = 填充的 base32（otpauth 链接里用）"""
    return base64.b32encode(secret).decode("ascii").rstrip("=")


def grouped(b32: str) -> str:
    """四个一组，便于人工录入"""
    return " ".join(b32[i:i + 4] for i in range(0, len(b32), 4))


def otpauth_uri(label: str, secret: bytes) -> str:
    return (f"otpauth://totp/{quote(ISSUER, safe='')}:{quote(label, safe='')}"
            f"?secret={base32_secret(secret)}&issuer={quote(ISSUER, safe='')}"
            f"&algorithm=SHA1&digits={DIGITS}&period={PERIOD}")


def load_qrcode():
    """可选依赖；没装返回 None（测试里 monkeypatch 这个函数模拟没装）"""
    try:
        import qrcode  # type: ignore[import-not-found]
    except ImportError:
        return None
    return qrcode


def print_qr(uri: str, out: TextIO) -> bool:
    """在终端画字符二维码（只写终端，不写图片文件）；画不了返回 False"""
    qrcode = load_qrcode()
    if qrcode is None:
        return False
    try:
        qr = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, border=2)
        qr.add_data(uri)
        qr.make(fit=True)
        isatty = getattr(out, "isatty", lambda: False)()
        # 终端上用 ANSI 黑白底色（深浅色主题都能扫）；不是终端时用字符块
        qr.print_ascii(out=out, tty=isatty, invert=not isatty)
        out.flush()
    except (UnicodeEncodeError, OSError):
        return False
    return True


# ---------------------------------------------------------------- 校验

def check_login(login: str) -> str:
    if not LOGIN_RE.fullmatch(login):
        raise UsageError("登录名须为小写字母开头、3–32 位的小写字母、数字或 _ . -（与迁移 0020 的格式检查一致）")
    return login


def check_account(account: str) -> str:
    if not UUID_RE.fullmatch(account):
        raise UsageError("staff 账号须为 UUID（xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx）")
    return account.lower()


# ---------------------------------------------------------------- psql 脚本

def abort_unless(var: str, reason: str, *before: str) -> list[str]:
    """var 不为真时中止：一条必然失败、不含任何变量的语句让 ON_ERROR_STOP 以非零退出码结束 psql（\\quit 的退出码是 0）。
    reason 是固定文字，不含引号、冒号与 $（不经 psql 变量替换，也不会提前结束美元引号）"""
    if re.search(r"['$:\\\n]", reason):
        raise ValueError("中止原因须为固定文字")
    return [f"\\if :{var}", "\\else", *before, f"DO $$BEGIN RAISE EXCEPTION '未执行：{reason}'; END$$;", "\\endif"]


def render_script(kind: str, account: str, login: str | None, secret: bytes, created: datetime) -> str:
    """kind = enroll（new）或 reset。口令不在脚本里：\\prompt 由教研本人输入。只用 psql 变量与 :'var' 引用（客户端转义，防注入）"""
    func = "staff_enroll" if kind == "enroll" else "staff_reset"
    eq = "OPERATOR(pg_catalog.=)"
    lines = [
        SCRIPT_MAGIC,
        f"-- 审核台 staff 凭据（platform.{func}），由 tools/staff-enroll 于 {created.strftime('%Y-%m-%d %H:%M:%SZ')} 生成。",
        "-- 本文件含 TOTP 密钥：只在执行人本机保存，权限 0600；执行完立即删除（staff_enroll.py shred --script <本文件>）。",
        f"-- 用法：PSQL_HISTORY=/dev/null psql -X -v HISTFILE=/dev/null -f <本文件> {CONNECT_HINT}",
        "-- 连接须走 TLS（sslmode=verify-full）；执行者须是超级用户；口令由教研本人在提示处输入（psql 会回显，执行人回避屏幕）。",
        "-- 任何一项核对不通过都以非零退出码中止（屏幕上有“未执行：…”），不会执行库函数。",
        "\\set QUIET on",
        "\\set ON_ERROR_STOP on",
        "\\set ECHO none",
        "\\set ECHO_HIDDEN off",
        "\\pset tuples_only on",
        "-- 执行者核对：凭据表强制 RLS 且没有策略，关日志的参数（含 auto_explain、pgaudit）是超级用户参数",
        f"SELECT rolsuper AS sb_can_run FROM pg_catalog.pg_roles WHERE rolname {eq} current_user \\gset",
        *abort_unless("sb_can_run", "执行者须是超级用户"),
        "-- 先关本会话的服务器日志（迁移 0020 用法注释；services/learning/README.md 部署要求），再固定 search_path",
        *LOG_OFF,
        SEARCH_PATH,
        "-- 连接须走 TLS（或本机 Unix socket）",
        TLS_CHECK,
        *abort_unless("sb_secure", "连接没有走 TLS，请用 sslmode=verify-full 重新连接"),
        f"\\set account '{account}'",
    ]
    if login is not None:
        lines.append(f"\\set login '{login}'")
    lines.append(f"\\set secret '{secret.hex()}'")
    if kind == "enroll":
        lines += [
            f"SELECT EXISTS (SELECT 1 FROM platform.account WHERE id {eq} :'account' AND kind {eq} 'staff') AS sb_is_staff,",
            f"       NOT EXISTS (SELECT 1 FROM platform.staff_credential WHERE account_id {eq} :'account' OR login {eq} :'login') AS sb_free \\gset",
            *abort_unless("sb_is_staff", "账号不存在或不是 staff 账号", "\\unset secret"),
            *abort_unless("sb_free", "这个账号已有审核台凭据或登录名已被占用（重置请用 reset）", "\\unset secret"),
        ]
    else:
        cond = f"account_id {eq} :'account'" + (f" AND login {eq} :'login'" if login is not None else "")
        lines += [
            f"SELECT EXISTS (SELECT 1 FROM platform.staff_credential WHERE {cond}) AS sb_has_credential \\gset",
            *abort_unless("sb_has_credential", "这个账号没有审核台凭据（或登录名对不上）", "\\unset secret"),
        ]
    lines += [
        "\\prompt '请教研本人输入审核台口令（至少 12 位、不超过 72 字节；屏幕会显示，执行人请回避）：' password",
        "\\prompt '请再输入一次：' password_again",
        f"SELECT (:'password' {eq} :'password_again') AS sb_password_match \\gset",
        "\\unset password_again",
        *abort_unless("sb_password_match", "两次口令不一致，请重新运行本脚本", "\\unset password", "\\unset secret"),
    ]
    if kind == "enroll":
        lines.append("SELECT platform.staff_enroll(:'account', :'login', :'password', pg_catalog.decode(:'secret', 'hex'));")
    else:
        lines.append("SELECT platform.staff_reset(:'account', :'password', pg_catalog.decode(:'secret', 'hex'));")
    done = "已建立审核台凭据。" if kind == "enroll" else "已重置审核台口令与密钥（锁定与已用时间步已清除，该账号的会话已撤销）。"
    lines += [
        "\\unset password",
        "\\unset secret",
        f"\\echo '{done}请立即删除本脚本。'",
        "",
    ]
    return "\n".join(lines)


def write_all(fd: int, data: bytes) -> None:
    """os.write 可能只写一部分（短写）：循环写到全部写完"""
    view = memoryview(data)
    while view:
        n = os.write(fd, view)
        if n <= 0:
            raise OSError(errno.EIO, "写入了 0 字节")
        view = view[n:]


def read_head(fd: int, size: int) -> bytes:
    """从 fd 当前位置读最多 size 字节（短读时继续读）"""
    chunks, left = [], size
    while left > 0:
        b = os.read(fd, left)
        if not b:
            break
        chunks.append(b)
        left -= len(b)
    return b"".join(chunks)


def open_own_script(path: Path, flags: int, verb: str = "不处理") -> int:
    """打开本助手生成的脚本，返回 fd（调用方负责关闭）。--force 与 shred 同一口径，全部在同一个 fd 上核对：
    不跟随符号链接（O_NOFOLLOW）、不因 FIFO 阻塞（O_NONBLOCK），fstat 是普通文件、属于当前用户，开头是标记行"""
    try:
        fd = os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK | getattr(os, "O_CLOEXEC", 0))
    except FileNotFoundError:
        raise UsageError(f"找不到脚本 {path}") from None
    except OSError as e:
        if e.errno in (errno.ELOOP, errno.EMLINK):
            raise UsageError(f"{path} 是符号链接，不是普通文件，{verb}") from None
        if e.errno == errno.EISDIR:
            raise UsageError(f"{path} 不是普通文件，{verb}") from None
        raise
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode):
            raise UsageError(f"{path} 不是普通文件，{verb}")
        if st.st_uid != os.getuid():
            raise UsageError(f"{path} 不属于当前用户，{verb}")
        if read_head(fd, len(MAGIC_BYTES)) != MAGIC_BYTES:
            raise UsageError(f"{path} 不是本助手生成的脚本，{verb}")
    except BaseException:
        os.close(fd)
        raise
    return fd


def write_private(path: Path, text: str, force: bool) -> None:
    """O_CREAT | O_EXCL：已存在就拒绝；--force 时只删除本助手生成的旧脚本（与 shred 同一口径）再新建，不沿用旧文件的权限；
    不跟随符号链接；权限固定 0600；写不完整（短写已重试仍失败、fsync 失败、中断）就删掉半截文件再抛出"""
    if force and os.path.lexists(path):
        os.close(open_own_script(path, os.O_RDONLY, "不覆盖"))
        os.unlink(path)
    flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0)
    try:
        fd = os.open(path, flags, 0o600)
    except FileExistsError:
        raise UsageError(f"{path} 已存在，不覆盖（确认旧脚本作废后加 --force）") from None
    try:
        try:
            os.fchmod(fd, 0o600)  # umask 可能让创建时的权限更窄；固定为 0600
            write_all(fd, text.encode("utf-8"))
            os.fsync(fd)
        finally:
            os.close(fd)
    except BaseException:
        os.unlink(path)
        raise


def read_script_secret(path: Path) -> bytes:
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        raise UsageError(f"找不到脚本 {path}") from None
    if not text.startswith(SCRIPT_MAGIC + "\n"):
        raise UsageError(f"{path} 不是本助手生成的脚本")
    found = [m.group(1) for line in text.splitlines() if (m := SECRET_LINE_RE.fullmatch(line))]
    if len(found) != 1:
        raise UsageError(f"{path} 里没有找到唯一的密钥行")
    return bytes.fromhex(found[0])


def warn_if_loose(path: Path, err: TextIO) -> None:
    mode = stat.S_IMODE(os.stat(path).st_mode)
    if mode & 0o077:
        err.write(f"提醒：{path} 的权限是 {mode:04o}，其他用户可能读得到；应为 0600。\n")


# ---------------------------------------------------------------- 子命令

def stdout_is_tty(out: TextIO) -> bool:
    return bool(getattr(out, "isatty", lambda: False)())


def cmd_new(args: argparse.Namespace, out: TextIO, err: TextIO, clock: Callable[[], float]) -> int:
    kind = "enroll" if args.command == "new" else "reset"
    account = check_account(args.account)
    login = check_login(args.login) if args.login is not None else None
    path = Path(args.out)
    if not path.parent.is_dir():
        raise UsageError(f"目录 {path.parent} 不存在")
    # 先校验再写：标准输出不是终端（重定向到文件、管道、日志）时默认拒绝展示密钥，也不留下脚本
    tty = stdout_is_tty(out)
    if not tty and not args.allow_non_tty:
        raise UsageError("标准输出不是终端，拒绝展示密钥（会写进重定向的文件、管道或日志）；没有写脚本。"
                         "请在本机终端直接运行；确需如此（如自动化测试）时加 --allow-non-tty")
    secret = secrets.token_bytes(SECRET_BYTES)
    created = datetime.fromtimestamp(clock(), tz=timezone.utc)
    # 先写脚本：写不了（已存在等）就停，不展示一个用不上的密钥
    write_private(path, render_script(kind, account, login, secret, created), args.force)
    try:
        show_secret(kind, path, login if login is not None else account, secret, out, err, tty)
    except BaseException:
        os.unlink(path)  # 展示中途失败（管道断开、中断）：密钥没交到 App 上，脚本作废
        raise
    return 0


def show_secret(kind: str, path: Path, label: str, secret: bytes, out: TextIO, err: TextIO, tty: bool) -> None:
    if not tty:
        err.write("提醒：标准输出不是终端（已加 --allow-non-tty），下面的密钥会写进重定向的目标；只应在本机终端当面展示。\n")
    b32 = base32_secret(secret)
    out.write("请当面让教研在验证器 App 里录入（扫码或手动输入）；不要拍照、截图或转发，二维码与密钥就是第二因素本身。\n")
    out.write(f"  发行方：{ISSUER}\n  账户：{label}\n")
    out.write(f"  密钥（base32，手动录入时空格可省略）：{grouped(b32)}\n")
    out.write(f"  类型：基于时间（TOTP），SHA1，{DIGITS} 位，{PERIOD} 秒\n")
    out.write(f"  链接：{otpauth_uri(label, secret)}\n")
    if not print_qr(otpauth_uri(label, secret), out):
        out.write("二维码不可用，请手动录入（没有安装 qrcode，或终端不能显示；见 tools/staff-enroll/README.md）。\n")
    me = "python3 tools/staff-enroll/staff_enroll.py"
    out.write(f"\n已写出 psql 脚本：{path}（权限 0600，内含密钥）\n")
    out.write("下一步：\n")
    out.write(f"  1. 先核对：{me} check --script {path}（输入 App 上当前的 6 位码，一致再继续；核对不计登录失败次数）\n")
    out.write(f"  2. 再执行：PSQL_HISTORY=/dev/null psql -X -v HISTFILE=/dev/null -f {path} {CONNECT_HINT}\n")
    out.write("     连接串须带 sslmode=verify-full（校验服务器证书与主机名）；脚本另在服务端核对连接走了 TLS，否则中止。\n")
    out.write("     执行者须是超级用户；口令由教研本人在提示处输入（会回显，执行人回避屏幕）。\n")
    out.write("     任何一项核对不通过时 psql 以非零退出码结束、屏幕上有“未执行：…”，库里不会建凭据。\n")
    out.write(f"  3. 用完删除：{me} shred --script {path}\n")


def cmd_check(args: argparse.Namespace, out: TextIO, err: TextIO, clock: Callable[[], float],
              read_code: Callable[[str], str]) -> int:
    path = Path(args.script)
    secret = read_script_secret(path)
    warn_if_loose(path, err)
    code = re.sub(r"\s", "", read_code("请输入验证器 App 上当前显示的 6 位码："))
    if not CODE_RE.fullmatch(code):
        raise UsageError("6 位码须为 6 个数字")
    if code_matches(secret, code, clock()):
        out.write("一致：App 录入无误，可以执行脚本。\n")
        return 0
    out.write("不一致：请核对 App 里录入的密钥与手机时间（自动对时）后重试；不要执行脚本。\n")
    return 1


def cmd_shred(args: argparse.Namespace, out: TextIO, err: TextIO) -> int:
    """只打开一次：同一个 fd 上核对（普通文件、属于当前用户、标记行）、覆写、fsync，之后才 unlink（不在核对与覆写之间换文件）"""
    path = Path(args.script)
    fd = open_own_script(path, os.O_RDWR)
    try:
        size = os.fstat(fd).st_size
        os.lseek(fd, 0, os.SEEK_SET)
        write_all(fd, secrets.token_bytes(size))
        os.fsync(fd)
    finally:
        os.close(fd)
    os.unlink(path)
    out.write(f"已覆写并删除 {path}（固态硬盘、写时复制文件系统与备份里可能仍有旧数据块）。\n")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="staff_enroll.py", description="审核台 staff 凭据的 TOTP 注册助手（只在本机运行，不连接数据库）")
    sub = p.add_subparsers(dest="command", required=True)
    n = sub.add_parser("new", help="新建凭据：生成密钥与 staff_enroll 脚本")
    n.add_argument("--login", required=True, help="审核台登录名（与迁移 0020 的格式一致）")
    n.add_argument("--account", required=True, help="staff 账号 UUID（platform.account，kind = staff）")
    n.add_argument("--out", required=True, help="psql 脚本路径（新建，权限 0600）")
    n.add_argument("--force", action="store_true", help="脚本已存在时删除后重建（只删本助手生成的脚本）")
    n.add_argument("--allow-non-tty", action="store_true", help="标准输出不是终端时也展示密钥（默认拒绝；只用于测试）")
    r = sub.add_parser("reset", help="重置口令与密钥：生成密钥与 staff_reset 脚本")
    r.add_argument("--account", required=True, help="staff 账号 UUID")
    r.add_argument("--login", help="可选：登录名（App 里的账户名；脚本另核对它与账号对得上）")
    r.add_argument("--out", required=True, help="psql 脚本路径（新建，权限 0600）")
    r.add_argument("--force", action="store_true", help="脚本已存在时删除后重建（只删本助手生成的脚本）")
    r.add_argument("--allow-non-tty", action="store_true", help="标准输出不是终端时也展示密钥（默认拒绝；只用于测试）")
    c = sub.add_parser("check", help="核对 App 上的 6 位码与脚本里的密钥是否一致")
    c.add_argument("--script", required=True)
    s = sub.add_parser("shred", help="覆写后删除脚本")
    s.add_argument("--script", required=True)
    return p


def main(argv: list[str] | None = None, *, out: TextIO | None = None, err: TextIO | None = None,
         clock: Callable[[], float] = time.time, read_code: Callable[[str], str] = input) -> int:
    out = out or sys.stdout
    err = err or sys.stderr
    args = build_parser().parse_args(argv)
    try:
        if args.command in ("new", "reset"):
            return cmd_new(args, out, err, clock)
        if args.command == "check":
            return cmd_check(args, out, err, clock, read_code)
        return cmd_shred(args, out, err)
    except UsageError as e:
        err.write(f"staff_enroll: {e}\n")
        return 2
    except (EOFError, KeyboardInterrupt):
        err.write("staff_enroll: 已取消\n")
        return 2
    except (OSError, ValueError) as e:  # 文件读写失败、脚本内容损坏等：一行提示，不打印回溯
        reason = " ".join(str(e).split()) or type(e).__name__
        err.write(f"staff_enroll: 失败（{type(e).__name__}：{reason}），未完成\n")
        return 2


if __name__ == "__main__":
    sys.exit(main())
