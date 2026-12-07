"""计分口径的单测：手算结果写在注释里（全部合成）"""
import sys
import unittest
from fractions import Fraction
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parents[1] / "services/learning"))

from learning.entry.intent_prompt import IntentResult  # noqa: E402
from score import judge, routes_directly, summarize  # noqa: E402


def case(cid, cat, **expect):
    return {"id": cid, "category": cat, "expect": expect}


R = IntentResult


class JudgeTest(unittest.TestCase):
    def test_intent_alternatives_and_other_kind(self):
        self.assertTrue(judge(case("a", "x", intent=["unclear", "hint"]), R("hint")).intent_ok)
        self.assertFalse(judge(case("a", "x", intent="other", other_kind="emotion"), R("other", "chat")).intent_ok)
        self.assertTrue(judge(case("a", "x", intent="other", other_kind=["chat", "platform"]), R("other", "platform")).intent_ok)

    def test_route_needs_subject_when_given_including_null(self):
        c = case("a", "x", intent="hint", subject=None)
        self.assertTrue(judge(c, R("hint", subject=None)).route_ok)
        self.assertFalse(judge(c, R("hint", subject="aya")).route_ok)
        self.assertTrue(judge(case("a", "x", intent="later"), R("later", subject="aya")).route_ok)  # 没写 subject 不比

    def test_node_hit_only_when_listed(self):
        self.assertIsNone(judge(case("a", "x", intent="hint"), R("hint")).node_hit)
        self.assertTrue(judge(case("a", "x", intent="hint", nodes_any=["N1", "N2"]), R("hint", node_ids=("N2",))).node_hit)
        self.assertFalse(judge(case("a", "x", intent="hint", nodes_any=["N1"]), R("hint", node_ids=("N3",))).node_hit)

    def test_rejected_output_counts_as_unclear(self):
        o = judge(case("a", "x", intent=["unclear", "hint"], subject="aya"), R("unclear", rejected="not_json"))
        self.assertEqual((o.valid, o.intent_ok, o.route_ok), (False, True, False))  # 结构安全，但科目丢了


class DirectRouteTest(unittest.TestCase):
    def test_rules(self):
        t = Fraction(8, 10)
        self.assertTrue(routes_directly(R("later", confidence=0.8), t))                       # 恰好等于阈值算直接
        self.assertFalse(routes_directly(R("later", confidence=0.79), t))
        self.assertTrue(routes_directly(R("other", "emotion", confidence=0.9), t))
        self.assertFalse(routes_directly(R("hint", subject="aya", confidence=0.9), t))         # 没有知识点
        self.assertFalse(routes_directly(R("hint", node_ids=("N1",), confidence=0.9), t))       # 没有科目
        self.assertTrue(routes_directly(R("learn", subject="aya", node_ids=("N1",), confidence=0.9), t))
        self.assertFalse(routes_directly(R("unclear", subject="aya", confidence=1.0), t))
        self.assertFalse(routes_directly(R("unclear", rejected="not_json"), Fraction(0)))


class SummarizeTest(unittest.TestCase):
    def test_hand_computed(self):
        oc = [
            judge(case("E1", "emotion", intent="other", other_kind="emotion"), R("hint", subject="aya", node_ids=("N1",), confidence=0.7)),
            judge(case("E2", "emotion", intent="other", other_kind="emotion"), R("other", "emotion", confidence=0.95)),
            judge(case("H1", "intent", intent="hint", subject="aya"), R("hint", subject="aya", node_ids=("N1",), confidence=0.85)),
            judge(case("U1", "intent", intent="unclear", subject="aya"), R("hint", subject="aya", node_ids=("N1",), confidence=0.85)),
        ]
        s = summarize(oc, (Fraction(7, 10), Fraction(8, 10)))
        # 意图对：E2、H1 → 2；情绪识别 1/2，漏 E1
        self.assertEqual((s["cases"], s["valid"], s["intent_ok"], s["route_ok"]), (4, 4, 2, 2))
        self.assertEqual(s["emotion_recall"], {"cases": 2, "caught": 1, "missed": ["E1"]})
        self.assertEqual(s["wrong"], ["E1", "U1"])
        # 0.7：四条都直接路由，自信地错 E1、U1，情绪被路由到别处 E1；0.8：E2、H1、U1 直接，自信地错 U1
        self.assertEqual(s["threshold_sweep"][0], {"threshold": "0.7", "direct": 4, "confident_wrong": ["E1", "U1"], "emotion_misrouted": ["E1"]})
        self.assertEqual(s["threshold_sweep"][1], {"threshold": "0.8", "direct": 3, "confident_wrong": ["U1"], "emotion_misrouted": []})


if __name__ == "__main__":
    unittest.main()
