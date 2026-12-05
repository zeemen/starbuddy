"""复核确认的判分推动掌握（specs/review-confirmed-mastery）的纯函数部分：
- 配置位 review_confirmed_confidence：可选、可为 null，取值 (0, 1]，低于判分门槛只打警告不拒绝；
- 有效置信度 = max(原置信度, 配置值)，只对复核确认的判分；判分门槛与置信度质量口径一致；
- 其余门槛照旧（partial 不计入、待复核不计入等）；配置位留空或缺省与改动前一致；
- 计入时带注记 review_confirmed（只在解释里，不对学生、家长显示）。
全部合成数据（规则 8）。"""
from __future__ import annotations

import logging

import pytest

from learning.mastery import ConfigError, classify, explain_gates, parse_config, replay
from learning.mastery import evidence as E
from test_mastery_support import DAY, MIN, T0, UNIT, ev, synthetic_doc

NOW = T0 + 30 * DAY


def cfg_with(value, *, present: bool = True):
    d = synthetic_doc()
    if present:
        d["review_confirmed_confidence"] = value
    else:
        d.pop("review_confirmed_confidence", None)
    return parse_config(d, env="test")


ON = cfg_with(0.8)
NULL = cfg_with(None)
ABSENT = cfg_with(None, present=False)


# ---------- 配置位 ----------
def test_synthetic_config_has_value_and_draft_leaves_it_null():
    assert ON.review_confirmed_confidence == 0.8
    assert parse_config(synthetic_doc(), env="test").review_confirmed_confidence == 0.8
    assert NULL.review_confirmed_confidence is None and ABSENT.review_confirmed_confidence is None
    # null 与缺省是两份不同的文件（指纹不同），但口径相同
    assert NULL.fingerprint != ABSENT.fingerprint


@pytest.mark.parametrize("value", [0, -0.1, 1.01, 2, "0.8", True, float("nan")])
def test_out_of_range_or_wrong_type_rejected(value):
    with pytest.raises(ConfigError):
        cfg_with(value)


def test_one_is_allowed():
    assert cfg_with(1).review_confirmed_confidence == 1.0


def test_below_grade_threshold_warns_but_loads(caplog):
    with caplog.at_level(logging.WARNING, logger="learning.mastery.config"):
        cfg = cfg_with(0.5)  # 合成 grade_confidence_min 0.6
    assert cfg.review_confirmed_confidence == 0.5
    assert any("review_confirmed_confidence" in r.getMessage() for r in caplog.records)
    caplog.clear()
    with caplog.at_level(logging.WARNING, logger="learning.mastery.config"):
        cfg_with(0.8)
    assert not caplog.records
    # 低于门槛等于不生效：0.4 的复核确认判分仍按低置信度排除
    c = classify(ev(T0, "f", grade_confidence=0.4, review_confirmed=True), UNIT, cfg_with(0.5))
    assert not c.counted and c.reasons == (E.LOW_CONFIDENCE,)


# ---------- 分类 ----------
def test_review_confirmed_low_confidence_counts_only_when_configured():
    low = ev(T0, "f", grade_confidence=0.4, review_confirmed=True)
    assert classify(low, UNIT, ON).counted
    for cfg in (NULL, ABSENT):
        c = classify(low, UNIT, cfg)
        assert not c.counted and c.reasons == (E.LOW_CONFIDENCE,)
    # 不是复核确认的判分：配置有值也照旧排除
    c = classify(ev(T0, "f", grade_confidence=0.4), UNIT, ON)
    assert not c.counted and c.reasons == (E.LOW_CONFIDENCE,)


def test_effective_confidence_is_max_never_lowers():
    assert E.effective_confidence(ev(T0, "f", grade_confidence=0.4, review_confirmed=True), ON) == 0.8
    assert E.effective_confidence(ev(T0, "f", grade_confidence=0.9, review_confirmed=True), ON) == 0.9   # 验证器边界题不降
    assert E.effective_confidence(ev(T0, "f", grade_confidence=0.4, review_confirmed=True), NULL) == 0.4
    assert E.effective_confidence(ev(T0, "f", grade_confidence=0.4), ON) == 0.4
    assert E.effective_confidence(ev(T0, "f", grade_confidence=None, review_confirmed=True), ON) is None


