"""员工 TOTP 注册助手的单测（specs/staff-totp-enroll-helper 第四节 2）。全部合成数据：登录名、账号、密钥都是测试用的。
库上对拍（助手生成的脚本在一次性库里执行、用助手算的码登录）在 db/tests/staff_enroll_tool.sh（make db-test）。"""
from __future__ import annotations

import io
import os
import re
import stat
from pathlib import Path

import pytest

import staff_enroll as S

RFC_SECRET = b"12345678901234567890"           # RFC 6238 附录 B 的 SHA1 密钥（与 db/tests/79c 同一个）
ACCOUNT = "5a5a0000-0000-4000-8000-00000000005a"  # 合成 staff 账号
LOGIN = "teacher.syn"
T0 = 1_800_000_015.0                            # 合成时刻：某个时间步中间（不在边界上）


class Tty(io.StringIO):
    def isatty(self) -> bool:
        return True


def run(argv, *, clock=lambda: T0, code=None, tty=False):
    out, err = (Tty() if tty else io.StringIO()), io.StringIO()
    rc = S.main(argv, out=out, err=err, clock=clock, read_code=lambda _prompt: code)
    return rc, out.getvalue(), err.getvalue()


NT = "--allow-non-tty"                          # 测试的标准输出是 StringIO（不是终端）：显式放行


def new_script(tmp_path: Path, name="enroll.sql", *extra) -> tuple[Path, str, str]:
    path = tmp_path / name
    rc, out, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(path), NT, *extra])
    assert rc == 0, err
    return path, out, err


# ---------------------------------------------------------------- TOTP

@pytest.mark.parametrize("t, want", [
    (59, "287082"), (1111111109, "081804"),     # 与 db/tests/79c_staff_auth.sql 同两条
    (1111111111, "050471"), (1234567890, "005924"), (2000000000, "279037"), (20000000000, "353130"),
])
def test_rfc6238_vectors(t, want):
    assert S.totp(RFC_SECRET, S.time_step(t)) == want


def test_time_step_is_30_seconds():
    assert (S.time_step(0), S.time_step(29.9), S.time_step(30), S.time_step(59), S.time_step(60)) == (0, 0, 1, 1, 2)
    assert S.PERIOD == 30 and S.DIGITS == 6 and S.WINDOW == 1


def test_codes_are_six_digits_with_leading_zeros():
    codes = [S.totp(RFC_SECRET, s) for s in range(2000)]
    assert all(re.fullmatch(r"[0-9]{6}", c) for c in codes)
    assert any(c.startswith("0") for c in codes)


def test_code_window_one_step_each_side():
    step = S.time_step(T0)
    for off in (-1, 0, 1):
        assert S.code_matches(RFC_SECRET, S.totp(RFC_SECRET, step + off), T0), off
    for off in (-3, -2, 2, 3):
        assert not S.code_matches(RFC_SECRET, S.totp(RFC_SECRET, step + off), T0), off


# ---------------------------------------------------------------- base32 与 otpauth

def test_base32_without_padding_and_grouped():
    assert S.base32_secret(RFC_SECRET) == "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
    b16 = S.base32_secret(bytes(range(16)))     # 16 字节的 base32 原本带 6 个 =
    assert "=" not in b16 and len(b16) == 26
    assert S.grouped("ABCDEFGHIJ") == "ABCD EFGH IJ"


def test_otpauth_uri_format():
    uri = S.otpauth_uri(LOGIN, RFC_SECRET)
    assert uri == ("otpauth://totp/StarBuddy-staging:teacher.syn?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
                   "&issuer=StarBuddy-staging&algorithm=SHA1&digits=6&period=30")
    assert "=" not in uri.split("secret=")[1].split("&")[0]
    assert S.otpauth_uri("a b:c/d", RFC_SECRET).startswith("otpauth://totp/StarBuddy-staging:a%20b%3Ac%2Fd?")  # 登录名 URL 编码


