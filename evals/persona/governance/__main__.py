"""命令行（在 evals/persona 目录下运行）：
- python -m governance run …：人设回归（参数见 governance/run.py）；
- python -m governance lessons --draft <草稿>：讲评课草稿的人设自检（governance/lessons.py，specs/lesson-authoring-check PR 2）。
"""
from __future__ import annotations

import argparse
import sys

from .common import CODE_ROOT
from .lessons import main_lessons
from .run import main_run


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="governance")
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--root", default=str(CODE_ROOT))
    r.add_argument("--registry", default="packages/personas/registry.yaml")
    r.add_argument("--role")
    r.add_argument("--base")
    r.add_argument("--strict", action="store_true")
    r.add_argument("--out")
    r.add_argument("--no-baseline", action="store_true")
    r.add_argument("--json-only")
    les = sub.add_parser("lessons")
    les.add_argument("--draft", required=True)
    les.add_argument("--root", default=str(CODE_ROOT))
    les.add_argument("--registry", default="packages/personas/registry.yaml")
    a = ap.parse_args(argv)
    return main_lessons(a) if a.cmd == "lessons" else main_run(a)


if __name__ == "__main__":
    sys.exit(main())
