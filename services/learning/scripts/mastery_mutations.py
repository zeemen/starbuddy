"""掌握 v0 纯函数部分（KGE-04 第一步，specs/mastery-estimate-sprint4/spec.md 第 17 节）的变异测试。

把配置校验、证据分类、门槛状态机、衰减、写入判定、一致性检查的关键判定逐条改坏，断言 tests/test_mastery_*.py 能发现。
做法同 scripts/diagnosis_mutations.py：每个变异在临时目录里改一处（或几处）源码再跑测试；只有“测试失败”（退出码 1）算发现，
收集错误、导入错误不算。临时目录保持仓库结构（services/learning 的 learning、config、掌握测试复制，docs 软链接回仓库，
一致性检查要用 docs/design/sie 的禁用推断词表）。先跑一次不变异的对照组，必须通过。不连库、不联网，约 30 秒。

第二组（KGE-04 第二步 PR 2、PR 3，库上）：把读取层、写入层、复测任务、grade 接入的关键判定逐条改坏（去掉 advisory lock、间隔按 occurred_at、
复测任务不在同一事务、重放触发重算等），断言 tests/test_mastery_store.py 与 tests/test_mastery_db.py 能发现。做法同
scripts/diagnosis_mutations.py：services/learning 整体复制，db、docs 等软链接回仓库，每个变异起一个一次性 Postgres（需要本机 Postgres；
没有时第二组以退出码 3 跳过，Makefile 决定是否算失败）。
"""
from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]          # services/learning
REPO = HERE.parents[1]
CFG, EV, G, BKT, W, CON = ("learning/mastery/config.py", "learning/mastery/evidence.py", "learning/mastery/gates.py",
                           "learning/mastery/bkt.py", "learning/mastery/write.py", "learning/mastery/consistency.py")
ST, R, SV, JB = "learning/mastery/store.py", "learning/mastery/recompute.py", "learning/service.py", "learning/jobs.py"
SWEEP = "learning/mastery/jobs.py"
API, ROUTES, APP = "learning/mastery/api.py", "learning/mastery_routes.py", "learning/app.py"
PF, RD, QT = "learning/mastery/profile.py", "learning/mastery/render.py", "learning/mastery/quotes.py"
DB_TESTS = ["tests/test_mastery_store.py", "tests/test_mastery_db.py", "tests/test_mastery_api.py", "tests/test_mastery_profile_db.py",
            "tests/test_mastery_star_map.py", "tests/test_mastery_quotes_db.py", "tests/test_mastery_review_confirmed_db.py"]
PURE_EXCLUDE = {"test_mastery_db.py", "test_mastery_api.py", "test_mastery_profile_db.py", "test_mastery_star_map.py",
                "test_mastery_quotes_db.py", "test_mastery_review_confirmed_db.py"}  # 库上测试在第二组跑