# ---------------------------------------------------------------- new / reset 写出的脚本

def script_secret(path: Path) -> bytes:
    return S.read_script_secret(path)


def test_new_writes_0600_script_with_log_off_and_no_password(tmp_path):
    path, out, err = new_script(tmp_path)
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    text = path.read_text(encoding="utf-8")
    lines = text.splitlines()
    assert lines[0] == S.SCRIPT_MAGIC
    secret = script_secret(path)
    assert len(secret) == S.SECRET_BYTES
    # 关日志的 SET 在任何用到口令或密钥的语句之前
    first_sensitive = min(i for i, l in enumerate(lines) if ":'password'" in l or ":'secret'" in l or secret.hex() in l)
    for sql in ("SET log_statement = 'none';", "SET log_min_error_statement = 'panic';", "SET log_min_duration_statement = -1;",
                "SET log_parameter_max_length = 0;", "SET log_parameter_max_length_on_error = 0;",
                "SET log_min_duration_sample = -1;", "SET log_transaction_sample_rate = 0;",
                "SET debug_print_parse = off;", "SET debug_print_rewritten = off;", "SET debug_print_plan = off;",
                "SET auto_explain.log_min_duration = -1;", "SET pgaudit.log = 'none';"):
        assert sql in lines[:first_sensitive], sql
    assert "\\set ON_ERROR_STOP on" in lines[:first_sensitive] and "\\set ECHO none" in lines[:first_sensitive]
    # 口令只经 \prompt 输入，两次核对；脚本里没有口令值
    assert [l for l in lines if l.startswith("\\prompt")] == [
        l for l in lines if re.fullmatch(r"\\prompt '[^']*' (password|password_again)", l)]
    assert len([l for l in lines if l.startswith("\\prompt")]) == 2
    assert not any(re.match(r"\\set (password|password_again)\b", l) for l in lines)
    cmp = "SELECT (:'password' OPERATOR(pg_catalog.=) :'password_again') AS sb_password_match \\gset"
    assert cmp in lines
    call = "SELECT platform.staff_enroll(:'account', :'login', :'password', pg_catalog.decode(:'secret', 'hex'));"
    assert lines.count(call) == 1 and "staff_reset" not in text
    after = lines[lines.index(call) + 1:]
    assert "\\unset password" in after and "\\unset secret" in after
    # 不一致就以非零退出码中止：比较之后、调用之前有一条必然失败的语句
    between = lines[lines.index(cmp):lines.index(call)]
    assert any(l.startswith("DO $$BEGIN RAISE EXCEPTION '未执行：两次口令不一致") for l in between)
    # 变量都用 psql 的 :'var' 引用，SQL 里没有拼接的值
    assert f"\\set account '{ACCOUNT}'" in lines and f"\\set login '{LOGIN}'" in lines
    assert not any(ACCOUNT in l or LOGIN in l for l in lines if not l.startswith(("\\set", "--")))


def test_reset_script_calls_staff_reset(tmp_path):
    path = tmp_path / "reset.sql"
    rc, out, err = run(["reset", "--account", ACCOUNT, "--login", LOGIN, "--out", str(path), NT])
    assert rc == 0, err
    text = path.read_text(encoding="utf-8")
    assert "SELECT platform.staff_reset(:'account', :'password', pg_catalog.decode(:'secret', 'hex'));" in text
    assert "staff_enroll(" not in text and "AND login OPERATOR(pg_catalog.=) :'login'" in text
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    assert "StarBuddy-staging:teacher.syn?" in out
    path2 = tmp_path / "reset2.sql"
    rc, out, _ = run(["reset", "--account", ACCOUNT, "--out", str(path2), NT])
    assert rc == 0 and "\\set login" not in path2.read_text(encoding="utf-8") and f"StarBuddy-staging:{ACCOUNT}?" in out


