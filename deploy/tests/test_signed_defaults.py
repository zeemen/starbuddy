"""签字配置默认版（deploy/signed-config/defaults）与 prepare.py：签字后各服务按 staging 能加载；仓库里的默认版本身没有签字；
模板与配置互相对得上；生成时不替人签字、不写进仓库（specs/t3-default-configs）。"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
SC = ROOT / "deploy" / "signed-config"
D = SC / "defaults"
sys.path.insert(0, str(SC))
sys.path.insert(0, str(ROOT / "docs" / "design" / "sie"))
import check  # noqa: E402
import prepare  # noqa: E402

BY, AT = "合成签字人（测试）", "2026-12-25T10:00:00+08:00"


def _json(name: str) -> dict:
    return json.loads((D / f"{name}.default.json").read_text(encoding="utf-8"))


def _venvs() -> None:
    for s in ("learning", "insight", "scheduler"):
        if not (ROOT / "services" / s / ".venv" / "bin" / "python").exists():
            pytest.skip(f"缺少 services/{s}/.venv")


def test_defaults_cover_every_signed_file():
    kinds = {p.name.split(".")[0] for p in D.iterdir()}
    assert kinds == set(check.KINDS) | {"claim-templates"}


def test_repo_defaults_are_unsigned():
    for p in D.glob("*.default.*"):
        if p.name == prepare.TEMPLATES:
            continue
        doc = yaml.safe_load(p.read_text(encoding="utf-8"))
        assert doc["synthetic"] is False and not doc["signed_by"] and not doc["signed_at"], p.name


def test_unsigned_defaults_do_not_pass_staging():
    """没签字的默认版不能当签字版用。"""
    _venvs()
    for p in D.glob("*.default.*"):
        if p.name != prepare.TEMPLATES:
            assert check.check(p)[0] in ("拒绝", "能加载但未签字"), p.name


def test_signed_defaults_load_in_staging(tmp_path, capsys):
    _venvs()
    out = tmp_path / "signed"
    assert prepare.main(["--by", BY, "--at", AT, "--out", str(out)]) == 0, capsys.readouterr().out
    assert {p.name for p in out.iterdir()} == {f"{k}.signed.{'yaml' if k == 'schedule' else 'json'}" for k in check.KINDS} | {"claim-templates.sql"}
    for p in out.glob("*.signed.*"):
        doc = yaml.safe_load(p.read_text(encoding="utf-8"))
        assert (doc["signed_by"], doc["signed_at"]) == (BY, AT)


@pytest.mark.parametrize("by,at", [("", AT), (" ", AT), ("x" * 65, AT), ("甲\n乙", AT), (BY, "2026-12-25"), (BY, "昨天")])
def test_prepare_needs_a_real_signature(tmp_path, by, at):
    out = tmp_path / "o"
    assert prepare.main([f"--by={by}", f"--at={at}", "--out", str(out)]) == 2 and not out.exists()


def test_prepare_refuses_repo_and_non_empty_dir(tmp_path):
    inside = SC / "out-should-not-exist"
    assert prepare.main(["--by", BY, "--at", AT, "--out", str(inside)]) == 2 and not inside.exists()
    (tmp_path / "keep").write_text("x")
    assert prepare.main(["--by", BY, "--at", AT, "--out", str(tmp_path)]) == 2 and [p.name for p in tmp_path.iterdir()] == ["keep"]


def test_prepare_refuses_already_signed_default():
    doc = _json("claims") | {"signed_by": "别人", "signed_at": AT}
    with pytest.raises(prepare.PrepareError):
        prepare.sign_json(json.dumps(doc), BY, AT)


def test_templates_match_configs():
    tpl = {(t["template_key"], t["version"]): t for t in _json("claim-templates")["templates"]}
    claims, sie03 = _json("claims"), _json("sie03")
    refs = {**claims["templates"], **sie03["exam"]["templates"]}
    assert {(r["key"], r["version"]) for r in refs.values()} == set(tpl)
    kinds = {"node_mastery": "node", "node_transfer": "node", "metric": "metric", "prediction": "exam", "reconcile": "exam"}
    for cat, r in refs.items():
        t = tpl[(r["key"], r["version"])]
        assert t["target_type"] == kinds[cat], cat
        if cat in claims["ttl_days"]:
            assert claims["ttl_days"][cat] <= t["max_ttl_days"], cat
    for cat in ("node_mastery", "node_transfer"):   # BFF 按键的最后一段分节
        assert refs[cat]["key"].rsplit(".", 1)[1] == cat
        assert set(tpl[(refs[cat]["key"], refs[cat]["version"])]["max_visibility"]) == {"agent", "student", "guardian"}
    for cat, vis in (("prediction", "prediction_visibility"), ("reconcile", "reconcile_visibility")):
        assert set(sie03["exam"][vis]) <= set(tpl[(refs[cat]["key"], refs[cat]["version"])]["max_visibility"])
    node_keys = {refs["node_mastery"]["key"], refs["node_transfer"]["key"]}
    for n in ("report-check", "weekly-check"):
        assert set(_json(n)["template_degrees"]) == set(_json(n)["template_conclusions"]) == node_keys
    assert set(claims["report"]["connectives"].values()) <= set(_json("report-check")["connective_phrases"])
    assert set(_json("weekly")["connectives"].values()) <= set(_json("weekly-check")["connective_phrases"])


def test_template_text_is_safe_for_families():
    """学生、家长看得到的模板：不写编号与门槛编码，不带占位标记，过两张词表，不含结论词与程度词。"""
    import sie_lexicon
    words = set(_json("report-check")["degree_words"]) | set(_json("report-check")["conclusion_words"])
    lexicons = [sie_lexicon.load(), sie_lexicon.load(ROOT / "docs/design/sie/no-promise.v0.draft.yaml")]
    for t in _json("claim-templates")["templates"]:
        text = t["text_template"]
        if text is None:
            assert t["max_visibility"] == ["agent"]
            continue
        assert "占位" not in text and not any(w in text for w in words), text
        shown = text.replace("{node_name}", "二次函数").replace("{low}", "82.00").replace("{high}", "95.00")
        assert "{" not in shown and all(not lx.find(shown) for lx in lexicons), text
        if set(t["max_visibility"]) & {"student", "guardian"}:
            assert set(re.findall(r"\{([a-z_]+)\}", text)) <= {"node_name"}, text


def test_templates_sql():
    sql = prepare.templates_sql(_json("claim-templates"), "O'Neil")
    assert sql.count("'approved', 'O''Neil', now())") == 5 and "ON CONFLICT" not in sql
    bad = {"templates": [_json("claim-templates")["templates"][0] | {"text_template": None}]}
    with pytest.raises(prepare.PrepareError):
        prepare.templates_sql(bad, BY)


def test_schedule_keeps_skeleton_jobs():
    a = yaml.safe_load((SC / "schedule.skeleton.yaml").read_text(encoding="utf-8"))["jobs"]
    b = yaml.safe_load((D / "schedule.default.yaml").read_text(encoding="utf-8"))["jobs"]
    assert list(a) == list(b)
    for j in a:
        assert {k: a[j].get(k) for k in ("identity", "env", "catch_up")} == {k: b[j].get(k) for k in ("identity", "env", "catch_up")}, j
        assert b[j]["schedule"] and "" not in b[j]["args"], j


def test_trial_seed_uses_default_template_text():
    seed = (ROOT / "db/seeds/dev/trial-synthetic.sql").read_text(encoding="utf-8")
    texts = {t["template_key"].rsplit(".", 1)[1]: t["text_template"] for t in _json("claim-templates")["templates"]}
    got = dict(re.findall(r"SET text_template = '([^']+)' WHERE template_key (?:LIKE|=) 'syn\.[^']*?([a-z_]+)'", seed))
    assert {v: k for k, v in got.items()} == {k: texts[k] for k in ("node_mastery", "node_transfer", "reconcile")}
