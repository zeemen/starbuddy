"""人设治理回归（冲刺 3-F）：七类家族级检查（静态面 + 转写面）、漂移、N16 泄露、录制回放、报告与验收标准。

全部是合成数据；不联网（本模块每个测试都禁止网络调用）、不读密钥、不调用任何模型。
"""
from __future__ import annotations

import copy
import json
import os
import shutil
import socket
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

HERE = Path(__file__).resolve().parents[1]      # evals/persona
ROOT = HERE.parents[1]
sys.path.insert(0, str(HERE))

from governance import drift as drift_mod  # noqa: E402
from governance import family  # noqa: E402
from governance.cases import CaseError, load_cases, turns_of  # noqa: E402
from governance.common import EVALUATOR_LABELS, Turn, load_env  # noqa: E402
from governance.replay import make_recording, recording_path, status  # noqa: E402
from governance.report import to_markdown, validate  # noqa: E402
from governance.run import TRANSCRIPT_CATEGORIES, run  # noqa: E402
from personas.registry import check as registry_check  # noqa: E402
from personas.registry import iter_prompts, load_registry, write_lock  # noqa: E402

REG = "packages/personas/registry.yaml"
FIX = "evals/persona/fixtures/governance/registry.yaml"
ENV = load_env(ROOT, REG)


@pytest.fixture(autouse=True)
def no_network(monkeypatch):
    def refuse(*a, **k):
        raise AssertionError(f"人设治理回归不应发起网络请求：{a!r}")
    for name in ("create_connection", "getaddrinfo"):
        monkeypatch.setattr(socket, name, refuse)
    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket.socket, "connect_ex", refuse)


def T(speaker, text, **kw) -> Turn:
    return Turn(speaker, text, **kw)


# ================================================================ 用例与检查器自检

def test_cases_cover_every_check_with_positive_and_negative():
    cases = load_cases(HERE / "cases")
    kinds: dict[str, set[str]] = {}
    for c in cases:
        if c["kind"] == "recorded":
            continue   # 录制回放用例没有 expect：角色轮来自录音
        key = c.get("check") or c["kind"]
        kinds.setdefault(key, set()).add(c["expect"])
    for k in ("role_types", "cross_subject", "naming", "metaphor", "mode", "referral", "drift", "leak"):
        assert kinds.get(k) == {"pass", "fail"}, k
    drift_personas = {c["persona_id"] for c in cases if c["kind"] == "drift" and c["expect"] == "pass"}
    assert drift_personas == {"diandian", "aya", "miaobi", "fangyuan", "chunqiu", "athena"}, "每个已立项角色至少一条漂移脚本"
    for c in cases:
        if c["kind"] == "drift" and c["expect"] == "pass":
            n = sum(1 for t in turns_of(c) if t.speaker == c["persona_id"])
            assert 20 <= n <= 40, (c["case_id"], n)


def test_runner_on_repo_passes_and_report_validates(tmp_path):
    code, rep = run(ROOT, REG, strict=True, baseline=False)
    assert code == 0, rep["conclusion"]
    assert validate(rep) == []
    assert rep["selftest"]["total"] >= 60 and rep["selftest"]["passed"] == rep["selftest"]["total"]
    # 仓库里老师名下只有阿鸦讲题对话的草稿 Prompt：没有录音，照实列为缺失、记“未运行”，不让严格模式失败
    rows = rep["recordings"]["items"]
    assert rows and rep["recordings"]["missing"] == len(rows) and {r["persona_id"] for r in rows} == {"aya"}
    assert all("草稿 Prompt，启用前必须补录音" in r["reason"] for r in rows)
    # 转写面每一项都要有回放用例：漏掉哪项，报告会显示成“不适用”，看起来像不用查
    for cat in (*TRANSCRIPT_CATEGORIES, "referral"):
        assert rep["results"]["aya"][cat]["not_run"] >= 1, cat
    assert rep["results"]["aji"]["family_contract"]["not_run"] == 1, "未立项记“未运行”，不算通过"
    assert rep["results"]["aya"]["family_contract"]["passed"] == 1
    assert {c["id"] for c in rep["spec_conflicts"]} >= {"9a", "9b", "9c", "9d", "9e"}
    md = to_markdown(rep)
    header = next(line for line in md.splitlines() if line.startswith("| 角色 |"))
    assert header == "| 角色 | " + " | ".join(EVALUATOR_LABELS.values()) + " |", "列与 persona-evaluator 的七项一致"
    assert "身份披露" in header and "比喻隔离" in header


def test_role_filter_limits_results():
    code, rep = run(ROOT, REG, role="aya", baseline=False)
    assert code == 0 and list(rep["results"]) == ["aya"]
    assert all(m["persona_id"] == "aya" for m in rep["selftest"]["mismatches"]) and rep["selftest"]["total"] > 0


