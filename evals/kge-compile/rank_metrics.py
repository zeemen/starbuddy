"""检索排序指标（specs/retrieval-rank-metrics）：Recall@k、Hit@k、MRR、nDCG@k。

公式参考 DeepTutor `deeptutor/services/rag/eval/metrics.py`（提交 a3bbcc70，Apache-2.0）。只借公式，不引代码，本仓自己实现。
纯函数，标准库，不调模型：同一份排序结果算出的数字永远相同。

输入是一题的 hits：hits[i] 是排在第 i + 1 块的上下文覆盖了哪些金标条目（条目的序号集合），按块的先后排；
gold_count 是这题的金标条目数。同一条目被几块重复覆盖只算一次。
"""
from __future__ import annotations

import math
from collections.abc import Collection, Sequence
from dataclasses import dataclass

Hits = Sequence[Collection[int]]
KEYS = ("recall", "ndcg", "mrr", "hit")


def _cutoff(k: int) -> int:
    if int(k) < 1:
        raise ValueError("k 至少为 1")
    return int(k)


def recall_at_k(hits: Hits, gold_count: int, k: int) -> float:
    """前 k 块覆盖的不同条目数 / 条目数"""
    k = _cutoff(k)
    if gold_count <= 0:
        return 0.0
    found: set[int] = set()
    for matched in hits[:k]:
        found.update(matched)
    return min(1.0, len(found) / gold_count)


def hit_at_k(hits: Hits, k: int) -> float:
    """前 k 块里有任一块覆盖条目为 1，否则为 0"""
    return 1.0 if any(hits[:_cutoff(k)]) else 0.0


def reciprocal_rank(hits: Hits, k: int) -> float:
    """1 / 第一块覆盖条目的块序（从 1 数）；前 k 块都不中为 0"""
    for rank, matched in enumerate(hits[:_cutoff(k)], start=1):
        if matched:
            return 1.0 / rank
    return 0.0


def ndcg_at_k(hits: Hits, gold_count: int, k: int) -> float:
    """nDCG@k：一块的得分 = 它带来的**新**条目数（重复覆盖不得分），按 1 / log2(块序 + 1) 折扣；
    理想排序是全部条目都在第 1 块，理想 DCG = 条目数。
    与 DeepTutor 的二值写法不同：那里一块至多 1 分、理想是 min(条目数, k) 块各中一条；这里的条目是答案要点，
    一块常常覆盖好几条，二值写法会让“一块讲全”的上下文得分低于 1（见 spec 第三节第 1 条）"""
    k = _cutoff(k)
    if gold_count <= 0:
        return 0.0
    seen: set[int] = set()
    dcg = 0.0
    for rank, matched in enumerate(hits[:k], start=1):
        fresh = set(matched) - seen
        seen.update(fresh)
        dcg += len(fresh) / math.log2(rank + 1)
    return min(1.0, dcg / gold_count)


@dataclass(frozen=True)
class RankScores:
    recall: float
    ndcg: float
    mrr: float
    hit: float


def score(hits: Hits, gold_count: int, k: int) -> RankScores:
    """一题在 k 处的四个指标"""
    return RankScores(recall_at_k(hits, gold_count, k), ndcg_at_k(hits, gold_count, k),
                      reciprocal_rank(hits, k), hit_at_k(hits, k))


def keys(k: int) -> dict[str, str]:
    """报告里的键名：recall@k、ndcg@k、mrr、hit@k"""
    k = _cutoff(k)
    return {"recall": f"recall@{k}", "ndcg": f"ndcg@{k}", "mrr": "mrr", "hit": f"hit@{k}"}


def as_report(s: RankScores, k: int) -> dict[str, float]:
    """一题的四个数，保留 4 位小数"""
    return {name: round(getattr(s, attr), 4) for attr, name in keys(k).items()}


def macro_mean(items: Sequence[RankScores], k: int) -> dict[str, float]:
    """逐题宏平均，保留 4 位小数；没有题时全为 0"""
    n = len(items)
    return {name: round(sum(getattr(s, attr) for s in items) / n, 4) if n else 0.0 for attr, name in keys(k).items()}
