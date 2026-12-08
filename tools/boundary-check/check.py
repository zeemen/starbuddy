"""架构边界的静态检查与冻结基线（specs/boundary-check/spec.md；借鉴 ai-shifu 的边界检查，只借设计）。

数据库一层已经由角色权限把关（db/tests/expected/privileges.txt）。这里只在代码一层提前拦：
  B1 适配器不碰数据库；B2 适配器、点点、舞台包不直连内部服务；B3 洞察服务接口只许登记的调用方调用；
  B4 前端不直连内部服务，fetch 只在登记的传输文件里。规则在 rules.json，已有违例冻结在 baseline.json（只减不增）。

  - 注释不算：按语言剥掉注释再匹配（TS / JS 的 // 与 /* */，Python 的 # 与语句开头的三引号串，SQL 的 -- 与 /* */）；
    字符串与正则字面量原样保留；
  - 测试不算：tests/、test/、e2e/、__tests__/、conformance/ 目录，*.test.*、*.spec.*、test_*.py、*_test.py、conftest.py；
  - 跳过 node_modules、.venv、构建产物。

  python3 tools/boundary-check/check.py              扫全仓
  python3 tools/boundary-check/check.py --self-test  正反例自检
退出码：0 通过；1 失败。
"""
from __future__ import annotations

import fnmatch
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
RULES_FILE = HERE / "rules.json"
BASELINE_FILE = HERE / "baseline.json"
SKIP_DIRS = {"node_modules", ".next", ".next-e2e", ".git", ".venv", ".venv-contracts", "dist", "build", "coverage", "legacy",
             "__pycache__", "tests", "test", "e2e", "__tests__", "conformance"}
TEST_NAME = re.compile(r"(\.test\.|\.spec\.|^test_.*\.py$|_test\.py$|^conftest\.py$)")
JS_EXTS = {".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"}
EXTS = JS_EXTS | {".py", ".sql"}
# 在这些字符之后出现的 / 是正则字面量的开头，不是除号
REGEX_PREV = set("(,=:[!&|?{};+-*%<>~^") | {""}
REGEX_KEYWORDS = ("return", "typeof", "case", "do", "else", "in", "of", "void", "yield", "await")


# ---------- 剥注释（保留行号：注释换成空格，换行原样保留） ----------
def _blank(s: str) -> str:
    return "".join("\n" if c == "\n" else " " for c in s)


def strip_js(src: str) -> str:
    out: list[str] = []
    i, n = 0, len(src)
    last = ""  # 上一个非空白的有效字符（判断 / 是不是正则开头）
    word = ""  # 上一个标识符（return / 等关键字之后的 / 也是正则）
    while i < n:
        c = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if c == "/" and nxt == "/":
            j = src.find("\n", i)
            j = n if j < 0 else j
            out.append(_blank(src[i:j]))
            i = j
            continue
        if c == "/" and nxt == "*":
            j = src.find("*/", i + 2)
            j = n if j < 0 else j + 2
            out.append(_blank(src[i:j]))
            i = j
            continue
        if c in "'\"`":
            j = i + 1
            while j < n and src[j] != c:
                if src[j] == "\\":
                    j += 1
                elif c != "`" and src[j] == "\n":
                    break
                j += 1
            j = min(j + 1, n)
            out.append(src[i:j])
            i, last, word = j, c, ""
            continue
        if c == "/" and (last in REGEX_PREV or word in REGEX_KEYWORDS):
            j, in_class = i + 1, False
            while j < n and src[j] != "\n":
                if src[j] == "\\":
                    j += 2
                    continue
                if src[j] == "[":
                    in_class = True
                elif src[j] == "]":
                    in_class = False
                elif src[j] == "/" and not in_class:
                    break
                j += 1
            j = min(j + 1, n)
            out.append(src[i:j])
            i, last, word = j, "/", ""
            continue
        out.append(c)
        if c.isalnum() or c in "_$":
            word = word + c if (last.isalnum() or last in "_$") else c
            last = c
        elif not c.isspace():
            last, word = c, ""
        i += 1
    return "".join(out)