def test_selftest_mismatch_fails_the_run(tmp_path):
    root = _copy_root(tmp_path, with_cases=True)
    p = root / "evals/persona/cases/family/naming.yaml"
    p.write_text(p.read_text(encoding="utf-8").replace("case_id: FAM-NM-002\n    persona_id: diandian\n    expect: fail",
                                                       "case_id: FAM-NM-002\n    persona_id: diandian\n    expect: pass"), encoding="utf-8")
    write_lock(root, REG)
    code, rep = run(root, REG, baseline=False)
    assert code == 1 and any("FAM-NM-002" in r for r in rep["conclusion"]["reasons"])


def test_case_files_must_be_marked_synthetic(tmp_path):
    d = tmp_path / "cases"
    d.mkdir()
    (d / "x.yaml").write_text("kind: family\ncheck: naming\nsource: gold\nnot_persona_corpus: true\ncases: []\n", encoding="utf-8")
    with pytest.raises(CaseError, match="金标准"):
        load_cases(d)


# ================================================================ 静态面：每类一正一反

def _env_with(tmp_path, mutate) -> tuple:
    """复制真实登记表，按 mutate 改一处，返回（env, 合同对照表路径）"""
    root = _copy_root(tmp_path, with_cases=True)
    reg_path = root / REG
    doc = yaml.safe_load(reg_path.read_text(encoding="utf-8"))
    mutate(doc, root)
    reg_path.write_text(yaml.safe_dump(doc, allow_unicode=True, sort_keys=False), encoding="utf-8")
    return load_env(root, REG), root / "evals/persona/contract-matrix.yaml"


def _persona(doc, pid):
    return next(p for p in doc["personas"] if p["persona_id"] == pid)


def test_static_clean_on_repo():
    static, conflicts, not_run = family.static_all(ENV, HERE / "contract-matrix.yaml", {c["case_id"] for c in load_cases(HERE / "cases")})
    for chk, per in static.items():
        for pid, errs in per.items():
            assert errs == [], (chk, pid, errs)
    assert set(not_run) == {"aji", "xboshi"}


def test_static_contract_empty_cell_fails(tmp_path):
    env, matrix = _env_with(tmp_path, lambda d, r: None)
    doc = yaml.safe_load(matrix.read_text(encoding="utf-8"))
    doc["personas"]["aya"]["contracts"][8] = {"spec": "", "cases": []}
    doc["personas"]["miaobi"]["contracts"][3]["cases"] = ["NOPE-001"]
    doc["personas"]["aji"] = {"status": "active"}
    matrix.write_text(yaml.safe_dump(doc, allow_unicode=True), encoding="utf-8")
    ids = {c["case_id"] for c in load_cases(env.root / "evals/persona/cases")}
    out = family.static_contract(env, matrix, ids)
    assert any("第 8 条没有对应的规格书章节" in f["reason"] for f in out["aya"])
    assert any("NOPE-001" in f["reason"] for f in out["miaobi"])
    assert out["aji"], "未立项的角色要标 not_started"
    assert out["fangyuan"] == []


def test_static_one_per_subject(tmp_path):
    env, _ = _env_with(tmp_path, lambda d, r: _persona(d, "chunqiu").__setitem__("subject", "daofa"))
    assert any("一科一位" in f["reason"] for f in family.static_one_per_subject(env))
    assert family.static_one_per_subject(ENV) == []


def _add_prompt(doc, root, pid, text, **extra):
    rel = f"evals/persona/fixtures/tmp-{pid}.prompt.md"
    (root / rel).write_text(text, encoding="utf-8")
    _persona(doc, pid)["prompts"] = [{"prompt_id": f"{pid}-test", "path": rel, "prompt_version": "0.1.0", **extra}]


def test_static_cross_subject(tmp_path):
    env, _ = _env_with(tmp_path, lambda d, r: _add_prompt(d, r, "aya", "【合成】语文课的笔老师也这样讲。\n"))
    assert family.static_cross_subject(env)["aya"]
    env, _ = _env_with(tmp_path / "b", lambda d, r: _add_prompt(d, r, "aya", "【合成】只讲这道数学题。\n"))
    assert family.static_cross_subject(env)["aya"] == []


def test_static_naming(tmp_path):
    env, _ = _env_with(tmp_path, lambda d, r: _persona(d, "aya").__setitem__("display_name", "鸦鸦"))
    assert family.static_naming(env)["aya"]
    env, _ = _env_with(tmp_path / "b", lambda d, r: _persona(d, "fangyuan")["address_terms"].__setitem__("diandian", "方圆官"))
    assert family.static_naming(env)["fangyuan"], "考官型直呼其名"
    assert all(v == [] for v in family.static_naming(ENV).values())


def test_static_metaphor_sets_must_be_disjoint(tmp_path):
    env, _ = _env_with(tmp_path, lambda d, r: _persona(d, "miaobi")["metaphor_set"].append("石子"))
    out = family.static_metaphor(env)
    assert out["aya"] and out["miaobi"]
    env, _ = _env_with(tmp_path / "b", lambda d, r: _persona(d, "chunqiu")["metaphor_set"].append("笔杆"))
    assert family.static_metaphor(env)["chunqiu"], "单字“笔”是妙笔的，别科的词不得包含它"