def all_scripts(tmp_path: Path) -> list[list[str]]:
    """new、带登录名的 reset、不带登录名的 reset 三种脚本的行"""
    out = []
    for name, argv in (("n.sql", ["new", "--login", LOGIN, "--account", ACCOUNT]),
                       ("r.sql", ["reset", "--account", ACCOUNT, "--login", LOGIN]),
                       ("r2.sql", ["reset", "--account", ACCOUNT])):
        path = tmp_path / name
        rc, _, err = run([*argv, "--out", str(path), NT])
        assert rc == 0, err
        out.append(path.read_text(encoding="utf-8").splitlines())
    return out


def sensitive_index(lines: list[str]) -> int:
    """第一条含口令或密钥的行（\\set secret 或任何引用 :'password' / :'secret' 的语句）"""
    return min(i for i, l in enumerate(lines) if ":'password'" in l or ":'secret'" in l or l.startswith("\\set secret"))


def sql_lines(lines: list[str]) -> list[str]:
    return [l for l in lines if l and not l.startswith(("\\", "--"))]


def test_executor_must_be_superuser(tmp_path):
    """执行者只认超级用户（安全审查 8）：BYPASSRLS 不够（关日志的 auto_explain / pgaudit 是超级用户参数）"""
    for lines in all_scripts(tmp_path):
        check = "SELECT rolsuper AS sb_can_run FROM pg_catalog.pg_roles WHERE rolname OPERATOR(pg_catalog.=) current_user \\gset"
        assert check in lines and lines.index(check) < lines.index("SET log_statement = 'none';")
        assert not any("bypassrls" in l.lower() for l in lines)


def test_search_path_fixed_after_log_off_and_names_qualified(tmp_path):
    """关日志之后固定 search_path，之后的 SQL 只用限定名或 pg_catalog（安全审查 3）"""
    for lines in all_scripts(tmp_path):
        i = lines.index(S.SEARCH_PATH)
        assert S.SEARCH_PATH == "SET search_path = pg_catalog, pg_temp;"
        assert lines[i - len(S.LOG_OFF):i] == list(S.LOG_OFF)          # 紧跟在关日志的 SET 之后
        assert i < sensitive_index(lines) and i < lines.index(S.TLS_CHECK)
        # 在它之前只有关日志的 SET 与执行者核对（都只读 pg_catalog）
        before = sql_lines(lines[:i])
        assert all(l in S.LOG_OFF or "pg_catalog.pg_roles" in l or l.startswith("DO $$BEGIN RAISE") for l in before), before
        sql = "\n".join(sql_lines(lines))
        assert "pg_catalog.decode(:'secret', 'hex')" in sql
        assert not re.search(r"(?<!pg_catalog\.)\bdecode\(", sql)
        # 比较一律写 OPERATOR(pg_catalog.=)：SQL 里没有裸的 =（SET 语句除外）
        for l in sql_lines(lines):
            if not l.startswith(("SET ", "DO $$BEGIN RAISE")):
                assert not re.search(r"(?<![(.])=", l.replace("OPERATOR(pg_catalog.=)", "")), l


def test_tls_check_before_any_secret(tmp_path):
    """连接要求 TLS（安全审查 2）：关日志之后、预检与任何含口令 / 密钥的语句之前核对；不满足就以非零退出码中止"""
    assert S.TLS_CHECK == ("SELECT ssl OR pg_catalog.inet_server_addr() IS NULL AS sb_secure FROM pg_catalog.pg_stat_ssl "
                           "WHERE pid OPERATOR(pg_catalog.=) pg_catalog.pg_backend_pid() \\gset")
    for lines in all_scripts(tmp_path):
        i = lines.index(S.TLS_CHECK)
        assert lines.index("SET log_statement = 'none';") < i < sensitive_index(lines)
        assert i < min(j for j, l in enumerate(lines) if "platform." in l and not l.startswith("--"))   # 预检之前
        assert lines[i + 1:i + 4] == ["\\if :sb_secure", "\\else",
                                      "DO $$BEGIN RAISE EXCEPTION '未执行：连接没有走 TLS，请用 sslmode=verify-full 重新连接'; END$$;"]
        assert any("sslmode=verify-full" in l for l in lines if l.startswith("--"))


