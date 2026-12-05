"""编译后逐句核对（specs/compile-claim-verify）：叙述段里每句的阿拉伯数字、引号里的文字、“课标”层级词，
必须在同一自然段所引原子里原样找到。体检（check_claims）与全量重编（strip_unverified）共用。

只借 gbrain synthesize-verify 与 DeepTutor lesson_evidence 的规则，不引代码、不加依赖；纯函数，不联网、不调模型。
消息只给段落、句序与类别，不回显句子原文（与其他体检同口径）；移出的句子原文只进合并请求说明（公共层内容）。
"""
from __future__ import annotations

import re
import unicodedata
from collections.abc import Iterable, Iterator, Mapping
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from ..atoms import VERB_LEVELS, Snapshot
from ..pages.format import CITATION, QUOTE_SLOT, WIKILINK

KINDS_ZH = {"number": "数字", "quote": "引语", "level": "课标层级"}
LEVEL_WORDS = tuple(VERB_LEVELS.values())  # 知道、理解、运用、综合

_TERMINATORS = "。！？；!?;"
# 不查的记号：引用、页面链接、引语槽、行内公式（公式由 SymPy 管）
_TOKEN = re.compile(rf"{CITATION.pattern}|{WIKILINK.pattern}|{QUOTE_SLOT.pattern}|\$[^$\n]+\$")
_LIST_MARK = re.compile(r"^(\s*(?:[-*+]|\d+[.)、])\s+)")
_NUMBER = re.compile(r"\d+(?:\.\d+)?%?")
_QUOTES = (re.compile(r"“([^”]*)”"), re.compile(r"「([^」]*)」"), re.compile(r"『([^』]*)』"), re.compile(r'"([^"\n]*)"'))
_WS = re.compile(r"\s+")


def norm(text: str) -> str:
    """NFKC（全角转半角）并去掉全部空白"""
    return _WS.sub("", unicodedata.normalize("NFKC", text))


def _num_key(raw: str) -> tuple[Decimal, bool] | None:
    pct = raw.endswith("%")
    try:
        return Decimal(raw.rstrip("%")).normalize(), pct
    except InvalidOperation:
        return None


def numbers_in(text: str) -> list[tuple[Decimal, bool]]:
    """（数值，是否带百分号）。按十进制数值比较：0.030 与 0.03 相同"""
    out = []
    for m in _NUMBER.finditer(unicodedata.normalize("NFKC", text)):
        k = _num_key(m.group(0))
        if k is not None:
            out.append(k)
    return out


def quotes_in(text: str) -> list[str]:
    """引号之间的文字（规范化后）；空的、单个字符的不算引语（字母记号之类）"""
    t = unicodedata.normalize("NFKC", text)
    out = []
    for pat in _QUOTES:
        for m in pat.finditer(t):
            q = norm(m.group(1))
            if len(q) > 1:
                out.append(q)
    return out


def levels_in(text: str) -> list[str]:
    """句中有“课标”时出现的层级词"""
    if "课标" not in text:
        return []
    return [w for w in LEVEL_WORDS if w in text]


@dataclass(frozen=True)
class Source:
    """一个自然段所引原子的可核对内容"""
    numbers: frozenset[tuple[Decimal, bool]]
    texts: tuple[str, ...]  # 规范化后的字符串值
    levels: frozenset[str]


def _walk(value: object) -> Iterator[object]:
    if isinstance(value, Mapping):
        for v in value.values():
            yield from _walk(v)
    elif isinstance(value, (list, tuple)):
        for v in value:
            yield from _walk(v)
    else:
        yield value


def source_of(cited: Iterable[str], snapshot: Snapshot) -> Source:
    """所引原子（键 type:id）的数字、字符串与课标层级；边原子另加两端节点名称。快照里没有的原子不提供任何内容"""
    nums: set[tuple[Decimal, bool]] = set()
    texts: list[str] = []
    levels: set[str] = set()
    for key in sorted(set(cited)):
        atype, _, aid = key.partition(":")
        atom = snapshot.get(atype, aid)
        if atom is None:
            continue
        values = list(_walk(atom.record))
        if atype == "edge":
            for end in ("from_id", "to_id"):
                rec = snapshot.node(str(atom.record[end]))
                if rec is not None:
                    values.append(rec["name"])
        if atype == "curriculum":
            levels.add(VERB_LEVELS[atom.record["verb_level"]])
        for v in values:
            if isinstance(v, bool) or v is None:
                continue
            if isinstance(v, (int, float, Decimal)):
                k = _num_key(str(v))
                if k is not None:
                    nums.add(k)
                continue
            s = str(v)
            nums.update(numbers_in(s))
            texts.append(norm(s))
    return Source(frozenset(nums), tuple(texts), frozenset(levels))


def problems(sentence: str, src: Source) -> tuple[str, ...]:
    """这句对不上的类别（number / quote / level），按固定顺序、去重"""
    text = checkable(sentence)
    out = []
    if any(n not in src.numbers for n in numbers_in(text)):
        out.append("number")
    if any(not any(q in t for t in src.texts) for q in quotes_in(text)):
        out.append("quote")
    if any(w not in src.levels for w in levels_in(text)):
        out.append("level")
    return tuple(out)


def checkable(sentence: str) -> str:
    """去掉不查的记号（行首列表序号已在切句时剥掉）"""
    return _TOKEN.sub(" ", sentence)


# ---------- 切段切句 ----------

@dataclass
class Sentence:
    line: int  # 段落内容里的相对行号
    text: str  # 原文（含引用、行内公式；不含行首列表序号与换行）