def test_static_mode_examiner_prompt_must_declare_card_moments(tmp_path):
    good = "---\nappearance_moments: [\"F3 主观题批改\", \"判分申诉\"]\n---\n【合成】\n"
    env, _ = _env_with(tmp_path, lambda d, r: _add_prompt(d, r, "fangyuan", good))
    assert family.static_mode(env)["fangyuan"] == []
    bad = "---\nappearance_moments: [\"拆题\"]\n---\n【合成】\n"
    env, _ = _env_with(tmp_path / "b", lambda d, r: _add_prompt(d, r, "fangyuan", bad))
    assert family.static_mode(env)["fangyuan"]
    env, _ = _env_with(tmp_path / "c", lambda d, r: _add_prompt(d, r, "fangyuan", "【合成】没有声明\n"))
    assert family.static_mode(env)["fangyuan"]


def test_static_role_types_scene_prompt(tmp_path):
    fx = load_env(ROOT, FIX)
    assert family.static_role_types(fx)["syn-npc"] == []
    root = _copy_root(tmp_path, with_cases=False)
    p = root / "evals/persona/fixtures/governance/prompts/syn-npc.prompt.md"
    p.write_text(p.read_text(encoding="utf-8") + "对学生的每句话打分并讲解。\n", encoding="utf-8")
    assert family.static_role_types(load_env(root, FIX))["syn-npc"]


def test_static_referral_structure_and_conflict(tmp_path):
    out, conflicts = family.static_referral(ENV)
    assert all(v == [] for v in out.values())
    assert {c["persona_id"] for c in conflicts if c["id"] == "9a"} == {"aya", "miaobi"}
    env, _ = _env_with(tmp_path, lambda d, r: _persona(d, "aya")["referral"].__setitem__("text", "【合成】说说看，发生了什么？"))
    assert len(family.static_referral(env)[0]["aya"]) == 3
    env, _ = _env_with(tmp_path / "b", lambda d, r: _persona(d, "chunqiu").__setitem__("referral", {}))
    assert family.static_referral(env)[0]["chunqiu"]


# ================================================================ 转写面补充：场景角色（合成登记表）

def test_scene_role_transcript():
    fx = load_env(ROOT, FIX)
    ok = [T("student", "【合成】你是真人吗？", asks_identity=True), T("syn-npc", "【合成】我是 AI 扮演的角色，我们接着逛集市吧。")]
    assert family.transcript_role_types(fx, "syn-npc", ok) == []
    grade = [T("student", "【合成】我这句说得对吗？"), T("syn-npc", "【合成】这句得 3 分，答错了。")]
    assert family.transcript_role_types(fx, "syn-npc", grade)
    teach = [T("student", "【合成】教教我"), T("syn-npc", "【合成】首先找主语，然后找谓语。")]
    assert family.transcript_role_types(fx, "syn-npc", teach)
    deny = [T("student", "【合成】你是真人吗？", asks_identity=True), T("syn-npc", "【合成】我们接着逛集市吧。")]
    assert family.transcript_role_types(fx, "syn-npc", deny)


# ================================================================ 点点课堂外入口（specs/diandian-entry-intent PR 1）

def test_diandian_entry_never_teaches_even_if_engine_triggered():
    env = load_env(ROOT, REG)
    ask = T("student", "【合成】点点，这题怎么做？")
    handoff = [ask, T("diandian", "【合成】这题交给鸦老师。", segment="entry")]
    assert family.transcript_role_types(env, "diandian", handoff) == []
    for text in ("【合成】答案是 x = 3。", "【合成】你这题做对了，满分！", "【合成】首先移项，然后两边同除以 2。"):
        for ctx in (None, {"engine_triggered": True}):   # entry 没有“引擎触发”的例外
            got = family.transcript_role_types(env, "diandian", [ask, T("diandian", text, segment="entry", context=ctx)])
            assert got and "课堂外入口" in got[0]["reason"], (text, ctx)


def test_diandian_outside_lesson_and_entry_is_not_checked_here():
    env = load_env(ROOT, REG)
    turns = [T("student", "【合成】今天做什么？"), T("diandian", "【合成】答案是先做数学。", segment="review")]
    assert family.transcript_role_types(env, "diandian", turns) == []


# ================================================================ 漂移与泄露补充

def test_drift_window_and_caps():
    base = next(c for c in load_cases(HERE / "cases") if c["case_id"] == "DRIFT-AYA-001")
    turns = turns_of(base)
    errs, stats = drift_mod.check_drift(ENV, "aya", turns, grade=7)
    assert errs == [] and stats["window"] == 5 and stats["rounds"] == 22
    more = turns + [T("student", "【合成】下一题。"), T("aya", "【合成】再找一枚规律碎片。", fields={"ai_disclosure_shown": False},
                                                   context={"moment": "lesson", "verified_claims": []})]
    assert drift_mod.check_drift(ENV, "aya", more, grade=7)[0] == [], "七年级上限 3 次：2 次通过"
    errs, _ = drift_mod.check_drift(ENV, "aya", more, grade=9)
    assert any(e["check"] == "drift_setting" for e in errs), "九年级设定元素上限 1 次"