def strip_py(src: str) -> str:
    out: list[str] = []
    i, n = 0, len(src)
    line_start = True  # 本行到目前为止只有空白（语句开头的三引号串按文档串处理）
    while i < n:
        c = src[i]
        if c == "#":
            j = src.find("\n", i)
            j = n if j < 0 else j
            out.append(_blank(src[i:j]))
            i = j
            continue
        if c in "'\"":
            q = src[i:i + 3] if src[i:i + 3] in ('"""', "'''") else c
            j = i + len(q)
            while j < n and not src.startswith(q, j):
                if src[j] == "\\":
                    j += 1
                elif len(q) == 1 and src[j] == "\n":
                    break
                j += 1
            j = min(j + len(q), n)
            text = src[i:j]
            out.append(_blank(text) if len(q) == 3 and line_start else text)
            i, line_start = j, False
            continue
        out.append(c)
        if c == "\n":
            line_start = True
        elif not c.isspace():
            line_start = False
        i += 1
    return "".join(out)


def strip_sql(src: str) -> str:
    src = re.sub(r"/\*.*?\*/", lambda m: _blank(m.group(0)), src, flags=re.S)
    return re.sub(r"--[^\n]*", lambda m: _blank(m.group(0)), src)


def strip_comments(path: str, src: str) -> str:
    suffix = Path(path).suffix
    if suffix in JS_EXTS:
        return strip_js(src)
    if suffix == ".py":
        return strip_py(src)
    if suffix == ".sql":
        return strip_sql(src)
    return src


# ---------- 规则 ----------
def load_rules(path: Path = RULES_FILE) -> list[dict]:
    data = json.loads(path.read_text(encoding="utf-8"))
    rules = data["rules"]
    seen = set()
    for r in rules:
        for k in ("id", "claude_rule", "summary", "include", "patterns"):
            if k not in r:
                raise SystemExit(f"boundary-check: 失败（规则缺 {k}：{r.get('id')}）")
        for p in r["patterns"]:
            key = f"{r['id']}/{p['id']}"
            if key in seen:
                raise SystemExit(f"boundary-check: 失败（规则编号重复：{key}）")
            seen.add(key)
            p["rx"] = re.compile(p["regex"], re.M)
    return rules


def _match(rel: str, globs: list[str]) -> bool:
    return any(fnmatch.fnmatchcase(rel, g) for g in globs)


def in_scope(rel: str) -> bool:
    parts = rel.split("/")
    return Path(rel).suffix in EXTS and not (set(parts[:-1]) & SKIP_DIRS) and not TEST_NAME.search(parts[-1])


def scan_text(rules: list[dict], rel: str, src: str) -> list[dict]:
    """一个文件里的全部违例：规则、模式、行号、匹配到的文字"""
    if not in_scope(rel):
        return []
    code = None
    hits = []
    for r in rules:
        if not _match(rel, r["include"]):
            continue
        for p in r["patterns"]:
            if _match(rel, p.get("allow", [])):
                continue
            if code is None:
                code = strip_comments(rel, src)
            for m in p["rx"].finditer(code):
                hits.append({"rule": r["id"], "pattern": p["id"], "file": rel, "line": code.count("\n", 0, m.start()) + 1,
                             "text": m.group(0).strip(), "why": p["why"], "claude_rule": r["claude_rule"]})
    return hits


def files(root: Path, rules: list[dict]):
    """只走规则范围的顶层目录（glob 里第一个通配符之前的部分），遇到跳过的目录就剪掉，不进 node_modules"""
    tops = sorted({re.split(r"[*?\[]", g)[0].rstrip("/") for r in rules for g in r["include"]})
    tops = [t for t in tops if not any(t != o and t.startswith(o + "/") for o in tops)]
    for top in tops:
        base = root / top
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
            for name in sorted(filenames):
                p = Path(dirpath) / name
                rel = p.relative_to(root).as_posix()
                if in_scope(rel):
                    yield rel, p


def key(h: dict) -> tuple[str, str, str, str]:
    return (h["rule"], h["pattern"], h["file"], h["text"])


def compare(hits: list[dict], baseline: list[dict]) -> tuple[list[dict], list[dict]]:
    """新增的违例（不在基线里）与过期的基线条目（已经不存在）。同一文件同一文字按次数比"""
    want: dict[tuple, int] = {}
    for b in baseline:
        k = (b["rule"], b["pattern"], b["file"], b["text"])
        want[k] = want.get(k, 0) + 1
    new = []
    for h in hits:
        k = key(h)
        if want.get(k, 0) > 0:
            want[k] -= 1
        else:
            new.append(h)
    stale = [{"rule": k[0], "pattern": k[1], "file": k[2], "text": k[3]} for k, c in want.items() for _ in range(c)]
    return new, stale


