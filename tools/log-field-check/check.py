"""Python 服务日志字段的静态检查（specs/log-field-audit）。

学习、洞察、知识服务的日志写法是 log.<级别>(json.dumps({...}))，JsonFormatter 经 log_fields 只留 LOG_FIELDS 里的顶层键，
其余整项丢掉（LT-05 安全审查 B）。不在白名单里的键写了也看不到；以前有 7 处这样丢了 caller、node_id 等字段。本检查扫：
  - log.<级别>(json.dumps({...})) 里字典字面量的键；
  - 名为 record / rec、且同一函数里经 log.<级别>(json.dumps(record)) 写进日志的字典：字面量初始化（含带类型注解的）、
    record["键"] = …、record.update(键=… / {...})。别的同名字典（例如知识快照里的 rec）不算。
键（驼峰先归一为下划线小写）必须在 services/learning/learning/obs.py 的 LOG_FIELDS 里。
动态拼出的键（例如 record.update(**fields)）扫不到；BFF 的 emit / note 由 services/bff/tests/gate-log-fields.test.ts 覆盖。

第二条规则：日志不记异常文字（specs/log-no-db-error-text）。迁移 0061 把幂等键、usage_id 等标识从库报错的主消息移进了 DETAIL，
日志脱敏只遮 UUID；谁把错误对象或它的文字写进日志，标识就经日志带出。约定日志只记 SQLSTATE 与异常类名。本检查在
except … as e 的处理块里（嵌套的 except 外层名照样算；处理块里 x = <含异常文字的表达式> 的别名 x 也算）扫：
  - log.<级别>(...) 的全部参数（含 json.dumps({...}) 字面量、%s 参数；exc_info= 除外：JsonFormatter 只取类名）；
  - 上面那种经日志写出的 record / rec：字面量初始化、record["键"] = …、record.update(…) 的取值。
取值里出现 e 就拦（直接放 e、str(e)、repr(e)、format(e)、f"{e}"、"%s" % e、e.args、e.detail、e.message、e.hint、e.diag…、e.__str__() 等），
只放行 type(e)（含 type(e).__name__）、e.__class__…、e.sqlstate、e.code（本仓 IngestError / RouteApiError 等的错误编码）、e.status、
isinstance(e, …)、hasattr(e, …)、getattr(e, "<上述属性>", …)。
本仓自定义错误里只收常量的属性（CONST_ATTRS，目前只有 RouteApiError.detail：路由拒绝原因编码）在 except 只捕这一个类时放行，
同时核对全部构造处的这个参数都是常量（字符串字面量、None 或大写常量名），不是就报错。
扫不到的：先存进别的对象再在处理块外写日志；交给别的函数去记（例如 _unit_log(…, err) 里只记类名，靠评审）；print 不在范围内。
BFF 的同一条约定由 services/bff/tests/log-no-error-text.test.ts 核对。

  python3 tools/log-field-check/check.py              扫三个服务与调度器、审核台
  python3 tools/log-field-check/check.py --self-test  正反例自检（变异测试：tools/log-field-check/mutations.py）
"""
from __future__ import annotations

import ast
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OBS = ROOT / "services/learning/learning/obs.py"
ROOTS = [ROOT / "services/learning/learning", ROOT / "services/learning/review_console", ROOT / "services/insight/insight",
         ROOT / "services/knowledge/knowledge", ROOT / "services/scheduler"]
SKIP_DIRS = {".venv", "__pycache__", "tests", "node_modules"}
LEVELS = {"debug", "info", "warning", "error", "exception", "critical"}
RECORD_NAMES = {"record", "rec"}


def normalize_key(key: str) -> str:
    """与 obs.py 的 normalize_key 相同：驼峰先归一为下划线小写"""
    return re.sub(r"(?<=[a-z0-9])([A-Z])", r"_\1", str(key)).replace("-", "_").lower()