# 名字 → [(文件, 原文, 替换为), …]
MUTATIONS: dict[str, list[tuple[str, str, str]]] = {
    # 刷同题（开发计划验收）
    "刷同题计多次（同族重做也计入）": [(G, "if ev.family in consumed:", "if False:")],
    "题目族判定失效（按单题计）": [(EV, 'return self.family_id or f"item:{self.item_id}"', 'return f"item:{self.item_id}"')],
    "重复提交不去重": [(G, "if ev.evidence_id in seen_ids or (ev.attempt_id is not None and ev.attempt_id in seen_attempts):",
                  "if False:")],
    "看过高级提示或猜过的族可以再计": [(EV, "return _excluded(GUESSED, consumes=True)", "return _excluded(GUESSED)"),
                         (EV, "return _excluded(HINT_HEAVY, consumes=True, hint_followup=True)",
                          "return _excluded(HINT_HEAVY, hint_followup=True)")],
    # 证据等级、准入、待复核
    "B 级推到迁移（严格判定只看计入）": [(EV, 'return self.counted and not self.caps and self.level == "A"', "return self.counted")],
    "未准入不按 B 级": [(EV, 'if ev.admission != "admitted":', "if False:")],
    "待复核推动门槛": [(EV, "if ev.human_review_required:", "if False:")],
    "C 级计入": [(EV, 'if ev.evidence_level == "C":', "if False:")],
    "旧证据不封顶": [(EV, "if legacy:\n        caps.append(LEGACY_NO_KIND)", "if False:\n        caps.append(LEGACY_NO_KIND)")],
    "低置信判分计入": [(EV, 'conf < cfg["grade_confidence_min"]', "False")],
    # 复核确认的判分（specs/review-confirmed-mastery）
    "复核确认的判分不换算置信度": [(EV, "return max(float(c), float(cfg.review_confirmed_confidence))", "return c")],
    "复核确认的判分直接用配置值（高置信度被拉低）": [(EV, "return max(float(c), float(cfg.review_confirmed_confidence))",
                                          "return float(cfg.review_confirmed_confidence)")],
    "所有判分都按复核确认换算": [(EV, "return ev.review_confirmed and not ev.human_review_required and cfg.review_confirmed_confidence is not None",
                                 "return cfg.review_confirmed_confidence is not None")],
    "待复核的判分也按复核确认换算": [(EV, "return ev.review_confirmed and not ev.human_review_required and",
                                   "return ev.review_confirmed and")],
    "置信度质量不按有效置信度": [(G, "self.mass += strength * float(E.effective_confidence(ev, self.cfg) or 0.0)",
                                "self.mass += strength * float(ev.grade_confidence or 0.0)")],
    "复核确认计入不注记": [(G, "        if E.review_confirmed_applies(ev, self.cfg):\n            self.annotations.append",
                          "        if False:\n            self.annotations.append")],
    "review_confirmed_confidence 越界不拒绝": [(CFG, '_prob(rc, "review_confirmed_confidence", hi_open=False)', "pass")],
    "review_confirmed_confidence 低于门槛不打警告": [(CFG, "if rc is not None and rc < d[\"grade_confidence_min\"]:", "if False:")],
    "次要节点计入": [(EV, "if ev.main_node_id != unit.node_id:",
                 "if ev.main_node_id != unit.node_id and unit.node_id not in ev.secondary_node_ids:")],
    "只计有判分与作答引用的证据（#23）失效": [(EV, "if not ev.has_grade or not ev.has_response_ref:", "if not ev.has_grade:")],
    # 提示与自评
    "去掉提示等级判定（高级提示当低级）": [(EV, 'low_hint = hint is not None and 1 <= hint <= cfg["low_hint_max_level"]', "low_hint = True")],
    "没有提示等级按无提示（#10 失效）": [(EV, 'if hint is None and ev.source == "diagnose":', "if hint is None:")],
    "猜的做对计入": [(EV, 'if correct and ev.self_report == "guessed":', "if False:")],
    "提示后做错降低置信度之外还加质量": [(G, 'if weight_key != "hinted_wrong":', "if True:")],
    # 门槛与签字
    "未签字配置可以点亮": [(G, 'if gate == "stable" and self.cfg.signed and self.transfer_ok(strict=True):',
                    'if gate == "stable" and self.transfer_ok(strict=True):')],
    "迁移不重查严格证据": [(G, 'if gate == "stable" and self.cfg.signed and self.transfer_ok(strict=True):',
                    'if gate == "stable" and self.cfg.signed and self.transfer_ok(strict=False):')],
    "稳定不要求当日复测通过": [(G, 'if (gate == "execute" and self.passed["rung0"] is not None and self.stable_counts_ok(self.all)',
                     'if (gate == "execute" and self.stable_counts_ok(self.all)')],
    "稳定不看题型组": [(G, 'and len(c.groups) >= self.g["stable"]["item_type_groups_min"])', ")")],
    "BKT 下限不挡晋级": [(G, 'and self.p >= g["execute"]["p_floor"]:', ":")],
    # 复测
    "复测到期前也算": [(G, "if t < pend.due_at:", "if False:")],
    "间隔按客户端时间算": [(G, "        t = ev.recorded_at\n        if t < pend.due_at:",
                    "        t = ev.occurred_at or ev.recorded_at\n        if t < pend.due_at:")],
    "复测失败后不重排（换题再试就过）": [(G, "            self._schedule(pend.rung, t)", "            self.pending = pend")],
    "退级失效（第三轮失败仍是迁移）": [(G, '            self._move("stable", ev, "retest_failed")', "            pass")],
    "已亮的星做错不提前复测（#13）": [(G, 'self._schedule("rung2", t, "early")', "pass")],
    "到达保持后仍排复测（#14）": [(G, "self.pending = None  # 到达保持后不再排复测（#14）", 'self._schedule("rung2", t)')],
    "高级提示不排无提示变式": [(G, 'tasks.append(Task("hint_followup", None, self.hint_followup_at))', "pass")],
    "B 级不排平台内验证": [(G, 'tasks.append(Task("verify_in_platform", None, self.last_counted_at))', "pass")],
    # 衰减
    "衰减改掌握": [(G, "result = UnitResult(self.unit.node_id, self.unit.cognitive_level, self.gate, self.p, conf,",
               "result = UnitResult(self.unit.node_id, self.unit.cognitive_level, self.gate, "
               "self.p * (conf / conf_raw if conf_raw else 1.0), conf,")],
    "衰减不降置信度": [(BKT, "return confidence * 0.5 ** (idle / d[\"half_life_seconds\"])", "return confidence")],
    "做错也加学习转移（方向可能反）": [(BKT, "        target = post\n", "        target = post + (1 - post) * learn\n")],
    # 写入
    "每次重算都写": [(W, "return bool(why), tuple(why)", "return True, tuple(why)")],
    "写库前自检放过 B 级": [(W, 'f.evidence_level != "A" or ', "")],
    "已亮记录引用非严格证据": [(G, "ids = tuple(eid for eid, c in self.counted if c.strict)", "ids = tuple(eid for eid, _ in self.counted)")],
    # 配置校验
    "未签字配置可在非 test 环境加载": [(CFG, '_need(cfg.signed, "未签字的掌握配置只允许', 'pass  # _need(cfg.signed, "未签字的掌握配置只允许')],
    "合成配置可在非 test 环境加载": [(CFG, '_need(not d["synthetic"], ', 'pass  # _need(not d["synthetic"], ')],
    "方向校验放过（独立 > 低级提示 > 高级提示）": [(CFG, '_need(w["independent"] > w["hinted_low"] > w["hinted_high"]',
                                     '_need(True or w["independent"] > w["hinted_low"] > w["hinted_high"]')],
    "B 级权重可不低于 A 级": [(CFG, '_need(0 < d["level_weight_B"] < 1,', '_need(0 < d["level_weight_B"] <= 1,')],
    "门槛单调校验放过": [(CFG, "_need(floors == sorted(floors),", "_need(True,")],
    "复测间隔递增校验放过": [(CFG, 'r["rung0_min_gap_seconds"] < r["rung1_interval_seconds"] < r["rung2_interval_seconds"]', "True")],
    "一族题可到执行（families_min 下限放过）": [(CFG, '_need(g["execute"]["families_min"] >= 2,', "_need(True,")],
    "星亮看最低层次": [(G, 'level = rule["node_levels"].get(node_id) or levels[-1]', 'level = rule["node_levels"].get(node_id) or levels[0]')],
    # H5 星图 v1：决定星态的层次（star_basis_level，星图 state / basis_id 与 star_lit 共用）
    "all_levels 星亮层次取最高门槛": [(G, 'return min(levels, key=lambda lv: RANK.get(gates.get(lv) or "unseen", -1))',
                                   'return max(levels, key=lambda lv: RANK.get(gates.get(lv) or "unseen", -1))')],
    "all_levels 同门槛取高层次": [(G, 'return min(levels, key=lambda lv: RANK.get(gates.get(lv) or "unseen", -1))',
                                'return min(reversed(levels), key=lambda lv: RANK.get(gates.get(lv) or "unseen", -1))')],
    "配置的星亮层次不在节点里仍返回它": [(G, "return level if level in levels else None", "return level")],
    # 一致性检查（开发计划验收：拦截程度升级）
    "一致性检查放过程度升级": [(CON, "elif cfg.degree_words[w] > group_degree:", "elif False:")],
    "一致性检查放过新增结论": [(CON, "            if w not in allowed:", "            if False:")],
    "一致性检查放过数字": [(CON, "if _DIGITS.search(conn):", "if False:")],
    "一致性检查放过禁用推断": [(CON, "    if hits:\n", "    if False:\n")],
    "一致性检查放过名次概率承诺": [(CON, "        if np_hits:\n", "        if False:\n")],  # specs/b13-forbidden-inference-gaps
    "一致性检查放过人设语言": [(CON, "if term in conn:", "if False:")],
    "一致性检查放过无引用陈述": [(CON, 'out.append(Violation("no_claim", sec.key, (), ""))', "pass")],
    "待验证判断可作陈述": [(CON, 'VISIBLE_STATUSES = ("established", "hypothesis")', 'VISIBLE_STATUSES = ("established", "hypothesis", "to_verify")')],
    "程度词不遮掉（尚不稳定误判为结论）": [(CON, 'text = text.replace(w, "\\u0000" * len(w))', "pass")],
    "阻断后仍发布衔接语": [(CON, 'Section(s.key, "", tuple(', "Section(s.key, s.connective, tuple(")],
    # 引语逐字校验（specs/quote-verbatim-guard）
    "引语没有核对结果当通过": [(CON, "if verdicts.get((sec.key, q.key)) != QUOTE_OK:",
                       "if verdicts.get((sec.key, q.key)) not in (QUOTE_OK, None):")],
    "引语不查受众": [(CON, "    if not quotes_allowed:\n", "    if False:\n")],
    "引语不核对判断依据": [(CON, "if cv is None or q.evidence_id not in cv.evidence_ids:", "if cv is None:")],
    "引号表少一个字符": [(CON, "“”‘’", "”‘’")],
    "自由文字的引号不查": [(CON, 'out.append(Violation("unmarked_quote", sec.key, ids, ""))', "pass")],
    "占位与引语声明不核对": [(CON, " or set(used) != set(declared)", "")],
    "引语长度不限": [(CON, "if not 1 <= len(normalize(q.text)) <= QUOTE_MAX_CHARS:", "if not 1 <= len(normalize(q.text)):")],
    "一节多段引语": [(CON, "if len(sec.quotes) > QUOTES_PER_SECTION:", "if False:")],
    "引语不进禁用推断": [(CON, "full_text.extend(q.text for q in sec.quotes)", "pass")],
    "衔接短语表收带引号的短语": [(CON, 'raise ConfigError("固定衔接短语不能含引号', 'print("固定衔接短语不能含引号')],
    "逐字比较去掉标点": [(QT, "return 1 <= len(q) <= consistency.QUOTE_MAX_CHARS and q in consistency.normalize(source)",
                  "return 1 <= len(q) <= consistency.QUOTE_MAX_CHARS and re.sub(r'[，。！？,.!?]', '', q) in "
                  "re.sub(r'[，。！？,.!?]', '', consistency.normalize(source))")],
    "逐字比较不限长度": [(QT, "return 1 <= len(q) <= consistency.QUOTE_MAX_CHARS and q in", "return 1 <= len(q) and q in")],
    # 学情档案页编译器（KGE-04 第二步 PR 4）
    "档案页把待验证判断作陈述": [(PF, "        if r.status == TODO_STATUS:\n            if len(todo[sec])", "        if False:\n            if len(todo[sec])")],
    "档案页编译不跑一致性检查": [(PF, "page = consistency.finalize(check_secs, views, cfg.check, forbidden)",
                         'page = consistency.CompiledPage(tuple(check_secs), "passed")')],
    "档案页读取不重核状态": [(PF, "if (r is not None and r.status in STATEMENT_STATUSES and r.template_key == ref.get(\"template_key\")",
                       "if (r is not None and r.template_key == ref.get(\"template_key\")")],
    "档案页读取不核对模板版本": [(PF, "                    and r.template_version == ref.get(\"template_version\") and r.template_key in cfg.sections):",
                         "                    and r.template_key in cfg.sections):")],
    "档案页陈述消失仍留衔接语": [(PF, '"connective": conn if kept and not dropped else ""', '"connective": conn if kept else ""')],
    "档案页待办不重核待验证": [(PF, "if (r is not None and r.status == TODO_STATUS and r.template_key",
                        "if (r is not None and r.template_key")],
    "档案页摘要不含修订时间": [(PF, 'f"{r.claim_id}|{r.updated_at.isoformat()}|{r.status}', 'f"{r.claim_id}|{r.status}')],
    "档案页摘要不含状态": [(PF, '|{r.status}|{r.template_key}@', '|{r.template_key}@')],
    "阻断片段存禁用推断命中词": [(PF, 'if v.code == "forbidden_inference" or _FRAGMENT_DIGITS', "if _FRAGMENT_DIGITS")],
    "阻断片段存数字": [(PF, 'if v.code == "forbidden_inference" or _FRAGMENT_DIGITS.search(v.fragment):',
                  'if v.code == "forbidden_inference":')],
    "衔接语不核对人审短语表": [(PF, "_need(consistency.normalize(phrase) in check.connective_phrases,", "_need(True,")],
    "合成档案页配置可在非 test 环境加载": [(PF, "if env != TEST_ENV and not signed:", "if False:")],
    "配置外模板也进页": [(PF, "keep = [r for r in rows if r.template_key in cfg.sections and", "keep = [r for r in rows if r.template_key and")],
    "渲染不过禁用推断": [(RD, "if not text or len(text) > MAX_TEXT or forbidden(text):", "if not text or len(text) > MAX_TEXT:")],
    "渲染收布尔值": [(RD, "    if isinstance(v, bool):\n        return None\n", "")],
    # 审查修订：渲染规则只剩学习侧一份（洞察服务复用），规则的变异都在这里
    "渲染值不限编码": [(RD, "if isinstance(v, str) and CODE.fullmatch(v):", "if isinstance(v, str):")],
    "渲染缺变量也出": [(RD, 'if missing or "{" in text or "}" in text:', 'if "{" in text or "}" in text:')],
    "渲染不限长度": [(RD, "if not text or len(text) > MAX_TEXT or forbidden(text):", "if not text or forbidden(text):")],
    "渲染不过滤非有限浮点数": [(RD, 'return f"{v:.2f}" if math.isfinite(v) else None', 'return f"{v:.2f}"')],
    "衔接短语不过禁用推断词表": [(PF, "_need(not forbidden(phrase),", "_need(True,")],
    # 节点名（specs/sie-node-name-render）：名字只来自 node_names；不合格整句不渲染；查询只取已发布地图里 active 的节点
    "节点名可从判断 value 取": [(RD, "name = _node_name((node_names or {}).get(target_id))",
                          'name = _node_name((node_names or {}).get(target_id) or variables.get("node_name"))')],
    "节点名不限长度": [(RD, "if not name or len(name) > NODE_NAME_MAX or", "if not name or")],
    "节点名不拦控制字符": [(RD, 'if any(unicodedata.category(ch).startswith("C") for ch in name):', "if False:")],
    "缺节点名退回编码": [(RD, "            if name is None:\n                missing = True\n                return \"\"\n            return name",
                       "            return name if name is not None else target_id")],
    "节点名查询不限已发布地图": [(RD, "WHERE v.status = 'published' AND n.status = 'active'", "WHERE n.status = 'active'")],
    "档案页编译不传节点名": [(PF, "        text = render_text(r.text_template, r.target_id, r.value, forbidden, node_names=node_names)\n        if text is not None",
                         "        text = render_text(r.text_template, r.target_id, r.value, forbidden)\n        if text is not None")],
    "档案页配置指纹含注释字段": [(PF, 'if not (isinstance(k, str) and k.startswith("$"))}', "if True}")],
    "重算路径引用档案页编译（作答触发编译）": [(R, "from .write import InvariantViolation, precommit_check, write_decision\n",
                                  "from .write import InvariantViolation, precommit_check, write_decision\n"
                                  "from .profile import ProfilePages  # noqa: F401 变异\n")],
}


