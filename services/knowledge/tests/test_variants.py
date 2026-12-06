"""变式题草稿流水线（specs/variant-draft-pipeline PR 1）：结构校验与修复一次、SymPy 复解、体检、个人信息 fail closed、幂等与产物。

全部用合成源题与脚本化的假 Generator，不联网、不调模型。
"""
from __future__ import annotations

import asyncio
import copy
import json
import os
from pathlib import Path

import pytest

from knowledge.variants import pipeline, schema
from knowledge.variants.explore import VariantError, check_source, load_source, public_payload
from knowledge.variants.resolve import resolve

FIX = Path(__file__).parent / "fixtures" / "variants"
SOURCE = load_source(FIX / "source-synthetic.json")
SV = "prompt:fake-variant@0"


def plan(n: int) -> str:
    return json.dumps({"variants": [{"change": f"换数值 {i}", "keep": "考点与错因", "target_difficulty": "same"}
                                    for i in range(1, n + 1)]}, ensure_ascii=False)


def fill(stem: str, answer: list[str], basis: dict, traps: list[str] | None = None) -> str:
    doc = {"format": "fill", "stem": stem, "answer": answer, "answer_basis": basis}
    if traps:
        doc["wrong_answer_traps"] = [{"pattern": ["0"], "traps": traps}]
    return json.dumps(doc, ensure_ascii=False)


def single(stem: str, options: dict[str, str], right: str, basis: dict) -> str:
    return json.dumps({"format": "single", "stem": stem, "answer": [right], "answer_basis": basis,
                       "options": [{"key": k, "content": v} for k, v in options.items()]}, ensure_ascii=False)


GOOD_FILL = fill("【合成】化简：$4(b+1)-b=$____", ["3b+4", "4+3b"], {"kind": "identity", "expr": "4(b+1)-b"}, ["E-ALG-002"])
WRONG_FILL = fill("【合成】化简：$2(c+3)+c=$____", ["3c+5"], {"kind": "identity", "expr": "2(c+3)+c"})
OPEN_FILL = fill("【合成】写出一个化简后等于 $2m$ 的整式____", ["m+m"], {"kind": "none", "reason": "开放题"})


class FakeGen:
    """脚本化假 Generator：plan 与 item 按调用顺序取回答；记录 key 与 feedback"""

    source_version = SV

    def __init__(self, plans: list[str], items: dict[int, list[str]]):
        self.plans = list(plans)
        self.items = {k: list(v) for k, v in items.items()}
        self.calls: list[tuple[str, str, list[str]]] = []

    async def plan(self, payload, count, key, feedback):
        self.calls.append(("plan", key, list(feedback)))
        self.payload = payload
        return self.plans.pop(0)

    async def item(self, payload, variant, key, feedback):
        i = int(variant["change"].split()[-1])
        self.calls.append((f"item{i}", key, list(feedback)))
        return self.items[i].pop(0)


def run(gen: FakeGen, item_ref: str = "Q-SYN-FILL-01", count: int = 3, source=SOURCE) -> pipeline.Batch:
    return asyncio.run(pipeline.run(source, item_ref, gen, count))


def sample_gen() -> FakeGen:
    return FakeGen([plan(3)], {1: [GOOD_FILL], 2: [WRONG_FILL], 3: [OPEN_FILL]})


# ---------- 三段与产物 ----------

def test_wrong_answer_discarded_unverifiable_kept_and_flagged():
    b = run(sample_gen())
    assert [d["draft_id"] for d in b.drafts] == ["VD-Q-SYN-FILL-01-01", "VD-Q-SYN-FILL-01-03"]
    assert [d["verification"] for d in b.drafts] == ["verified", "unverifiable"]
    assert b.discarded == [{"draft_id": "VD-Q-SYN-FILL-01-02", "stage": "resolve", "reason": "标准答案与答案依据恒等不成立"}]
    assert all(d["admission"] == "draft" and d["human_review_required"] is True for d in b.drafts)
    assert all(d["source_version"] == SV and d["license_status"] == "original" for d in b.drafts)
    assert b.requests == 4


def test_review_table_puts_unverifiable_first():
    table = pipeline.review_table(run(sample_gen()))
    rows = [ln for ln in table.splitlines() if ln.startswith("| VD-")]
    assert rows[0].startswith("| VD-Q-SYN-FILL-01-03 |") and "**不能机器复解**" in rows[0]
    assert rows[1].startswith("| VD-Q-SYN-FILL-01-01 |")
    assert "## 已丢弃" in table and "一律高风险" in table


def test_sample_outputs_are_current_and_deterministic():
    """合成样例：草稿文件与审核表逐字节固定（UPDATE_VARIANT_SAMPLES=1 重新生成）"""
    a, b = run(sample_gen()), run(sample_gen())
    outs = {"sample-draft.json": pipeline.draft_file(a), "sample-review.md": pipeline.review_table(a)}
    assert outs["sample-draft.json"] == pipeline.draft_file(b)
    if os.environ.get("UPDATE_VARIANT_SAMPLES") == "1":
        for name, text in outs.items():
            (FIX / name).write_text(text, encoding="utf-8")
    for name, text in outs.items():
        assert (FIX / name).read_text(encoding="utf-8") == text, f"{name} 不是最新的"