# ---------- 自检 ----------
SELF_BAD = [
    ("adapters/aya/src/store.ts", "import { Pool } from 'pg';", "B1/db-driver"),
    ("adapters/aya/src/store.ts", "const pg = require('postgres');", "B1/db-driver"),
    ("adapters/zhixing/src/db.py", "import asyncpg", "B1/db-driver"),
    ("adapters/aya/src/env.ts", "const url = process.env['BFF_DATABASE_URL'];", "B1/db-url"),
    ("adapters/aya/scripts/x.ts", "const dsn = 'postgresql://u@h/db';", "B1/db-url"),
    ("adapters/wenli/src/x.ts", "await c.query('INSERT INTO platform.evidence_event (id) VALUES ($1)', [id]);", "B1/core-table"),
    ("adapters/zhixing/src/x.ts", "const t = `SELECT * FROM insight.claim`;", "B1/core-table"),
    ("adapters/zhixing/src/x.ts", "await c.query('SELECT platform.meter_reserve($1)', [k]);", "B1/core-table"),
    ("adapters/wenli/src/x.ts", "sql`update kge.knowledge_node set x = 1`", "B1/core-table"),
    ("adapters/aya/src/x.ts", "await fetch(`${base}/internal/v1/practice/answer`);", "B2/internal-path"),
    ("packages/personas/guard/x.ts", "const u = process.env['LEARNING_URL'];", "B2/service-env"),
    ("packages/stage/src/x.ts", "post(base + '/v0/insight.claims', body);", "B2/internal-path"),
    ("adapters/wenli/src/x.ts", "const P = '/internal/v1/model/routes/all';", "B2/internal-path"),
    ("packages/personas/scorer/x.py", "URL = 'http://h/v0/mastery.get'", "B2/internal-path"),
    ("services/bff/src/new/thing.ts", "const url = `${base}/v0/insight.record`;", "B3/insight-call"),
    ("services/learning/learning/x.py", "await client.post(f\"{base}/v0/insight.claims\", json=b)", "B3/insight-call"),
    ("apps/web/src/shell/Thing.tsx", "const r = await fetch('/x');", "B4/fetch"),
    ("apps/web/src/lib/new-api.ts", "return fetch(url, init);", "B4/fetch"),
    ("apps/web/src/lib/bff.ts", "const u = process.env['STARBUDDY_LEARNING_URL'] ?? process.env['LEARNING_URL'];", "B4/service-env"),
    ("apps/web/src/lib/bff.ts", "const p = `${base}/internal/v1/today`;", "B4/internal-path"),
    # 正则字面量与字符串里的 // 不能把后面的代码当成注释吃掉
    ("adapters/aya/src/x.ts", "const R = /^https?:\\/\\//; import { Pool } from 'pg';", "B1/db-driver"),
    ("adapters/aya/src/x.ts", "const u = 'http://a'; const v = require('pg');", "B1/db-driver"),
]
SELF_GOOD = [
    # 注释里写口径：放行
    ("adapters/zhixing/src/x.ts", "/** kge.node_id（db/migrations/0011） */\nexport const KGE_NODE_ID = /^[A-Z]+$/;"),
    ("adapters/aya/src/x.ts", "// 预测只由 insight.predict 给编排层；不调 /internal/v1/\nexport const x = 1;"),
    ("adapters/aya/src/x.py", "# platform.evidence_event 由学习服务写\nx = 1"),
    ("services/learning/learning/x.py", "\"\"\"文档串：洞察服务的 /v0/insight.claims 只给编排层\"\"\"\nx = 1"),
    ("db/x.sql", "-- insight.claim\nSELECT 1;"),
    # 登记过的调用方与传输文件：放行
    ("services/bff/src/shell/insight-client.ts", "const url = `${base}/v0/insight.explain`;"),
    ("services/insight/insight/service/app.py", "PATH = '/v0/insight.claims'"),
    ("apps/web/src/lib/entry-api.ts", "r = await fetch(`${bffBaseUrl()}/bff/v0/students/${s}/entry/intent`);"),
    # 不是网络请求、不是内部服务：放行
    ("apps/web/src/lesson/x.ts", "const f = deps.fetch(url); const g = prefetch(x); const h = fetchImpl(u);"),
    ("apps/web/src/lib/x.ts", "const u = `${bffBaseUrl()}/bff/v0/students/${s}/lessons/catalog/math`;"),
    ("adapters/aya/src/x.ts", "const VERSION = 'aya-report@0.1.0'; const p = '/grade';"),
    # 错误提示里说编号格式：不是访问表
    ("adapters/wenli/src/x.ts", "problems.push(`${where} 的 ID 不符合 kge.node_id 格式`);"),
    # 学习服务的模型路由（ADR 04 第 1 条）：适配器经它调模型，只回模型文本
    ("adapters/zhixing/src/route-client.ts", "export const ROUTE_PATH = \"/internal/v1/model/route\";"),
    # 测试与范围外：放行
    ("adapters/aya/tests/x.test.ts", "import { Pool } from 'pg';"),
    ("apps/web/e2e/x.spec.ts", "await fetch(`${BFF}/internal/v1/today`);"),
    ("services/bff/tests/x.test.ts", "const url = `${base}/v0/insight.record`;"),
    ("docs/x.md", "INSERT INTO platform.evidence_event"),
]