def test_aborts_exit_nonzero_without_variables(tmp_path):
    """每个中止分支都是一条必然失败、不含任何变量的语句（ON_ERROR_STOP 以非零退出），不用退出码为 0 的 \\quit（安全审查 9）"""
    for lines in all_scripts(tmp_path):
        assert not any(l.startswith(("\\quit", "\\q ")) or l == "\\q" for l in lines)
        assert lines.index("\\set ON_ERROR_STOP on") < min(i for i, l in enumerate(lines) if l.startswith("\\if"))
        elses = [i for i, l in enumerate(lines) if l == "\\else"]
        assert len(elses) == len([l for l in lines if l.startswith("\\if")]) >= 4
        for i in elses:
            j = i + 1
            while lines[j].startswith("\\unset"):
                j += 1
            assert re.fullmatch(r"DO \$\$BEGIN RAISE EXCEPTION '未执行：[^':$\\]+'; END\$\$;", lines[j]), lines[j]
            assert lines[j + 1] == "\\endif"
    with pytest.raises(ValueError):
        S.abort_unless("x", "带变量 :'secret'")


def test_each_run_generates_a_new_secret(tmp_path):
    a, _, _ = new_script(tmp_path, "a.sql")
    b, _, _ = new_script(tmp_path, "b.sql")
    assert script_secret(a) != script_secret(b)


def test_existing_script_is_not_overwritten(tmp_path):
    path, _, _ = new_script(tmp_path)
    before = path.read_bytes()
    rc, out, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(path), NT])
    assert rc == 2 and "已存在" in err and path.read_bytes() == before
    assert out == ""                                   # 写不了脚本就不展示密钥


def test_force_recreates_with_0600(tmp_path):
    path, _, _ = new_script(tmp_path, "old.sql")
    old = script_secret(path)
    os.chmod(path, 0o644)
    rc, _, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(path), "--force", NT])
    assert rc == 0, err
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600 and path.read_text(encoding="utf-8").startswith(S.SCRIPT_MAGIC)
    assert script_secret(path) != old


@pytest.mark.parametrize("content", ["旧文件", "", "SELECT 1;\n", S.SCRIPT_MAGIC, " " + S.SCRIPT_MAGIC + "\n",
                                     S.SCRIPT_MAGIC + " v2\n"])
def test_force_refuses_files_not_made_by_this_tool(tmp_path, content):
    """--force 只删以标记行开头的本助手脚本（与 shred 同一口径），其他普通文件原样保留（安全审查 6）"""
    path = tmp_path / "keep.sql"
    path.write_text(content, encoding="utf-8")
    rc, out, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(path), "--force", NT])
    assert rc == 2 and "不是本助手生成的脚本" in err and out == ""
    assert path.read_text(encoding="utf-8") == content


def test_force_refuses_script_of_another_user(tmp_path, monkeypatch):
    path, _, _ = new_script(tmp_path)
    before = path.read_bytes()
    real = os.getuid()
    monkeypatch.setattr(S.os, "getuid", lambda: real + 1)
    rc, _, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(path), "--force", NT])
    assert rc == 2 and "不属于当前用户" in err and path.read_bytes() == before


def test_force_refuses_directory(tmp_path):
    d = tmp_path / "dir.sql"
    d.mkdir()
    rc, _, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(d), "--force", NT])
    assert rc == 2 and "不是普通文件" in err and d.is_dir()


def test_force_on_missing_file_just_creates(tmp_path):
    path = tmp_path / "fresh.sql"
    rc, _, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(path), "--force", NT])
    assert rc == 0, err
    assert path.read_text(encoding="utf-8").startswith(S.SCRIPT_MAGIC)