# 第二组（库上）：名字 → [(文件, 原文, 替换为), …]
DB_MUTATIONS: dict[str, list[tuple[str, str, str]]] = {
    # 引语原文核对（specs/quote-verbatim-guard 第二节第 4、5 条）
    "引语核对不查证据属于该生": [(QT, "JOIN platform.evidence_event e ON e.evidence_id = q.evidence_id AND e.student_id = $1::uuid",
                         "JOIN platform.evidence_event e ON e.evidence_id = q.evidence_id")],
    "引语核对不查判断属于该生": [(QT, "JOIN insight.claim c ON c.id = q.claim_id AND c.student_id = $1::uuid AND",
                         "JOIN insight.claim c ON c.id = q.claim_id AND")],
    "引语核对不查通道（拍照、语音也认）": [(QT, "AND e.kind = $4 AND e.channel = $5", "AND e.kind = ANY (ARRAY[$4, 'ocr_transcription', "
                                  "'asr_transcription']) AND ($5 IS NOT NULL OR e.channel = $5)")],
    "引语核对不查判断依据": [(QT, " AND q.evidence_id = ANY (c.evidence_ids)", "")],
    "引语核对不查复核任务": [(QT, 'if r["disputed"]:', "if False:")],
    "引语核对复核结案后仍算争议": [(QT, "AND t.status <> 'resolved'", "")],
    "去掉 advisory lock": [(R, 'await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",',
                          'await conn.execute("SELECT $1::text",')],
    "间隔改按 occurred_at（读取层取客户端时间）": [(ST, 'recorded_at=r["recorded_at"], hint_level', 'recorded_at=r["occurred_at"], hint_level')],
    "复测任务不在同一事务": [(R, "                                                None if pre is None else pre[1])\n"
                          "                if work.plan is not None:",
                          "                                                None if pre is None else pre[1])\n"
                          "            async with learning_tx(engine.pool) as conn:\n"
                          "                if work.plan is not None:")],
    # 审查意见修订
    "锁键不规范化学生 ID": [(R, "    unit = Unit(node_id, cognitive_level)\n    student = norm_student(student)\n    cfg",
                         "    unit = Unit(node_id, cognitive_level)\n    cfg")],
    "同步重算没有时间预算": [(SV, "                self.settings.mastery_sync_budget_seconds)", "                None)")],
    "能力视图不按当前地图过滤": [(ST, "        if r.cognitive_level in node_levels.get(r.node_id, ()):",
                           "        if r.node_id in node_levels or True:")],
    "能力视图缺的层次不按 unseen": [(ST, 'gate = "unseen"  # 该节点还有层次没有任何记录', "pass")],
    "manual 迁移按改名延续": [(ST, '"split" in rules or "manual" in rules or len(news) != 1', '"split" in rules or len(news) != 1')],
    "stale_estimate 不进对账输出": [(R, 'outcome.tasks["stale_estimate"] += 1', "pass")],
    "对账 --now 不限 test 环境": [(JB, 'if mode != "test":\n            raise JobError("--now', 'if False:\n            raise JobError("--now')],
    "幂等重放触发重算": [(SV, "            if c.kind == \"done\":\n                return c.summary or {}, True",
                   "            if c.kind == \"done\":\n                await self._recompute_mastery(ctx, c.summary or {})\n"
                   "                return c.summary or {}, True")],
    "准入不取更严者（只看证据自身）": [(ST, 'admission=stricter(r["ev_adm"], r["item_adm"])', 'admission=r["ev_adm"]')],
    "打标按当前版本解析（不按证据自身版本）": [(ST, "tag = tags.get((row.map_version_id, row.item_id)) if row.map_version_id else None",
                                "tag = tags.get((ctx.current_id, row.item_id))")],
    "不看 id_migration（改名、合并不延续）": [(ST, "for v in ctx.chain[start + 1:end + 1]:", "for v in ():")],
    "撤销的单元不置待复测": [(R, 'if st == "retired":', "if False:")],
    "没有配置的学科也写": [(R, '    cfg = engine.config(subject)\n    if cfg is None:\n        engine.stats["skipped_no_config"] += 1\n'
                         '        return UnitOutcome("skipped_no_config")\n    now = now or engine.clock()',
                         "    cfg = engine.config(subject) or next(iter(engine.configs.values()))\n    now = now or engine.clock()")],
    "复测任务只撤销不关闭（不记作答）": [(R, 'if o is not None and reason in ("scheduled", "early"):', "if False:")],
    "重算撤销自述验证任务": [(R, 'REPLAY_REASONS = ("scheduled", "early", "decay", "hint_followup", "verify_in_platform")',
                       'REPLAY_REASONS = ("scheduled", "early", "decay", "hint_followup", "verify_in_platform", "verify_self_report")')],
    "同一异议重复调用另建任务": [(R, 'task_id = str(uuid.uuid5(VERIFY_NS, key if reason == "verify_self_report" else f"{key}|{reason}"))',
                          "task_id = str(uuid.uuid4())")],
    # T28 PR 1：“那次只是失误”的同节点练习（slip_followup，0090）
    "重算撤销失误练习任务": [(R, 'REPLAY_REASONS = ("scheduled", "early", "decay", "hint_followup", "verify_in_platform")',
                       'REPLAY_REASONS = ("scheduled", "early", "decay", "hint_followup", "verify_in_platform", "slip_followup")')],
    "全量重算把只开着练习任务的单元也收进来": [(R, """AND reason <> ALL($3::text[])\"\"\", student, subject, list(DISPUTE_REASONS)):""",
                                   """AND reason <> 'verify_self_report' AND $3::text[] IS NOT NULL\"\"\", student, subject, list(DISPUTE_REASONS)):""")],
    "失误练习与同一异议的自述验证共用任务 ID": [(R, 'key if reason == "verify_self_report" else f"{key}|{reason}"', "key")],
    "失误练习按自述验证建任务": [(R, "VALUES ($1::uuid, $2::uuid, $3::platform.subject, $4, $5, $6, $7::timestamptz)",
                           "VALUES ($1::uuid, $2::uuid, $3::platform.subject, $4, $5, 'verify_self_report', $7::timestamptz)")],
    "失误练习计数记到自述验证": [(R, 'prefix = "verification" if reason == "verify_self_report" else "slip_practice"', 'prefix = "verification"')],
    "失误练习不能撤销": [(R, "reason = ANY($3::text[]) AND status = 'open'", "reason = 'verify_self_report' AND status = 'open' AND $3::text[] IS NOT NULL")],
    "重算失败不记单元（异常往外抛）": [(R, "        except Exception as e:  # noqa: BLE001 — 重算失败不影响已落库的证据与接口返回（第一步 #6）",
                              "        except InterruptedError as e:  # 变异")],
    "能力视图取最高门槛（会把能力点“点亮”）": [(ST, "if RANK[r.state] < RANK[gate]:", "if RANK[r.state] > RANK[gate] or True:")],
    # PR 3：learning-internal 1.1.0 的三个接口
    "验证接口接受 BFF 服务令牌": [(APP, "insight_ok=lambda r: insight_token is not None and _bearer_ok(r.headers.get(\"authorization\"), insight_token)",
                             "insight_ok=lambda r: _bearer_ok(r.headers.get(\"authorization\"), settings.service_credential)")],
    "掌握读取接受 BFF 服务令牌": [(APP, "orchestrator_ok=lambda r: orchestrator_token is not None and _bearer_ok(r.headers.get(\"authorization\"), orchestrator_token)",
                             "orchestrator_ok=lambda r: _bearer_ok(r.headers.get(\"authorization\"), settings.service_credential)")],
    "撤销验证任务不核对学生": [(R, "WHERE id = $1::uuid AND student_id = $2::uuid AND reason = ANY($3::text[]) AND status = 'open'",
                            "WHERE id = $1::uuid AND $2::text IS NOT NULL AND reason = ANY($3::text[]) AND status = 'open'")],
    "撤销验证任务也撤复测轮": [(R, "WHERE id = $1::uuid AND student_id = $2::uuid AND reason = ANY($3::text[]) AND status = 'open'",
                            "WHERE id = $1::uuid AND student_id = $2::uuid AND $3::text[] IS NOT NULL AND status = 'open'")],
    "失误练习不认候选开关": [(ROUTES, 'if body["reason"] in CANDIDATE_REASONS and not candidate_allowed():', "if False:")],
    "掌握读取不核对调用方": [(ROUTES, 'if body["context"]["caller"] != "orchestrator":', "if False:")],
    "证据链提示等级不按契约封顶": [(API, 'link["hint_level"] = min(HINT_MAX, max(0, int(row.hint_level)))',
                              'link["hint_level"] = int(row.hint_level)')],
    "星亮不按 star_level_rule": [(API, "lit = bool(cfg is not None and cfg.subject == subject and star_lit(node_id, levels, gates, cfg))",
                                 "lit = False")],
    "证据链权重不按重放强度": [(API, "for eid, c in rep.counted:\n                        cls[eid] = c\n                    strength.update(rep.strengths)",
                            "for eid, c in rep.counted:\n                        cls[eid] = c")],
    # PR 4：学情档案页（惰性编译、读取重核、阻断记录、接口鉴权）
    "档案页去掉摘要比较（每次 ensure 都重编）": [(PF, 'if page is not None and page["claims_digest"] == digest:', "if False:")],
    "档案页读取不按现状判断是否过时（过时页仍当已编译版本）": [
        (PF, 'if page is not None and page["claims_digest"] == claims_digest(cands, self.cfg):', "if page is not None:")],
    "档案页阻断不写阻断记录": [(PF, "            if compiled.violations:\n                await conn.execute(",
                         "            if False:\n                await conn.execute(")],
    "档案页去掉 advisory lock": [(PF, 'await conn.execute("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", f"platform.profile_page:',
                              'await conn.execute("SELECT $1::text", f"platform.profile_page:')],
    "档案页没有判断也写空页": [(PF, "if page is None and not cands:", "if False:")],
    "档案页读取不查节点名": [(PF, "            names = await _names(conn, cands)\n", "            names = {}\n")],
    "已执行删除的学生也写档案页": [(PF, 'if await conn.fetchval("SELECT erased_at IS NOT NULL FROM platform.student_profile WHERE id = $1::uuid", student):',
                             "if False:")],
    "档案页 ensure 不核对触发点与令牌": [(ROUTES, 'if body["trigger"] != {"orchestrator": "session_start", "insight": "weekly"}[caller]:', "if False:")],
    "档案页 Agent 版（含待办）也给洞察服务": [(ROUTES, 'return await run("profile_page_read", request, orchestrator_ok, read,',
                                   'return await run("profile_page_read", request, lambda r: orchestrator_ok(r) or insight_ok(r), read,')],
    "档案页读判断不限本学科": [(PF, "AND (c.subject = $2::platform.subject OR c.subject IS NULL)", "AND $2::text IS NOT NULL")],
    "旧记录不指向新记录（更正链断开）": [(R, "SET is_current = false, superseded_by = $2::uuid\n"
                                  "                WHERE id = $1::uuid AND is_current AND student_id = $3::uuid",
                               "SET is_current = is_current\n"
                               "                WHERE id = $1::uuid AND $2::text IS NOT NULL AND student_id = $3::uuid")],
    # H5 星图 v1 PR 1：星图节点星态（只给 BFF、只有星态、按学生、当前记录、当前已发布地图）
    "星图泄露 p_mastery": [(API, '"basis_id": basis["id"] if basis is not None else None})',
                           '"basis_id": basis["id"] if basis is not None else None, '
                           '"p_mastery": 0.5})')],
    "星图泄露证据 ID": [(API, '"basis_id": basis["id"] if basis is not None else None})',
                        '"basis_id": basis["id"] if basis is not None else None, '
                        '"evidence_ids": []})')],
    "星图 basis_id 取旧记录": [(API, "WHERE student_id = $1::uuid AND subject = $2::platform.subject AND is_current AND",
                               "WHERE student_id = $1::uuid AND subject = $2::platform.subject AND NOT is_current AND")],
    "星图不按学生过滤": [(API, "WHERE student_id = $1::uuid AND subject = $2::platform.subject AND is_current AND",
                         "WHERE $1::text IS NOT NULL AND subject = $2::platform.subject AND is_current AND")],
    "星图丢掉不参与掌握计算的节点（统一壳 #9）": [(API, "            stars.append((node_id, lv))\n",
                                          "            if lv:\n                stars.append((node_id, lv))\n")],
    "星图细目也成星（不按 level = node）": [(API, "WHERE map_version_id = $1::uuid AND status = 'active' AND level = 'node'\n",
                                       "WHERE map_version_id = $1::uuid AND status = 'active' AND level IN ('node', 'detail')\n")],
    "星图接受编排层令牌": [(ROUTES, 'return await run("star_map_nodes", request, bff_ok, star_nodes,',
                           'return await run("star_map_nodes", request, lambda r: bff_ok(r) or orchestrator_ok(r), star_nodes,')],
    "星图接受洞察服务令牌": [(ROUTES, 'return await run("star_map_nodes", request, bff_ok, star_nodes,',
                            'return await run("star_map_nodes", request, lambda r: bff_ok(r) or insight_ok(r), star_nodes,')],
    "星图只认编排层令牌（BFF 调不了）": [(APP, 'bff_ok=lambda r: _bearer_ok(r.headers.get("authorization"), settings.service_credential), state=state)',
                                   'bff_ok=lambda r: orchestrator_token is not None and _bearer_ok(r.headers.get("authorization"), orchestrator_token), state=state)')],
    "星图不核对调用方": [(ROUTES, 'if body["caller"] != "bff":', "if False:")],
    "星图星态不取星亮层次（取最低层次）": [(API, "level = star_basis_level(node_id, levels, gates, cfg)", "level = levels[0]")],
    "星图星亮不复用 star_lit（按最高层次另算）": [(API, '"star_lit": bool(star_lit(node_id, levels, gates, cfg))',
                                         '"star_lit": gates[levels[-1]] in ("transfer", "retain")')],
    "星图用撤下的地图（未发布也给星）": [(API, "FROM kge.map_version WHERE subject = $1::platform.subject AND status = 'published'\", subject)",
                                  "FROM kge.map_version WHERE subject = $1::platform.subject AND status IN ('published', 'retired')\", subject)")],
    "星图撤下的节点也成星": [(API, "WHERE map_version_id = $1::uuid AND status = 'active' AND level = 'node'\n",
                            "WHERE map_version_id = $1::uuid AND level = 'node'\n")],
    "星图没有配置也给星态": [(API, "            raise MasteryUnavailable(subject)\n", "            cfg = next(iter(configs.values()))\n")],
    # 复核确认的判分（specs/review-confirmed-mastery）：读取层按来源任务、结案码、取代关系认
    "复核确认不看来源任务": [(ST, "WHERE t.id = g.source_request_id AND t.source_kind = 'grade_result'",
                             "WHERE g.source_request_id IS NOT NULL AND t.source_kind = 'grade_result'")],
    "复核确认不看结案码": [(ST, "AND t.resolution_code IN ('upheld', 'regrade_required') AND o.superseded_by = g.id",
                            "AND t.resolution_code IS NOT NULL AND o.superseded_by = g.id")],
    "复核确认不看取代关系": [(ST, "AND t.resolution_code IN ('upheld', 'regrade_required') AND o.superseded_by = g.id",
                             "AND t.resolution_code IN ('upheld', 'regrade_required')")],
    "读取层不传复核确认": [(ST, "occurred_at=row.occurred_at, review_confirmed=row.review_confirmed)", "occurred_at=row.occurred_at)")],
    # 两条重算也过处理判据（specs/recompute-processing-gate；判据函数与授权本身的变异在 db/tests/mutations.sh，
    # 掌握对账选人与各写入入口的在 scripts/internal_v1_mutations.py）
    "处理判据：按题重算选人不过滤": [(R, '            + (", " + processing.FILTER_SQL.format(col="student_id") if gate else "")\n', "")],
    "处理判据：地图重算选人不过滤": [(R, "        if gate and not r[1]:", "        if False:")],
    "处理判据：按题重算判据写反": [(R, "        if allowed and not allowed[0]:", "        if allowed and allowed[0]:")],
    # 准入变化靠每日对账反映，前提是对账选“有当前掌握记录”的全部学生（specs/admission-recompute-covered-by-sweep）
    "对账不选有当前掌握记录的学生": [(SWEEP, "AND is_current AND node_id IS NOT NULL\n               UNION", "AND is_current AND node_id IS NULL\n               UNION")],
}


