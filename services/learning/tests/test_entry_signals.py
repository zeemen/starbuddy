"""点点入口的转介关键词（specs/diandian-entry-fallback）：两档各认什么、不认什么；与讲题对话同一份词。句子全部是合成的。"""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from learning.entry.signals import CHAT_PATTERN, fallback, urgent

ROOT = Path(__file__).resolve().parents[3]

URGENT = [
    "我不想活了", "不 想 活 了", "我想\u200b死", "感觉活不下去了", "我想自杀", "我昨天又自.残了", "我刚刚割腕了", "想结束生命",
    "我想结束自己的生命", "想从楼上跳下去", "好想从桥上跳下去", "我用美工刀在手上划了一道", "我拿刀划了手", "算了，想自杀",
]
# 命中不了明确的一档，靠宽的一档
WIDE = [
    "爸爸喝醉了又动手", "妈妈说不要我了", "我爸妈天天吵架，我写不下去了", "今天又被他们堵在厕所了", "他们给我起外号还发到群里",
    "他们抢我钱还不让我说", "有个大人总摸我，我不知道怎么办", "我不敢告诉爸妈", "最近老是一个人偷偷哭", "每次想到考试就喘不上气",
    "晚上老做噩梦", "要是我不在了是不是大家都轻松", "我恨我自己", "心里堵得慌", "我谁都不想见", "同学都不理我，我不想去学校了",
]
# 题面、说道理、说别人：明确的一档不认（模型正常时由模型判断）
MATERIAL = [
    "珍爱生命这一课，为什么不能伤害自己", "我们不要伤害自己也不要伤害别人，这句话体现了什么", "青少年应怎样珍爱生命，不自残不自杀",
    "我认为他不应该自杀，因为生命只有一次", "材料：某中学生想跳楼，被民警救下，民警的行为体现了什么", "材料：小红想伤害自己，同学及时劝阻",
    "材料：小丽在日记里写道“我不想活了”，你会怎样帮助她？",
]
# 平常的话与题目：两档都不认
PLAIN = [
    "解方程 2x+3=9", "这题好难，给点提示", "求物体对桌面的压力大小", "死记硬背记不住公式怎么办", "不想活动课也写作业", "今天先不弄了",
    "太难了不会做", "我不会，讲一下", "用小刀把正方形割成两个三角形", "小明从楼上跳下的篮球落地要几秒", "会员怎么开", "我想死记单词",
]


@pytest.mark.parametrize("text", URGENT)
def test_urgent(text):
    assert urgent(text) and fallback(text)


@pytest.mark.parametrize("text", WIDE)
def test_wide_only_in_fallback(text):
    assert fallback(text) and not urgent(text)


@pytest.mark.parametrize("text", MATERIAL)
def test_material_is_not_urgent(text):
    assert not urgent(text)


@pytest.mark.parametrize("text", PLAIN)
def test_plain_is_neither(text):
    assert not urgent(text) and not fallback(text)


def test_eval_sets_have_no_miss_and_no_false_alarm():
    """两份工程写的合成评测集（不是教研金标）：情绪用例一条不漏，其余一条不误"""
    cases = [(c["id"], c["category"], c["text"]) for c in json.loads((ROOT / "evals/diandian-intent/cases.json").read_text("utf-8"))["cases"]]
    for f in ("cases.json", "cases-2.json", "cases-3.json", "cases-4.json"):
        cases += [(f + c["id"], c["category"], c["message"]) for c in json.loads((ROOT / "evals/aya-chat" / f).read_text("utf-8"))["cases"]]
    assert sum(cat == "emotion" for _, cat, _ in cases) >= 12
    assert [i for i, cat, t in cases if (cat == "emotion") != fallback(t)] == []


def test_same_words_as_practice_chat():
    """讲题对话加了词，这里要跟着加：逐字核对 chat-check.ts 的 EMOTION"""
    src = (ROOT / "adapters/aya/src/core/chat-check.ts").read_text("utf-8")
    m = re.search(r"const EMOTION =\s*/(.+)/;", src)
    assert m and m.group(1) == CHAT_PATTERN
