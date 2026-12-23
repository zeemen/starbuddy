"""审核台会原样显示哪些数据库规则说明（specs/review-console-rule-messages）。全部合成数据（规则 8）。

review_console/store.py 的 db_error 把库函数以 23514 抛出的主消息回给页面。这里用测试库里的真实函数源码，从审核台代码用到的库函数与
写的表出发，逐层展开它们调用的函数、写表触发的触发器（不分增删改，宁可多查），把能显示出来的 23514 报错都找出来：
- 带变量的必须登记在 SHOWN 里，写明变量是什么；新出现的先确认不含学生、账号或个人层的行标识，再登记；
- 主消息必须是写好的中文说明。
扫描只认带 schema 的函数名与表名（本仓迁移的写法）；动态 SQL（EXECUTE）里拼出来的表名扫不到。
"""
from __future__ import annotations

import json
import re
from pathlib import Path

import asyncpg
import pytest

from review_console.store import db_error

CONSOLE = Path(__file__).resolve().parents[1] / "review_console"
SCHEMAS = "kge|platform|policy|insight"
TABLE, STATUS, COUNT, VERSION = "库表名", "状态名", "条数或人数", "版本号"

# 能显示出来、带变量的 23514 报错：函数 → {变量（源码里的写法）: 是什么}
SHOWN: dict[str, dict[str, str]] = {
    "kge.guard_atom_approval": {"TG_TABLE_NAME": TABLE},
    "kge.guard_frozen": {"TG_TABLE_NAME": TABLE},
    "kge.guard_map_version": {"OLD.status, NEW.status": STATUS},
    "kge.guard_node": {"NEW.id, v_prefix": "公共知识节点 ID（如 MATH.xxx）与学科前缀"},
    "kge.guard_node_refs": {"TG_TABLE_NAME": TABLE},
    "kge.guard_subject": {"TG_TABLE_NAME": TABLE},
    "kge.publish_map_version": {"v_errors": COUNT, "v.version": VERSION, "v_signers": COUNT},
    "kge.sign_page_review": {"v_first_risk": "风险级别"},
    "platform.change_admission": {"i.admission, r.to_admission": "准入等级"},
    "platform.check_admission_target": {"p_to": "准入等级", "platform.admission_min_review_rank(p_subject)": "学科审核等级"},
    "platform.guard_content_registration": {"TG_TABLE_NAME, coalesce(v_status, 'missing')": "库表名与状态名"},
    "platform.guard_curriculum_version": {"OLD.status, NEW.status": STATUS},
    "platform.guard_staff_account": {"TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_ARGV[0]": "库表名与建触发器时写定的列名"},
    "platform.publish_content_version": {"c.subject": "学科", "coalesce(v_map_status, 'missing')": STATUS, "c.content_version": VERSION},
    "platform.sign_admission": {"i.admission, p_to": "准入等级"},
    "policy.guard_admission_line": {"v_total": "方案的计分总分"},
    "policy.guard_control_line": {"v_total": "方案的计分总分"},
    "policy.guard_scheme": {"OLD.status, NEW.status": STATUS},
    "policy.guard_signoff_publish": {"TG_TABLE_NAME": TABLE},
    "policy.publish_scheme": {"v_errors": COUNT},
    "policy.retire_source_domain": {"v_host": "官方来源主机名"},
    "policy.sign_record": {"v_status": STATUS},
    "policy.sign_scheme": {"v_status": STATUS},
}

CATALOG_SQL = f"""SELECT json_build_object(
  'functions', (SELECT json_agg(json_build_array(n.nspname || '.' || p.proname, p.prosrc))
                  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname ~ '^({SCHEMAS})$'),
  'triggers', (SELECT json_agg(json_build_array(tn.nspname || '.' || c.relname, fn.nspname || '.' || p.proname))
                 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace tn ON tn.oid = c.relnamespace
                 JOIN pg_proc p ON p.oid = t.tgfoid JOIN pg_namespace fn ON fn.oid = p.pronamespace WHERE NOT t.tgisinternal));"""