def log_fields() -> frozenset[str]:
    """读 obs.py 的 ENVELOPE 与 LOG_FIELDS（只解析，不导入：obs.py 依赖服务自己的虚拟环境）"""
    tree = ast.parse(OBS.read_text(encoding="utf-8"))
    consts: dict[str, ast.expr] = {}
    for n in tree.body:
        if isinstance(n, ast.Assign) and len(n.targets) == 1 and isinstance(n.targets[0], ast.Name):
            consts[n.targets[0].id] = n.value
    envelope = ast.literal_eval(consts["ENVELOPE"])
    v = consts["LOG_FIELDS"]
    assert isinstance(v, ast.Call) and isinstance(v.args[0], ast.BinOp), "LOG_FIELDS 的写法变了：frozenset(ENVELOPE + (...))"
    return frozenset(envelope) | frozenset(ast.literal_eval(v.args[0].right))


def _dict_keys(d: ast.Dict) -> list[tuple[int, str]]:
    return [(k.lineno, k.value) for k in d.keys if isinstance(k, ast.Constant) and isinstance(k.value, str)]


def _is_dumps(a: ast.expr) -> bool:
    return isinstance(a, ast.Call) and (getattr(a.func, "attr", None) or getattr(a.func, "id", None)) == "dumps" and bool(a.args)


def _logged_names(scope: ast.AST) -> set[str]:
    """这个函数里经 log.<级别>(json.dumps(名字)) 写进日志的 record / rec"""
    out = set()
    for n in ast.walk(scope):
        if (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in LEVELS and n.args and _is_dumps(n.args[0])
                and isinstance(n.args[0].args[0], ast.Name) and n.args[0].args[0].id in RECORD_NAMES):
            out.add(n.args[0].args[0].id)
    return out


def _record_keys(scope: ast.AST, names: set[str]) -> list[tuple[int, str]]:
    out: list[tuple[int, str]] = []
    for n in ast.walk(scope):
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "update" \
                and isinstance(n.func.value, ast.Name) and n.func.value.id in names:
            out += [(n.lineno, kw.arg) for kw in n.keywords if kw.arg]
            out += [kv for a in n.args if isinstance(a, ast.Dict) for kv in _dict_keys(a)]
        targets: list[ast.expr] = []
        value = None
        if isinstance(n, ast.Assign):
            targets, value = n.targets, n.value
        elif isinstance(n, ast.AnnAssign):
            targets, value = [n.target], n.value
        for t in targets:
            if isinstance(t, ast.Name) and t.id in names and isinstance(value, ast.Dict):
                out += _dict_keys(value)
            if (isinstance(t, ast.Subscript) and isinstance(t.value, ast.Name) and t.value.id in names
                    and isinstance(t.slice, ast.Constant) and isinstance(t.slice.value, str)):
                out.append((t.lineno, t.slice.value))
    return out


def keys_in(text: str) -> list[tuple[int, str]]:
    """一份源码里写进日志的键（行号、键名）：日志调用里的字典字面量；同一函数里经日志写出的 record / rec 字典的键"""
    tree = ast.parse(text)
    out: list[tuple[int, str]] = []
    for n in ast.walk(tree):
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr in LEVELS and n.args \
                and _is_dumps(n.args[0]) and isinstance(n.args[0].args[0], ast.Dict):
            out += _dict_keys(n.args[0].args[0])
    scopes = [n for n in ast.walk(tree) if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))] + [tree]
    for sc in scopes:
        names = _logged_names(sc)
        if names:
            out += _record_keys(sc, names)
    return out


def scan_text(text: str, allowed: frozenset[str]) -> list[tuple[int, str]]:
    return sorted({(no, k) for no, k in keys_in(text) if normalize_key(k) not in allowed})


# ---- 日志不记异常文字（specs/log-no-db-error-text）----
SAFE_ATTRS = frozenset({"sqlstate", "code", "status", "__class__"})
SAFE_CALLS = frozenset({"type", "isinstance", "hasattr"})
# 本仓自定义错误里只收常量的属性：except 只捕这一个类时放行；构造处的同名关键字参数必须是常量（const_violations 核对）
CONST_ATTRS: dict[str, frozenset[str]] = {"RouteApiError": frozenset({"detail"})}
_CONST_NAME = re.compile(r"[A-Z][A-Z0-9_]*")