@dataclass
class _Line:
    prefix: str
    sentences: list[Sentence]


def split_line(ln: str, rel: int) -> _Line:
    """一行切成句：句末标点之后紧跟的引用记号与空白算前一句的；行内公式、引用里的标点不切"""
    m = _LIST_MARK.match(ln)
    prefix = m.group(1) if m else ""
    rest = ln[len(prefix):]
    out: list[Sentence] = []
    buf = ""
    ended = False
    i = 0
    while i < len(rest):
        tok = _TOKEN.match(rest, i)
        piece = tok.group(0) if tok else rest[i]
        if ended and not (CITATION.fullmatch(piece) or piece.isspace()):
            out.append(Sentence(rel, buf))
            buf, ended = "", False
        buf += piece
        if not tok and piece in _TERMINATORS:
            ended = True
        i += len(piece)
    if buf.strip():
        out.append(Sentence(rel, buf))
    return _Line(prefix, out)


def iter_paragraphs(content: str) -> Iterator[tuple[bool, list[tuple[int, str]]]]:
    """按 pages.format.paragraphs 同样的规则把段落内容分块：（是否自然段，[(相对行号, 行)]）。
    非自然段（空行、标题行、`$$` 公式块）原样保留，拼回去与原文逐字相同"""
    block: list[tuple[int, str]] = []
    is_para = False
    in_math = False

    def flush() -> Iterator[tuple[bool, list[tuple[int, str]]]]:
        nonlocal block
        if block:
            yield is_para, block
        block = []

    for idx, ln in enumerate(content.split("\n")):
        if in_math or ln.strip() == "$$":
            if is_para:
                yield from flush()
            is_para = False
            if ln.strip() == "$$":
                in_math = not in_math
            block.append((idx, ln))
            continue
        para_line = bool(ln.strip()) and not ln.startswith("#")
        if para_line != is_para:
            yield from flush()
            is_para = para_line
        block.append((idx, ln))
    yield from flush()


@dataclass(frozen=True)
class Unverified:
    index: int  # 段落内第几句（从 1 起）
    line: int  # 段落内容里的相对行号
    kinds: tuple[str, ...]
    text: str


def verify_section(content: str, snapshot: Snapshot) -> list[Unverified]:
    """一个段落内容里对不上的句子"""
    out: list[Unverified] = []
    n = 0
    for is_para, block in iter_paragraphs(content):
        if not is_para:
            continue
        src = source_of(_cited(ln for _, ln in block), snapshot)
        for rel, ln in block:
            for s in split_line(ln, rel).sentences:
                n += 1
                bad = problems(s.text, src)
                if bad:
                    out.append(Unverified(n, s.line, bad, s.text.strip()))
    return out


def _cited(lines: Iterable[str]) -> set[str]:
    return {f"{m.group(1)}:{m.group(2)}" for ln in lines for m in CITATION.finditer(ln)}


def strip_unverified(content: str, snapshot: Snapshot) -> tuple[str, list[Unverified]]:
    """全量重编用：对不上的句子移出正文。句子里的引用记号挂到同一自然段前一句的末尾（前面没有就挂到后一句）；
    整段都移出了就连引用一起删掉这一段。返回（新内容，移出的句子）"""
    removed: list[Unverified] = []
    out_blocks: list[list[str]] = []
    n = 0
    for is_para, block in iter_paragraphs(content):
        if not is_para:
            out_blocks.append([ln for _, ln in block])
            continue
        src = source_of(_cited(ln for _, ln in block), snapshot)
        lines = [split_line(ln, rel) for rel, ln in block]
        kept: list[tuple[int, int]] = []  # （行序，句序）
        orphan_cites: list[tuple[int, list[str]]] = []  # （移出句在全段里的位置，引用记号）
        pos = 0
        flat: list[tuple[int, int]] = []
        for li, line in enumerate(lines):
            for si, s in enumerate(line.sentences):
                n += 1
                bad = problems(s.text, src)
                if bad:
                    removed.append(Unverified(n, s.line, bad, s.text.strip()))
                    orphan_cites.append((pos, [m.group(0) for m in CITATION.finditer(s.text)]))
                else:
                    kept.append((li, si))
                flat.append((li, si))
                pos += 1
        if not kept:
            continue  # 整段移出：连引用一起删掉
        keep_pos = [flat.index(k) for k in kept]
        extra: dict[tuple[int, int], list[str]] = {}
        for p, cites in orphan_cites:
            before = [k for k in keep_pos if k < p]
            target = flat[before[-1]] if before else flat[min(k for k in keep_pos if k > p)]
            extra.setdefault(target, []).extend(cites)
        new_lines = []
        for li, line in enumerate(lines):
            parts = []
            for si, s in enumerate(line.sentences):
                if (li, si) not in kept:
                    continue
                text = s.text
                add = [c for c in dict.fromkeys(extra.get((li, si), [])) if c not in text]
                if add:
                    text = text.rstrip() + "".join(add) + text[len(text.rstrip()):]
                parts.append(text)
            if parts:
                new_lines.append((line.prefix + "".join(parts)).rstrip())
        out_blocks.append(new_lines)
    text = "\n".join(ln for b in out_blocks for ln in b)
    text = re.sub(r"\n{3,}", "\n\n", text).strip("\n")
    return text, removed


def describe(section_id: str, items: list[Unverified]) -> list[str]:
    """合并请求说明里的“待核对”条目（附句子原文：公共层内容）"""
    return [f"{section_id} 第 {u.index} 句（{'、'.join(KINDS_ZH[k] for k in u.kinds)}）：{u.text}" for u in items]
