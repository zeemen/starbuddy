"""开源项目反例回归（specs/anti-examples-eval）：读 cases.yaml，逐条跑现有守门。

- lexicon：句子交给禁用推断词表（docs/design/sie/sie_lexicon.py，与洞察服务、字段字典检查同一个匹配函数）。
  expect 是类别 ID 时必须命中这一类；expect: gap 是已知缺口，当前必须零命中（词表补上后失败，提醒更新用例表）。
- no_promise：句子交给“名次 / 概率 / 承诺”词表（docs/design/sie/no-promise.v0.draft.yaml，同一个 load / find），口径同 lexicon
  （specs/b13-forbidden-inference-gaps 第四节）。
- guard_test：指向守着这条反例的现有测试，file 存在且 contains 每一段都原样出现在文件里。

不联网、不连库、不调模型，只读仓库文件。输出只有编号与计数，不打印句子原文。
退出码：0 通过；1 有失败；2 用例表格式错误；3 缺 PyYAML（非严格跳过）。
`--self-test`：在内存里改坏四处（应拦句换成无害句、缺口句换成能命中的句子、名次句换成无害句、测试名改错），确认检查会失败；
另造五份不合格的用例表（没标合成、类别不存在、no_promise 用例写错词表类别、编号重复、路径跳出仓库），确认格式校验会拒绝。
"""
from __future__ import annotations

import argparse
import copy
import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
CASES = Path(__file__).resolve().parent / "cases.yaml"
NO_PROMISE = ROOT / "docs" / "design" / "sie" / "no-promise.v0.draft.yaml"
FORMAT = "anti-examples/1"
GUARDS = ("lexicon", "no_promise", "guard_test")
TEXT_GUARDS = ("lexicon", "no_promise")
CASE_ID = re.compile(r"^AE-[A-Z]{2}-\d{2}$")
RULES = range(1, 15)

sys.path.insert(0, str(ROOT / "docs" / "design" / "sie"))
import sie_lexicon  # noqa: E402  （缺 PyYAML 时它以退出码 3 结束）
import yaml  # noqa: E402


class CaseError(ValueError):
    """用例表格式错误（消息只含编号与字段名）"""


def load(path: Path = CASES) -> dict[str, Any]:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def validate(doc: Any, categories: set[str], np_categories: set[str] | None = None) -> list[dict[str, Any]]:
    if not isinstance(doc, dict) or doc.get("format") != FORMAT:
        raise CaseError(f"format 必须是 {FORMAT}")
    if doc.get("synthetic") is not True:
        raise CaseError("用例表必须标 synthetic: true（只用合成数据，规则 8）")
    cases = doc.get("cases")
    if not isinstance(cases, list) or not cases:
        raise CaseError("cases 必须是非空数组")
    seen: set[str] = set()
    for i, c in enumerate(cases):
        cid = c.get("id") if isinstance(c, dict) else None
        where = cid if isinstance(cid, str) else f"cases[{i}]"
        if not isinstance(cid, str) or not CASE_ID.fullmatch(cid) or cid in seen:
            raise CaseError(f"{where}: id 缺失、不合规范（AE-XX-00）或重复")
        seen.add(cid)
        if c.get("guard") not in GUARDS:
            raise CaseError(f"{cid}: guard 必须是 {GUARDS} 之一")
        if not isinstance(c.get("source"), str) or not c["source"].strip():
            raise CaseError(f"{cid}: source 必须写明出处")
        rule = c.get("rule")
        if not isinstance(rule, list) or not rule or not all(isinstance(r, int) and r in RULES for r in rule):
            raise CaseError(f"{cid}: rule 必须是 CLAUDE.md 规则编号数组")
        if c["guard"] in TEXT_GUARDS:
            extra = set(c) - {"id", "guard", "rule", "source", "text", "expect", "note"}
            if extra:
                raise CaseError(f"{cid}: 字段不对 {sorted(extra)}")
            if not isinstance(c.get("text"), str) or not c["text"].strip():
                raise CaseError(f"{cid}: text 必须是非空字符串")
            cats = categories if c["guard"] == "lexicon" else (np_categories or set())
            if c.get("expect") != "gap" and c.get("expect") not in cats:
                raise CaseError(f"{cid}: expect 必须是{'禁用推断' if c['guard'] == 'lexicon' else '“名次 / 概率 / 承诺”'}词表的类别 ID 或 gap")
        else:
            extra = set(c) - {"id", "guard", "rule", "source", "file", "contains", "note"}
            if extra:
                raise CaseError(f"{cid}: 字段不对 {sorted(extra)}")
            f = c.get("file")
            if not isinstance(f, str) or Path(f).is_absolute() or ".." in Path(f).parts:
                raise CaseError(f"{cid}: file 必须是相对仓库根的路径")
            contains = c.get("contains")
            if not isinstance(contains, list) or not contains or not all(isinstance(x, str) and x.strip() for x in contains):
                raise CaseError(f"{cid}: contains 必须是非空字符串数组")
    return cases