def test_outputs_carry_no_model_identity():
    gen = sample_gen()
    text = pipeline.draft_file(run(gen)) + pipeline.review_table(run(sample_gen()))
    for marker in ("model_version", "reported_model", "api_name", "deepseek", "qwen"):
        assert marker not in text
    doc = json.loads(pipeline.draft_file(run(sample_gen())))
    assert doc["format"] == schema.DRAFT_FORMAT and "草稿不是题目" in doc["notice"]


def test_request_keys_are_idempotent_and_repair_keys_differ():
    g1, g2 = sample_gen(), sample_gen()
    run(g1), run(g2)
    assert [k for _, k, _ in g1.calls] == [k for _, k, _ in g2.calls]
    keys = [k for _, k, _ in g1.calls]
    assert len(set(keys)) == len(keys) and all(k.startswith("variant-") for k in keys)
    assert pipeline.request_key("Q", SV, "plan", 0, 1) == pipeline.request_key("Q", SV, "plan", 0, 0) + "-r1"
    assert pipeline.request_key("Q", "prompt:other@1", "plan", 0, 0) != pipeline.request_key("Q", SV, "plan", 0, 0)


# ---------- 修复一次 ----------

def test_plan_repaired_once_with_feedback():
    gen = FakeGen(["不是 JSON", plan(1)], {1: [GOOD_FILL]})
    b = run(gen, count=1)
    assert len(b.drafts) == 1
    assert gen.calls[0][2] == [] and gen.calls[1][2] == ["$: 不是 JSON"]
    assert gen.calls[1][1].endswith("-r1")


def test_plan_failing_twice_abandons_batch_without_item_calls():
    gen = FakeGen(['{"variants": []}', '{"x": 1}'], {})
    b = run(gen, count=1)
    assert b.plan_failed and not b.drafts and b.requests == 2
    assert [c[0] for c in gen.calls] == ["plan", "plan"]
    assert "计划阶段失败" in pipeline.review_table(b)


def test_item_repaired_once_then_discarded():
    no_basis = json.dumps({"format": "fill", "stem": "【合成】化简：$5d-d=$____", "answer": ["4d"]}, ensure_ascii=False)
    wrong_format = single("【合成】化简 $5d-d$", {"A": "4d", "B": "5d"}, "A", {"kind": "identity", "expr": "5d-d"})
    gen = FakeGen([plan(2)], {1: [no_basis, GOOD_FILL], 2: [no_basis, wrong_format]})
    b = run(gen, count=2)
    assert [d["draft_id"] for d in b.drafts] == ["VD-Q-SYN-FILL-01-01"]
    assert b.discarded[0]["stage"] == "item" and "与源题题型不一致" in b.discarded[0]["reason"]
    assert [c[0] for c in gen.calls] == ["plan", "item1", "item1", "item2", "item2"]
    assert any("answer_basis" in f for f in gen.calls[2][2])


def test_count_limits():
    with pytest.raises(VariantError):
        run(sample_gen(), count=0)
    with pytest.raises(VariantError):
        run(sample_gen(), count=schema.MAX_VARIANTS + 1)


# ---------- 复解 ----------

def doc(raw: str) -> dict:
    return json.loads(raw)


def test_resolve_identity_all_answer_forms():
    assert resolve(doc(GOOD_FILL)).status == "verified"
    two = fill("s", ["3b+4", "3b+5"], {"kind": "identity", "expr": "4(b+1)-b"})
    assert resolve(doc(two)).status == "mismatch"
    dollars = fill("s", ["$3b+4$"], {"kind": "identity", "expr": "$4(b+1)-b$"})
    assert resolve(doc(dollars)).status == "verified"
    text = fill("s", ["三b加四"], {"kind": "identity", "expr": "4(b+1)-b"})
    assert resolve(doc(text)).status == "unverifiable"


def test_resolve_substitution():
    eq = {"kind": "substitution", "equation": "3y-4=11", "variable": "y"}
    assert resolve(doc(fill("s", ["5", "y=5"], eq))).status == "verified"
    assert resolve(doc(fill("s", ["4"], eq))).status == "mismatch"
    ident = {"kind": "substitution", "equation": "2(y+1)=2y+2", "variable": "y"}
    r = resolve(doc(fill("s", ["1"], ident)))
    assert r.status == "mismatch" and "恒等式" in r.note
    two_eq = {"kind": "substitution", "equation": "y=1=1", "variable": "y"}
    assert resolve(doc(fill("s", ["1"], two_eq))).status == "unverifiable"


