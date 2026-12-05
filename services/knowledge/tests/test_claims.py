"""编译后逐句核对（specs/compile-claim-verify）：叙述段每句的数字、引语、课标层级必须在同一自然段所引原子里原样找到。
体检报 claim 阻断；全量重编时对不上的句子移出正文、引用不丢、进合并请求的待核对清单。全部是合成数据（规则 8）。"""
from __future__ import annotations

import pytest

from conftest import LINEAR, PAGES, checks_of, edit, map_doc, page_file
from knowledge.atoms import parse_snapshot
from knowledge.compiler.rebuild import CompileError
from knowledge.lint import claims
from test_full import GOOD_OUTPUT, run_full

PITFALL = "去括号时括号前是负号，括号里的各项都要改变符号。[@node:MATH.SYN.EQ.LINEAR]"
NODE = "[@node:MATH.SYN.EQ.LINEAR]"
CUR = "[@curriculum:2022/SYN-EQ-01]"
REGION = "[@region:syn-rp-002]"
EDGE = "[@edge:MATH.SYN.EQ.TRANSPOSE>prerequisite>MATH.SYN.EQ.LINEAR]"


@pytest.fixture()
def snap():
    return parse_snapshot(map_doc())


def claim_issues(pages_dir, snap_v1, run_lint, sentence):
    edit(page_file(pages_dir, LINEAR), PITFALL, sentence)
    return [i for i in run_lint(pages_dir, snap_v1).issues if i.check_type == "claim"]


def test_fixture_pages_pass(pages_dir, snap_v1, run_lint):
    report = run_lint(pages_dir, snap_v1, baseline_dir=PAGES)
    assert "claim" not in checks_of(report)


@pytest.mark.parametrize("sentence,kinds", [
    (f"2019 年版课标的条目。{CUR}", ["number"]),
    (f"约占 12 分。{REGION}", ["number"]),
    (f"权重约为 3%。{REGION}", ["number"]),
    (f"考试年份占 2025%。{REGION}", ["number"]),                    # 2025 在原子里但不带百分号：百分号两边要一致
    (f"课标原文是“会用方程解决实际问题”。{CUR}", ["quote"]),
    (f"课标要求运用这个概念。{CUR}", ["level"]),                   # SYN-EQ-01 是“理解”
    (f"课标要求理解这个概念。{NODE}", ["level"]),                   # 本段没有引课标原子
    (f"2021 年课标要求运用“函数”。{NODE}", ["number", "quote", "level"]),
])
def test_unverified_sentence_blocks(pages_dir, snap_v1, run_lint, sentence, kinds):
    issues = claim_issues(pages_dir, snap_v1, run_lint, sentence)
    assert len(issues) == 1
    (i,) = issues
    assert (i.severity, i.section, i.detail["kinds"]) == ("block", "pitfalls", kinds)
    assert i.line is not None
    body = sentence.split("。")[0]
    assert body not in i.message and "“" not in i.message  # 不回显句子原文


@pytest.mark.parametrize("sentence", [
    f"2022 年版课标要求理解一元一次方程的概念。{CUR}",
    f"考试年份 2025，权重 0.030。{REGION}",                       # 数值比较：0.030 与 0.03 相同
    f"权重为 0.03。{REGION}",
    f"２０２２ 年版课标的条目。{CUR}",                               # 全角数字规范化
    f"定义里说的是“只含一个未知数”。{NODE}",
    f"定义里说的是「只含 一个未知数」。{NODE}",                      # 去掉空白比较
    f"要先学会“移项”。{EDGE}",                                       # 边原子带两端节点名称
    f"把 $x=3$ 代入后检验。{NODE}",                                  # 行内公式里的数字不查
    f"设未知数为“x”再列方程。{NODE}",                               # 单个字符的引语不算
    f"参见 [[MATH.SYN.EQ.TRANSPOSE]] 的第二步。{NODE}",              # 链接里的字符不查
])
def test_verified_sentence_passes(pages_dir, snap_v1, run_lint, sentence):
    assert claim_issues(pages_dir, snap_v1, run_lint, sentence) == []


def test_ordered_list_marker_is_not_a_number(snap):
    assert claims.verify_section(f"## 高频设问\n\n1. 判断一个等式是不是方程。{NODE}\n2) 求字母系数。{NODE}", snap) == []


def test_scope_is_the_paragraph_not_the_page(snap):
    # 12 不在任何原子里；2025 在地区投影里，但地区投影引在另一个自然段
    content = f"## 易错\n\n考试年份是 2025。{NODE}\n\n权重是 0.03。{REGION}"
    (u,) = claims.verify_section(content, snap)
    assert (u.index, u.kinds) == (1, ("number",))
    same = f"## 易错\n\n考试年份是 2025。{NODE}\n权重是 0.03。{REGION}"
    assert claims.verify_section(same, snap) == []


