"""测试用 tools/staff-enroll/.venv 运行（make staff-enroll-test）：把本工具目录加进 sys.path。全部合成数据（规则 8）。"""
from __future__ import annotations

import sys
from pathlib import Path

TOOL = Path(__file__).resolve().parents[1]
if str(TOOL) in sys.path:
    sys.path.remove(str(TOOL))
sys.path.insert(0, str(TOOL))
