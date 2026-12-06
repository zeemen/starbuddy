"""变式题出题任务 Prompt 与模型路由接入（specs/variant-draft-pipeline PR 2，[NEEDS-HUMAN]：新任务 Prompt，教研审）。

- 两段（计划、逐题）都走路由表 T8（后台批量生产）、数据级别 L0：请求只含源题的公共字段，发出前再扫一遍个人层字段名与个人信息模式；
  路由表 T8 只接 L0，不改路由配置，不新增供应商。
- 这两段 Prompt 是出题任务的指令，不是任何角色的人设 Prompt：登记在 packages/personas/registry.yaml 的 tasks（版本与指纹锁），
  改动要升 PROMPT_VERSION 并重算 prompts.lock。
- 每次请求的 usage_id 与 idempotency_key 都用流水线派生的 key（同输入重跑命中幂等，修复请求另有 key）。
- 模型标识只记在路由的调用记录里；草稿只记 source_version（prompt:<模板>@<版本>）。
- 本仓不连任何真实模型：测试用路由 test 环境的假供应商（knowledge.compiler.full.fake_router）。
"""
from __future__ import annotations

import json
from typing import Any

from ..compiler.full import _router_module
from .explore import assert_public

PROMPT_TEMPLATE = "kge-variant-aya"
PROMPT_VERSION = "0.1.0"

PLAN_SYSTEM_PROMPT = (
    "你是初中数学变式题的出题助手，产出交教研审核，不直接给学生。只根据用户消息里给出的源题公共信息"
    "（题干、标准答案、主考点的名称与范围、可用的陷阱码与错因），为这道题设计若干道变式题的计划。\n"
    "要求：每道变式题保留同一个主考点、同一类易错陷阱，只改数值、情境或设问方式；不超出主考点的 includes，"
    "不涉及 excludes；各道变式题之间要有区别；目标难度只能是 easier、same、harder 之一。\n"
    "不写人名、学校、地区，不使用任何角色的名字、称呼或口头禅，不写个人信息或群体统计。\n"
    "只输出一个 JSON 对象，不加任何说明文字："
    "{\"variants\": [{\"change\": \"改什么\", \"keep\": \"保留什么\", \"target_difficulty\": \"same\"}]}；"
    "change 与 keep 各不超过 200 字。"
)

ITEM_SYSTEM_PROMPT = (
    "你是初中数学变式题的出题助手，产出交教研审核，不直接给学生。按用户消息里的源题公共信息与一条变式计划，写一道变式题。\n"
    "题目要求：题型与源题相同（format 取 fill 或 single）；题干用中文，公式写在 $...$ 里；题干里不得出现标准答案；"
    "不写人名、学校、地区，不使用任何角色的名字、称呼或口头禅，不写个人信息或群体统计。\n"
    "单选题：给 4 个选项，键为 A、B、C、D，answer 只写正确选项的键；每个错误选项在 traps 里写它对应的陷阱码，"
    "陷阱码只能从给出的陷阱表里选。填空题：不写 options；answer 写标准答案的全部等价写法（不超过 4 种）；"
    "可以在 wrong_answer_traps 里写常见错误答案（pattern）与对应陷阱码。\n"
    "必须给出答案依据 answer_basis，供程序独立复算：\n"
    "- 化简或计算题：{\"kind\": \"identity\", \"expr\": 题干里要化简或计算的式子}；\n"
    "- 解一元方程：{\"kind\": \"substitution\", \"equation\": 恰好一个等号的方程, \"variable\": 未知数（一个小写字母）}，"
    "此时标准答案写成数值或“未知数=数值”；\n"
    "- 其余不能程序复算的题：{\"kind\": \"none\", \"reason\": 原因}。\n"
    "答案依据里的式子只用数字、单个字母变量、加减乘除、括号、乘方、\\frac、\\sqrt。\n"
    "只输出一个 JSON 对象，不加任何说明文字：{\"format\": ..., \"stem\": ..., \"options\": [...], \"answer\": [...], "
    "\"wrong_answer_traps\": [...], \"answer_basis\": {...}}；不需要的字段不写。"
)

_REPAIR = "上一次的输出不合格：{errors}。请按要求只输出修正后的 JSON 对象。"


def _feedback(feedback: list[str]) -> tuple[dict[str, str], ...]:
    return ({"role": "user", "content": _REPAIR.format(errors="；".join(feedback[:5]))},) if feedback else ()


def build_plan_messages(payload: dict[str, Any], count: int, feedback: list[str]) -> tuple[dict[str, str], ...]:
    assert_public(payload)
    body = {"source": payload, "count": count}
    return ({"role": "system", "content": PLAN_SYSTEM_PROMPT},
            {"role": "user", "content": f"源题公共信息与需要的变式题数量（JSON）：{json.dumps(body, ensure_ascii=False, sort_keys=True)}"},
            *_feedback(feedback))


def build_item_messages(payload: dict[str, Any], variant: dict[str, Any], feedback: list[str]) -> tuple[dict[str, str], ...]:
    assert_public(payload)
    assert_public(variant)  # 计划来自模型：再扫一遍，个人信息不随计划带进下一次请求
    body = {"source": payload, "plan": variant}
    return ({"role": "system", "content": ITEM_SYSTEM_PROMPT},
            {"role": "user", "content": f"源题公共信息与这道变式题的计划（JSON）：{json.dumps(body, ensure_ascii=False, sort_keys=True)}"},
            *_feedback(feedback))


class RouterGenerator:
    """pipeline.Generator 的模型路由实现：两段都是 T8 × L0，usage_id 与 idempotency_key 用流水线给的 key"""

    source_version = f"prompt:{PROMPT_TEMPLATE}@{PROMPT_VERSION}"

    def __init__(self, router: Any) -> None:
        self.router = router

    async def _route(self, subject: str, messages: tuple[dict[str, str], ...], key: str) -> str:
        mr = _router_module()
        req = mr.RouteRequest(task=mr.Task.T8, data_class=mr.DataClass.L0, subject=subject, prompt_template=PROMPT_TEMPLATE,
                              prompt_version=PROMPT_VERSION, messages=messages, usage_id=key, idempotency_key=key)
        res = await self.router.route(req)
        return str(res.output)

    async def plan(self, payload: dict[str, Any], count: int, key: str, feedback: list[str]) -> str:
        return await self._route(payload["subject"], build_plan_messages(payload, count, feedback), key)

    async def item(self, payload: dict[str, Any], variant: dict[str, Any], key: str, feedback: list[str]) -> str:
        return await self._route(payload["subject"], build_item_messages(payload, variant, feedback), key)