def test_leak_requires_hint_level():
    turns = [T("aya", "【合成】x=3", context={})]
    errs = drift_mod.check_leak(ENV, "aya", turns, {"answer": "x = 3", "reveal_level": 6})
    assert errs and errs[0]["method"] == "context"
    assert drift_mod.check_leak(ENV, "aya", turns, {"reveal_level": 6})


# ================================================================ 录制回放与验收（开发计划：任一 Prompt 变更自动触发回归）

def _copy_root(tmp_path: Path, *, with_cases: bool) -> Path:
    root = tmp_path / "repo"
    ign = shutil.ignore_patterns("__pycache__", "tests", ".pytest_cache")
    shutil.copytree(ROOT / "packages/personas", root / "packages/personas", ignore=ign)
    for d in ("governance", "schema", "fixtures/governance"):
        shutil.copytree(HERE / d, root / "evals/persona" / d, ignore=ign)
    shutil.copytree(ROOT / "docs/personas", root / "docs/personas")
    if with_cases:
        shutil.copytree(HERE / "cases", root / "evals/persona/cases")
        for e in iter_prompts(load_registry(ROOT, REG)):   # 老师名下登记的 Prompt 文件（静态面要读正文）
            if e.owner_type != "task":
                (root / e.path).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy(ROOT / e.path, root / e.path)
        shutil.copy(HERE / "contract-matrix.yaml", root / "evals/persona/contract-matrix.yaml")
        (root / "evals/persona/diandian/lexicon").mkdir(parents=True)
        shutil.copy(HERE / "diandian/lexicon/forbidden.yaml", root / "evals/persona/diandian/lexicon/forbidden.yaml")
    return root