def run(cases: list[dict[str, Any]], lex: "sie_lexicon.Lexicon", root: Path = ROOT,
        np_lex: "sie_lexicon.Lexicon | None" = None) -> tuple[list[str], dict[str, Any]]:
    """返回（失败消息，计数）。消息只含编号、类别与文件路径，不含句子原文"""
    failures: list[str] = []
    stats: dict[str, Any] = {"blocked": 0, "gap": 0, "guard_test": 0, "no_promise": 0, "by_category": {}}
    for c in cases:
        cid = c["id"]
        if c["guard"] in TEXT_GUARDS:
            use = lex if c["guard"] == "lexicon" else (np_lex or sie_lexicon.load(NO_PROMISE))
            hits = {h.category for h in use.find(c["text"])}
            if c["expect"] == "gap":
                if hits:
                    failures.append(f"{cid}：登记为已知缺口，但词表已命中（{'、'.join(sorted(hits))}）。"
                                    f"词表已覆盖此缺口，请把这条的 expect 改成类别 ID，并更新 lessons 的缺口清单")
                else:
                    stats["gap"] += 1
            elif c["expect"] not in hits:
                failures.append(f"{cid}：应被词表“{c['expect']}”类拦住，实际"
                                + (f"命中 {'、'.join(sorted(hits))}" if hits else "零命中"))
            elif c["guard"] == "no_promise":
                stats["no_promise"] += 1
            else:
                stats["blocked"] += 1
                stats["by_category"][c["expect"]] = stats["by_category"].get(c["expect"], 0) + 1
        else:
            p = root / c["file"]
            if not p.is_file():
                failures.append(f"{cid}：守门测试文件不存在：{c['file']}")
                continue
            text = p.read_text(encoding="utf-8")
            missing = [i for i, s in enumerate(c["contains"]) if s not in text]
            if missing:
                failures.append(f"{cid}：{c['file']} 里找不到 contains 第 {', '.join(str(i + 1) for i in missing)} 段（测试改名或删除了？）")
            else:
                stats["guard_test"] += 1
    return failures, stats


def coverage(stats: dict[str, Any], categories: set[str]) -> list[str]:
    """每个词表类别至少有一条“应拦且拦住”的用例"""
    missing = sorted(categories - set(stats["by_category"]))
    return [f"词表类别没有应拦用例：{'、'.join(missing)}"] if missing else []


# 用例表里没有 gap 用例时（B13 之后），自检在内存里补一条零命中的合成缺口句，好验证“缺口被补上会失败”这条路径
_SELF_TEST_GAP = {"id": "AE-ZZ-99", "guard": "lexicon", "rule": [12], "source": "自检合成", "text": "这次第 3 题的移项步骤符号写反了",
                  "expect": "gap"}