def test_symlink_is_refused(tmp_path):
    target = tmp_path / "target"
    target.write_text("x", encoding="utf-8")
    link = tmp_path / "link.sql"
    link.symlink_to(target)
    rc, _, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(link), NT])
    assert rc == 2 and target.read_text(encoding="utf-8") == "x"
    rc, _, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(link), "--force", NT])
    assert rc == 2 and "不是普通文件" in err and target.read_text(encoding="utf-8") == "x"
    # 指向一份本助手脚本的符号链接也不跟随：--force 不删链接，也不动目标
    real, _, _ = new_script(tmp_path, "real.sql")
    before = real.read_bytes()
    link2 = tmp_path / "link2.sql"
    link2.symlink_to(real)
    rc, _, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(link2), "--force", NT])
    assert rc == 2 and "符号链接" in err and link2.is_symlink() and real.read_bytes() == before


def test_mode_is_0600_even_with_permissive_umask(tmp_path):
    old = os.umask(0)
    try:
        path, _, _ = new_script(tmp_path)
    finally:
        os.umask(old)
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600


@pytest.mark.parametrize("login", ["Teacher.a", "ab", "1abc", "a" * 33, "te acher", "teacher;drop", "teacher'a", "教研", "teacher.a\n"])
def test_bad_login_rejected(tmp_path, login):
    path = tmp_path / "x.sql"
    rc, out, err = run(["new", "--login", login, "--account", ACCOUNT, "--out", str(path), NT])
    assert rc == 2 and "登录名" in err and not path.exists() and out == ""


@pytest.mark.parametrize("account", ["5a5a0000", "{5a5a0000-0000-4000-8000-00000000005a}", "5a5a0000-0000-4000-8000-00000000005a' OR '1",
                                     "urn:uuid:5a5a0000-0000-4000-8000-00000000005a", "5a5a0000-0000-4000-8000-00000000005a\n"])
def test_bad_account_rejected(tmp_path, account):
    path = tmp_path / "x.sql"
    rc, out, err = run(["new", "--login", LOGIN, "--account", account, "--out", str(path), NT])
    assert rc == 2 and "UUID" in err and not path.exists()


def test_account_is_lowercased(tmp_path):
    path = tmp_path / "x.sql"
    rc, _, _ = run(["new", "--login", LOGIN, "--account", ACCOUNT.upper(), "--out", str(path), NT])
    assert rc == 0 and f"\\set account '{ACCOUNT}'" in path.read_text(encoding="utf-8")


def test_missing_directory_rejected(tmp_path):
    rc, _, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(tmp_path / "no" / "x.sql"), NT])
    assert rc == 2 and "不存在" in err


def test_short_writes_are_completed(tmp_path, monkeypatch):
    """os.write 每次只写 1 字节（短写）：仍写出完整脚本（安全审查 5）"""
    real = os.write
    monkeypatch.setattr(S.os, "write", lambda fd, data: real(fd, bytes(data[:1])))
    path, _, _ = new_script(tmp_path)
    monkeypatch.undo()
    text = path.read_text(encoding="utf-8")
    assert text.startswith(S.SCRIPT_MAGIC) and text.endswith("请立即删除本脚本。'\n") and len(script_secret(path)) == S.SECRET_BYTES


@pytest.mark.parametrize("where", ["write", "fsync", "zero"])
def test_failed_write_leaves_no_partial_file(tmp_path, monkeypatch, where):
    """写到一半失败（写入出错、写入 0 字节、fsync 失败）：删掉半截文件，一行提示、退出码 2，不展示密钥"""
    real = os.write
    calls = {"n": 0}

    def write(fd, data):
        calls["n"] += 1
        if where == "zero":
            return 0
        if calls["n"] > 1:
            raise OSError(28, "No space left on device")
        return real(fd, bytes(data[:10]))

    if where == "fsync":
        monkeypatch.setattr(S.os, "fsync", lambda fd: (_ for _ in ()).throw(OSError(5, "Input/output error")))
    else:
        monkeypatch.setattr(S.os, "write", write)
    path = tmp_path / "x.sql"
    rc, out, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(path), NT])
    monkeypatch.undo()
    assert rc == 2 and not path.exists() and out == ""
    assert err.count("\n") == 1 and "Traceback" not in err and "未完成" in err


