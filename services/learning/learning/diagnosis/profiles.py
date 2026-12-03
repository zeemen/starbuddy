"""诊断会话的学科配置（specs/zhixing-diagnosis-session 第三节 PR 1 第 1 条）。

每个学科一份：选题算法与参数、判分信封里的 Rubric 版本与内容版本、题面题型与作答校验。阿鸦的取值与之前的模块常量逐字节相同
（RUBRIC_VERSION、CONTENT_VERSION、Params() 缺省值）。没有配置的学科开始诊断一律 400 SUBJECT_NOT_SUPPORTED。

道法：
- 选题 zhixing-diag-cover@0.1.0（engine.trace_cover）：8 题、35 分钟、每题预留 240 秒，不出过程题与讲解题（第八节第 3 条；
  数值改了要升算法版本）；
- 题面只收 text（简答，present_item 的 short_answer）；作答只收 {text}，长度不超过题面的 max_length（最多 4000 字）；
- Rubric 版本与阿鸦一样是按学科的常量：合成内容包的 zhixing-synthetic@0.1.0（知行适配器核对与内容包一致）。真实题库接入后
  随内容包另定（lessons 待人确认）。
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from .engine import ALGORITHM_VERSION, COVER_ALGORITHM_VERSION, TRACES, Params, Trace
from .presenter import CLASSIC


@dataclass(frozen=True)
class Profile:
    subject: str
    algorithm_version: str
    params: Params
    rubric_version: str
    content_version: dict
    formats: frozenset[str]

    @property
    def trace(self) -> Callable[..., Trace]:
        return TRACES[self.algorithm_version]


AYA = Profile(
    subject="aya", algorithm_version=ALGORITHM_VERSION, params=Params(), rubric_version="aya-symbolic-ts@0.1.0",
    # 阿鸦内容包的六段（adapters/aya/content/pack.json 的 curriculum）；真实题库接入后由 present_item 的内容版本给出
    content_version={"region": "nanjing", "exam_year": 2027, "grade": 9, "textbook_version": "suke-2024", "subject": "aya",
                     "content_version": "0.1.0"},
    formats=CLASSIC)

ZHIXING = Profile(
    subject="zhixing", algorithm_version=COVER_ALGORITHM_VERSION,
    params=Params(item_limit=8, time_budget_sec=2100, process_count=0, explain_count=0, adaptive_step_sec=240),
    rubric_version="zhixing-synthetic@0.1.0",
    # 知行内容包的六段（adapters/zhixing/content/pack.json；与 tests/test_e2e_zhixing.py 的 CV 相同）
    content_version={"region": "nanjing", "exam_year": 2027, "grade": 9, "textbook_version": "bubian-2024", "subject": "zhixing",
                     "content_version": "0.1.0"},
    formats=frozenset({"text"}))

PROFILES: dict[str, Profile] = {p.subject: p for p in (AYA, ZHIXING)}
