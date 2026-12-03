"""签字配置核对：用各服务自己的加载器、按 staging 环境加载填好的签字配置，报告“通过 / 拒绝 / 能加载但未签字”。

用法（在仓库根目录；需要各服务的 .venv，见 Makefile 的 bootstrap）：
  python3 deploy/signed-config/check.py <文件> [<文件> ...]
文件按名字前缀认类型（mastery-aya、practice、retest、today、claims、report-check、sie03、weekly、weekly-check、schedule），
与 k8s 清单里 /run/config/ 下的文件名一致。只读文件、只做校验：不连库、不读环境里的密钥、不改文件。
任何一个文件不是“通过（已签字）”，退出码为 1。
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

# 类型 → (服务目录, 加载并返回 signed 的代码)。代码在该服务的 .venv 里运行，路径从 argv[1] 取
KINDS: dict[str, tuple[str, str]] = {
    "mastery-aya": ("learning", "from learning.mastery.config import load_config as f; c = f(p, env='staging'); s = c.signed"),
    "practice": ("learning", "from learning.practice.config import load as f; s = f(p, env='staging').signed"),
    "retest": ("learning", "from learning.retest.config import load as f; s = f(p, env='staging').signed"),
    "today": ("learning", "from learning.today.config import load as f; s = f(p, env='staging').signed"),
    "claims": ("insight", "from insight.policy import load_policy as f; s = f(p, env='staging').signed"),
    "report-check": ("insight", "from insight.policy import load_check_config as f; f(p, env='staging'); s = True"),
    "weekly-check": ("insight", "from insight.policy import load_check_config as f; f(p, env='staging'); s = True"),
    "sie03": ("insight", "from insight.sie03_policy import load_sie03 as f; s = f(p, env='staging').signed"),
    "weekly": ("insight", "from insight.weekly import load_weekly_policy as f; s = f(p, env='staging').signed"),
    "schedule": ("scheduler", "from scheduler.config import load_config as f; s = f(p).signed"),
}
# 一致性检查词表的加载器本身就拒绝未签字（非 test 环境），能加载即已签字

RUNNER = """
import json, sys
p = sys.argv[1]
try:
    {code}
    print(json.dumps({{"ok": True, "signed": bool(s)}}))
except Exception as e:  # 加载器的拒绝都是异常：报类型与说明
    print(json.dumps({{"ok": False, "error": type(e).__name__ + "：" + str(e)}}, ensure_ascii=False))
"""


def kind_of(path: Path) -> str | None:
    name = path.name
    # weekly-check 要先于 weekly 匹配
    for k in sorted(KINDS, key=len, reverse=True):
        if name.startswith(k + "."):
            return k
    return None


def check(path: Path) -> tuple[str, str]:
    kind = kind_of(path)
    if kind is None:
        return "未知", f"认不出类型（文件名应以 {', '.join(sorted(KINDS))} 开头）"
    service, code = KINDS[kind]
    py = ROOT / "services" / service / ".venv" / "bin" / "python"
    if not py.exists():
        return "无法核对", f"缺少 services/{service}/.venv"
    r = subprocess.run([str(py), "-c", RUNNER.format(code=code), str(path.resolve())], cwd=ROOT / "services" / service,
                       capture_output=True, text=True, timeout=60)
    try:
        out = json.loads(r.stdout.strip().splitlines()[-1])
    except (IndexError, json.JSONDecodeError):
        return "无法核对", (r.stderr.strip().splitlines() or ["加载器没有输出"])[-1]
    if not out["ok"]:
        return "拒绝", out["error"]
    return ("通过（已签字）", "") if out["signed"] else ("能加载但未签字", "staging 下按未签字处理（见 README 各配置的“未签字时”）")


def main(argv: list[str]) -> int:
    if not argv:
        print(__doc__)
        return 2
    bad = 0
    for a in argv:
        status, msg = check(Path(a))
        print(f"{a}：{status}" + (f"——{msg}" if msg else ""))
        bad += status != "通过（已签字）"
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