def self_test(cases: list[dict[str, Any]], lex: "sie_lexicon.Lexicon") -> list[str]:
    """改坏四处（只在内存里），每处都必须让检查失败；返回没被发现的改动"""
    problems: list[str] = []
    if not any(c["guard"] == "lexicon" and c["expect"] == "gap" for c in cases):
        cases = [*cases, dict(_SELF_TEST_GAP)]
    blocked = next(c for c in cases if c["guard"] == "lexicon" and c["expect"] != "gap")
    gap = next(c for c in cases if c["guard"] == "lexicon" and c["expect"] == "gap")
    npc = next(c for c in cases if c["guard"] == "no_promise" and c["expect"] != "gap")
    guard = next(c for c in cases if c["guard"] == "guard_test")
    mutations = [
        ("应拦句换成无害句", blocked["id"], {"text": "这次第 3 题的移项步骤符号写反了"}),
        ("缺口句换成能命中的句子", gap["id"], {"text": "你是视觉型学习者"}),
        ("名次句换成无害句", npc["id"], {"text": "本月复测 3 次"}),
        ("守门测试名改错", guard["id"], {"contains": [*guard["contains"], "这一段测试名不存在-自检"]}),
    ]
    for label, cid, patch in mutations:
        broken = copy.deepcopy(cases)
        for c in broken:
            if c["id"] == cid:
                c.update(patch)
        fails, _ = run(broken, lex)
        if not any(f.startswith(f"{cid}：") for f in fails):
            problems.append(label)
    # 格式校验：不合格的用例表必须被拒绝
    categories = {c.id for c in lex.categories}
    np_categories = {c.id for c in sie_lexicon.load(NO_PROMISE).categories}
    good = {"format": FORMAT, "synthetic": True, "cases": cases}
    for label, patch in [
        ("没标 synthetic: true", lambda d: d.update(synthetic=False)),
        ("expect 写了词表里没有的类别", lambda d: d["cases"][0].update(expect="no_such_category") if d["cases"][0]["guard"] == "lexicon" else None),
        ("no_promise 用例写了禁用推断词表的类别", lambda d: next(c for c in d["cases"] if c["guard"] == "no_promise").update(expect="personality")),
        ("编号重复", lambda d: d["cases"][1].update(id=d["cases"][0]["id"])),
        ("guard_test 的 file 跳出仓库", lambda d: next(c for c in d["cases"] if c["guard"] == "guard_test").update(file="../x.ts")),
    ]:
        bad = copy.deepcopy(good)
        patch(bad)
        try:
            validate(bad, categories, np_categories)
            problems.append(label)
        except CaseError:
            pass
    return problems


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="开源项目反例回归（specs/anti-examples-eval）")
    ap.add_argument("--self-test", action="store_true", help="在内存里改坏三处，确认检查会失败")
    args = ap.parse_args(argv)
    lex = sie_lexicon.load()
    np_lex = sie_lexicon.load(NO_PROMISE)
    categories = {c.id for c in lex.categories}
    try:
        cases = validate(load(), categories, {c.id for c in np_lex.categories})
    except CaseError as e:
        print(f"anti-examples: 用例表格式错误：{e}")
        return 2
    if args.self_test:
        missed = self_test(cases, lex)
        if missed:
            print("anti-examples 自检失败，以下改动没被发现：" + "；".join(missed))
            return 1
        print("anti-examples 自检通过（4 个改坏的用例、5 个不合格的用例表都被发现）")
        return 0
    failures, stats = run(cases, lex, np_lex=np_lex)
    failures += coverage(stats, categories)
    for f in failures:
        print(f"  ✗ {f}")
    if failures:
        print(f"anti-examples: {len(failures)} 处失败")
        return 1
    print(f"anti-examples: 通过（词表 v{lex.version}：应拦 {stats['blocked']} 条全部拦住，覆盖 {len(stats['by_category'])} 类；"
          f"已知缺口 {stats['gap']} 条仍零命中，见 specs/anti-examples-eval/lessons.md；“名次 / 概率 / 承诺”词表应拦 {stats['no_promise']} 条全部拦住；"
          f"守门测试 {stats['guard_test']} 条都在）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