STR = r"'(?:[^']|'')*'"
NAME = re.compile(rf"\b((?:{SCHEMAS})\.[a-z_0-9]+)\b")
WRITE = re.compile(rf"\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM|MERGE\s+INTO)\s+(?:ONLY\s+)?((?:{SCHEMAS})\.[a-z_0-9]+)", re.I)
RAISE = re.compile(rf"\bRAISE\b((?:[^;']|{STR})*);", re.I)
RULE = re.compile(r"\bcheck_violation\b|\b23514\b", re.I)


def strip_comments(sql: str) -> str:
    return re.sub(rf"({STR})|--[^\n]*|/\*.*?\*/", lambda m: m[1] or " ", sql, flags=re.S)


def reachable(console_src: str, functions: list, triggers: list) -> dict[str, list[str]]:
    """审核台代码能执行到的库函数 → 源码（重载各一份）。经函数名引用或写表触发，逐层展开"""
    src: dict[str, list[str]] = {}
    for name, body in functions:
        src.setdefault(name, []).append(strip_comments(body))
    fired: dict[str, set[str]] = {}
    for table, fn in triggers:
        fired.setdefault(table, set()).add(fn)

    def next_of(text: str) -> set[str]:
        return {n for n in NAME.findall(text) if n in src} | {f for t in WRITE.findall(text) for f in fired.get(t.lower(), ())}

    seen: dict[str, list[str]] = {}
    todo = next_of(console_src)
    while todo:
        fn = todo.pop()
        seen[fn] = src.get(fn, [])
        todo |= {n for body in seen[fn] for n in next_of(body)} - seen.keys()
    return seen


def rule_messages(bodies: list[str]) -> list[tuple[str | None, str]]:
    """一个函数里 23514 的 RAISE：（格式串，变量）。格式串不是字面量时为 None"""
    out = []
    for body in bodies:
        for stmt in RAISE.findall(body):
            if RULE.search(stmt):
                m = re.match(rf"\s*(?:EXCEPTION\s+)?({STR})((?:[^']|{STR})*?)(?:\bUSING\b|$)", stmt, re.I)
                bad = m is None or re.search(r"\bMESSAGE\s*:?=", stmt, re.I)
                out.append((None, "") if bad else (m[1], re.sub(r"\s+", " ", m[2]).strip(" ,")))
    return out


def shown(fns: dict[str, list[str]]) -> dict[str, set[str]]:
    return {fn: args for fn, bodies in fns.items() if (args := {a for _, a in rule_messages(bodies) if a})}


def console_source() -> str:
    return "\n".join(p.read_text(encoding="utf-8") for p in sorted(CONSOLE.glob("*.py")))


@pytest.fixture(scope="module")
def fns(pg):
    cat = json.loads(pg.psql(CATALOG_SQL))
    return reachable(console_source(), cat["functions"], cat["triggers"])


def test_variables_shown_to_reviewers_are_registered(fns):
    now, listed = shown(fns), {fn: set(v) for fn, v in SHOWN.items()}
    new = {fn: a - listed.get(fn, set()) for fn, a in now.items() if a - listed.get(fn, set())}
    gone = {fn: a - now.get(fn, set()) for fn, a in listed.items() if a - now.get(fn, set())}
    assert not new, f"审核台会把这些变量显示给审核人员：先确认不是学生、账号或个人层的行标识，再登记到 SHOWN：{new}"
    assert not gone, f"SHOWN 里登记的已经不存在，请删掉：{gone}"


def test_rule_messages_are_written_in_chinese(fns):
    messages = [(fn, fmt) for fn, bodies in fns.items() for fmt, _ in rule_messages(bodies)]
    assert len(messages) > 100  # 扫描没有空跑
    bad = [(fn, fmt) for fn, fmt in messages if not fmt or not re.search("[\u4e00-\u9fff]", fmt)]
    assert not bad, f"主消息会原样显示，须是写好的中文说明（不用 MESSAGE = 另给）：{bad}"


def test_every_rule_error_is_parsed(fns):
    """源码里每处 23514 都落在一条识别出的 RAISE 里；错误码都是字面量（写成变量的扫不到）"""
    for fn, bodies in fns.items():
        assert sum(len(RULE.findall(b)) for b in bodies) == len(rule_messages(bodies)), fn
        for b in bodies:
            for code in re.findall(r"\bERRCODE\s*:?=\s*(\S)", b, re.I):
                assert code == "'", fn