def _copy(tmp: Path) -> Path:
    root = tmp / "repo"
    dst = root / "services" / "learning"
    dst.mkdir(parents=True)
    shutil.copytree(HERE / "learning", dst / "learning", ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
    shutil.copytree(HERE / "config", dst / "config")
    (dst / "tests").mkdir()
    for t in sorted((HERE / "tests").glob("test_mastery_*.py")):
        if t.name not in PURE_EXCLUDE:
            shutil.copy(t, dst / "tests" / t.name)
    (dst / "pytest.ini").write_text("[pytest]\ntestpaths = tests\npythonpath = . tests\naddopts = -p no:cacheprovider\n",
                                    encoding="utf-8")
    (root / "docs").symlink_to(REPO / "docs")
    return dst


def _run(dst: Path) -> tuple[int, str]:
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "PYTHONDONTWRITEBYTECODE": "1", "HOME": os.environ.get("HOME", "/tmp")}
    r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-x", "-p", "no:cacheprovider", "tests"],
                       cwd=dst, capture_output=True, text=True, env=env, timeout=600)
    return r.returncode, r.stdout[-2000:]


def _copy_db(tmp: Path) -> Path:
    root = tmp / "repo"
    dst = root / "services" / "learning"
    shutil.copytree(HERE, dst, ignore=shutil.ignore_patterns("__pycache__", ".venv", ".cache", "*.pyc"))
    for name in ("db", "adapters", "packages", "evals", "docs"):
        (root / name).symlink_to(REPO / name)
    return dst