def _leaks(expr: ast.AST, names: dict[str, frozenset[str]]) -> bool:
    """expr 里有没有异常名（或别名）出现在放行写法之外"""
    ok: set[int] = set()
    for n in ast.walk(expr):
        if isinstance(n, ast.Attribute) and isinstance(n.value, ast.Name) and n.value.id in names \
                and (n.attr in SAFE_ATTRS or n.attr in names[n.value.id]):
            ok.add(id(n.value))
        elif isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.args and isinstance(n.args[0], ast.Name) \
                and n.args[0].id in names:
            if (n.func.id in SAFE_CALLS and (n.func.id != "type" or len(n.args) == 1)) or (
                    n.func.id == "getattr" and len(n.args) >= 2 and isinstance(n.args[1], ast.Constant)
                    and (n.args[1].value in SAFE_ATTRS or n.args[1].value in names[n.args[0].id])):
                ok.add(id(n.args[0]))
    return any(isinstance(n, ast.Name) and n.id in names and id(n) not in ok for n in ast.walk(expr))


class _ExcText(ast.NodeVisitor):
    def __init__(self, module: ast.Module) -> None:
        self.names: dict[str, frozenset[str]] = {}     # 当前处理块里的异常名与别名 → 额外放行的属性
        self.records: list[set[str]] = [_logged_names(module)]
        self.out: list[tuple[int, str]] = []

    def _check(self, node: ast.AST, values: list[ast.expr], where: str) -> None:
        if self.names and any(_leaks(v, self.names) for v in values):
            self.out.append((node.lineno, where))

    def visit_FunctionDef(self, node: ast.FunctionDef | ast.AsyncFunctionDef) -> None:
        self.records.append(_logged_names(node))
        self.generic_visit(node)
        self.records.pop()

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_ExceptHandler(self, node: ast.ExceptHandler) -> None:
        saved = dict(self.names)
        if node.name:
            extra = CONST_ATTRS.get(node.type.id, frozenset()) if isinstance(node.type, ast.Name) else frozenset()
            self.names[node.name] = extra
            changed = True
            while changed:                               # 别名：处理块里 x = <含异常文字的表达式>
                changed = False
                for st in ast.walk(node):
                    tgt = st.targets[0] if isinstance(st, ast.Assign) and len(st.targets) == 1 else \
                        st.target if isinstance(st, (ast.AnnAssign, ast.NamedExpr)) else None
                    if isinstance(tgt, ast.Name) and tgt.id not in self.names and st.value is not None \
                            and _leaks(st.value, self.names):
                        self.names[tgt.id] = frozenset()
                        changed = True
        self.generic_visit(node)
        self.names = saved

    def visit_Call(self, node: ast.Call) -> None:
        f = node.func
        if isinstance(f, ast.Attribute) and f.attr in LEVELS:
            self._check(node, list(node.args) + [k.value for k in node.keywords if k.arg != "exc_info"], "日志调用")
        elif isinstance(f, ast.Attribute) and f.attr == "update" and isinstance(f.value, ast.Name) and f.value.id in self.records[-1]:
            self._check(node, list(node.args) + [k.value for k in node.keywords], f"{f.value.id}.update")
        self.generic_visit(node)

    def _assign(self, node: ast.AST, targets: list[ast.expr], value: ast.expr | None) -> None:
        for t in targets:
            base = t.value if isinstance(t, ast.Subscript) else t
            if value is not None and isinstance(base, ast.Name) and base.id in self.records[-1]:
                self._check(node, [value], base.id)

    def visit_Assign(self, node: ast.Assign) -> None:
        self._assign(node, node.targets, node.value)
        self.generic_visit(node)

    def visit_AnnAssign(self, node: ast.AnnAssign) -> None:
        self._assign(node, [node.target], node.value)
        self.generic_visit(node)


def exc_text_in(text: str) -> list[tuple[int, str]]:
    """一份源码里把异常文字写进日志的地方（行号、写到哪里）"""
    tree = ast.parse(text)
    v = _ExcText(tree)
    v.visit(tree)
    return sorted(set(v.out))


