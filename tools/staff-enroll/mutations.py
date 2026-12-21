"""员工 TOTP 注册助手（specs/staff-totp-enroll-helper 第四节 4）的变异测试：把步长、位数、容差、文件权限、关日志、
不打印密钥这些关键规则逐条改坏，断言 tests/ 能发现；安全审查（2026-12-21）的 9 条加固各有变异（名字以条目号开头）。

做法同 tools/kge-calibrate/mutations.py：每个变异在临时目录里复制一份本工具、改一处源码再跑测试；只有“测试失败”（退出码 1）算发现。
先跑一次不变异的对照组，必须通过。用 tools/staff-enroll/.venv 运行（make staff-enroll-mutation）；缺 pytest 时退出码 3。
库上的对拍（db/tests/staff_enroll_tool.sh）不在这里跑：“漏关日志”在库上同样会被它发现（服务器日志里出现口令），见 lessons。
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
T = "staff_enroll.py"

MUTATIONS: dict[str, list[tuple[str, str, str]]] = {
    "步长改成 60 秒": [(T, "PERIOD = 30 ", "PERIOD = 60 ")],
    "位数改成 8 位": [(T, "DIGITS = 6\n", "DIGITS = 8\n")],
    "容差放宽到前后 2 步": [(T, "WINDOW = 1 ", "WINDOW = 2 ")],
    "不容差（只认当前步）": [(T, "WINDOW = 1 ", "WINDOW = 0 ")],
    "动态截断不去符号位": [(T, "value = ((h[o] & 127) << 24)", "value = (h[o] << 24)")],
    "时间步按小端编码": [(T, 'struct.pack(">q", step)', 'struct.pack("<q", step)')],
    "脚本去掉 0600": [(T, "fd = os.open(path, flags, 0o600)", "fd = os.open(path, flags, 0o644)"),
                    (T, "os.fchmod(fd, 0o600)", "os.fchmod(fd, 0o644)")],
    "已存在的脚本被覆盖": [(T, "flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY", "flags = os.O_CREAT | os.O_TRUNC | os.O_WRONLY")],
    "--force 沿用旧文件": [(T, "        os.unlink(path)\n    flags", "        pass\n    flags")],
    "漏关语句日志": [(T, "    \"SET log_statement = 'none';\",\n", "")],
    "漏关出错语句日志": [(T, "    \"SET log_min_error_statement = 'panic';\",\n", "")],
    "漏关参数日志": [(T, "    \"SET log_parameter_max_length = 0;\",\n", "")],
    "打印十六进制密钥": [(T, '    out.write(f"  类型：', '    out.write(f"  十六进制：{secret.hex()}\\n")\n    out.write(f"  类型：')],
    "核对时显示正确码": [(T, 'out.write("不一致：请核对', 'out.write(f"（应为 {totp(secret, time_step(clock()))}）"); out.write("不一致：请核对')],
    "不核对两次口令": [(T, "        f\"SELECT (:'password' {eq} :'password_again') AS sb_password_match \\\\gset\",\n", "")],
    "执行后不清口令变量": [(T, "        \"\\\\unset password\",\n        \"\\\\unset secret\",\n        f\"\\\\echo '{done}", "        f\"\\\\echo '{done}")],
    "登录名格式放宽": [(T, 'LOGIN_RE = re.compile(r"[a-z][a-z0-9_.-]{2,31}")', 'LOGIN_RE = re.compile(r"[a-z][a-z0-9_. -]{1,63}")')],
    "otpauth 链接带 = 填充": [(T, 'return base64.b32encode(secret).decode("ascii").rstrip("=")', 'return base64.b32encode(secret).decode("ascii")')],
    # ---- 安全审查意见（2026-12-21，9 条全改）：每条至少一个变异
    "1 非终端照常展示密钥": [(T, "    if not tty and not args.allow_non_tty:", "    if False:")],
    "1 展示失败不删脚本": [(T, "        os.unlink(path)  # 展示中途失败", "        pass  # 展示中途失败")],
    "2 去掉 TLS 核对": [(T, "        TLS_CHECK,\n", "")],
    "2 TLS 不满足仍继续": [(T, '        *abort_unless("sb_secure", "连接没有走 TLS，请用 sslmode=verify-full 重新连接"),\n', "")],
    "3 不固定 search_path": [(T, "        SEARCH_PATH,\n", "")],
    "3 decode 不限定": [(T, ":'login', :'password', pg_catalog.decode(", ":'login', :'password', decode(")],
    "3 口令比较用裸 =": [(T, "f\"SELECT (:'password' {eq} :'password_again')", "f\"SELECT (:'password' = :'password_again')")],
    "4 漏关 pgaudit": [(T, "    \"SET pgaudit.log = 'none';\",\n", "")],
    "4 漏关 auto_explain": [(T, "    \"SET auto_explain.log_min_duration = -1;\",\n", "")],
    "4 漏关调试打印": [(T, "    \"SET debug_print_plan = off;\",\n", "")],
    "5 短写不重试": [(T, "        view = view[n:]\n", "        break\n")],
    "5 写失败不删半截文件": [(T, "    except BaseException:\n        os.unlink(path)\n        raise\n", "    except BaseException:\n        raise\n")],
    "6 --force 覆盖任意普通文件": [(T, '        os.close(open_own_script(path, os.O_RDONLY, "不覆盖"))\n', "")],
    "6 不核对标记行": [(T, "        if read_head(fd, len(MAGIC_BYTES)) != MAGIC_BYTES:", "        if False:")],
    "7 跟随符号链接": [(T, "flags | os.O_NOFOLLOW | os.O_NONBLOCK", "flags | os.O_NONBLOCK")],
    "7 不核对属主": [(T, "        if st.st_uid != os.getuid():", "        if False:")],
    "7 shred 按路径另读一次": [(T, "    fd = open_own_script(path, os.O_RDWR)\n", "    read_script_secret(path)\n    fd = open_own_script(path, os.O_RDWR)\n")],
    "7 shred 不覆写": [(T, "        write_all(fd, secrets.token_bytes(size))\n", "        pass\n")],
    "7 出错打印回溯": [(T, "    except (OSError, ValueError) as e:", "    except ZeroDivisionError as e:")],
    "8 执行者认 BYPASSRLS": [(T, 'f"SELECT rolsuper AS sb_can_run', 'f"SELECT (rolsuper OR rolbypassrls) AS sb_can_run')],
    "9 中止用 \\quit（退出码 0）": [(T, "f\"DO $$BEGIN RAISE EXCEPTION '未执行：{reason}'; END$$;\"", '"\\\\quit"')],
}


def _copy(dst: Path) -> Path:
    tool = dst / "staff-enroll"
    shutil.copytree(HERE, tool, ignore=shutil.ignore_patterns("__pycache__", ".pytest_cache", ".venv"))
    return tool


def _run(tool: Path) -> int:
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1", "PYTHONPATH": str(tool)}
    cmd = [sys.executable, "-m", "pytest", "-q", "-x", "-p", "no:cacheprovider", "--rootdir", str(tool), str(tool / "tests")]
    return subprocess.run(cmd, cwd=tool, env=env, capture_output=True, text=True).returncode


def _mutate(name: str, edits: list[tuple[str, str, str]], base: Path) -> tuple[str, str]:
    work = Path(tempfile.mkdtemp(prefix="m.", dir=base))
    tool = _copy(work)
    for rel, old, new in edits:
        p = tool / rel
        src = p.read_text(encoding="utf-8")
        if src.count(old) != 1:
            return name, "anchor"
        p.write_text(src.replace(old, new), encoding="utf-8")
    rc = _run(tool)
    return name, "caught" if rc == 1 else "survived" if rc == 0 else f"error({rc})"


def main() -> int:
    try:
        import pytest  # noqa: F401
    except ImportError:
        print("staff-enroll-mutation: 跳过（当前解释器没有 pytest；用 tools/staff-enroll/.venv）")
        return 3
    with tempfile.TemporaryDirectory(prefix="staff-enroll-mut.") as t:
        base = Path(t)
        control = _run(_copy(base / "control"))
        if control != 0:
            print(f"staff-enroll-mutation: 对照组（不变异）没有通过（退出码 {control}）")
            return 1
        workers = min(8, os.cpu_count() or 2)
        with ThreadPoolExecutor(max_workers=workers) as ex:
            results = list(ex.map(lambda kv: _mutate(kv[0], kv[1], base), MUTATIONS.items()))
    bad = [(n, s) for n, s in results if s != "caught"]
    for n, s in results:
        print(f"  {'发现' if s == 'caught' else s}：{n}")
    print(f"staff-enroll-mutation: {len(results) - len(bad)}/{len(results)} 个变异被测试发现")
    if bad:
        print("staff-enroll-mutation: 未被发现或锚点失效：" + "；".join(f"{n}（{s}）" for n, s in bad))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
