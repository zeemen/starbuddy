"""点点课堂外入口意图判断（specs/diandian-entry-intent PR 2、PR 3）的变异测试：把决定规则、知识地图核对、输出解析、
不扣额度与不记原文、鉴权与开关逐条改坏，断言测试能发现（规格第五节：坏输出、注入、未知节点一律落到选择卡；日志里没有原文）。

做法与今日编排的变异脚本相同（复用 scripts/practice_mutations.py 的临时目录复制与运行）：每个变异在临时目录里改一处源码再跑测试；
只有“测试失败”（退出码 1）算发现。先跑一次不变异的对照组，必须通过。接口测试用一次性 Postgres（每个变异起一个库）；
没有本机 Postgres 时退出码 3（Makefile 决定是否算失败）。
"""
from __future__ import annotations

import os
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import practice_mutations as PM  # noqa: E402

HERE = PM.HERE
TESTS = ["tests/test_entry_intent_prompt.py", "tests/test_entry_intent_api.py", "tests/test_token_matrix.py",
         "tests/test_entry_signals.py"]
API, PR, CF, APP = "learning/entry/api.py", "learning/entry/intent_prompt.py", "learning/config.py", "learning/app.py"
SG = "learning/entry/signals.py"

MUTATIONS: dict[str, list[tuple[str, str, str]]] = {
    # 决定规则
    "情绪信号也看置信度": [(API, 'if r.valid and r.intent == "other" and r.other_kind == "emotion":',
                      'if r.valid and r.intent == "other" and r.other_kind == "emotion" and r.confidence >= threshold:')],
    "不看置信度": [(API, "sure = r.valid and r.confidence >= threshold", "sure = r.valid")],
    "恰好等于阈值不算够": [(API, "sure = r.valid and r.confidence >= threshold", "sure = r.valid and r.confidence > threshold")],
    "阈值改成 0.5": [(API, "CONFIDENCE_THRESHOLD = 0.8", "CONFIDENCE_THRESHOLD = 0.5")],
    "没有知识点也直接路由": [(API, 'if sure and r.intent in ("hint", "learn") and r.subject is not None and r.node_ids:',
                       'if sure and r.intent in ("hint", "learn") and r.subject is not None:')],
    "选择卡不带模型给的科目": [(API, "    return out(\"choose\", None, r.subject, r.node_ids[0] if r.node_ids and r.subject is not None else None)",
                        "    return out(\"choose\")")],
    "闲聊不引回学习": [(API, '        return out("back_to_study")', '        return out("choose")')],
    # 关键词兜底（specs/diandian-entry-fallback）
    "模型出错时不查关键词": [(API, "    if not r.valid and signals.fallback(text):", "    if False:")],
    "模型正常也按宽的一档转介": [(API, "    if not r.valid and signals.fallback(text):", "    if signals.fallback(text):")],
    "明确的话也等模型": [(API, "            if signals.urgent(text):", "            if False:")],
    "明确的一档放宽成全部": [(API, "            if signals.urgent(text):", "            if signals.fallback(text):")],
    "明确的话不留记录": [(API, "                await referral.record(state.get(\"pool\"), student, referral.ENTRY)\n                return REFERRAL_DECISION",
                   "                return REFERRAL_DECISION")],
    "不去空格与隔字符": [(SG, '_SPACERS.sub("", unicodedata.normalize("NFKC", text))', 'unicodedata.normalize("NFKC", text)')],
    "引号里的话也算": [(SG, '_URGENT.search(_QUOTED.sub("，", _clean(text)))', "_URGENT.search(_clean(text))")],
    "说道理的话也算": [(SG, "(?!不要|不能|不应|不会|别|劝|他|她|人)", "")],
    "压力大小也算": [(SG, 'r"压力大小|不想活动|', 'r"不想活动|')],
    "少了讲题对话的词": [(SG, "|霸凌|", "|")],
    # “不是题目，想找人说说”（specs/diandian-entry-talk）
    "点了想找人说说不留记录": [(API, "            await referral.record(state.get(\"pool\"), student, referral.ENTRY)\n            return REFERRAL_DECISION",
                      "            return REFERRAL_DECISION")],
    "想找人说说不做处理判据": [(API, "            student = _student(b)\n            await allowed(student)\n", "            student = _student(b)\n")],
    # 知识地图核对
    "候选含草稿地图": [(API, "WHERE v.status = 'published'", "WHERE v.status IN ('published', 'draft')")],
    "候选含主题": [(API, "AND n.level = 'node'", "AND n.level IN ('node', 'topic')")],
    "候选不按开通科目过滤": [(API, "AND v.subject::text = ANY($1::text[])", "AND $1::text[] IS NOT NULL")],
    "候选超量也照发": [(API, "    if len(rows) > MAX_CATALOG:\n        return ()", "    if False:\n        return ()")],
    # 输出解析
    "多字段也收": [(PR, "    if keys - OUTPUT_KEYS:\n", "    if False:\n")],
    "跨科知识点也收": [(PR, "    if any(by_id[x].subject != subject for x in node_ids):\n", "    if False:\n")],
    "置信度不查范围": [(PR, "or not 0 <= confidence <= 1:", "or False:")],
    # 不扣额度、不记原文、数据级别
    "模型调用复用学生编号当幂等键": [(API, "idempotency_key=str(uuid.uuid4())", "idempotency_key=student")],
    "降成 L1 数据": [(PR, "req = RouteRequest(task=Task.T1, data_class=DataClass.L2,", "req = RouteRequest(task=Task.T1, data_class=DataClass.L1,")],
    "日志记决定": [(API, '            record["status"] = 200\n', '            record.update(status=200, decision=out["decision"])\n')],
    # 请求校验
    "科目可以重复": [(API, "if not subjects or len(set(subjects)) != len(subjects) or any(",
                   "if not subjects or any(")],
    "原文上限放宽": [(API, "if not text.strip() or len(text) > MAX_TEXT_CHARS:", "if not text.strip() or len(text) > MAX_TEXT_CHARS + 1:")],
    "全是空白也收": [(API, "if not text.strip() or len(text) > MAX_TEXT_CHARS:", "if not text or len(text) > MAX_TEXT_CHARS:")],
    # 处理判据、鉴权与开关
    "不做处理判据": [(API, "            await allowed(student)\n", "")],
    "鉴权不查": [(API, "            if not authorized(request):", "            if False:")],
    "开关关着也服务": [(API, "            if not enabled:\n", "            if False:\n")],
    "开关当成缺省开": [(CF, 'entry_intent=entry_raw == "1",', 'entry_intent=entry_raw != "0",')],
    "开关取值放宽": [(CF, '        if entry_raw not in ("", "0", "1"):', "        if False:")],
    "开关不要求会话令牌": [(CF, '        if entry_raw == "1" and session_tok is None:', "        if False:")],
    "也认写入令牌": [(APP, "    entry_api.register(app, session_ok, state, enabled=settings.entry_intent)",
                  "    entry_api.register(app, lambda r: session_ok(r) or _bearer_ok(r.headers.get(\"authorization\"), "
                  "settings.service_credential), state, enabled=settings.entry_intent)")],
}


def main() -> int:
    if not (HERE / ".venv/bin/python").exists():
        print("entry-mutation: 跳过（没有安装学习服务依赖）")
        return 3
    from glob import glob
    if not (os.environ.get("PGBIN") or glob("/usr/lib/postgresql/*/bin/initdb")):
        print("entry-mutation：跳过（本机没有 Postgres 服务端）")
        return 3
    with tempfile.TemporaryDirectory(prefix="entry-mut.") as t:
        rc, out = PM._run(PM._copy(Path(t)), TESTS)
    if rc != 0:
        print(out)
        print(f"entry-mutation：失败（对照组没有通过，rc={rc}）")
        return 1
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda kv: PM.one(kv[0], kv[1], TESTS), MUTATIONS.items()))
    missed = [r for r in results if r]
    for m in missed:
        print(f"  {m}")
    if missed:
        print(f"entry-mutation：失败，{len(missed)}/{len(MUTATIONS)} 个变异没有被发现")
        return 1
    print(f"entry-mutation：通过（{len(MUTATIONS)} 个变异全部被发现）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
