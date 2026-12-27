"""再练题面与判分版本的提供者（spec 第 4 节“题面”）。

题面复用诊断的出口白名单（diagnosis/presenter._clean：只有 format、stem、options 的键与文字），不含答案、解析、节点、错因。
判分请求要带 rubric_version，题面提供者一并给出（真实题库接入后随 present_item 契约由适配器内容包给，待人确认）。
判分方式（grading）也由题面提供者登记：选题只留验证器或确定性 Rubric 判分的客观题（审查 S7）。平台题目表与契约里还没有
“判分方式”字段，合成题面在夹具里逐题标注；真实来源随 present_item 契约另定（待人确认）。
测试环境用合成实现（fixtures/synthetic-items.json）。真题（specs/aya-item-release）：题面经适配器 present_item 取，判分版本与判分方式
按学科登记在 SUBJECT_GRADING（SubjectGrading）；没有登记的学科没有题面，next 与 answer 回 501。
"""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path
from typing import Protocol

from ..diagnosis.presenter import CLASSIC, ItemView, _clean
from ..diagnosis.profiles import AYA
from ..diagnosis.source import require_test_env

FIXTURE = Path(__file__).with_name("fixtures") / "synthetic-items.json"
ITEM_KEYS = frozenset({"subject", "item_id", "format", "stem", "options", "max_length", "rubric_version", "grading"})
VERSIONED = re.compile(r"^[a-z0-9][a-z0-9\-]{0,47}@\d+\.\d+\.\d+$")
# 判分方式（审查 S7）：validator = 验证器；deterministic_rubric = 确定性 Rubric；model_rubric = 模型按 Rubric 判
# （主观题：只在配置 subjective_subjects 里的学科进再练与复测，specs/zhixing-practice-subjective）
GRADING = frozenset({"validator", "deterministic_rubric", "model_rubric"})


# 真题的判分登记（specs/aya-item-release）：学科 → （判分版本, 判分方式, 收的题型）。阿鸦的单选、多选、填空全部由符号验证器判分
# （adapters/aya/src/methods/grade.ts），判分版本与诊断同一个来源；其他学科的真题接入时各自登记
SUBJECT_GRADING: dict[str, tuple[str, str, frozenset[str]]] = {"aya": (AYA.rubric_version, "validator", CLASSIC)}


class PracticePresenter(Protocol):
    def present(self, subject: str, item_id: str) -> ItemView | None: ...

    def rubric_version(self, subject: str, item_id: str) -> str | None: ...

    def grading(self, subject: str, item_id: str) -> str | None:
        """这道题登记的判分方式（GRADING 之一）；不知道为空（不知道的不当客观题出）。"""
        ...


@lru_cache(maxsize=2)
def load_items(path: str = str(FIXTURE)) -> dict:
    doc = json.loads(Path(path).read_text(encoding="utf-8"))
    if doc.get("format") != "starbuddy-practice-items/1":
        raise RuntimeError("再练合成题面格式不对")
    for it in doc["items"]:
        if set(it) - ITEM_KEYS or not VERSIONED.fullmatch(it.get("rubric_version", "")) or it.get("grading") not in GRADING:
            raise RuntimeError("再练合成题面只能有学科、题号、题型、题面、选项、字数上限、判分版本、判分方式（不能带答案；判分方式必填）")
    return doc


class SyntheticPracticePresenter:
    """测试环境的合成题面。非 test 环境构造即失败（配置层另有一道）。"""

    def __init__(self, env: str, doc: dict | None = None) -> None:
        require_test_env(env, "再练合成题面")
        doc = doc or load_items()
        self._items = {(it["subject"], it["item_id"]): it for it in doc["items"]}

    def present(self, subject: str, item_id: str) -> ItemView | None:
        it = self._items.get((subject, item_id))
        if it is None:
            return None
        view = {"format": it["format"], "stem": it["stem"]}
        for k in ("options", "max_length"):      # max_length 只有简答（text）有，_clean 核对
            if k in it:
                view[k] = it[k]
        return _clean(view)

    def rubric_version(self, subject: str, item_id: str) -> str | None:
        it = self._items.get((subject, item_id))
        return None if it is None else it["rubric_version"]

    def grading(self, subject: str, item_id: str) -> str | None:
        it = self._items.get((subject, item_id))
        return None if it is None else it["grading"]


class SubjectGrading:
    """真题的判分登记：同一学科的题同一个判分版本与判分方式（SUBJECT_GRADING）。只认登记的学科。"""

    def __init__(self, table: dict[str, tuple[str, str, frozenset[str]]] | None = None) -> None:
        self._table = SUBJECT_GRADING if table is None else table

    def rubric_version(self, subject: str, item_id: str) -> str | None:
        row = self._table.get(subject)
        return None if row is None else row[0]

    def grading(self, subject: str, item_id: str) -> str | None:
        row = self._table.get(subject)
        return None if row is None else row[1]

    def formats(self, subject: str) -> frozenset[str]:
        row = self._table.get(subject)
        return frozenset() if row is None else row[2]


class AdapterPracticePresenter:
    """题面经适配器 present_item 取（learning/present_item.py，LEARNING_PRESENT_ITEM_SOURCE=adapter）；present_item 只给题面，
    判分版本与判分方式由判分登记给：测试环境是合成夹具（逐题），真题是 SubjectGrading（按学科，另核对题型在登记里）。"""

    def __init__(self, source, registry: SyntheticPracticePresenter | SubjectGrading) -> None:
        self.source = source
        self.registry = registry

    async def fetch(self, subject: str, item_id: str) -> ItemView | None:
        # 只出判分登记里有的题（客观题、有判分版本）：登记里没有的题不调适配器
        if self.registry.rubric_version(subject, item_id) is None:
            return None
        view = await self.source.fetch(subject, item_id)
        if view is not None and isinstance(self.registry, SubjectGrading) and view["format"] not in self.registry.formats(subject):
            return None  # 这一科的判分登记不管这种题型（例如阿鸦的验证器不判简答）
        return view

    def present(self, subject: str, item_id: str) -> ItemView | None:
        raise RuntimeError("adapter item views are fetched asynchronously (present_view)")

    def rubric_version(self, subject: str, item_id: str) -> str | None:
        return self.registry.rubric_version(subject, item_id)

    def grading(self, subject: str, item_id: str) -> str | None:
        return self.registry.grading(subject, item_id)