@pytest.mark.parametrize("kw,reason", [
    ({"verdict": "partial"}, E.NOT_SCORED),                                   # 改判为部分正确：照旧不计入
    ({"verdict": "needs_review"}, E.NOT_SCORED),
    ({"human_review_required": True}, E.PENDING_REVIEW),                      # 仍待复核的不算复核确认
    ({"level": "C"}, E.LEVEL_C),
    ({"self_report": "guessed"}, E.GUESSED),
    ({"kind": "hinted", "hint": 4}, E.HINT_HEAVY),
    ({"grade_confidence": None}, E.LOW_CONFIDENCE),
])
def test_other_gates_unchanged(kw, reason):
    base = {"grade_confidence": 0.4, "review_confirmed": True, **kw}
    c = classify(ev(T0, "f", **base), UNIT, ON)
    assert not c.counted and c.reasons == (reason,)


def test_human_review_required_never_applies():
    assert not E.review_confirmed_applies(ev(T0, "f", review_confirmed=True, human_review_required=True), ON)
    assert E.review_confirmed_applies(ev(T0, "f", review_confirmed=True), ON)
    assert not E.review_confirmed_applies(ev(T0, "f", review_confirmed=True), NULL)


# ---------- 置信度质量与注记 ----------
def test_mass_accumulates_effective_confidence():
    def raw(cfg, confs, confirmed):
        evs = [ev(T0 + i * MIN, f"m-{i}", grade_confidence=c, review_confirmed=confirmed, eid=f"syn-m-{i}") for i, c in enumerate(confs)]
        return replay(evs, UNIT, cfg, NOW).confidence_raw
    # 复核确认的 0.7（高于门槛但低于配置值）按 0.8 累计质量；与原置信度 0.8 的普通判分相同
    assert raw(ON, [0.7, 0.7], True) == pytest.approx(raw(ON, [0.8, 0.8], False))
    assert raw(ON, [0.7, 0.7], True) > raw(ON, [0.7, 0.7], False)
    # 0.9 不降
    assert raw(ON, [0.9, 0.9], True) == pytest.approx(raw(ON, [0.9, 0.9], False))
    # 留空：复核确认与否没有差别
    assert raw(NULL, [0.7, 0.7], True) == pytest.approx(raw(NULL, [0.7, 0.7], False))


def test_review_confirmed_pushes_understand_and_is_annotated():
    e = ev(T0, "f", grade_confidence=0.4, review_confirmed=True, eid="syn-rc-1")
    rep = replay([e], UNIT, ON, NOW)
    assert rep.result.state == "understand"
    out = explain_gates(rep)
    assert {"evidence_id": "syn-rc-1", "code": E.REVIEW_CONFIRMED} in out["annotations"]
    assert out["excluded"] == []
    rep0 = replay([e], UNIT, NULL, NOW)
    assert rep0.result.state is None and not rep0.annotations
    assert explain_gates(rep0)["excluded"] == [{"evidence_id": "syn-rc-1", "reasons": [E.LOW_CONFIDENCE]}]
    # 计入了才注记：被同族重做排除的不注记
    again = ev(T0 + MIN, "f", grade_confidence=0.4, review_confirmed=True, eid="syn-rc-2")
    rep2 = replay([e, again], UNIT, ON, NOW)
    assert [a for a in rep2.annotations if a[1] == E.REVIEW_CONFIRMED] == [("syn-rc-1", E.REVIEW_CONFIRMED)]


def test_null_config_identical_to_before():
    """配置位留空：同一组证据（含复核确认标记）重放结果与没有标记时逐项相同。"""
    evs = [ev(T0 + i * DAY, f"n-{i}", grade_confidence=c, eid=f"syn-n-{i}") for i, c in enumerate((0.4, 0.7, 0.9, 0.65))]
    marked = [E.Evidence(**{**e.__dict__, "review_confirmed": True}) for e in evs]
    for cfg in (NULL, ABSENT):
        a, b = explain_gates(replay(evs, UNIT, cfg, NOW)), explain_gates(replay(marked, UNIT, cfg, NOW))
        a.pop("algorithm_version"), b.pop("algorithm_version")
        assert a == b