def test_missing_atom_provides_nothing(snap):
    assert claims.verify_section("## 易错\n\n考试年份是 2025。[@region:syn-rp-999]", snap)[0].kinds == ("number",)


def test_only_narrative_sections_are_checked(pages_dir, snap_v1, run_lint):
    # 渲染段由模板生成：改了数字由模板核对报，不报 claim
    edit(page_file(pages_dir, LINEAR), "第 80–82 页", "第 81–82 页")
    report = run_lint(pages_dir, snap_v1)
    assert "template" in checks_of(report) and "claim" not in checks_of(report)


def test_without_snapshot_skipped(pages_dir, run_lint):
    edit(page_file(pages_dir, LINEAR), PITFALL, f"约占 12 分。{NODE}")
    report = run_lint(pages_dir)
    assert "claim" not in checks_of(report)
    assert "claim" in report.config["skipped_checks"]


def test_sentences_do_not_split_inside_math_or_citations(snap):
    line = claims.split_line(f"- 若 $a;b$ 成立。{NODE}{CUR} 再看下一步！{EDGE}", 0)
    assert line.prefix == "- "
    assert [s.text for s in line.sentences] == [f"若 $a;b$ 成立。{NODE}{CUR} ", f"再看下一步！{EDGE}"]


# ---------- 全量重编：移出正文 ----------

def test_strip_moves_citations_to_previous_sentence(snap):
    content = f"## 易错\n\n定义见“只含一个未知数”。{NODE}约占 12 分。{REGION}"
    text, removed = claims.strip_unverified(content, snap)
    assert text == f"## 易错\n\n定义见“只含一个未知数”。{NODE}{REGION}"
    assert [(u.index, u.kinds) for u in removed] == [(2, ("number",))]
    assert claims.verify_section(text, snap) == []


def test_strip_moves_citations_to_next_when_first_removed(snap):
    content = f"## 易错\n\n约占 12 分。{REGION}\n- 定义见“只含一个未知数”。{NODE}"
    text, _ = claims.strip_unverified(content, snap)
    assert text == f"## 易错\n\n- 定义见“只含一个未知数”。{NODE}{REGION}"


def test_strip_does_not_duplicate_citation(snap):
    content = f"## 易错\n\n定义见“只含一个未知数”。{NODE}\n约占 12 分。{NODE}"
    text, _ = claims.strip_unverified(content, snap)
    assert text == f"## 易错\n\n定义见“只含一个未知数”。{NODE}"


def test_strip_drops_whole_paragraph_and_keeps_math_and_others(snap):
    content = (f"## 讲解要点\n\n约占 12 分。{REGION}\n\n$$\n2x + 3 = 7 % check x=2\n$$\n\n"
               f"代入原方程检验。{NODE}")
    text, removed = claims.strip_unverified(content, snap)
    assert text == f"## 讲解要点\n\n$$\n2x + 3 = 7 % check x=2\n$$\n\n代入原方程检验。{NODE}"
    assert len(removed) == 1


def test_strip_keeps_clean_content_byte_for_byte(snap):
    content = "## 讲解要点\n\n" + GOOD_OUTPUT["key_points"]
    assert claims.strip_unverified(content, snap) == (content, [])


def test_full_recompile_moves_unverified_sentences_out():
    output = dict(GOOD_OUTPUT, pitfalls=(f"2019 年版课标没有变化。去分母时漏乘不含分母的项，会使方程的解改变。{CUR}\n\n"
                                         f"课标原文是“会用方程解决实际问题”。{NODE}"))
    result, _, _ = run_full(output)
    body = result.new_page.section("pitfalls").content
    assert "2019" not in body and "会用方程" not in body
    assert body.endswith(f"去分母时漏乘不含分母的项，会使方程的解改变。{CUR}")
    (note,) = [r for r in result.reasons if r.startswith("逐句核对移出")]
    assert note.startswith("逐句核对移出 2 句，待核对：")
    assert "pitfalls 第 1 句（数字）：2019 年版课标没有变化。" in note
    assert "pitfalls 第 3 句（引语）：课标原文是“会用方程解决实际问题”。" in note
    assert result.risk == "high"


def test_full_recompile_without_problems_has_no_pending_note():
    result, _, _ = run_full()
    assert not any(r.startswith("逐句核对") for r in result.reasons)


def test_full_recompile_fails_when_a_section_is_emptied():
    output = dict(GOOD_OUTPUT, frequent_questions=f"- 约占 12 分。{REGION}")
    with pytest.raises(CompileError, match="frequent_questions 逐句核对后为空"):
        run_full(output)
