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


def new_script(tmp_path: Path, name="enroll.sql", *extra) -> tuple[Path, str, str]:
    path = tmp_path / name
    rc, out, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(path), *extra])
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
                "SET log_parameter_max_length = 0;", "SET log_parameter_max_length_on_error = 0;"):
        assert sql in lines[:first_sensitive], sql
    assert "\\set ON_ERROR_STOP on" in lines[:first_sensitive] and "\\set ECHO none" in lines[:first_sensitive]
    # 口令只经 \prompt 输入，两次核对；脚本里没有口令值
    assert [l for l in lines if l.startswith("\\prompt")] == [
        l for l in lines if re.fullmatch(r"\\prompt '[^']*' (password|password_again)", l)]
    assert len([l for l in lines if l.startswith("\\prompt")]) == 2
    assert not any(re.match(r"\\set (password|password_again)\b", l) for l in lines)
    assert "SELECT (:'password' = :'password_again') AS sb_password_match \\gset" in lines
    call = "SELECT platform.staff_enroll(:'account', :'login', :'password', decode(:'secret', 'hex'));"
    assert lines.count(call) == 1 and "staff_reset" not in text
    after = lines[lines.index(call) + 1:]
    assert "\\unset password" in after and "\\unset secret" in after
    # 不一致就退出：比较之后、调用之前有 \quit
    between = lines[lines.index("SELECT (:'password' = :'password_again') AS sb_password_match \\gset"):lines.index(call)]
    assert "\\quit" in between
    # 变量都用 psql 的 :'var' 引用，SQL 里没有拼接的值
    assert f"\\set account '{ACCOUNT}'" in lines and f"\\set login '{LOGIN}'" in lines
    assert not any(ACCOUNT in l or LOGIN in l for l in lines if not l.startswith(("\\set", "--")))


def test_reset_script_calls_staff_reset(tmp_path):
    path = tmp_path / "reset.sql"
    rc, out, err = run(["reset", "--account", ACCOUNT, "--login", LOGIN, "--out", str(path)])
    assert rc == 0, err
    text = path.read_text(encoding="utf-8")
    assert "SELECT platform.staff_reset(:'account', :'password', decode(:'secret', 'hex'));" in text
    assert "staff_enroll(" not in text and "AND login = :'login'" in text
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    assert "StarBuddy-staging:teacher.syn?" in out
    path2 = tmp_path / "reset2.sql"
    rc, out, _ = run(["reset", "--account", ACCOUNT, "--out", str(path2)])
    assert rc == 0 and "\\set login" not in path2.read_text(encoding="utf-8") and f"StarBuddy-staging:{ACCOUNT}?" in out


def test_each_run_generates_a_new_secret(tmp_path):
    a, _, _ = new_script(tmp_path, "a.sql")
    b, _, _ = new_script(tmp_path, "b.sql")
    assert script_secret(a) != script_secret(b)


def test_existing_script_is_not_overwritten(tmp_path):
    path, _, _ = new_script(tmp_path)
    before = path.read_bytes()
    rc, out, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(path)])
    assert rc == 2 and "已存在" in err and path.read_bytes() == before
    assert out == ""                                   # 写不了脚本就不展示密钥


def test_force_recreates_with_0600(tmp_path):
    path = tmp_path / "old.sql"
    path.write_text("旧文件", encoding="utf-8")
    os.chmod(path, 0o644)
    rc, _, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(path), "--force"])
    assert rc == 0, err
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600 and path.read_text(encoding="utf-8").startswith(S.SCRIPT_MAGIC)


def test_symlink_is_refused(tmp_path):
    target = tmp_path / "target"
    target.write_text("x", encoding="utf-8")
    link = tmp_path / "link.sql"
    link.symlink_to(target)
    rc, _, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(link)])
    assert rc == 2 and target.read_text(encoding="utf-8") == "x"
    rc, _, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(link), "--force"])
    assert rc == 2 and "不是普通文件" in err and target.read_text(encoding="utf-8") == "x"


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
    rc, out, err = run(["new", "--login", login, "--account", ACCOUNT, "--out", str(path)])
    assert rc == 2 and "登录名" in err and not path.exists() and out == ""


@pytest.mark.parametrize("account", ["5a5a0000", "{5a5a0000-0000-4000-8000-00000000005a}", "5a5a0000-0000-4000-8000-00000000005a' OR '1",
                                     "urn:uuid:5a5a0000-0000-4000-8000-00000000005a", "5a5a0000-0000-4000-8000-00000000005a\n"])
def test_bad_account_rejected(tmp_path, account):
    path = tmp_path / "x.sql"
    rc, out, err = run(["new", "--login", LOGIN, "--account", account, "--out", str(path)])
    assert rc == 2 and "UUID" in err and not path.exists()


def test_account_is_lowercased(tmp_path):
    path = tmp_path / "x.sql"
    rc, _, _ = run(["new", "--login", LOGIN, "--account", ACCOUNT.upper(), "--out", str(path)])
    assert rc == 0 and f"\\set account '{ACCOUNT}'" in path.read_text(encoding="utf-8")


def test_missing_directory_rejected(tmp_path):
    rc, _, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(tmp_path / "no" / "x.sql")])
    assert rc == 2 and "不存在" in err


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


def test_non_tty_stdout_warns_on_stderr(tmp_path):
    _, _, err = new_script(tmp_path)
    assert "不是终端" in err
    rc, out, err = run(["new", "--login", LOGIN, "--account", ACCOUNT, "--out", str(tmp_path / "t.sql")], tty=True)
    assert rc == 0 and "不是终端" not in err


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