def test_shred_overwrites_the_same_inode(tmp_path):
    """覆写的是核对过的那个文件本身：先建一个硬链接，shred 之后从硬链接读到的已不是原文（密钥不在了）"""
    path, _, _ = new_script(tmp_path)
    secret = script_secret(path)
    before = path.read_bytes()
    keep = tmp_path / "hardlink"
    os.link(path, keep)
    rc, _, _ = run(["shred", "--script", str(path)])
    assert rc == 0 and not path.exists()
    after = keep.read_bytes()
    assert len(after) == len(before) and after != before and secret.hex().encode() not in after
    assert not after.startswith(S.MAGIC_BYTES)


def test_shred_refuses_symlink_to_script(tmp_path):
    """不跟随符号链接（O_NOFOLLOW）：指向本助手脚本的链接也拒绝，目标与链接都不动"""
    real, _, _ = new_script(tmp_path)
    before = real.read_bytes()
    link = tmp_path / "link.sql"
    link.symlink_to(real)
    rc, _, err = run(["shred", "--script", str(link)])
    assert rc == 2 and "符号链接" in err and link.is_symlink() and real.read_bytes() == before


def test_shred_refuses_script_of_another_user(tmp_path, monkeypatch):
    path, _, _ = new_script(tmp_path)
    before = path.read_bytes()
    real = os.getuid()
    monkeypatch.setattr(S.os, "getuid", lambda: real + 1)
    rc, _, err = run(["shred", "--script", str(path)])
    assert rc == 2 and "不属于当前用户" in err and path.read_bytes() == before


def test_shred_refuses_directory_and_missing(tmp_path):
    d = tmp_path / "d.sql"
    d.mkdir()
    rc, _, err = run(["shred", "--script", str(d)])
    assert rc == 2 and "不是普通文件" in err and d.is_dir()
    rc, _, err = run(["shred", "--script", str(tmp_path / "missing.sql")])
    assert rc == 2 and "找不到" in err


def test_shred_uses_one_open(tmp_path, monkeypatch):
    """shred 只打开一次（同一个 fd 上核对、覆写），不按路径再读一遍（安全审查 7 的 TOCTOU）"""
    path, _, _ = new_script(tmp_path)
    real = os.open
    opened = []
    monkeypatch.setattr(S.os, "open", lambda p, *a, **k: (opened.append(str(p)), real(p, *a, **k))[1])
    monkeypatch.setattr(S.Path, "read_text", lambda *a, **k: pytest.fail("shred 不应按路径另读一次"))
    rc, _, err = run(["shred", "--script", str(path)])
    monkeypatch.undo()
    assert rc == 0, err
    assert opened == [str(path)] and not path.exists()


@pytest.mark.parametrize("body", [
    (S.SCRIPT_MAGIC + "\n\\set secret '" + "a" * 33 + "'\n").encode("utf-8"),   # 奇数位十六进制：bytes.fromhex 报 ValueError
    S.MAGIC_BYTES + b"\xff\xfe\n",                                                 # 不是 UTF-8：UnicodeDecodeError
])
def test_corrupt_script_one_line_error_no_traceback(tmp_path, body):
    """OSError、ValueError 只给一行中文提示、退出码 2，不打印回溯（安全审查 7）"""
    f = tmp_path / "bad.sql"
    f.write_bytes(body)
    rc, out, err = run(["check", "--script", str(f)], code="123456")
    assert rc == 2 and out == "" and err.count("\n") == 1 and err.startswith("staff_enroll: 失败") and "Traceback" not in err


