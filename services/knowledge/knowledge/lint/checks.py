"""程序体检的各项检查（spec 设计要点 4）。每项检查一个函数，返回 LintIssue 列表；阻断即不能合并。

消息只给定位（段落、行号、检查类型）与检查结论，不回显页面原文片段（原文可能就是个人信息，规则 13）；
回显的只有已按白名单校验过的节点 ID、原子键，以及来自地图快照、人设词表的内容。

语义体检（与原子冲突、跨页矛盾、超纲、角色语言混入的语义层）不在本任务：阶段 0 中风险按高风险处理。
"""
from __future__ import annotations

import datetime as dt
import re
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

from ..atoms import ATOM_TYPES, HASH_HEX_LEN, HASH_PREFIX, Snapshot
from ..compiler.templates import render_sections
from ..nodeid import SUBJECT_PREFIX, is_node_id
from ..pages.format import (CITATION, HEADER_KEYS, MAP_VERSION, PAGE_TYPES, QUOTE_SLOT, REBUILD_KINDS, RESERVED_PAGE_TYPES,
                            RISK_LEVELS, SCHEMA_VERSION, SECTIONS_BY_TYPE, SEMVER, WIKILINK, Page, PageFormatError, paragraphs,
                            serialize)
from . import claims, mathcheck
from .issues import LintIssue
from .lexicon import Lexicon

DEFAULT_MIN_GROUP = 30  # 群体统计最小人数门槛（spec 待人确认 #6，默认 30）
KP_NODE_KINDS = ("kp", "ability_kp")
KP_NODE_LEVELS = ("node", "detail")
# 素材卡只挂素材节点（知识节点层；迁移 0011 的细目只能是易错点或考点）
MATERIAL_NODE_KINDS = ("material",)
MATERIAL_NODE_LEVELS = ("node",)
_HASH = re.compile(rf"^{re.escape(HASH_PREFIX)}[0-9a-f]{{{HASH_HEX_LEN}}}$")
_MD_LINK = re.compile(r"\]\(([^)\s]+)\)")
# 原子 ID 白名单：节点用节点 ID 规范（is_node_id）；其余类型只收编码字符（边 <from>><类型>><to>、课标 <年份>/<编码>、投影等 <前缀>-<哈希>）
ATOM_ID = re.compile(r"^[A-Za-z0-9_./>:-]{1,200}$")


def valid_atom_id(atype: str, aid: object) -> bool:
    if not isinstance(aid, str):
        return False
    if atype == "node":
        return is_node_id(aid)
    return bool(ATOM_ID.fullmatch(aid))

# ---------- 规则 13：个人信息与学生标识 ----------
_SURNAMES = ("王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔"
             "钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤")
