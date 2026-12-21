"""log-field-check 异常文字规则（specs/log-no-db-error-text，含标准错误）的变异测试：把 check.py 的规则逐条改坏，断言 --self-test 能发现。

做法：每个变异在临时目录里按仓库结构放一份 check.py（tools/log-field-check/check.py），services 软链接回仓库（只读，check.py 只解析源码），
改一处再跑 --self-test 与全量扫描；只有退出码 1 算发现。先跑一次不变异的对照组，必须两项都通过。只用标准库，约 10 秒。

  python3 tools/log-field-check/mutations.py
"""
from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
CHECK = HERE / "check.py"

MUTATIONS: dict[str, tuple[str, str]] = {
    "去掉异常文字规则（日志调用不查）": (
        '            self._check(node, list(node.args) + [k.value for k in node.keywords if k.arg != "exc_info"], "日志调用")\n',
        "            pass\n"),
    "放行 e.detail": ('SAFE_ATTRS = frozenset({"sqlstate", "code", "status", "__class__"})',
                     'SAFE_ATTRS = frozenset({"sqlstate", "code", "status", "__class__", "detail"})'),
    "嵌套 except 丢掉外层的异常名": ("            self.names[node.name] = extra\n", "            self.names = {node.name: extra}\n"),
    "自定义错误的常量属性不核对构造处": ("                if not const:\n", "                if False:\n"),
    "去掉标准错误规则（print 不查）": (
        '            self._check(node, list(node.args) + [k.value for k in node.keywords if k.arg != "file"], "写标准错误的 print", stderr=True)\n',
        "            pass\n"),
    "本仓错误类放行扩到 Exception": ('    "SystemExit",  ', '    "SystemExit", "Exception",  '),
}


def run(root: Path) -> tuple[int, int]:
    """副本里的 check.py：--self-test 与全量扫描的退出码"""
    py = [sys.executable, str(root / "tools/log-field-check/check.py")]
    a = subprocess.run([*py, "--self-test"], capture_output=True, text=True, timeout=120).returncode
    b = subprocess.run(py, capture_output=True, text=True, timeout=120).returncode
    return a, b


def copy(work: Path) -> Path:
    (work / "tools/log-field-check").mkdir(parents=True)
    shutil.copy2(CHECK, work / "tools/log-field-check/check.py")
    (work / "services").symlink_to(ROOT / "services", target_is_directory=True)
    return work / "tools/log-field-check/check.py"


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="starbuddy-logcheck-mut.") as d:
        copy(Path(d) / "control")
        if run(Path(d) / "control") != (0, 0):
            print("log-field-check-mutation: 失败（对照组没有通过）")
            return 1
        missed = 0
        for i, (name, (old, new)) in enumerate(MUTATIONS.items()):
            work = Path(d) / f"m{i}"
            p = copy(work)
            src = p.read_text(encoding="utf-8")
            if src.count(old) != 1:
                print(f"  变异本身写错（原文不唯一或找不到）：{name}")
                missed += 1
                continue
            p.write_text(src.replace(old, new), encoding="utf-8")
            if 1 not in run(work):
                print(f"  漏检：{name}")
                missed += 1
    if missed:
        print(f"log-field-check-mutation: 失败，{missed}/{len(MUTATIONS)} 个变异没有被发现")
        return 1
    print(f"log-field-check-mutation: 通过（{len(MUTATIONS)} 个变异全部被发现）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