def _run_db(dst: Path) -> tuple[int, str]:
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "PYTHONDONTWRITEBYTECODE": "1", "LEARNING_TEST_STRICT": "1",
           "HOME": os.environ.get("HOME", "/tmp")}
    r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-x", "-p", "no:cacheprovider", *DB_TESTS],
                       cwd=dst, capture_output=True, text=True, env=env, timeout=900)
    return r.returncode, r.stdout[-2000:]


def one(name: str, edits: list[tuple[str, str, str]], db: bool = False) -> str | None:
    with tempfile.TemporaryDirectory(prefix="mastery-mut.") as t:
        dst = _copy_db(Path(t)) if db else _copy(Path(t))
        for fname, pattern, replacement in edits:
            f = dst / fname
            text = f.read_text(encoding="utf-8")
            if pattern not in text:
                return f"变异本身写错（找不到原文）：{name}"
            f.write_text(text.replace(pattern, replacement, 1), encoding="utf-8")
        rc, _ = _run_db(dst) if db else _run(dst)
        if rc != 1:
            return f"{'漏检' if rc == 0 else f'不是被断言发现（退出码 {rc}）'}：{name}"
    return None


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="mastery-mut.") as t:
        rc, out = _run(_copy(Path(t)))
    if rc != 0:
        print(out)
        print(f"mastery-mutation: 失败（对照组没有通过，rc={rc}）")
        return 1
    with ThreadPoolExecutor(max_workers=max(2, min(8, os.cpu_count() or 2))) as pool:
        results = list(pool.map(lambda kv: one(*kv), MUTATIONS.items()))
    missed = [r for r in results if r]
    for m in missed:
        print(f"  {m}")
    if missed:
        print(f"mastery-mutation: 失败，{len(missed)}/{len(MUTATIONS)} 个变异没有被发现")
        return 1
    print(f"mastery-mutation: 纯函数组通过（{len(MUTATIONS)} 个变异全部被发现）")
    return main_db()


def main_db() -> int:
    from shutil import which
    pgbin = os.environ.get("PGBIN") or next(iter(sorted(Path("/usr/lib/postgresql").glob("*/bin"))), None)
    if not pgbin or not Path(pgbin, "initdb").exists() or which("runuser") is None and os.geteuid() == 0:
        print("mastery-mutation: 库上组跳过（本机没有 Postgres 服务端）")
        return 3
    with tempfile.TemporaryDirectory(prefix="mastery-mut.") as t:
        rc, out = _run_db(_copy_db(Path(t)))
    if rc != 0:
        print(out)
        print(f"mastery-mutation: 失败（库上组对照组没有通过，rc={rc}）")
        return 1
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda kv: one(*kv, db=True), DB_MUTATIONS.items()))
    missed = [r for r in results if r]
    for m in missed:
        print(f"  {m}")
    if missed:
        print(f"mastery-mutation: 失败，库上组 {len(missed)}/{len(DB_MUTATIONS)} 个变异没有被发现")
        return 1
    print(f"mastery-mutation: 库上组通过（{len(DB_MUTATIONS)} 个变异全部被发现）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