_SCHOOL = r"(?:中学|小学|附中|初级中学|外国语学校|实验学校)"
PII_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("手机号", re.compile(r"(?<!\d)1[3-9]\d[- ]?\d{4}[- ]?\d{4}(?!\d)")),
    ("身份证号", re.compile(r"(?<![0-9A-Za-z])[1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z])")),
    ("学号式编号", re.compile(r"(?:学号|考号|准考证号|学籍号)\s*[:：]?\s*[A-Za-z0-9]{4,}|(?<![A-Za-z0-9])[A-Za-z]{1,4}\d{6,12}(?![A-Za-z0-9])")),
    ("UUID", re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")),
    ("电子邮箱", re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")),
    ("姓名 + 学校", re.compile(rf"[{_SURNAMES}][一-龥]{{1,2}}(?:同学|学生)?[，,、\s（(]{{0,2}}[一-龥]{{0,10}}?{_SCHOOL}"
                           rf"|{_SCHOOL}[一-龥]{{0,6}}?的?[{_SURNAMES}][一-龥]{{1,2}}(?:同学|学生)")),
)
# ---------- 规则 13：群体统计 ----------
_STAT = re.compile(r"正确率|得分率|错误率|错选率|失分率|通过率|及格率|平均分|\d+(?:\.\d+)?\s*[%％]")
_GROUP = re.compile(r"学生|同学|考生|作答|样本|人次|\d+\s*人")
_N = re.compile(r"[nN]\s*[=＝]\s*(\d+)|(\d+)\s*(?:名|位)?(?:学生|同学|考生|人)|样本[量数]?\s*[:：为]?\s*(\d+)")
_SENTENCE_SPLIT = re.compile(r"[。！？!?；;]")


@dataclass(frozen=True)
class PageFile:
    rel: str
    text: str
    page: Page | None
    error: PageFormatError | None = None


@dataclass
class LintContext:
    files: list[PageFile]
    lexicon: Lexicon
    snapshot: Snapshot | None = None
    baseline: dict[str, Page] = field(default_factory=dict)
    today: dt.date = field(default_factory=dt.date.today)
    min_group: int = DEFAULT_MIN_GROUP

    @property
    def page_ids(self) -> set[str]:
        """页面 ID 集合；解析失败的页面按文件名计入，免得一页坏了连带别的页面报失效链接（坏页本身由 format 阻断）"""
        return {pf.page.page_id if pf.page is not None else PurePosixPath(pf.rel).stem for pf in self.files}


def _issue(pf: PageFile, check: str, severity: str, message: str, line: int | None = None, section: str | None = None,
           **detail: object) -> LintIssue:
    page_id = pf.page.page_id if pf.page else PurePosixPath(pf.rel).stem
    version = pf.page.page_version if pf.page else ""
    return LintIssue(check, severity, page_id, version, pf.rel, message, line, section, dict(detail))


def _strip_refs(text: str) -> str:
    return QUOTE_SLOT.sub(" ", WIKILINK.sub(" ", CITATION.sub(" ", text)))


def body_lines(page: Page) -> Iterator[tuple[int, str | None, str]]:
    """（文件行号，段落 ID，原文）：段落内容逐行；标题行的段落 ID 为 None"""
    if page.title:
        yield page.title_line, None, page.title
    for s in page.sections:
        for k, ln in enumerate(s.content.split("\n")):
            yield s.line + 1 + k, s.id, ln


def _cited_keys(text: str) -> set[str]:
    return {f"{m.group(1)}:{m.group(2)}" for m in CITATION.finditer(text)}


# ---------- 结构 ----------

def check_format(pf: PageFile) -> list[LintIssue]:
    if pf.error is not None:
        return [_issue(pf, "format", "block", f"页面无法解析：{pf.error}", pf.error.line)]
    assert pf.page is not None
    if serialize(pf.page) != pf.text:
        return [_issue(pf, "format", "warn", "不是规范写法（头部键顺序、引号或空行与序列化结果不同），合并前请用编译器重新序列化")]
    return []


def check_header(pf: PageFile) -> list[LintIssue]:
    page = pf.page
    assert page is not None
    h = page.header
    out: list[LintIssue] = []
    bad = lambda msg, **d: out.append(_issue(pf, "header", "block", msg, 2, **d))  # noqa: E731
    missing = [k for k in HEADER_KEYS if k not in h]
    if missing:
        bad(f"头部缺字段：{', '.join(missing)}", fields=missing)
    unknown = sorted(set(h) - set(HEADER_KEYS))
    if unknown:
        bad(f"头部有 {len(unknown)} 个未登记字段")
    ptype = h.get("page_type")
    if ptype in RESERVED_PAGE_TYPES:
        bad(f"页面类型 {ptype} 已预留但首期未实现（只做知识点页 kp 与素材卡 material）")
    elif ptype not in PAGE_TYPES:
        bad("页面类型不合法")
    subject, node_id = h.get("subject"), h.get("node_id")
    if subject not in SUBJECT_PREFIX:
        bad("subject 只收平台学科编码")
    if not is_node_id(node_id):
        bad("node_id 不合节点 ID 规范")
    elif subject in SUBJECT_PREFIX and str(node_id).split(".")[0] != SUBJECT_PREFIX[subject]:
        bad(f"node_id 的学科前缀与 subject 不符（{subject} 应为 {SUBJECT_PREFIX[subject]}）")
    if h.get("page_id") != node_id:
        bad("page_id 必须等于 node_id（KGE 第二章：页面 ID = 节点 ID）")
    rel = PurePosixPath(pf.rel)
    if rel.name != f"{h.get('page_id')}.md" or rel.parent.name != str(ptype):
        bad("文件位置应为 <页面类型>/<page_id>.md")
    if not isinstance(h.get("map_version"), str) or not MAP_VERSION.match(h["map_version"]):
        bad("map_version 应为 主.次.修订")
    sv = h.get("schema_version")
    if not isinstance(sv, int) or isinstance(sv, bool) or sv != SCHEMA_VERSION:
        bad(f"schema_version 应为 {SCHEMA_VERSION}")
    if not isinstance(h.get("page_version"), str) or not SEMVER.match(h["page_version"]):
        bad("page_version 应为 semver（主.次.修订）")
    if h.get("risk_level") not in RISK_LEVELS:
        bad(f"risk_level 只收 {'/'.join(RISK_LEVELS)}")
    if h.get("rebuild_kind") not in REBUILD_KINDS:
        bad(f"rebuild_kind 只收 {'/'.join(REBUILD_KINDS)}")
    elif h.get("rebuild_kind") == "full" and h.get("risk_level") != "high":
        bad("全量重编的页面 risk_level 必须是 high")
    if ptype in SECTIONS_BY_TYPE:
        want = [s.id for s in SECTIONS_BY_TYPE[ptype] if s.kind == "locked"]
        if h.get("locked_sections") != want:
            bad(f"locked_sections 应为 {want}")
    refs = h.get("atom_refs")
    if not isinstance(refs, list) or not refs:
        bad("atom_refs 必须是非空数组")
    else:
        seen: set[str] = set()
        for i, r in enumerate(refs):
            if not isinstance(r, dict) or set(r) != {"type", "id", "hash"}:
                bad(f"atom_refs[{i}] 必须只有 type、id、hash 三个字段")
                continue
            if r["type"] not in ATOM_TYPES:
                bad(f"atom_refs[{i}] 的 type 不合法")
            elif not valid_atom_id(r["type"], r["id"]):
                bad(f"atom_refs[{i}] 的 id 不合该类型的 ID 规范（节点按节点 ID 规范，其余只收字母、数字与 _./>:-，限 200 字符）")
            if not isinstance(r["hash"], str) or not _HASH.match(r["hash"]):
                bad(f"atom_refs[{i}] 的 hash 应为 {HASH_PREFIX}<{HASH_HEX_LEN} 位十六进制>")
            key = f"{r['type']}:{r['id']}"
            if key in seen:
                bad(f"atom_refs[{i}] 重复")
            seen.add(key)
    return out


def check_node(pf: PageFile, ctx: LintContext) -> list[LintIssue]:
    page, snap = pf.page, ctx.snapshot
    assert page is not None
    if snap is None:
        return []
    out = []
    node_id = page.header.get("node_id")
    if snap.node(str(node_id)) is None:
        shown = f"节点 {node_id}" if is_node_id(node_id) else "页面的节点"
        out.append(_issue(pf, "node_id", "block", f"{shown} 不在地图快照 {snap.subject} {snap.map_version} 里", 2))
    if page.header.get("map_version") != snap.map_version:
        out.append(_issue(pf, "node_id", "block", f"页面的 map_version 与指定地图快照 {snap.map_version} 不一致", 2))
    if page.header.get("subject") != snap.subject:
        out.append(_issue(pf, "node_id", "block", "页面的 subject 与地图快照不一致", 2))
    return out


def check_sections(pf: PageFile) -> list[LintIssue]:
    page = pf.page
    assert page is not None
    out: list[LintIssue] = []
    specs = SECTIONS_BY_TYPE.get(str(page.header.get("page_type")))
    if not page.title:
        out.append(_issue(pf, "sections", "block", "缺一级标题（# 节点名称）"))
    for lineno, text in page.stray:
        out.append(_issue(pf, "sections", "block", "段落标记之外有内容", lineno))
    if specs is None:
        return out
    got = [(s.id, s.kind) for s in page.sections]
    want = [(s.id, s.kind) for s in specs]
    if got != want:
        missing = [f"{i}({k})" for i, k in want if (i, k) not in got]
        extra = [f"{i}({k})" for i, k in got if (i, k) not in want]
        dup = sorted({i for i, _ in got if [g[0] for g in got].count(i) > 1})
        msg = "段落标记不齐全或顺序不对"
        if missing:
            msg += f"；缺：{', '.join(missing)}"
        if extra:
            msg += f"；多出或种类不对：{', '.join(extra)}"
        if dup:
            msg += f"；重复：{', '.join(dup)}"
        out.append(_issue(pf, "sections", "block", msg, missing=missing, extra=extra))
    for s in page.sections:
        spec = next((x for x in specs if x.id == s.id), None)
        if spec and s.content.split("\n", 1)[0] != f"## {spec.title}":
            out.append(_issue(pf, "sections", "block", f"段落 {s.id} 的第一行应为“## {spec.title}”", s.line + 1, s.id))
    return out


def check_template(pf: PageFile, ctx: LintContext) -> list[LintIssue]:
    """锁定段与渲染段必须与地图快照渲染出的模板逐字一致（KGE 第四章“模板违规”）：人手改动这两类段落即阻断"""
    page, snap = pf.page, ctx.snapshot
    assert page is not None
    node_id = str(page.header.get("node_id"))
    if snap is None or snap.node(node_id) is None or page.header.get("page_type") not in SECTIONS_BY_TYPE:
        return []
    expected, _ = render_sections(snap, node_id, ctx.page_ids, str(page.header.get("page_type")))
    out = []
    if page.title != snap.node(node_id)["name"]:  # type: ignore[index]
        out.append(_issue(pf, "template", "block", "一级标题应为节点名称"))
    for sid, sec in expected.items():
        cur = page.section(sid)
        if cur is not None and cur.content != sec.content:
            out.append(_issue(pf, "template", "block", f"{'锁定段' if sec.kind == 'locked' else '渲染段'} {sid} 与地图快照渲染的模板不一致"
                              "（这两类段落只能由编译器从原子生成）", cur.line + 1, sid))
    return out


def check_locked_baseline(pf: PageFile, ctx: LintContext) -> list[LintIssue]:
    """锁定段与上一审核版一致（重编不可改写）；只有它所引原子的哈希变了（原子本身变更）才允许随之变化"""
    page = pf.page
    assert page is not None
    base = ctx.baseline.get(page.page_id)
    specs = SECTIONS_BY_TYPE.get(str(page.header.get("page_type")))
    if base is None or specs is None:
        return []
    old_hash = {r.key: r.hash for r in base.atom_refs}
    new_hash = {r.key: r.hash for r in page.atom_refs}
    out = []
    for spec in specs:
        if spec.kind != "locked":
            continue
        cur, old = page.section(spec.id), base.section(spec.id)
        if cur is None or old is None or cur.content == old.content:
            continue
        keys = _cited_keys(cur.content) | _cited_keys(old.content)
        if not any(old_hash.get(k) != new_hash.get(k) for k in keys):
            out.append(_issue(pf, "locked_baseline", "block", f"锁定段 {spec.id} 与上一审核版不一致，而它引用的原子没有变化（重编不可改写锁定段）",
                              cur.line + 1, spec.id))
    return out


# ---------- 引用 ----------

def check_links(pf: PageFile, ctx: LintContext) -> list[LintIssue]:
    page = pf.page
    assert page is not None
    out = check_citation_refs(pf, ctx.snapshot)
    for lineno, sid, ln in body_lines(page):
        for m in WIKILINK.finditer(ln):
            if m.group(1) not in ctx.page_ids:
                out.append(_issue(pf, "link", "block", "失效链接：链接的页面不存在", lineno, sid))
        for m in _MD_LINK.finditer(ln):
            target = m.group(1)
            if re.match(r"^[a-z]+:", target):
                out.append(_issue(pf, "link", "warn", "页面里有外部链接", lineno, sid))
            elif not target.startswith("#"):
                out.append(_issue(pf, "link", "block", "用 [[页面 ID]] 链接其他页面，不用相对路径", lineno, sid))
    return out


def check_citation_refs(pf: PageFile, snapshot: Snapshot | None = None) -> list[LintIssue]:
    """正文里的原子引用与原句占位：类型合法、ID 合白名单、登记在头部 atom_refs；给了地图快照时还要在快照里"""
    page = pf.page
    assert page is not None
    refs = {r.key for r in page.atom_refs}
    out = []
    for lineno, sid, ln in body_lines(page):
        for m in CITATION.finditer(ln):
            key = f"{m.group(1)}:{m.group(2)}"
            if m.group(1) not in ATOM_TYPES:
                out.append(_issue(pf, "link", "block", "引用的原子类型不合法", lineno, sid))
            elif not valid_atom_id(m.group(1), m.group(2)):
                out.append(_issue(pf, "link", "block", "引用的原子 ID 不合该类型的 ID 规范", lineno, sid))
            elif key not in refs:
                out.append(_issue(pf, "link", "block", f"引用 {key} 没有登记在头部 atom_refs", lineno, sid))
            elif snapshot is not None and snapshot.get(m.group(1), m.group(2)) is None:
                out.append(_issue(pf, "link", "block", f"失效引用：原子 {key} 不在地图快照里", lineno, sid))
        for m in QUOTE_SLOT.finditer(ln):
            if not valid_atom_id("projection", m.group(1)):
                out.append(_issue(pf, "link", "block", "教材原句占位的投影 ID 不合规范", lineno, sid))
            elif f"projection:{m.group(1)}" not in refs:
                out.append(_issue(pf, "link", "block", f"教材原句占位引用的投影 {m.group(1)} 没有登记在 atom_refs", lineno, sid))
    return out


def check_orphans(ctx: LintContext) -> list[LintIssue]:
    """孤立页：没有被任何现行节点挂载（节点已撤下、节点类型挂不了该类页面）、同一节点挂了两个页面"""
    out: list[LintIssue] = []
    by_node: dict[str, list[PageFile]] = {}
    for pf in ctx.files:
        if pf.page is None:
            continue
        nid = str(pf.page.header.get("node_id"))
        by_node.setdefault(nid, []).append(pf)
        node = ctx.snapshot.node(nid) if ctx.snapshot else None
        if node is None:
            continue
        if node.get("status", "active") != "active":
            out.append(_issue(pf, "orphan", "block", f"孤立页：节点 {nid} 已撤下（deprecated）"))
        elif pf.page.header.get("page_type") == "kp" and (node.get("kind") not in KP_NODE_KINDS or node.get("level") not in KP_NODE_LEVELS):
            out.append(_issue(pf, "orphan", "block", f"孤立页：节点 {nid} 的类型（{node.get('level')}/{node.get('kind')}）挂不了知识点页"))
        elif pf.page.header.get("page_type") == "material" and (node.get("kind") not in MATERIAL_NODE_KINDS
                                                                 or node.get("level") not in MATERIAL_NODE_LEVELS):
            out.append(_issue(pf, "orphan", "block", f"孤立页：节点 {nid} 的类型（{node.get('level')}/{node.get('kind')}）挂不了素材卡"))
    for nid, pfs in by_node.items():
        if len(pfs) > 1:
            shown = f"节点 {nid}" if is_node_id(nid) else "同一节点"
            for pf in pfs:
                out.append(_issue(pf, "orphan", "block", f"{shown} 挂了 {len(pfs)} 个页面：{', '.join(p.rel for p in pfs)}"))
    return out


def check_citations(pf: PageFile) -> list[LintIssue]:
    """缺引用：事实性段落每个自然段至少一个原子引用（KGE 第九章“引用完整率 100%”）。标题行与独立公式块不算自然段"""
    page = pf.page
    assert page is not None
    out = []
    for s in page.sections:
        for rel, para in paragraphs(s.content):
            if not CITATION.search(para):
                out.append(_issue(pf, "citation", "block", "自然段缺原子引用", s.line + 1 + rel, s.id))
    return out


def check_claims(pf: PageFile, ctx: LintContext) -> list[LintIssue]:
    """逐句核对（specs/compile-claim-verify）：叙述段每句的数字、引语、课标层级必须在同一自然段所引原子里原样找到。
    只查叙述段（锁定段、渲染段由模板生成，check_template 已逐字核对）；消息不回显句子原文"""
    page, snap = pf.page, ctx.snapshot
    assert page is not None
    if snap is None:
        return []
    out = []
    for s in page.sections:
        if s.kind != "narrative":
            continue
        for u in claims.verify_section(s.content, snap):
            kinds = "、".join(claims.KINDS_ZH[k] for k in u.kinds)
            out.append(_issue(pf, "claim", "block", f"第 {u.index} 句的{kinds}在本段所引原子里找不到", s.line + 1 + u.line, s.id,
                              kinds=list(u.kinds)))
    return out


def check_atom_hash(pf: PageFile, ctx: LintContext) -> list[LintIssue]:
    page, snap = pf.page, ctx.snapshot
    assert page is not None
    if snap is None:
        return []
    out = []
    for r in page.atom_refs:
        atom = snap.get(r.type, r.id)
        if atom is None:
            if valid_atom_id(r.type, r.id) and r.type in ATOM_TYPES:
                out.append(_issue(pf, "atom_hash", "block", f"引用的原子 {r.key} 已不在地图快照里", 2, atom=r.key))
            else:
                out.append(_issue(pf, "atom_hash", "block", "头部引用的原子不在地图快照里", 2))
        elif atom.hash != r.hash:
            page_hash = r.hash if _HASH.match(r.hash) else "<不合规范>"
            out.append(_issue(pf, "atom_hash", "block", f"原子 {r.key} 的哈希已过期（页面 {page_hash}，快照 {atom.hash}），需要重编",
                              2, atom=r.key, page_hash=page_hash, snapshot_hash=atom.hash))
    return out


def check_expiry(pf: PageFile, ctx: LintContext) -> list[LintIssue]:
    """带有效期的原子（时政）过期即阻断：页面引用的，以及挂在本节点上的"""
    page, snap = pf.page, ctx.snapshot
    assert page is not None
    if snap is None:
        return []
    atoms = {a.key: a for a in snap.affairs_of(str(page.header.get("node_id")))}
    for r in page.atom_refs:
        if r.type == "affair" and (a := snap.get("affair", r.id)) is not None:
            atoms[a.key] = a
    out = []
    for key, a in sorted(atoms.items()):
        until = dt.date.fromisoformat(str(a.record["valid_until"]))
        if until < ctx.today or a.record.get("review_status") == "retired":
            out.append(_issue(pf, "atom_expired", "block", f"带有效期的原子 {key} 已过期（失效日 {until.isoformat()}）或已下架", 2, atom=key))
    return out


# ---------- 公式 ----------

def check_formulas(pf: PageFile) -> list[LintIssue]:
    page = pf.page
    assert page is not None
    out = []
    for s in page.sections:
        formulas, problems = mathcheck.extract(s.content)
        for rel, msg in problems:
            out.append(_issue(pf, "latex", "warn", msg, s.line + 1 + rel, s.id))
        for f in formulas:
            line = s.line + 1 + f.line
            syntax = mathcheck.syntax_problems(f.source)
            if f.check is None:
                if syntax:
                    out.append(_issue(pf, "latex", "warn", f"公式无法解析：{'；'.join(sorted(set(syntax)))}", line, s.id))
                continue
            if syntax:
                out.append(_issue(pf, "sympy", "block", f"标了 % check 的式子无法解析：{'；'.join(sorted(set(syntax)))}", line, s.id))
                continue
            res = mathcheck.verify_chain(f.source, f.check or None)
            if not res.ok:
                out.append(_issue(pf, "sympy", "block", f"SymPy 验算不通过：{res.message}", line, s.id, verifiable=res.verifiable))
    return out


# ---------- 规则 13 ----------

def header_strings(value: object, path: str = "") -> Iterator[tuple[str, str]]:
    """头部所有字符串（含键名与 atom_refs[].id 等嵌套值）：（位置，文本）"""
    if isinstance(value, dict):
        for k, v in value.items():
            yield f"{path}.{k}" if path else str(k), str(k)
            yield from header_strings(v, f"{path}.{k}" if path else str(k))
    elif isinstance(value, (list, tuple)):
        for i, v in enumerate(value):
            yield from header_strings(v, f"{path}[{i}]")
    elif value is not None:
        yield path, str(value)


# 机器派生的原子键与哈希：投影、地区投影、时政的键（service.reader.atom_key：tp-/rp-/ca- + sha256 前 16 位）与
# atom_hash（sha256: + 前 16 位）。它们随数据库 UUID 变化，偶尔含 11 位连续数字，会被“手机号”“学号式编号”误判，
# 导出随机被拦。只在结构位置放行：整个字符串就是派生格式（头部 atom_refs[].id / hash、请求体里的键），
# 或正文引用 [@类型:键]、原句占位 {{quote:键}} 的键是派生格式。正文里裸写的同样字符串照扫。
# 伪造的派生键过不了引用检查：头部与正文引用的原子都要在地图快照里（导出必带快照）。
_DERIVED_KEY = rf"(?:(?:tp|rp|ca)-|{re.escape(HASH_PREFIX)})[0-9a-f]{{{HASH_HEX_LEN}}}"
_DERIVED_WHOLE = re.compile(_DERIVED_KEY)
_DERIVED_REF = re.compile(rf"\[@[a-z]+:{_DERIVED_KEY}\]|\{{\{{quote:{_DERIVED_KEY}\}}\}}")


def _mask_derived(text: str) -> str:
    return " " if _DERIVED_WHOLE.fullmatch(text) else _DERIVED_REF.sub(" ", text)


def pii_hits(text: str) -> list[str]:
    """命中的个人信息模式名（原文与去掉引用、占位后的文字各扫一遍：引用键与原句占位里写个人信息同样拦；
    结构位置上的机器派生键与哈希先换成占位，见 _DERIVED_KEY）"""
    text = _mask_derived(text)
    stripped = _strip_refs(text)
    return [label for label, pat in PII_PATTERNS if pat.search(text) or pat.search(stripped)]


def check_pii(pf: PageFile) -> list[LintIssue]:
    page = pf.page
    assert page is not None
    out = []
    for where, text in header_strings(page.header):
        for label in pii_hits(text):
            # 定位里不回显命中的原文（可能就是个人信息）；头部只给字段位置
            top = where.split(".")[0].split("[")[0]
            field_name = top if top in HEADER_KEYS else "未登记字段"
            out.append(_issue(pf, "pii", "block", f"头部 {field_name} 疑似个人信息或学生标识：{label}", 2, pattern=label, field=field_name))
    for lineno, sid, ln in body_lines(page):
        for label in pii_hits(ln):
            out.append(_issue(pf, "pii", "block", f"疑似个人信息或学生标识：{label}", lineno, sid, pattern=label))
    return out


def check_group_stats(pf: PageFile, ctx: LintContext) -> list[LintIssue]:
    page = pf.page
    assert page is not None
    out = []
    for s in page.sections:
        for rel, para in paragraphs(s.content):
            text = _strip_refs(para)
            if not (_STAT.search(text) and _GROUP.search(text)):
                continue
            ns = [int(next(g for g in m.groups() if g)) for m in _N.finditer(text)]
            if not ns:
                out.append(_issue(pf, "group_stats", "block", "引用群体统计必须写明人数（如 n=120）", s.line + 1 + rel, s.id))
            elif min(ns) < ctx.min_group:
                out.append(_issue(pf, "group_stats", "block", f"群体统计的人数 {min(ns)} 低于门槛 {ctx.min_group}", s.line + 1 + rel, s.id,
                                  n=min(ns), threshold=ctx.min_group))
    return out


# ---------- 人设中立与适龄 ----------

def check_persona(pf: PageFile, lex: Lexicon) -> list[LintIssue]:
    page = pf.page
    assert page is not None
    subject = str(page.header.get("subject"))
    out = []
    literal = [("角色名", w) for w in lex.role_names] + [("称呼", w) for w in lex.address_terms] + [("口头禅或固定句式", w) for w in lex.catchphrases]
    for lineno, sid, ln in body_lines(page):
        text = _strip_refs(ln)
        for label, word in literal:
            if word in text:
                out.append(_issue(pf, "persona", "block", f"页面须人设中立，出现了{label}“{word}”", lineno, sid, term=word))
        for rule in lex.setting_patterns:
            if re.search(rule.regex, text):
                out.append(_issue(pf, "persona", "block", f"页面须人设中立，出现了角色设定元素（{rule.id}）", lineno, sid, rule=rule.id))
        for rule in lex.forbidden:
            if rule.applies(subject) and re.search(rule.regex, text):
                out.append(_issue(pf, "forbidden_phrase", "block", f"禁语 {rule.cls} 类（{rule.id}）", lineno, sid, rule=rule.id,
                                  source=rule.source))
    return out


def check_sentence_length(pf: PageFile, lex: Lexicon) -> list[LintIssue]:
    page = pf.page
    assert page is not None
    out = []
    for s in page.sections:
        if s.kind != "narrative":
            continue
        for rel, para in paragraphs(s.content):
            for k, ln in enumerate(para.split("\n")):
                text = re.sub(r"\$[^$]*\$", "式", _strip_refs(ln))
                text = re.sub(r"^\s*(?:[-*+]|\d+[.、])\s*", "", text)
                for sent in _SENTENCE_SPLIT.split(text):
                    n = len(re.sub(r"\s+", "", sent))
                    if n > lex.max_sentence_chars:
                        out.append(_issue(pf, "sentence_length", "block", f"句子 {n} 字，超过上限 {lex.max_sentence_chars} 字",
                                          s.line + 1 + rel + k, s.id, chars=n))
    return out


def check_textbook_quote(pf: PageFile, ctx: LintContext) -> list[LintIssue]:
    """教材原句不写进页面（KGE V1.1 修订 3）：页面正文不得含任何投影原句中连续 12 字以上的片段"""
    page, snap = pf.page, ctx.snapshot
    assert page is not None
    if snap is None:
        return []
    window = 12
    out = []
    lines = list(body_lines(page))
    for pid, quote in snap.quote_texts():
        q = re.sub(r"\s+", "", quote)
        pieces = {q[i:i + window] for i in range(max(1, len(q) - window + 1))} if len(q) >= window else {q}
        for lineno, sid, ln in lines:
            flat = re.sub(r"\s+", "", _strip_refs(ln))
            if len(q) >= 6 and any(p in flat for p in pieces):
                out.append(_issue(pf, "textbook_quote", "block", f"页面里写进了教材原句（投影 {pid}），只能放占位 {{{{quote:{pid}}}}}",
                                  lineno, sid, projection=pid))
                break
    return out


def published_page_checks(pf: PageFile, lex: Lexicon) -> list[LintIssue]:
    """读取已发布快照时逐页再跑一遍（知识服务启动时，knowledge.service.pages）：头部、原子引用登记、缺引用、个人信息、
    人设中立与禁语。不需要地图快照与其他页面（页面间链接与模板在导出前的体检里已查）"""
    if pf.page is None:
        return check_format(pf)
    return (check_header(pf) + check_citation_refs(pf) + check_citations(pf) + check_pii(pf) + check_persona(pf, lex))


def load_files(pages_dir: Path) -> list[PageFile]:
    from ..pages.format import parse
    files = []
    for p in sorted(pages_dir.rglob("*.md")):
        if p.name.lower() == "readme.md":
            continue
        rel = p.relative_to(pages_dir).as_posix()
        text = p.read_text(encoding="utf-8")
        try:
            files.append(PageFile(rel, text, parse(text)))
        except PageFormatError as e:
            files.append(PageFile(rel, text, None, e))
    return files