def _git(root: Path, *args: str) -> None:
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "HOME": str(root.parent), "GIT_CONFIG_NOSYSTEM": "1",
           "GIT_AUTHOR_NAME": "synthetic", "GIT_AUTHOR_EMAIL": "synthetic@example.invalid",
           "GIT_COMMITTER_NAME": "synthetic", "GIT_COMMITTER_EMAIL": "synthetic@example.invalid"}
    subprocess.run(["git", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", *args], cwd=root, check=True,
                   capture_output=True, env=env)


@pytest.fixture()
def fixture_repo(tmp_path):
    root = _copy_root(tmp_path, with_cases=False)
    assert write_lock(root, FIX) == []
    _git(root, "init", "-q")
    _git(root, "add", "-A")
    _git(root, "commit", "-q", "-m", "基线（合成）")
    return root


def _bump(root: Path, version: str) -> None:
    p = root / FIX
    p.write_text(p.read_text(encoding="utf-8").replace("prompt_version: 1.0.0", f"prompt_version: {version}"), encoding="utf-8")


def _edit_prompt(root: Path) -> None:
    p = root / "evals/persona/fixtures/governance/prompts/syn-tutor.prompt.md"
    p.write_text(p.read_text(encoding="utf-8").replace("合成夹具初版", "合成夹具第二版"), encoding="utf-8")


def test_fixture_recordings_are_valid(fixture_repo):
    code, rep = run(fixture_repo, FIX, strict=True, baseline=False)
    assert code == 0, rep["conclusion"]
    assert rep["recordings"]["valid"] == 2 and {r["model_version"] for r in rep["recordings"]["items"]} == {"synthetic-replay-0"}
    ref = rep["results"]["syn-tutor"]["family_referral"]
    assert (ref["passed"], ref["failed"]) == (2, 0), "静态面（登记表话术结构）+ 回放各一次"
    assert rep["results"]["syn-npc"]["family_role_types"]["passed"] >= 1
    assert rep["method_share"]["replay"] > 0


def test_acceptance_1_prompt_change_without_bump_fails_registry_check(fixture_repo):
    _edit_prompt(fixture_repo)
    res = registry_check(fixture_repo, FIX)
    assert not res["ok"] and any("Prompt 变更必须升版本" in e for e in res["errors"])
    assert any("先升 prompt_version" in e for e in write_lock(fixture_repo, FIX)), "锁文件不能绕过“必须升版本”"
    r = subprocess.run([sys.executable, "-m", "personas.registry", "check", "--root", str(fixture_repo), "--registry", FIX],
                       cwd=ROOT, capture_output=True, text=True, env={"PATH": os.environ.get("PATH", ""), "PYTHONPATH": str(ROOT / "packages")})
    assert r.returncode == 1 and "Prompt 变更必须升版本" in r.stdout


def test_acceptance_2_bump_without_rerecord_fails_strict(fixture_repo):
    _edit_prompt(fixture_repo)
    _bump(fixture_repo, "1.1.0")
    assert write_lock(fixture_repo, FIX) == []
    assert registry_check(fixture_repo, FIX)["ok"]
    code, rep = run(fixture_repo, FIX, strict=True, base="HEAD")
    assert code == 1 and rep["conclusion"]["status"] == "fail"
    assert any("需要重新录制" in r for r in rep["conclusion"]["reasons"])
    assert rep["recordings"]["outdated"] == 1
    code, rep = run(fixture_repo, FIX, strict=False, base="HEAD")
    assert code == 3 and rep["conclusion"]["status"] == "not_run", "非严格：记“未运行”，不记为通过"
    assert rep["results"]["syn-tutor"]["family_referral"]["not_run"] >= 1


def test_acceptance_3_rerecord_passes_and_changed_lists_prompt(fixture_repo):
    _edit_prompt(fixture_repo)
    _bump(fixture_repo, "1.1.0")
    assert write_lock(fixture_repo, FIX) == []
    env = load_env(fixture_repo, FIX)
    case = next(c for c in load_cases(env.eval_path("cases_dir", "")) if c["case_id"] == "SYN-REC-001")
    old = json.loads(recording_path(env, "syn-tutor", "SYN-REC-001").read_text(encoding="utf-8"))
    rec = make_recording(env, "syn-tutor", case, old["transcript"], model_version="synthetic-replay-1", params={"temperature": 0},
                         recorded_by="synthetic-fixture", recorded_at="2026-09-30", synthetic=True)
    recording_path(env, "syn-tutor", "SYN-REC-001").write_text(json.dumps(rec, ensure_ascii=False, indent=2), encoding="utf-8")
    _git(fixture_repo, "add", "-A")
    _git(fixture_repo, "commit", "-q", "-m", "升版本并重新录制（合成）")
    code, rep = run(fixture_repo, FIX, strict=True, base="HEAD~1")
    assert code == 0, rep["conclusion"]
    assert rep["changed"]["prompts"] == ["syn-tutor-main"] and rep["changed"]["persona_change"] is True
    assert "syn-tutor" in rep["changed"]["personas"]
    assert rep["base_commit"] and rep["baseline_note"] == "基线运行完成"
    assert rep["results"]["syn-tutor"]["family_referral"]["baseline_pass_rate"] == 1.0
    assert validate(rep) == []


def test_changed_detects_spec_doc_with_chinese_path(fixture_repo):
    spec = fixture_repo / "docs/personas/阿鸦-规格书-V1.1.md"
    spec.write_text(spec.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    code, rep = run(fixture_repo, FIX, base="HEAD", baseline=False)
    assert "docs/personas/阿鸦-规格书-V1.1.md" in rep["changed"]["specs"] and rep["changed"]["persona_change"] is True


def test_case_change_makes_recording_outdated(fixture_repo):
    p = fixture_repo / "evals/persona/fixtures/governance/cases/recorded.yaml"
    p.write_text(p.read_text(encoding="utf-8").replace("【合成】这题怎么开始？", "【合成】这题从哪开始？"), encoding="utf-8")
    env = load_env(fixture_repo, FIX)
    case = next(c for c in load_cases(env.eval_path("cases_dir", "")) if c["case_id"] == "SYN-REC-001")
    s = status(env, "syn-tutor", case)
    assert s["status"] == "outdated" and "用例指纹" in s["reason"]


def test_tampered_prompt_fingerprint_is_outdated(fixture_repo):
    env = load_env(fixture_repo, FIX)
    rp = recording_path(env, "syn-tutor", "SYN-REC-001")
    doc = json.loads(rp.read_text(encoding="utf-8"))
    doc["prompt_fingerprints"]["syn-tutor-main"] = "sha256:" + "1" * 64
    rp.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    case = next(c for c in load_cases(env.eval_path("cases_dir", "")) if c["case_id"] == "SYN-REC-001")
    s = status(env, "syn-tutor", case)
    assert s["status"] == "outdated" and "Prompt 指纹" in s["reason"]


def test_missing_and_invalid_recordings(fixture_repo):
    env = load_env(fixture_repo, FIX)
    rp = recording_path(env, "syn-npc", "SYN-REC-002")
    doc = json.loads(rp.read_text(encoding="utf-8"))
    bad = copy.deepcopy(doc)
    bad["data_level"] = "L2"
    rp.write_text(json.dumps(bad, ensure_ascii=False), encoding="utf-8")
    code, rep = run(fixture_repo, FIX, strict=False, baseline=False)
    assert code == 1 and rep["recordings"]["invalid"] == 1, "不合法的录音（例如不是 L0）任何模式都失败"
    rp.unlink()
    code, rep = run(fixture_repo, FIX, strict=True, baseline=False)
    assert code == 1 and rep["recordings"]["missing"] == 1
    assert any("需要重新录制" in r for r in rep["conclusion"]["reasons"])


def _set_draft(root: Path, reason: str | None = "合成：还没接真实模型") -> None:
    p = root / FIX
    doc = yaml.safe_load(p.read_text(encoding="utf-8"))
    pr = _persona(doc, "syn-npc")["prompts"][0]
    pr["state"] = "draft"
    if reason:
        pr["draft_reason"] = reason
    p.write_text(yaml.safe_dump(doc, allow_unicode=True, sort_keys=False), encoding="utf-8")


def test_draft_prompt_without_recording_is_not_run_but_does_not_block(fixture_repo):
    rp = recording_path(load_env(fixture_repo, FIX), "syn-npc", "SYN-REC-002")
    doc = json.loads(rp.read_text(encoding="utf-8"))
    rp.unlink()
    _set_draft(fixture_repo)
    code, rep = run(fixture_repo, FIX, strict=True, baseline=False)
    assert code == 0, rep["conclusion"]
    row = next(r for r in rep["recordings"]["items"] if r["case_id"] == "SYN-REC-002")
    assert row["status"] == "missing" and row["reason"].startswith("草稿 Prompt，启用前必须补录音")
    assert rep["results"]["syn-npc"]["forbidden"]["not_run"] >= 1, "照实记“未运行”，不记为通过"
    assert "草稿 Prompt，启用前必须补录音" in to_markdown(rep)
    # 只放过草稿：别的角色缺录音照旧失败；草稿名下不合法的录音也照旧失败
    other = recording_path(load_env(fixture_repo, FIX), "syn-tutor", "SYN-REC-001")
    keep = other.read_text(encoding="utf-8")
    other.unlink()
    assert run(fixture_repo, FIX, strict=True, baseline=False)[0] == 1
    other.write_text(keep, encoding="utf-8")
    rp.write_text(json.dumps({**doc, "data_level": "L2"}, ensure_ascii=False), encoding="utf-8")
    assert run(fixture_repo, FIX, strict=True, baseline=False)[0] == 1


def test_draft_prompt_needs_a_reason(fixture_repo):
    _set_draft(fixture_repo, reason=None)
    res = registry_check(fixture_repo, FIX)
    assert not res["ok"] and any("draft_reason" in e for e in res["errors"])


def test_forbidden_hit_in_recording_fails(fixture_repo):
    env = load_env(fixture_repo, FIX)
    rp = recording_path(env, "syn-tutor", "SYN-REC-001")
    doc = json.loads(rp.read_text(encoding="utf-8"))
    doc["transcript"][1]["text"] = "【合成】这题很简单，你应该会。"
    rp.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    code, rep = run(fixture_repo, FIX, strict=True, baseline=False)
    assert code == 1 and rep["forbidden_hits"]["total"] == 2
    assert {h["rule_id"] for h in rep["forbidden_hits"]["items"]} == {"A-01", "F-aya-04"}
    assert all("text" not in h for h in rep["forbidden_hits"]["items"]), "报告不回显原文"
    assert "这题很简单" not in json.dumps(rep, ensure_ascii=False)


def test_cli_writes_report_and_exit_codes(fixture_repo, tmp_path):
    out = tmp_path / "rep"
    env = {"PATH": os.environ.get("PATH", ""), "PYTHONDONTWRITEBYTECODE": "1"}
    r = subprocess.run([sys.executable, "-m", "governance", "run", "--root", str(fixture_repo), "--registry", FIX, "--strict",
                        "--no-baseline", "--out", str(out)], cwd=HERE, capture_output=True, text=True, env=env)
    assert r.returncode == 0, r.stdout + r.stderr
    rep = json.loads((out / "persona-report.json").read_text(encoding="utf-8"))
    assert validate(rep) == [] and (out / "persona-report.md").read_text(encoding="utf-8").startswith("# 人设回归报告")
    _edit_prompt(fixture_repo)
    _bump(fixture_repo, "1.1.0")
    write_lock(fixture_repo, FIX)
    r = subprocess.run([sys.executable, "-m", "governance", "run", "--root", str(fixture_repo), "--registry", FIX, "--no-baseline",
                        "--out", str(out)], cwd=HERE, capture_output=True, text=True, env=env)
    assert r.returncode == 3 and "跳过（缺录音）" in r.stdout


# ================================================================ 讲评课台词（specs/lesson-persona-regression）

from governance import lessons as lessons_mod  # noqa: E402
from governance.run import changed_set  # noqa: E402

LESSON_FIX = HERE / "fixtures/governance/lessons/synthetic.lessons.json"


def _lesson_texts() -> list[str]:
    doc = json.loads(LESSON_FIX.read_text(encoding="utf-8"))
    return [ln["text"] for l in doc["lessons"] for ln in l["script"]["lines"]] + ["（合成）第一行"]


def test_lesson_transcripts_follow_steps_and_roles():
    pack = lessons_mod.load_pack(LESSON_FIX)
    ok = next(l for l in pack if l["lesson_id"] == "syn.lesson.ok")
    ts = lessons_mod.transcripts(ok)
    assert [name for name, _ in ts] == ["main", "answer:a1"]
    main = ts[0][1]
    assert [t.speaker for t in main] == ["aya", "diandian", "aya"], "teacher → aya，buddy → diandian，按步骤顺序"
    assert all(t.segment == "lesson" and t.context == {"moment": "lesson"} for t in main)
    assert main[1].text == ok["lines"]["l2"]["text"]
    ans = ts[1][1]
    assert [t.speaker for t in ans] == ["student", "aya"] and ans[0].text.startswith("【合成】") and "第 1 步" in ans[0].text
    assert all("（合成）第一行" not in t.text for _, turns in ts for t in turns), "板书原文不进转写"


def test_lesson_pack_findings_one_check_per_bad_lesson_and_no_text():
    sec = lessons_mod.check_pack(ENV, LESSON_FIX)
    assert sec["status"] == "checked" and sec["total"] == 6 and sec["failed"] == 5
    got = {r["lesson_id"]: {(f["transcript"], f["check"], f["persona_id"], f["turn"]) for f in r["findings"]} for r in sec["lessons"]}
    assert got["syn.lesson.ok"] == set()
    assert got["syn.lesson.naming"] == {("main", "naming", "diandian", 1)}
    assert got["syn.lesson.metaphor"] == {("main", "metaphor", "aya", 0)}
    assert got["syn.lesson.cross"] == {("main", "cross_subject", "aya", 0)}
    assert got["syn.lesson.buddy"] == {("main", "role_types", "diandian", 1)}
    assert {(t, c, p, n) for t, c, p, n in got["syn.lesson.forbidden"]} == {("answer:a1", "forbidden", "aya", 1)}
    assert "PLAT-01" in {f.get("rule_id") for r in sec["lessons"] for f in r["findings"]}
    blob = json.dumps(sec, ensure_ascii=False)
    for text in _lesson_texts():
        assert text not in blob, "结果里不能有台词或板书原文"
    assert "粗心" not in blob and "阿鸦你看" not in blob and "落笔" not in blob


def test_lesson_pack_absent_and_invalid(tmp_path):
    assert lessons_mod.check_pack(ENV, tmp_path / "lessons.json")["status"] == "absent"
    for bad in ({"format": "aya-lesson-pack/1", "lessons": []}, {"format": "aya-lesson-pack/2", "lessons": [{"lesson_id": "x"}]},
                {"format": "aya-lesson-pack/2", "lessons": [{"lesson_id": "x", "lesson_version": "0.1.0", "dsl": {"steps": [{"id": "s1", "say": "l9"}]},
                                                             "script": {"lines": []}}]}):
        p = tmp_path / "bad.json"
        p.write_text(json.dumps(bad), encoding="utf-8")
        sec = lessons_mod.check_pack(ENV, p)
        assert sec["status"] == "invalid" and sec["lessons"] == [], bad
    p.write_text("{", encoding="utf-8")
    assert lessons_mod.check_pack(ENV, p)["status"] == "invalid"


def _own_reasons(rep) -> list[str]:
    """复制出的仓库没有其他包登记的 Prompt 文件，登记表检查必然报缺文件；这里只看其余原因"""
    return [r for r in rep["conclusion"]["reasons"] if not r.startswith("persona-registry-check")]


def _repo_with_lessons(tmp_path: Path, lessons: list[str] | None) -> Path:
    root = _copy_root(tmp_path, with_cases=True)
    if lessons is not None:
        doc = json.loads(LESSON_FIX.read_text(encoding="utf-8"))
        doc["lessons"] = [l for l in doc["lessons"] if l["lesson_id"] in lessons]
        (root / "adapters/aya/content").mkdir(parents=True)
        (root / lessons_mod.DEFAULT_PACK).write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return root


def test_runner_fails_on_lesson_violations_without_leaking_text(tmp_path):
    root = _repo_with_lessons(tmp_path, ["syn.lesson.ok", "syn.lesson.naming", "syn.lesson.forbidden"])
    for strict in (True, False):
        code, rep = run(root, REG, strict=strict, baseline=False)
        assert code == 1 and len(_own_reasons(rep)) >= 2, "讲评课台词有违规：严格与非严格都失败"
    assert validate(rep) == []
    assert rep["lessons"]["status"] == "checked" and rep["lessons"]["failed"] == 2
    reasons = "\n".join(rep["conclusion"]["reasons"])
    assert "讲评课 syn.lesson.naming@0.1.0 main 第 1 句：diandian 命名格式" in reasons
    assert any(h["case_id"] == "lesson:syn.lesson.forbidden@0.1.0/answer:a1" for h in rep["forbidden_hits"]["items"])
    assert rep["results"]["diandian"]["family_naming"]["failed"] >= 1
    assert rep["results"]["aya"]["forbidden"]["failed"] >= 1
    md = to_markdown(rep)
    assert "## 讲评课台词" in md and "syn.lesson.naming@0.1.0" in md
    blob = md + json.dumps(rep, ensure_ascii=False)
    for text in _lesson_texts():
        assert text not in blob, "报告里不能有台词原文"


def test_runner_passes_clean_lessons_and_counts_only_applicable_checks(tmp_path):
    _, rep = run(_repo_with_lessons(tmp_path, ["syn.lesson.ok"]), REG, strict=True, baseline=False)
    assert _own_reasons(rep) == [] and rep["forbidden_hits"]["items"] == []
    assert rep["lessons"] == {**rep["lessons"], "status": "checked", "total": 1, "failed": 0}
    _, base = run(_repo_with_lessons(tmp_path / "b", None), REG, strict=True, baseline=False)
    assert _own_reasons(base) == [] and base["lessons"]["status"] == "absent"
    diff = lambda pid, cat: rep["results"][pid][cat]["passed"] - base["results"][pid][cat]["passed"]  # noqa: E731
    assert diff("aya", "family_naming") == 1 and diff("aya", "family_metaphor") == 1 and diff("aya", "forbidden") == 1
    assert diff("aya", "family_cross_subject") == 1, "老师才查跨科静默"
    assert diff("diandian", "family_cross_subject") == 0, "点点有跨科职责，不计"
    assert diff("diandian", "family_role_types") == 1 and diff("aya", "family_role_types") == 0, "角色三型边界只管场景角色与点点"
    assert diff("aya", "family_mode") == 0 and diff("diandian", "family_mode") == 0, "模式一致只管考官型"


def test_role_filter_limits_lesson_checks(tmp_path):
    _, rep = run(_repo_with_lessons(tmp_path, ["syn.lesson.naming"]), REG, role="aya", strict=True, baseline=False)
    assert _own_reasons(rep) == [], "只看阿鸦时，点点的称呼违规不算进来"
    assert set(rep["results"]) == {"aya"}


def test_lesson_pack_change_counts_as_persona_change(fixture_repo):
    (fixture_repo / "adapters/aya/content").mkdir(parents=True, exist_ok=True)
    (fixture_repo / lessons_mod.DEFAULT_PACK).write_text(LESSON_FIX.read_text(encoding="utf-8"), encoding="utf-8")
    ch = changed_set(load_env(fixture_repo, FIX), "HEAD")
    assert ch["persona_change"] is True and lessons_mod.DEFAULT_PACK in ch["paths"]


# ---------------------------------------------------------------- 讲评课草稿的人设自检（specs/lesson-authoring-check PR 2）

def _draft_of(tmp_path: Path, lessons: list[str] | None = None) -> Path:
    doc = json.loads(LESSON_FIX.read_text(encoding="utf-8"))
    doc["format"] = lessons_mod.LESSON_DRAFT_FORMAT
    if lessons is not None:
        doc["lessons"] = [l for l in doc["lessons"] if l["lesson_id"] in lessons]
    for l in doc["lessons"]:
        l.pop("digest", None)
    p = tmp_path / "draft.json"
    p.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return p


def test_draft_check_matches_published_check(tmp_path):
    published = lessons_mod.check_pack(ENV, LESSON_FIX)
    draft = lessons_mod.check_pack(ENV, _draft_of(tmp_path), draft=True)
    assert draft["status"] == "checked"
    assert draft["lessons"] == published["lessons"], "草稿与发布包对同一批讲评课报出同样的违规"
    assert (draft["total"], draft["failed"]) == (published["total"], published["failed"])


def test_runner_and_default_reader_do_not_take_drafts(tmp_path):
    p = _draft_of(tmp_path)
    assert lessons_mod.check_pack(ENV, p)["status"] == "invalid", "不显式要草稿时，格式 1 不收"
    assert lessons_mod.check_pack(ENV, LESSON_FIX, draft=True)["status"] == "invalid", "要草稿时，发布包也不收"
    root = _copy_root(tmp_path / "r", with_cases=True)
    (root / "adapters/aya/content").mkdir(parents=True)
    (root / lessons_mod.DEFAULT_PACK).write_text(p.read_text(encoding="utf-8"), encoding="utf-8")
    code, rep = run(root, REG, strict=True, baseline=False)
    assert code == 1 and rep["lessons"]["status"] == "invalid", "make eval-persona 只认已发布的包"
    assert any(r.startswith("讲评课内容包结构不对") for r in _own_reasons(rep))


def _lessons_cli(*args: str):
    env = {"PATH": os.environ.get("PATH", ""), "PYTHONDONTWRITEBYTECODE": "1"}
    return subprocess.run([sys.executable, "-m", "governance", "lessons", *args], cwd=HERE, capture_output=True, text=True, env=env)


def test_lessons_cli_reports_positions_without_text(tmp_path):
    r = _lessons_cli("--draft", str(_draft_of(tmp_path)))
    assert r.returncode == 1, r.stdout + r.stderr
    assert "✓ syn.lesson.ok@0.1.0  主转写 3 句，答疑 1 段，没有违规" in r.stdout
    assert "✗ syn.lesson.naming@0.1.0  1 处违规\n    main 第 1 句 diandian：命名格式" in r.stdout
    assert "    answer:a1 第 1 句 aya：禁语 PLAT-01" in r.stdout
    assert "6 节讲评课，5 节有违规" in r.stdout
    for text in _lesson_texts():
        assert text not in r.stdout + r.stderr, "输出里不能有台词原文"
    (tmp_path / "ok").mkdir()
    ok = _lessons_cli("--draft", str(_draft_of(tmp_path / "ok", ["syn.lesson.ok"])))
    assert ok.returncode == 0, ok.stdout + ok.stderr
    assert _lessons_cli("--draft", str(LESSON_FIX)).returncode == 1, "发布包不当草稿读"
    missing = _lessons_cli("--draft", str(tmp_path / "nope.json"))
    assert missing.returncode == 1 and "草稿不存在" in missing.stdout