def const_violations(text: str) -> list[tuple[int, str]]:
    """CONST_ATTRS 里登记的错误类：构造处的同名关键字参数必须是常量（字符串字面量、None 或大写常量名）"""
    out = []
    for n in ast.walk(ast.parse(text)):
        cls = n.func.id if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) else \
            n.func.attr if isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) else None
        if cls not in CONST_ATTRS:
            continue
        for k in n.keywords:
            if k.arg in CONST_ATTRS[cls]:
                v = k.value
                const = (isinstance(v, ast.Constant) and (v.value is None or isinstance(v.value, str))) or (
                    isinstance(v, (ast.Name, ast.Attribute)) and _CONST_NAME.fullmatch(v.id if isinstance(v, ast.Name) else v.attr))
                if not const:
                    out.append((n.lineno, f"{cls}({k.arg}=…)"))
    return out


def files() -> list[Path]:
    out = []
    for r in ROOTS:
        if not r.exists():
            continue
        for p in r.rglob("*.py"):
            if not (SKIP_DIRS & set(p.relative_to(ROOT).parts)):
                out.append(p)
    return sorted(out)


_W = "def f():\n    {}\n    log.info(json.dumps(record))\n"
BAD = [
    'log.info(json.dumps({"event": "x", "caller_secret": 1}))',
    'log.warning(json.dumps({"event": "x", "rowz": 2}, ensure_ascii=False))',
    _W.format('record = {"tool": t, "who_called": c}'),
    _W.format('record: dict[str, Any] = {"tool": t, "whoCalled": c}'),
    _W.format('record["unknown_key"] = 1'),
    _W.format('record.update(status=200, extra_thing=1)'),
    _W.format('record.update({"status": 200, "nope": 1})'),
    "def g():\n    rec = {'event': 'x', 'zzz': 1}\n    log.warning(json.dumps(rec, ensure_ascii=False))\n",
]
GOOD = [
    'log.info(json.dumps({"event": "x", "status": 200, "error_class": "E"}))',
    _W.format('record = {"tool": t, "caller": c}'),
    _W.format('record["duration_ms"] = 3'),
    _W.format('record.update(status=200, code="X")'),
    _W.format('record.update(**fields)'),           # 动态键扫不到（文件头已写明）
    'other = {"anything": 1}',                       # 不是写进日志的字典
    'log.info("plain text %s", x)',
    "def h():\n    rec = dict(n)\n    rec['curriculum'] = []\n    add(rec)\n",  # 同名但没写进日志
]


_E = "def f():\n    try:\n        g()\n    except Exception as e:\n        {}\n    log.info(json.dumps(record))\n"
EXC_BAD = [
    _E.format('log.error(json.dumps({"event": "x", "detail": str(e)}))'),
    _E.format('log.warning("failed: %s", e)'),
    _E.format('log.error(json.dumps({"event": "x", "detail": repr(e)}))'),
    _E.format('log.error(json.dumps({"event": "x", "detail": format(e)}))'),
    _E.format('log.error(f"failed {e}")'),
    _E.format('log.error(json.dumps({"event": "x", "detail": e.args}))'),
    _E.format('log.error(json.dumps({"event": "x", "detail": e.detail}))'),
    _E.format('log.error(json.dumps({"event": "x", "detail": e.message}))'),
    _E.format('log.error(json.dumps({"event": "x", "detail": e.hint}))'),
    _E.format('log.error(json.dumps({"event": "x", "detail": e.diag.message_detail}))'),
    _E.format('log.error(json.dumps({"event": "x", "msg": e.__str__()}))'),
    _E.format('log.error(json.dumps({"event": "x", "msg": "%s" % e}))'),
    _E.format('log.error(json.dumps({"event": "x", "detail": getattr(e, "detail", None)}))'),
    _E.format('record["detail"] = e.detail'),
    _E.format('record.update(status=500, detail=str(e))'),
    _E.format('record.update({"detail": e.message})'),
    _E.format('msg = str(e)\n        log.error(json.dumps({"event": "x", "msg": msg}))'),           # 别名
    _E.format('record = {"event": "x", "detail": e}'),
    # 嵌套 except：内层处理块里记外层的异常文字
    "def f():\n    try:\n        g()\n    except ValueError as outer:\n        try:\n            h()\n"
    "        except OSError as inner:\n            log.error(json.dumps({'event': 'x', 'detail': str(outer)}))\n",
    # 自定义错误的常量属性只在 except 只捕这一个类时放行
    "def f():\n    try:\n        g()\n    except (RouteApiError, KeyError) as e:\n        record['detail'] = e.detail\n"
    "    log.info(json.dumps(record))\n",
]
EXC_GOOD = [
    _E.format('log.error(json.dumps({"event": "x", "error_class": type(e).__name__[:48]}))'),
    _E.format('log.error(json.dumps({"event": "x", "error_class": e.__class__.__name__}))'),
    _E.format('log.warning(json.dumps({"event": "x", "sqlstate": (e.sqlstate or "")[:5]}))'),
    _E.format('log.warning(json.dumps({"event": "x", "sqlstate": getattr(e, "sqlstate", "")}))'),
    _E.format('record.update(status=e.status, code=e.code)'),
    _E.format('log.error("failed", exc_info=e)'),                     # JsonFormatter 只取类名
    _E.format('log.error(json.dumps({"event": "x", "retry": isinstance(e, KeyError)}))'),
    _E.format('detail = str(e)\n        return detail'),                # 异常文字没进日志
    _E.format('code = e.code\n        log.error(json.dumps({"event": "x", "code": code}))'),
    "def f():\n    try:\n        g()\n    except RouteApiError as e:\n        record['detail'] = e.detail\n"
    "    log.info(json.dumps(record))\n",
    # 处理块外同名的 e 不是异常对象
    "def f():\n    for e in events:\n        log.info(json.dumps({'event': e.kind}))\n",
]
CONST_BAD = ['raise RouteApiError(400, "X", "t", detail=str(err))', 'raise RouteApiError(400, "X", "t", detail=f"{x}")',
             'raise RouteApiError(400, "X", "t", detail=reason)']
