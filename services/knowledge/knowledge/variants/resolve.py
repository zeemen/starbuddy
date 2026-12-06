"""验证器复解：不信模型给的答案，用 SymPy 按草稿的答案依据重新算（lint/mathcheck 的受限子进程验算，同一套解析白名单与资源上限）。

答案依据（answer_basis）三种：
- identity：一个式子（题干里要化简或计算的式子）。标准答案的每一种写法都必须与它恒等；
- substitution：一个方程与未知数。先确认方程不是恒等式，再把标准答案代入，必须成立。
  只验证“是方程的解”，不验证解唯一（一元二次等题的漏根由教研审，lessons 记录）；
- none：题型不能机器复解（证明、开放题）。

单选题：正确选项按上面复解；每个错误选项都必须能算、且与正确结果**不**相等，否则一题多解。
结论三种：verified（全部算过且一致）、mismatch（有确定的不一致，丢弃）、unverifiable（算不了，交教研手解）。
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from ..lint.mathcheck import verify_chain

_NUMBER = r"-?\d{1,6}(?:\.\d{1,6})?(?:/\d{1,6})?"


@dataclass(frozen=True)
class Resolution:
    status: str  # verified | mismatch | unverifiable
    note: str


def _compact(s: str) -> str:
    return re.sub(r"[\s$]", "", s)


def _identity(expr: str, value: str) -> tuple[bool, bool]:
    """（相等，算得了）。答案与选项常写成 $...$，去掉美元符号再算"""
    expr, value = expr.replace("$", ""), value.replace("$", "")
    if "=" in value:
        return False, False
    res = verify_chain(f"{expr} = {value}", None)
    return res.ok, res.verifiable


def _substitute(equation: str, var: str, value: str) -> tuple[bool, bool]:
    m = re.fullmatch(rf"(?:{re.escape(var)}\s*=\s*)?({_NUMBER})", _compact(value))
    if not m:
        return False, False
    res = verify_chain(equation.replace("$", ""), f"{var}={m.group(1)}")
    return res.ok, res.verifiable


def resolve(item: dict[str, Any]) -> Resolution:
    basis = item["answer_basis"]
    if basis["kind"] == "none":
        return Resolution("unverifiable", "草稿注明不能机器复解")
    if basis["kind"] == "substitution":
        if equation_problem := _equation_problem(basis["equation"]):
            return equation_problem

        def check(v: str) -> tuple[bool, bool]:
            return _substitute(basis["equation"], basis["variable"], v)
        how = "代入方程"
    else:
        def check(v: str) -> tuple[bool, bool]:
            return _identity(basis["expr"], v)
        how = "与答案依据恒等"

    if item["format"] == "fill":
        results = [check(a) for a in item["answer"]]
        if any(ok is False and calc for ok, calc in results):
            return Resolution("mismatch", f"标准答案{how}不成立")
        if all(ok for ok, _ in results):
            return Resolution("verified", f"标准答案全部写法{how}成立")
        return Resolution("unverifiable", "标准答案有写法算不了")

    by_key = {o["key"]: o["content"] for o in item["options"]}
    right = item["answer"][0]
    ok, calc = check(by_key[right])
    if calc and not ok:
        return Resolution("mismatch", f"正确选项{how}不成立")
    if not ok:
        return Resolution("unverifiable", "正确选项算不了")
    unknown = False
    for key, content in by_key.items():
        if key == right:
            continue
        same, calc = check(content)
        if same:
            return Resolution("mismatch", f"错误选项 {key} 也成立（一题多解）")
        unknown = unknown or not calc
    if unknown:
        return Resolution("unverifiable", "正确选项成立，但有错误选项算不了")
    return Resolution("verified", f"正确选项{how}成立，错误选项都不成立")


def _equation_problem(equation: str) -> Resolution | None:
    if equation.count("=") != 1:
        return Resolution("unverifiable", "答案依据的方程必须恰好一个等号")
    res = verify_chain(equation.replace("$", ""), None)
    if res.ok:
        return Resolution("mismatch", "答案依据的方程是恒等式，任何值都成立")
    if not res.verifiable:
        return Resolution("unverifiable", "答案依据的方程算不了")
    return None