def test_unreadable_script_one_line_error(tmp_path, monkeypatch):
    path, _, _ = new_script(tmp_path)
    monkeypatch.setattr(S.os, "fsync", lambda fd: (_ for _ in ()).throw(OSError(5, "Input/output error")))
    rc, _, err = run(["shred", "--script", str(path)])
    monkeypatch.undo()
    assert rc == 2 and err.count("\n") == 1 and "Input/output error" in err and "Traceback" not in err


# ---------------------------------------------------------------- 输出不含十六进制密钥

def test_hex_secret_never_in_output(tmp_path):
    path, out, err = new_script(tmp_path)
    secret = script_secret(path)
    for text in (out, err):
        assert secret.hex() not in text.lower()
    # base32 与 otpauth 链接是给 App 的，应该在
    assert S.grouped(S.base32_secret(secret)) in out and S.otpauth_uri(LOGIN, secret) in out
    step = S.time_step(T0)
    rc, out2, err2 = run(["check", "--script", str(path)], code=S.totp(secret, step))
    assert rc == 0
    rc, out3, err3 = run(["check", "--script", str(path)], code="000000" if S.totp(secret, step) != "000000" else "111111")
    for text in (out2, err2, out3, err3):
        assert secret.hex() not in text.lower() and S.base32_secret(secret) not in text
        for off in (-1, 0, 1):                       # 不显示正确码
            assert S.totp(secret, step + off) not in text


@pytest.mark.parametrize("cmd", [["new", "--login", LOGIN, "--account", ACCOUNT], ["reset", "--account", ACCOUNT]])
def test_non_tty_stdout_refused_by_default(tmp_path, cmd):
    """标准输出不是终端时默认拒绝展示密钥：退出码 2、什么都不展示，也不留下脚本（先校验后写；安全审查 1）"""
    path = tmp_path / "x.sql"
    rc, out, err = run([*cmd, "--out", str(path)])
    assert rc == 2 and out == "" and "不是终端" in err and "--allow-non-tty" in err
    assert not path.exists() and list(tmp_path.iterdir()) == []
    # --force 也一样：已有的旧脚本不被删掉
    old, _, _ = new_script(tmp_path, "old.sql")
    before = old.read_bytes()
    rc, out, err = run([*cmd, "--out", str(old), "--force"])
    assert rc == 2 and out == "" and old.read_bytes() == before


def test_non_tty_allowed_explicitly_warns_on_stderr(tmp_path):
    path, out, err = new_script(tmp_path)
    assert "不是终端" in err and S.grouped(S.base32_secret(script_secret(path))) in out
    rc, out, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(tmp_path / "t.sql")], tty=True)
    assert rc == 0 and "不是终端" not in err and "密钥（base32" in out


def test_script_removed_when_showing_secret_fails(tmp_path):
    """展示中途失败（管道断开等）：脚本删掉，不留下一份密钥没交到 App 上的脚本"""
    class Broken(Tty):
        def write(self, s):
            raise BrokenPipeError(32, "Broken pipe")

    path = tmp_path / "x.sql"
    err = io.StringIO()
    rc = S.main(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(path)], out=Broken(), err=err,
                clock=lambda: T0, read_code=lambda _p: None)
    assert rc == 2 and not path.exists() and "Traceback" not in err.getvalue()


# ---------------------------------------------------------------- 二维码

def test_qr_drawn_when_qrcode_installed(tmp_path):
    pytest.importorskip("qrcode")
    _, out, _ = new_script(tmp_path)
    assert "二维码不可用" not in out
    assert any(ch in out for ch in "█▀▄")
    assert not any(p.suffix.lower() in (".png", ".svg", ".jpg") for p in tmp_path.iterdir())  # 只画在终端上


def test_qr_tty_mode(tmp_path):
    pytest.importorskip("qrcode")
    rc, out, _ = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(tmp_path / "t.sql")], tty=True)
    assert rc == 0 and "\x1b[" in out and "二维码不可用" not in out


def test_without_qrcode_degrades(tmp_path, monkeypatch):
    monkeypatch.setattr(S, "load_qrcode", lambda: None)
    path, out, err = new_script(tmp_path)
    assert "二维码不可用，请手动录入" in out
    assert S.base32_secret(script_secret(path)) in out.replace(" ", "")   # 照常给出密钥与链接
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600


