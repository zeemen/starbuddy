"""排序指标（specs/retrieval-rank-metrics）：与手算一致；相关性按块算、规范化与判定规则相同。全部是合成数据。"""
from __future__ import annotations

import math

import pytest

import compare_retrieval as cr  # 先导入：它把 services/knowledge 加进 sys.path
import rank_metrics as rm
from knowledge.retrieval.chunks import Source
from knowledge.retrieval.pipeline import ContextPack, Segment

L3 = math.log2(3)


def test_recall_counts_each_item_once_and_cuts_at_k():
    hits = [{0}, {0}, set(), {1}, {2}]
    assert rm.recall_at_k(hits, 3, 5) == 1.0
    assert rm.recall_at_k(hits, 3, 2) == pytest.approx(1 / 3)       # 两块都覆盖条目 0，只算一次
    assert rm.recall_at_k(hits, 4, 5) == 0.75
    assert rm.recall_at_k([{0, 1}], 2, 1) == 1.0                    # 一块覆盖两条
    assert rm.recall_at_k([], 2, 5) == 0.0 and rm.recall_at_k([{0}], 0, 5) == 0.0


def test_hit_and_reciprocal_rank():
    assert rm.hit_at_k([set(), {0}], 5) == 1.0 and rm.hit_at_k([set(), {0}], 1) == 0.0
    assert rm.reciprocal_rank([set(), {0}], 5) == 0.5               # 第 2 块才中：1 / 2
    assert rm.reciprocal_rank([set(), set(), {1}], 5) == pytest.approx(1 / 3)
    assert rm.reciprocal_rank([set(), set(), {1}], 2) == 0.0        # k 以内都不中
    assert rm.reciprocal_rank([], 5) == 0.0 and rm.hit_at_k([], 5) == 0.0


def test_ndcg_by_hand():
    assert rm.ndcg_at_k([{0, 1}], 2, 5) == 1.0                      # 一块讲全：1
    assert rm.ndcg_at_k([{0}, {1}], 2, 5) == pytest.approx((1 + 1 / L3) / 2)
    assert rm.ndcg_at_k([set(), {0, 1}], 2, 5) == pytest.approx((2 / L3) / 2)   # 全中但排在不相关块后面：< 1
    assert rm.ndcg_at_k([{0}, {0}], 2, 5) == pytest.approx(1 / 2)  # 重复覆盖不能顶替没取到的条目
    assert rm.ndcg_at_k([set(), set(), set(), set(), set(), {0}], 1, 5) == 0.0  # 排在 k 以外
    assert rm.ndcg_at_k([], 2, 5) == 0.0 and rm.ndcg_at_k([{0}], 0, 5) == 0.0


def test_k_must_be_positive():
    for fn in (lambda: rm.recall_at_k([], 1, 0), lambda: rm.hit_at_k([], 0), lambda: rm.reciprocal_rank([], 0),
               lambda: rm.ndcg_at_k([], 1, 0), lambda: rm.keys(0)):
        with pytest.raises(ValueError):
            fn()


def test_report_keys_and_macro_mean():
    a, b = rm.score([{0}], 1, 5), rm.score([set(), {0}], 2, 5)
    assert rm.as_report(a, 5) == {"recall@5": 1.0, "ndcg@5": 1.0, "mrr": 1.0, "hit@5": 1.0}
    assert rm.as_report(b, 5) == {"recall@5": 0.5, "ndcg@5": round(1 / L3 / 2, 4), "mrr": 0.5, "hit@5": 1.0}
    assert rm.macro_mean([a, b], 5) == {"recall@5": 0.75, "ndcg@5": round((1 + 1 / L3 / 2) / 2, 4), "mrr": 0.75, "hit@5": 1.0}
    assert rm.macro_mean([], 5) == {"recall@5": 0.0, "ndcg@5": 0.0, "mrr": 0.0, "hit@5": 0.0}


def _pack(*texts: str) -> ContextPack:
    return ContextPack("chunk", None, 1.0, tuple(Segment(t, Source("atom", atom_ref=f"a{i}"), "chunk") for i, t in enumerate(texts)))


def test_segment_hits_use_judge_normalisation():
    pts = ["等量 关系", "ＡＢ", "检验"]
    pack = _pack("无关", "找出等量关系", "ab，再检验", "检验一遍")
    assert cr.segment_hits(pack, pts) == [set(), {0}, {1, 2}, {2}]
    s = rm.score(cr.segment_hits(pack, pts), len(pts), 5)
    assert s.recall == 1.0 and s.mrr == 0.5 and s.hit == 1.0
    assert s.recall == cr.all_points(pack.text, pts).covered / len(pts)  # k 不小于块数：等于要点覆盖率


def test_point_split_across_segments_is_not_a_hit():
    """要点要把相邻两块拼起来才出现时，整段上下文算覆盖，按块不算（spec 第三节第 2 条）"""
    pack = _pack("等量", "关系")
    assert cr.all_points(pack.text, ["等量关系"]).covered == 1
    assert cr.segment_hits(pack, ["等量关系"]) == [set(), set()]