CONST_GOOD = ['raise RouteApiError(400, "X", "t", detail=route_guard.METER_NOT_LIVE)', 'raise RouteApiError(400, "X", "t", detail="ROUTE_X")',
              'raise RouteApiError(400, "X", "t", detail=BUDGET_EXCEEDED_DETAIL)', 'raise RouteApiError(400, "X", "t")']


def self_test(allowed: frozenset[str]) -> int:
    bad = [s for s in BAD if not scan_text(s, allowed)] + [s for s in EXC_BAD if not exc_text_in(s)] \
        + [s for s in CONST_BAD if not const_violations(s)]
    good = [s for s in GOOD if scan_text(s, allowed)] + [s for s in EXC_GOOD if exc_text_in(s)] \
        + [s for s in CONST_GOOD if const_violations(s)]
    if bad or good:
        for s in bad:
            print(f"log-field-check 自检失败：没拦住 {s}")
        for s in good:
            print(f"log-field-check 自检失败：误拦 {s}")
        return 1
    print(f"log-field-check 自检通过（日志键 {len(BAD)} 个反例被拦、{len(GOOD)} 个正例放行；"
          f"异常文字 {len(EXC_BAD) + len(CONST_BAD)} 个反例被拦、{len(EXC_GOOD) + len(CONST_GOOD)} 个正例放行）")
    return 0


def main(argv: list[str]) -> int:
    allowed = log_fields()
    if "--self-test" in argv:
        return self_test(allowed)
    problems = []
    fs = files()
    for p in fs:
        text = p.read_text(encoding="utf-8")
        for no, k in scan_text(text, allowed):
            problems.append(f"{p.relative_to(ROOT)}:{no}: 日志键 {k} 不在 LOG_FIELDS 里，生产日志会整项丢掉（改用已登记的字段，或登记进 obs.py 与 BFF log.ts）")
        for no, where in exc_text_in(text):
            problems.append(f"{p.relative_to(ROOT)}:{no}: {where}里写了异常对象的文字：日志只记 type(e).__name__ 与 e.sqlstate / e.code，"
                            "不记消息、DETAIL、HINT（specs/log-no-db-error-text）")
        for no, what in const_violations(text):
            problems.append(f"{p.relative_to(ROOT)}:{no}: {what} 不是常量：这个属性按常量放行进日志，只收字符串字面量、None 或大写常量名")
    if problems:
        print("\n".join(problems))
        print(f"log-field-check: 失败（{len(problems)} 处）")
        return 1
    print(f"log-field-check: 通过（{len(fs)} 个文件，写进日志的键都在 LOG_FIELDS 里，日志里没有异常文字）")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