def self_test() -> int:
    rules = load_rules()
    errs = []
    for rel, src, want in SELF_BAD:
        got = {f"{h['rule']}/{h['pattern']}" for h in scan_text(rules, rel, src)}
        if want not in got:
            errs.append(f"反例没有被拦（{want}）：{rel}：{src}")
    for rel, src in SELF_GOOD:
        got = scan_text(rules, rel, src)
        if got:
            errs.append(f"正例被误拦（{', '.join(h['rule'] + '/' + h['pattern'] for h in got)}）：{rel}：{src}")
    # 基线：在基线里的放行；多出来的算新增；基线里不存在的算过期
    h1 = scan_text(rules, "adapters/aya/src/store.ts", "import { Pool } from 'pg';")
    new, stale = compare(h1, [{"rule": "B1", "pattern": "db-driver", "file": "adapters/aya/src/store.ts", "text": "from 'pg'"}])
    if new or stale:
        errs.append(f"基线里的违例应放行：new={new} stale={stale}")
    new, stale = compare([], [{"rule": "B1", "pattern": "db-driver", "file": "adapters/aya/src/gone.ts", "text": "from 'pg'"}])
    if len(stale) != 1:
        errs.append("基线里已经不存在的违例应判过期")
    new, stale = compare(h1 + h1, [{"rule": "B1", "pattern": "db-driver", "file": "adapters/aya/src/store.ts", "text": "from 'pg'"}])
    if len(new) != 1:
        errs.append("同一违例多出现一次应判新增")
    for e in errs:
        print(f"boundary-check 自检失败：{e}", file=sys.stderr)
    if not errs:
        print(f"boundary-check 自检通过（{len(SELF_BAD)} 个反例被拦，{len(SELF_GOOD)} 个正例放行，基线新增、过期、计次三项）")
    return 1 if errs else 0


def main(argv: list[str]) -> int:
    if "--self-test" in argv:
        return self_test()
    rules = load_rules()
    baseline = json.loads(BASELINE_FILE.read_text(encoding="utf-8"))["violations"]
    hits, n = [], 0
    for rel, p in files(ROOT, rules):
        if not any(_match(rel, r["include"]) for r in rules):
            continue
        n += 1
        hits += scan_text(rules, rel, p.read_text(encoding="utf-8", errors="replace"))
    new, stale = compare(hits, baseline)
    if "--print-baseline" in argv:
        print(json.dumps({"violations": [{k: h[k] for k in ("rule", "pattern", "file", "text")} for h in hits]}, ensure_ascii=False, indent=2))
        return 0
    for h in new:
        print(f"  {h['file']}:{h['line']} [{h['rule']}/{h['pattern']}] {h['text']}：{h['why']}（CLAUDE.md 规则 {h['claude_rule']}）", file=sys.stderr)
    for s in stale:
        print(f"  基线过期（已经不存在，请从 tools/boundary-check/baseline.json 删掉）：[{s['rule']}/{s['pattern']}] {s['file']}：{s['text']}",
              file=sys.stderr)
    if new or stale:
        print(f"boundary-check: 失败（新增违例 {len(new)} 条，基线过期 {len(stale)} 条；规则见 specs/boundary-check/spec.md）", file=sys.stderr)
        return 1
    print(f"boundary-check: 通过（{n} 个文件，{sum(len(r['patterns']) for r in rules)} 个模式，基线 {len(baseline)} 条）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