def test_resolve_single_choice():
    eq = {"kind": "substitution", "equation": "2x+3=7", "variable": "x"}
    ok = single("s", {"A": "x=2", "B": "x=5", "C": "x=-2"}, "A", eq)
    assert resolve(doc(ok)).status == "verified"
    wrong_key = single("s", {"A": "x=2", "B": "x=5"}, "B", eq)
    assert resolve(doc(wrong_key)).status == "mismatch"
    two_right = single("s", {"A": "x=2", "B": "x=4/2"}, "A", eq)
    r = resolve(doc(two_right))
    assert r.status == "mismatch" and "一题多解" in r.note
    text_option = single("s", {"A": "x=2", "B": "无解"}, "A", eq)
    assert resolve(doc(text_option)).status == "unverifiable"


# ---------- 体检 ----------

def test_checks_discard_leaks_duplicates_unknown_traps_and_pii():
    leak = fill("【合成】化简：$4(b+1)-b=3b+4$ 吗____", ["3b+4"], {"kind": "identity", "expr": "4(b+1)-b"})
    same = fill("【合成】化简：$3(a+2)-a=$____", ["2a+6"], {"kind": "identity", "expr": "3(a+2)-a"})
    trap = fill("【合成】化简：$6e-e=$____", ["5e"], {"kind": "identity", "expr": "6e-e"}, ["E-ALG-999"])
    pii = fill("【合成】联系 13812345678，化简：$7f-f=$____", ["6f"], {"kind": "identity", "expr": "7f-f"})
    gen = FakeGen([plan(5)], {1: [GOOD_FILL], 2: [GOOD_FILL], 3: [leak], 4: [same], 5: [trap]})
    b = run(gen, count=5)
    assert [(d["draft_id"][-2:], d["reason"]) for d in b.discarded] == [
        ("02", "题面与同批草稿相同"), ("03", "题面含标准答案"), ("04", "题面与源题相同"), ("05", "引用了陷阱表里没有的陷阱码")]
    b2 = run(FakeGen([plan(1)], {1: [pii]}), count=1)
    assert b2.discarded[0]["reason"] == "疑似个人信息"
    assert "13812345678" not in pipeline.draft_file(b2) + pipeline.review_table(b2)


def test_single_choice_source_end_to_end():
    eq = {"kind": "substitution", "equation": "3x-1=8", "variable": "x"}
    raw = json.loads(single("【合成】方程 $3x-1=8$ 的解是", {"A": "x=3", "B": "x=7/3", "C": "x=-3"}, "A", eq))
    raw["options"][1]["traps"] = ["E-ALG-002"]
    b = run(FakeGen([plan(1)], {1: [json.dumps(raw, ensure_ascii=False)]}), item_ref="Q-SYN-SINGLE-01", count=1)
    (d,) = b.drafts
    assert d["verification"] == "verified" and d["license_status"] == "unverified"
    assert "来源记录补齐前不得申请准入" in pipeline.review_table(b)


# ---------- 第一段：公共字段，fail closed ----------

def raw_source() -> dict:
    return json.loads((FIX / "source-synthetic.json").read_text(encoding="utf-8"))


def test_personal_field_in_source_rejected_before_any_request():
    bad = raw_source()
    bad["items"][0]["student_id"] = "S-1"
    with pytest.raises(VariantError, match="个人层字段"):
        check_source(bad)
    gen = sample_gen()
    with pytest.raises(VariantError):
        asyncio.run(pipeline.run(bad, "Q-SYN-FILL-01", gen, 1))
    assert gen.calls == []


def test_pii_value_in_source_rejected():
    bad = raw_source()
    bad["items"][0]["stem"] = "【合成】联系 13812345678 化简 $a+a$"
    with pytest.raises(VariantError, match="手机号"):
        check_source(bad)


def test_unknown_key_and_unknown_trap_rejected():
    extra = raw_source()
    extra["items"][0]["note"] = "x"
    with pytest.raises(VariantError, match="不合格"):
        check_source(extra)
    trap = raw_source()
    trap["items"][1]["options"][1]["traps"] = ["E-ALG-777"]
    with pytest.raises(VariantError, match="陷阱"):
        check_source(trap)


def test_payload_is_whitelisted_and_omits_license():
    p = public_payload(SOURCE, "Q-SYN-FILL-01")
    assert set(p) == {"subject", "item_ref", "format", "stem", "answer", "main_node", "traps", "wrong_answer_traps", "difficulty"}
    assert "license_status" not in json.dumps(p)
    s = public_payload(SOURCE, "Q-SYN-SINGLE-01")
    assert "options" in s and "wrong_answer_traps" not in s
    gen = sample_gen()
    run(gen)
    assert gen.payload == p


def test_generator_cannot_mark_draft_admitted():
    """模型输出里多带 admission 等字段：结构校验拒收（additionalProperties: false），两次都带就丢弃"""
    raw = json.loads(GOOD_FILL)
    raw["admission"] = "admitted"
    text = json.dumps(raw, ensure_ascii=False)
    b = run(FakeGen([plan(1)], {1: [text, text]}), count=1)
    assert not b.drafts and b.discarded[0]["stage"] == "item"


def test_source_fixture_is_synthetic():
    assert copy.deepcopy(SOURCE)["synthetic"] is True