def test_qr_unprintable_terminal_degrades(tmp_path, monkeypatch):
    pytest.importorskip("qrcode")

    class Ascii(io.StringIO):
        def write(self, s):
            s.encode("ascii")
            return super().write(s)

    assert S.print_qr("otpauth://totp/x", Ascii()) is False


# ---------------------------------------------------------------- check

def test_check_window(tmp_path):
    path, _, _ = new_script(tmp_path)
    secret = script_secret(path)
    step = S.time_step(T0)
    for off in (-1, 0, 1):
        rc, out, _ = run(["check", "--script", str(path)], code=S.totp(secret, step + off))
        assert rc == 0 and out.startswith("一致"), off
    for off in (-2, 2):
        code = S.totp(secret, step + off)
        if any(code == S.totp(secret, step + o) for o in (-1, 0, 1)):
            continue  # 极少数情况下码碰巧相同
        rc, out, _ = run(["check", "--script", str(path)], code=code)
        assert rc == 1 and out.startswith("不一致"), off


def test_check_uses_injected_clock(tmp_path):
    path, _, _ = new_script(tmp_path)
    secret = script_secret(path)
    later = T0 + 10 * 30
    rc, _, _ = run(["check", "--script", str(path)], clock=lambda: later, code=S.totp(secret, S.time_step(later)))
    assert rc == 0


def test_check_accepts_grouped_code(tmp_path):
    path, _, _ = new_script(tmp_path)
    code = S.totp(script_secret(path), S.time_step(T0))
    rc, _, _ = run(["check", "--script", str(path)], code=f" {code[:3]} {code[3:]} ")
    assert rc == 0


@pytest.mark.parametrize("code", ["12345", "1234567", "abcdef", "12345a", "", "١٢٣٤٥٦", "12-456"])
def test_check_rejects_bad_format(tmp_path, code):
    path, _, _ = new_script(tmp_path)
    rc, out, err = run(["check", "--script", str(path)], code=code)
    assert rc == 2 and "6 个数字" in err and out == ""


def test_check_rejects_foreign_file(tmp_path):
    f = tmp_path / "other.sql"
    f.write_text("SELECT 1;\n\\set secret '00112233445566778899aabbccddeeff'\n", encoding="utf-8")
    rc, _, err = run(["check", "--script", str(f)], code="123456")
    assert rc == 2 and "不是本助手生成的脚本" in err
    rc, _, err = run(["check", "--script", str(tmp_path / "missing.sql")], code="123456")
    assert rc == 2 and "找不到" in err


def test_check_warns_on_loose_permissions(tmp_path):
    path, _, _ = new_script(tmp_path)
    os.chmod(path, 0o644)
    rc, _, err = run(["check", "--script", str(path)], code=S.totp(script_secret(path), S.time_step(T0)))
    assert rc == 0 and "0644" in err


# ---------------------------------------------------------------- shred

def test_shred_deletes_script(tmp_path):
    path, _, _ = new_script(tmp_path)
    rc, out, _ = run(["shred", "--script", str(path)])
    assert rc == 0 and not path.exists() and "已覆写并删除" in out


def test_shred_refuses_other_files(tmp_path):
    f = tmp_path / "keep.txt"
    f.write_text("不要删", encoding="utf-8")
    rc, _, err = run(["shred", "--script", str(f)])
    assert rc == 2 and f.read_text(encoding="utf-8") == "不要删"


def test_next_steps_printed(tmp_path):
    path, out, _ = new_script(tmp_path)
    assert f"check --script {path}" in out and f"shred --script {path}" in out
    assert "PSQL_HISTORY=/dev/null psql -X -v HISTFILE=/dev/null -f" in out
    assert "sslmode=verify-full" in out and "执行者须是超级用户；" in out and "BYPASSRLS" not in out