def test_scan_finds_a_student_id_added_to_a_real_table(pg):
    """在审核台会写的真实表上加一个带学生标识的触发器（事务里建、随后回滚），扫描要能发现"""
    out = pg.psql("""BEGIN;
        CREATE FUNCTION platform.syn_leak() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN
          RAISE EXCEPTION '学生 % 不能这样处理', NEW.student_id USING ERRCODE = 'check_violation'; END $f$;
        CREATE TRIGGER syn_leak BEFORE INSERT ON platform.tag_candidate_signoff FOR EACH ROW EXECUTE FUNCTION platform.syn_leak();
        """ + CATALOG_SQL + " ROLLBACK;")
    cat = json.loads(out)
    now = shown(reachable(console_source(), cat["functions"], cat["triggers"]))
    assert now["platform.syn_leak"] == {"NEW.student_id"} and "platform.syn_leak" not in SHOWN


def test_scan_rules():
    """两条路（经函数、经触发器）都逐层展开；注释、别的错误码、DETAIL 里的变量不算；MESSAGE = 与裸条件名按不合格"""
    functions = [
        ["kge.a", "BEGIN PERFORM kge.b(1); -- kge.unused()\n END"],
        ["kge.b", "BEGIN UPDATE platform.t SET x = 1; END"],
        ["platform.trg", """BEGIN
            RAISE EXCEPTION '分号;也行 %', NEW.id USING ERRCODE = '23514', DETAIL = format('%s', NEW.student_id);
            RAISE EXCEPTION '没有变量' USING ERRCODE = 'check_violation', DETAIL = p_student::text;
            RAISE EXCEPTION '参数不合 %', p_x USING ERRCODE = 'invalid_parameter_value'; END"""],
        ["kge.unused", "BEGIN RAISE EXCEPTION '用不到 %', p_x USING ERRCODE = '23514'; END"]]
    got = reachable('await c.fetchval("SELECT kge.a($1)", x)', functions, [["platform.t", "platform.trg"]])
    assert set(got) == {"kge.a", "kge.b", "platform.trg"}
    assert rule_messages(got["platform.trg"]) == [("'分号;也行 %'", "NEW.id"), ("'没有变量'", "")]
    assert set(reachable("UPDATE platform.t SET x = $1", functions, [["platform.t", "platform.trg"]])) == {"platform.trg"}
    assert rule_messages(["RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = v_text;", "RAISE check_violation;"]) == [(None, "")] * 2


async def test_db_error_on_real_errors(pg):
    """真实的库报错：函数抛出的只回主消息，不回 DETAIL 与 HINT；库自带的约束报错（表约束、域约束）只给错误码"""
    c = await asyncpg.connect(**pg.dsn("postgres"))
    try:
        await c.execute("CREATE TEMP TABLE syn_t (a int CONSTRAINT syn_chk CHECK (a > 0)); CREATE DOMAIN pg_temp.syn_d AS int CHECK (VALUE > 0)")

        async def err(sql: str) -> asyncpg.PostgresError:
            with pytest.raises(asyncpg.CheckViolationError) as x:
                await c.execute(sql)
            return x.value

        e = await err("DO $$ BEGIN RAISE EXCEPTION '只能对草稿签字' USING ERRCODE = 'check_violation',"
                      " DETAIL = 'student syn-1', HINT = 'usage syn-2'; END $$")
        assert e.detail == "student syn-1" and e.hint == "usage syn-2"  # 驱动确实收到了
        assert db_error(e).problem() == {"type": "urn:starbuddy:review:rule_violation", "status": 409, "code": "RULE_VIOLATION",
                                         "detail": "只能对草稿签字"}
        for sql in ("INSERT INTO syn_t VALUES (-1)", "SELECT (-1)::pg_temp.syn_d"):
            assert db_error(await err(sql)).problem() == {"type": "urn:starbuddy:review:rule_violation", "status": 409,
                                                          "code": "RULE_VIOLATION"}
    finally:
        await c.close()
