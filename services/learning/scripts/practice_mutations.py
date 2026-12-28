"""错题再练（specs/practice-loop-stage1）的变异测试：把错题判定、闭环、轮次、选题过滤、票据、作答核对与鉴权的关键检查逐条改坏，
断言再练测试能发现。

做法同 scripts/diagnosis_mutations.py：每个变异在临时目录里改一处（或几处）源码再跑测试；只有“测试失败”（退出码 1）算发现，
收集错误、导入错误不算。临时目录保持仓库结构（services/learning 复制，db、adapters、packages、docs 软链接回仓库）。
先跑一次不变异的对照组，必须通过。两组：
- 纯函数（PR 1）：tests/test_practice_pure.py、tests/test_practice_properties.py，不连库；
- 库上（PR 2）：tests/test_practice_service.py，一次性 Postgres（每个变异起一个库）。PR 2 的测试文件还不存在时这一组打印“跳过”；
  没有本机 Postgres 时退出码 3（Makefile 决定是否算失败）。
- 题面来源（PLT-12，specs/present-item-contract）：learning/present_item.py 与开关（配置、create_app），不连库，
  跑 tests/test_present_item.py；再练里开关打开时的接线在“库上”一组。
- 再练提示（specs/t5-tutoring 第二节）：learning/practice/hint.py、提示记录的读写、作答与复测的等级，跑 tests/test_practice_hint.py（库上）。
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
PURE_TESTS = ["tests/test_practice_pure.py", "tests/test_practice_properties.py"]
DB_TESTS = ["tests/test_practice_service.py", "tests/test_practice_subjective.py"]
Q, S, T, C = ("learning/practice/queue.py", "learning/practice/select.py", "learning/practice/ticket.py", "learning/practice/config.py")
SV, AN, ST, API, APP, PR, SR = ("learning/practice/service.py", "learning/practice/answer.py", "learning/practice/store.py",
                                "learning/practice/api.py", "learning/app.py", "learning/practice/presenter.py",
                                "learning/practice/sources.py")

# 名字 → [(文件, 原文, 替换为), …]
PURE: dict[str, list[tuple[str, str, str]]] = {
    "partial 不算错题": [(Q, 'WRONG_VERDICTS = frozenset({"incorrect", "partial"})', 'WRONG_VERDICTS = frozenset({"incorrect"})')],
    "待复核也算错题": [(Q, "    if a.human_review_required:\n        return PENDING_REVIEW\n", "")],
    "申诉中也算错题": [(Q, "if APPEAL in a.review_reasons:\n        return IN_APPEAL", "if False:\n        return IN_APPEAL")],
    "C 级也算": [(Q, 'LEVELS = frozenset({"A", "B"})', 'LEVELS = frozenset({"A", "B", "C", None})')],
    "拍照、语音也进": [(Q, 'CHANNELS = frozenset({"keypad", "canvas"})', 'CHANNELS = frozenset({"keypad", "canvas", "photo", "voice"})')],
    "不看回看期": [(Q, "if a.recorded_at < now - timedelta(days=cfg.lookback_days):", "if False:")],
    "诊断开关不生效": [(Q, "if a.in_diagnosis and not cfg.include_diagnosis_attempts:", "if False:")],
    "原题做对也闭环": [(Q, "and a.item_id not in set(wrong_items)", "")],
    "提示后做对也闭环": [(Q, "and a.hint_level == 0", "and (a.hint_level or 0) <= 3")],
    "自报猜的也闭环": [(Q, 'and a.self_report != "guessed"', "")],
    "自报没把握也闭环": [(Q, "and a.self_report != UNSURE and closes(", "and closes(")],
    "待复核的做对也闭环": [(Q, 'a.verdict == "correct" and not a.human_review_required', 'a.verdict == "correct"')],
    "再练做错另开条目": [(Q, "if ep is None or ep.closed_at is not None:", "if True:")],
    "闭环后的错题并入旧条目": [(Q, "if ep is None or ep.closed_at is not None:", "if ep is None:")],
    "轮次间隔不生效": [(Q, "opens = ep.last_wrong_at + timedelta(hours=cfg.round_delay_hours[done])", "opens = ep.last_wrong_at")],
    "做满不算 exhausted": [(Q, "if done >= cfg.max_rounds:", "if done > cfg.max_rounds:")],
    "条目数不截断": [(Q, "return entries[:cfg.queue_cap] if capped else entries", "return entries")],
    "条目 ID 不含学生": [(Q, 'f"{student}|{subject}|{unit.node_id}', 'f"{subject}|{unit.node_id}')],
    "hint 条目同一道题做对也闭环": [(Q, 'if closes(a, {src} if src else set(), task.due_at):', "if closes(a, set(), task.due_at):")],
    "第 1 轮可以延后": [(C, "_need(delays[0] == 0,", "_need(True,")],
    "轮次间隔可以递减": [(C, "_need(all(a <= b for a, b in zip(delays, delays[1:])),", "_need(True,")],
    "合成配置在 pilot 也能用": [(C, "if env not in ALLOWED_ENVS and not cfg.signed:", "if False:")],
    "不排除原题": [(S, "and c.item_id != source_item_id]", "]")],
    "版权受限也出": [(S, 'c.license_state != "restricted" and admission', "admission")],
    "未准入也出": [(S, 'and admission.get(c.item_id) == "admitted"]', "]")],
    "做过的题不排除": [(S, "kept = [c for c in ok if c.item_id not in excluded]", "kept = ok")],
    "不同族不优先": [(S, "if prefer_new_family and fresh:", "if False:")],
    "只有同族时不标 same_family_only": [(S, "return Tier(tuple(stale[:FAMILY_LIMIT]), bool(stale))",
                                       "return Tier(tuple(stale[:FAMILY_LIMIT]), False)")],
    "适配器越界也收": [(S, "c = by_ref.get(ref) if isinstance(ref, str) else None",
                    "c = by_ref.get(ref) if isinstance(ref, str) and ref in by_ref else (offered[0] if offered else None)")],
    "平台未准入也收": [(S, ' or admission.get(c.item_id) != "admitted"', "")],
    "敏感错因也传": [(S, "return code if sensitive is False else None", "return code if sensitive is not None else None")],
    "不按判分方式过滤（主观题也出）": [(S, "if objective is not None:\n        ok = [c for c in ok if objective(c.item_id)]",
                                    "if False:\n        ok = [c for c in ok if objective(c.item_id)]")],
    "原题不固定在排除列表第一位": [(S, 'refs = src + sorted({f"{subject}:{i}" for i in exclude_item_ids if ITEM_ID_RE.fullmatch(i)} - set(src))',
                                'refs = sorted({f"{subject}:{i}" for i in exclude_item_ids if ITEM_ID_RE.fullmatch(i)} | set(src))')],
    "不验签": [(T, "if not hmac.compare_digest(_sign(secret, head).encode(), parts[2].encode()):", "if False:")],
    "不看过期": [(T, "if now > at + timedelta(minutes=ttl_minutes):", "if False:")],
    "未来签发的票据也收": [(T, "if at > now + CLOCK_SKEW:", "if False:")],
    # 简答进再练（specs/zhixing-practice-subjective）：开关、选题、作答校验、等复核
    "开关可以开阿鸦": [(C, "set(subjective) <= set(SUBJECTIVE_SUBJECTS)", "True")],
    "开关不要求在 subjects_enabled 里": [(C, '_need(set(subjective) <= set(subjects), "subjective_subjects 必须在 subjects_enabled 里")', "pass")],
    "开关缺省为开": [(C, 'subjective = doc.get("subjective_subjects", [])', 'subjective = doc.get("subjective_subjects", list(SUBJECTIVE_SUBJECTS))')],
    "打开的学科不收模型判分": [(S, 'SUBJECTIVE_GRADING = OBJECTIVE_GRADING | {"model_rubric"}', "SUBJECTIVE_GRADING = OBJECTIVE_GRADING")],
    "判分方式过滤后的原因写死": [(S, "            return Filtered((), no_objective)", "            return Filtered((), NO_OBJECTIVE)")],
    "开关不分学科（都收模型判分）": [(SV, "allowed = S.SUBJECTIVE_GRADING if self.cfg.subjective(subject) else S.OBJECTIVE_GRADING",
                               "allowed = S.SUBJECTIVE_GRADING")],
    "打开的学科判分方式不知道的也出": [(SV, "return lambda item_id: p.grading(subject, item_id) in allowed",
                                "return lambda item_id: p.grading(subject, item_id) in allowed | {None}")],
    "原因不分学科": [(SV, "return S.NO_CANDIDATE if self.cfg.subjective(subject) else S.NO_OBJECTIVE", "return S.NO_CANDIDATE")],
    "题型不分学科（都收 text）": [(SV, "return SUBJECTIVE_FORMATS if self.cfg.subjective(subject) else CLASSIC", "return SUBJECTIVE_FORMATS")],
    "计量不看题型": [(SV, 'METER.SUBJECTIVE if self.cfg.subjective(subject) and view.get("format") == "text" else',
                 "METER.SUBJECTIVE if self.cfg.subjective(subject) else")],
    "计量不看学科": [(SV, 'METER.SUBJECTIVE if self.cfg.subjective(subject) and view.get("format") == "text" else',
                 'METER.SUBJECTIVE if view.get("format") == "text" else')],
    "简答不看字数上限": [(AN, 'if not isinstance(t, str) or not t.strip() or len(t) > view["max_length"]:',
                   "if not isinstance(t, str) or not t.strip():")],
    "简答收空白": [(AN, 'if not isinstance(t, str) or not t.strip() or len(t) > view["max_length"]:',
                'if not isinstance(t, str) or not t or len(t) > view["max_length"]:')],
    "简答按填空上限": [(AN, 'len(t) > view["max_length"]:', "len(t) > MAX_FILL:")],
    "等复核不由新错题清掉": [(Q, "last_wrong_at=a.recorded_at, pending_review=False)", "last_wrong_at=a.recorded_at)")],
    "等复核不看通道": [(Q, "return (a.has_grade and a.human_review_required and a.channel in CHANNELS and a.unit is not None",
                   "return (a.has_grade and a.human_review_required and a.unit is not None")],
    "等复核不看判分": [(Q, "return (a.has_grade and a.human_review_required and a.channel in CHANNELS",
                   "return (a.human_review_required and a.channel in CHANNELS")],
    "等复核不看诊断开关": [(Q, "            and (not a.in_diagnosis or include_diagnosis))", "            )")],
    "错题条目不等复核": [(Q, "    if hold_pending and ep.pending_review:", "    if False:")],
    "等复核给了开放时间": [(Q, '"waiting", done + 1, done, ep.anchor, ep.source_item_id, None, last, waiting_reason=PENDING)',
                     '"waiting", done + 1, done, ep.anchor, ep.source_item_id, now, last, waiting_reason=PENDING)')],
    "关着开关也给 round_delay": [(Q, "waiting_reason=ROUND_DELAY if hold_pending else None)", "waiting_reason=ROUND_DELAY)")],
    "hint_followup 不等复核": [(Q, "if hold_pending and cfg is not None and any(", "if False and any(")],
    "hint_followup 到期前的待复核也算": [(Q, "any(a.recorded_at >= task.due_at and awaiting_review(", "any(awaiting_review(")],
    "build 不把开关传给 hint_followup": [(Q, "h = hint_entry(t, attempts, now, cfg, hold_pending=hold_pending)", "h = hint_entry(t, attempts, now, cfg)")],
}

DB: dict[str, list[tuple[str, str, str]]] = {
    "自报的把握度不写进作答": [(AN, "hint_level=hinted, self_report=self_report)", "hint_level=hinted, self_report=None)")],
    "作答不确认条目仍开着这一轮": [(AN, "if cur is None or cur.status != \"due\" or cur.round != t.round or cur.anchor != t.anchor:",
                              "if cur is None:")],
    "不核对票据的学生": [(AN, "if t.student != student or t.subject != subject:", "if t.subject != subject:")],
    "不核对票据的学科": [(AN, "if t.student != student or t.subject != subject:", "if t.student != student:")],
    "用途写成复测": [(AN, 'INGEST = {"channel": "keypad", "purpose": "practice"}', 'INGEST = {"channel": "keypad", "purpose": "retest"}')],
    # LT-04 计量核对：再练作答只认题库自练计次（counted）
    "再练作答按预留核对（不认自练计次）": [(SV, 'return METER.SUBJECTIVE if self.cfg.subjective(subject) and view.get("format") == "text" else METER.COUNTED',
                                  "return METER.SUBJECTIVE")],
    "再练作答不核对计量": [(AN, 'GRADE_VERSION, meter=basis)',
                     'GRADE_VERSION, meter=METER.MeterBasis(frozenset(METER.STATES), trusted_purpose=True))')],
    "自练计次也认预留": [("learning/meter.py", 'COUNTED = MeterBasis(frozenset({"counted"}), trusted_purpose=True)',
                    'COUNTED = MeterBasis(frozenset({"counted", "reserved", "settled"}), trusted_purpose=True)')],
    "不报提示等级": [(AN, '"response": answer, "hint_level_used": hint_level},', '"response": answer},')],
    "作答返回带出证据 ID": [(AN, 'out: dict = {"verdict": verdict, "entry": entry}',
                         'out: dict = {"verdict": verdict, "entry": entry, "evidence_ids": summary.get("evidence_ids")}')],
    "作答时间取当前（重试指纹变了）": [(AN, "occurred_at=datetime.fromtimestamp(t.issued_at, tz=timezone.utc)", "occurred_at=svc.clock()")],
    "键已提交过也按过期拒": [(AN, "t = svc.ticket_of(ticket, now, allow_expired=settled)", "t = svc.ticket_of(ticket, now, allow_expired=False)")],
    "同票据换键再答不拦（B1）": [(AN, "if any(a.item_id == t.item_id and a.recorded_at >= since for a in snap.attempts):", "if False:")],
    "去掉作答串行锁（B2）": [(AN, "if not await _lock(conn, name):", "if False:")],
    "失败或租约过期的键也放过过期票据（H1）": [(ST, 'return self.student == student and (self.status == "succeeded" or '
                                                '(self.status == "pending" and self.leased))', "return self.student == student")],
    "拿锁后不再读键（S1）": [(AN, "if not _settled(await _key_state(svc, key), student):", "if not settled:")],
    "错因表读不到就失败（S4）": [(SV, "except Exception as e:  # noqa: BLE001 分类表读不到就不传错因",
                              "except ZeroDivisionError as e:  # noqa: BLE001 分类表读不到就不传错因")],
    "出题时无原题也调适配器（S5）": [(SV, "if source_item_id is None:\n            # hint_followup", "if False:\n            # hint_followup")],
    "列表上无原题不标不可用（S5）": [(SV, 'if e.status == "due" and e.source_item_id is None:', "if False:")],
    "待复核不标明（S6）": [(AN, 'if summary.get("human_review_required") is True:', "if False:")],
    "出题不按判分方式过滤（S7）": [(SV, "return lambda item_id: p.grading(subject, item_id) in allowed",
                               "return lambda item_id: True")],
    "知识服务请求不自检（S8）": [(SR, "if knowledge_contract().validate(REQUESTS[tool], req):\n            raise RequestMismatch(tool)",
                              "if False:\n            raise RequestMismatch(tool)")],
    "票据计数键带重复前缀（S11）": [(SV, "self.stats[e.code.lower()] += 1", 'self.stats[f"ticket_{e.code.lower()}"] += 1')],
    "列表不算可用性": [(SV, 'if f.empty_reason is not None:\n                    e = replace(e, status="unavailable"',
                    'if False:\n                    e = replace(e, status="unavailable"')],
    # T03 PR 2：出题接共享库 verify_output（证据引用、条数、重复、准入等平台侧核对）
    "出题不经平台侧核对": [(SV, '            await verify_output(self.pool, "generate_variation", req, data)\n', "            pass\n")],
    "出题不核对适配器结果": [(SV, 'picks = S.check_picks(result["candidates"], tier.offered, admission)',
                       'picks = [c for c in (S.from_view(subject, {"item_ref": x["item_ref"], "main_node_id": entry.unit.node_id, '
                       '"cognitive_level": entry.unit.cognitive_level, "license_state": "original"}) for x in result["candidates"]) if c]')],
    "出题时不同族不优先": [(SV, "tier = S.tier(f.kept, used, prefer_new_family=self.cfg.prefer_new_family)",
                       "tier = S.tier(f.kept, used, prefer_new_family=False)")],
    "出题不查平台准入": [(SV, "return await store.admissions(conn, subject, (c.item_id for c in cs))",
                     'return {c.item_id: "admitted" for c in cs}')],
    "可重试的适配器故障当成不可用": [(SV, "if e.retryable:\n                raise err(503", "if False:\n                raise err(503")],
    "做过的题不读": [(ST, "recent = frozenset(r.item_id for r in rows if r.recorded_at >= since)", "recent = frozenset()")],
    "hint_followup 任务不读": [(ST, 'for t in tasks if t["reason"] == "hint_followup"\n', 'for t in tasks if False\n')],
    "复测标记不读": [(ST, 'and t["due_at"] <= now)', "and False)")],
    "作答通道不读（拍照也算键盘）": [(ST, "channel=channels.get(r.attempt_id)", 'channel="keypad"')],
    "鉴权不查": [(API, "if not authorized(request):", "if False:")],
    "也认编排层令牌": [(APP, '    practice_api.register(app, session_ok, state)',
                    '    practice_api.register(app, lambda r: session_ok(r) or '
                    '_bearer_ok(r.headers.get("authorization"), settings.orchestrator_client_credential or "-"), state)')],
    "请求可以给 purpose、channel": [(API, '_keys(b, {"student_ref", "subject", "ticket", "answer", "idempotency_key", "usage_id"}, {"self_report"})',
                                  '_keys(b, {"student_ref", "subject", "ticket", "answer", "idempotency_key", "usage_id"}, '
                                  '{"self_report", "purpose", "channel", "hint_level_used", "evidence_level"})')],
    "合成题面不核对库名": [(APP, 'if not SYNTHETIC_DB.fullmatch(db or ""):\n            raise RuntimeError("再练合成题面',
                       'if False:\n            raise RuntimeError("再练合成题面')],
    "题面带出夹具字段": [(PR, "return _clean(view)", "return dict(it)")],
    # PLT-12：题面来源开关（LEARNING_PRESENT_ITEM_SOURCE=adapter 时题面经适配器 present_item）
    "开关打开再练仍用合成题面": [(APP, 'if registry is not None and settings.present_item_source == "adapter":', "if False:")],
    # 真题（specs/aya-item-release）
    "再练放行名单没有接上": [(APP, "show_unverified=settings.show_unverified_subjects), registry)", "show_unverified=frozenset()), registry)")],
    "再练真题在题面来源不对时不拒绝": [(APP, 'if settings.present_item_source != "adapter":  # 真题没有合成题面可退', "if False:  # 真题没有合成题面可退")],
    "真题不核对题型在判分登记里": [(PR, 'view["format"] not in self.registry.formats(subject)', "False")],
    "再练题面取不到题目登记的内容版本": [(APP, "return await practice_store.content_version(conn, subject, item_id)", "return None")],
    "再练题面不经 present_view（开关打开也同步取合成）": [(SV, "if (v := await present_view(presenter, subject, c.item_id, self.formats(subject))) is not None:",
                                                "if (v := presenter.present(subject, c.item_id)) is not None:")],
    # 简答进再练（specs/zhixing-practice-subjective）：接线
    "出题取题面不按学科给题型": [(SV, "present_view(presenter, subject, c.item_id, self.formats(subject))", "present_view(presenter, subject, c.item_id)")],
    "作答取题面不按学科给题型": [(AN, "present_view(presenter, subject, t.item_id, svc.formats(subject))", "present_view(presenter, subject, t.item_id)")],
    "作答计量写死自练计次": [(AN, "meter=basis)", "meter=METER.COUNTED)")],
    "条目不按学科等复核": [(SV, "hold_pending=self.cfg.subjective(subject))", "hold_pending=False)")],
    "条目视图不给 waiting_reason": [(SV, '            out["waiting_reason"] = e.waiting_reason', "            pass")],
    "作答结果不给 waiting_reason": [(AN, '        entry["waiting_reason"] = cur.waiting_reason', "        pass")],
}

# PLT-12 题面来源（learning/present_item.py、配置与 create_app 的开关）：不连库，只跑 tests/test_present_item.py
PI, CF = "learning/present_item.py", "learning/config.py"
PRESENT_TESTS = ["tests/test_present_item.py"]
PRESENT: dict[str, list[tuple[str, str, str]]] = {
    # “配置层不要求候选开关”已删：1.1.0 签字后配置层不再要求候选开关（specs/contract-v1.1-signoff）；构造与 create_app 两道仍按共享库核对
    "开关值不校验": [(CF, "if present_source not in PRESENT_ITEM_SOURCES:", "if False:")],
    "构造时不要求候选契约": [(PI, "        plugin_contract(CONTRACT)\n    except UnsupportedContractVersion:",
                         "        pass\n    except UnsupportedContractVersion:")],
    "create_app 不拦（只靠配置层）": [(APP, "        require_candidate()\n", "        pass\n")],
    "不过共享库白名单": [(PI, 'projected = project_presented_item(data.get("result"))', 'projected = data.get("result")')],
    "第二道白名单不核键": [(PI, "if set(view) - VIEW_KEYS or not", "if not")],
    "第二道白名单不核富文本": [(PI, "        cleaned = project_presented_item(probe)\n", "        cleaned = probe\n")],
    "withheld 也当有题面": [(PI, '    if projected["content_state"] != "complete":\n        return "withheld"\n', "")],
    "版权未核或受限也当有题面": [(PI, 'if state not in SHOWABLE_LICENSES and not (show_unverified and state == "unverified"):', "if False:")],
    # 按学科放行来源未核实的题（specs/aya-item-release）
    "放行时受限的题也给看": [(PI, 'not (show_unverified and state == "unverified")', "not show_unverified")],
    "放行不看学科": [(PI, "show_unverified = subject in self.show_unverified", "show_unverified = bool(self.show_unverified)")],
    "放行名单不核对学科名": [(CF, "if any(s not in SUBJECTS for s in subjects) or len(set(subjects)) != len(subjects):", "if False:")],
    "题面不经适配器也收放行名单": [(CF, '    if present_source != "adapter":\n        raise RuntimeError("LEARNING_SHOW_UNVERIFIED_SUBJECTS', '    if False:\n        raise RuntimeError("LEARNING_SHOW_UNVERIFIED_SUBJECTS')],
    "真题提供者不要求适配器题面": [(CF, 'if "adapter" in (presenter, practice_presenter) and present_source != "adapter":', "if False:")],
    "版权未核也当有题面": [(PI, 'SHOWABLE_LICENSES = frozenset({"original", "licensed", "public"})',
                       'SHOWABLE_LICENSES = frozenset({"original", "licensed", "public", "unverified"})')],
    "适配器故障当作没有题面（不可重试）": [(PI, '            raise IngestError(503, "ITEM_VIEW_UNAVAILABLE", "item view is temporarily unavailable", retryable=True) from None',
                                   "            return None")],
    "适配器拒绝一律当故障": [(PI, "if not_presentable(e):", "if False:")],
    "上游 501 当故障（只认 METHOD_NOT_IMPLEMENTED）": [(PI, "if e.upstream_code in NOT_PRESENTABLE or e.upstream_status == 501:",
                                                "if e.upstream_code in NOT_PRESENTABLE:")],
    "上游 404 INVALID_REQUEST（未知路由）当故障": [(PI, 'return e.upstream_status == 404 and e.upstream_code == "INVALID_REQUEST"', "return False")],
    "上游 CONTRACT_VERSION_UNSUPPORTED 当故障": [(PI, '"METHOD_NOT_IMPLEMENTED",\n                             "CONTRACT_VERSION_UNSUPPORTED"})',
                                           '"METHOD_NOT_IMPLEMENTED"})')],
    "题面请求带 usage_id（计量）": [(PI, '"subject": subject, "data_class": "L1"},',
                               '"subject": subject, "data_class": "L1", "usage_id": str(uuid.uuid4())},')],
    "题面请求带幂等键（又进了适配器的幂等缓存）": [(PI, '"subject": subject, "data_class": "L1"},',
                                       '"subject": subject, "data_class": "L1", "idempotency_key": str(uuid.uuid4())},')],
    "题面请求按 L2": [(PI, '"subject": subject, "data_class": "L1"},', '"subject": subject, "data_class": "L2"},')],
    "不按契约校验适配器响应": [(PI, 'if contract.validate("PresentItemResponse", data) or data.get("contract_version") != CONTRACT:', "if False:")],
    "不核对返回的题号": [(PI, 'if projected["item_ref"] != item_ref:', "if False:")],
    "缓存不复制（调用方改动污染缓存）": [(PI, "        return None if view is None else ItemView(json.loads(json.dumps(view)))", "        return view")],
    # 审查建议 6、7：缓存过期、缓存键带内容版本；事务内只查缓存
    "缓存键去掉内容版本": [(PI, "return (subject, item_id, json.dumps(cv, sort_keys=True)), cv", 'return (subject, item_id, ""), cv')],
    "缓存不过期": [(PI, "if self.clock() >= hit[0]:", "if False:")],
    "事务内查缓存没命中也去调适配器": [(PI, "            raise ViewNotCached(subject, item_id)\n        return view",
                              "            return await self.fetch(subject, item_id)\n        return view")],
    "合成路径也走异步取题面": [(PI, "    return _accept(presenter.present(subject, item_id), formats)",
                     "    return dict(_accept(presenter.present(subject, item_id), formats) or {}, rich=None)")],
    # 没有题面按原因计数（specs/present-item-contract lessons 待人确认 10；metrics.ITEM_VIEW_MISSING）
    "没有题面不计数": [(PI, "        metrics.ITEM_VIEW_MISSING.labels(subject=subject, outcome=reason).inc()\n", "        pass\n")],
    "受限计成版权未核": [(PI, 'return "restricted" if state == "restricted" else "unverified"', 'return "unverified"')],
    "题干缺失计成版权未核": [(PI, '        return "withheld"\n', '        return "unverified"\n')],
    "题干缺失排在版权前": [(PI, '    if state not in SHOWABLE_LICENSES and not (show_unverified and state == "unverified"):\n        return "restricted" if state == "restricted" else "unverified"\n    if projected["content_state"] != "complete":\n        return "withheld"\n',
                     '    if projected["content_state"] != "complete":\n        return "withheld"\n    if state not in SHOWABLE_LICENSES and not (show_unverified and state == "unverified"):\n        return "restricted" if state == "restricted" else "unverified"\n')],
    "题号不认计成没有方法": [(PI, 'UPSTREAM_REASON = {"ITEM_NOT_FOUND": "not_found", ', "UPSTREAM_REASON = {")],
    "请求不合契约不计数": [(PI, '            count_missing(subject, "invalid_request")\n', "")],
    "可重试的故障也计数": [(PI, '            raise IngestError(503, "ITEM_VIEW_UNAVAILABLE"', '            count_missing(subject, "not_found")\n            raise IngestError(503, "ITEM_VIEW_UNAVAILABLE"')],
    "缓存命中也计数": [(PI, "        if found:\n            return view\n        view = await self._call(",
                   "        if found:\n            if view is None:\n                count_missing(subject, \"not_found\")\n            return view\n        view = await self._call(")],
}


H, RV, RST = "learning/practice/hint.py", "learning/retest/service.py", "learning/retest/store.py"
HINT_TESTS = ["tests/test_practice_hint.py"]
HINT: dict[str, list[tuple[str, str, str]]] = {
    "作答照旧固定报 0": [(AN, "content_version=cv, hint_level=hinted, ", "content_version=cv, hint_level=0, ")],
    "没给出原文的也算看过": [(ST, "coalesce(max(h.hint_level) FILTER (WHERE h.shown), 0)", "coalesce(max(h.hint_level), 0)")],
    "旧提示一直算": [(ST, "SELECT max(a.recorded_at) FROM platform.attempt a", "SELECT NULL::timestamptz FROM platform.attempt a")],
    "不分题目": [(ST, "WHERE {SINCE_LAST_ATTEMPT} AND h.item_id = $3", "WHERE {SINCE_LAST_ATTEMPT} AND $3::text IS NOT NULL")],
    "同键重放重新算等级": [(ST, "    if own is not None:\n        return int(own[0] or 0)\n", "")],
    "可以跳级": [(H, "        if level > asked + 1:", "        if False:")],
    "上限放到第 4 级": [(H, "MAX_LEVEL = 3", "MAX_LEVEL = 4")],
    "作答之后还给提示": [(H, "        if submitted:", "        if False:")],
    "不看条目是否开着": [(H, "        await A.check_round_open(svc, t, student, subject, unit, now)\n", "")],
    "不核对票据属于谁": [(H, "    if t.student != student or t.subject != subject:", "    if False:")],
    "不限学科": [(H, "    if subject not in HINT_SUBJECTS:", "    if False:")],
    "取题不看表在不在": [(SV, "if not self.hints_ready or subject not in HINT_SUBJECTS:", "if subject not in HINT_SUBJECTS:")],
    "取题不看学科": [(SV, "if not self.hints_ready or subject not in HINT_SUBJECTS:", "if not self.hints_ready:")],
    "取题不看主能力点": [(SV, "return await store.item_skill(conn, subject, item_id) is not None", "return True")],
    "不拿单元锁": [(H, "    async with A.unit_lock(svc, A.lock_name(student, subject, unit)):", "    if True:")],
    "落库失败照给": [(H, "                await store.insert_hint(conn, student, subject, t.item_id, level, status == GIVEN)",
                "                try:\n                    await store.insert_hint(conn, student, subject, t.item_id, level, status == GIVEN)\n"
                "                except Exception:\n                    pass")],
    "不落库": [(H, "        if status != NONE and level > asked:", "        if False:")],
    "重看也写行": [(H, "        if status != NONE and level > asked:", "        if status != NONE:")],
    "没有这一级也记": [(H, "        if status != NONE and level > asked:", "        if level > asked:")],
    "没给出也记成给出": [(H, "level, status == GIVEN)", "level, True)")],
    "平台不核对结果": [(H, "        await verify_output(svc.pool, \"teach\", req, data)", "        pass")],
    "低一级的原文照给": [(H, "return (GIVEN, seg[\"text\"]) if used == level else (NONE, None)", "return GIVEN, seg[\"text\"]")],
    "多段取第一段": [(H, "    if len(segs) != 1:\n        return None\n", "")],
    "空白原文照给": [(H, "or not seg[\"text\"].strip()", "")],
    "题目引用不看等级": [(H, "seg[\"item_ref\"] == item_ref and used == 0", "seg[\"item_ref\"] == item_ref")],
    "确定的拒绝当暂时失败": [(H, "        if e.status in DEFINITE and not e.retryable:", "        if False:")],
    "暂时失败当没有提示": [(H, "        if e.status in DEFINITE and not e.retryable:", "        if True:")],
    "表不在也去查": [(SV, "if self.hints_ready else 0", "if True else 0")],
    "表不在照给": [(H, "    if not svc.hints_ready or subject not in svc.adapters:", "    if subject not in svc.adapters:")],
    "日志带学生": [(H, '"subject": subject, "level": level', '"subject": subject, "student": student, "level": level')],
    "复测照选看过提示的题": [(RST, "    if hints:\n", "    if False:\n")],
    "复测把没给出的也排除": [(ST, "WHERE {SINCE_LAST_ATTEMPT} AND h.shown\"", "WHERE {SINCE_LAST_ATTEMPT}\"")],
    "复测固定报 0": [(RV, "content_version=cv, hint_level=hinted)", "content_version=cv, hint_level=0)")],
    "复测按再练的作答 ID 认重放": [(RV, "t.item_id, K.attempt_id_for(key, t.anchor))\n", "t.item_id, PA.v4_shaped(f\"{key}|attempt\"))\n")],
}


CH = "learning/practice/chat.py"
CHAT_TESTS = ["tests/test_practice_chat.py"]
CHAT: dict[str, list[tuple[str, str, str]]] = {
    "提示没要完也能聊": [(CH, "if (await H._ask(svc, probe, item_ref, asked + 1))[0] != H.NONE:", "if False:")],
    "第 3 级没看就当要完": [(CH, "if asked < H.MAX_LEVEL:", "if asked < 0:")],
    "探测用学生要提示的键": [(CH, 'f"{key}|chat-probe|{asked + 1}"', 'f"{answer_key}|hint|{t.item_id}|{asked + 1}"')],
    "判对也能聊": [(CH, 'graded.verdict not in ("incorrect", "partial")', "False")],
    "待复核也能聊": [(CH, "graded.human_review_required or ", "")],
    "没判完也能聊": [(CH, "or graded is None or graded.human_review_required or graded.verdict not in", "or graded is not None and graded.verdict not in"),
                 (CH, "level = graded.hint_level", "level = graded.hint_level if graded else 0")],
    "别人的作答键": [(CH, "if state.student != student or graded is None", "if graded is None"),
                (ST, "WHERE a.student_id = $1::uuid AND a.subject = $2::platform.subject AND a.item_id = $3 AND a.attempt_id = $4::uuid",
                 "WHERE $1::text IS NOT NULL AND a.subject = $2::platform.subject AND a.item_id = $3 AND a.attempt_id = $4::uuid")],
    "不告诉适配器已提交": [(CH, "submitted=state is not None, **common)", "submitted=False, **common)")],
    "没提交说成已提交": [(CH, "submitted=state is not None, **common)", "submitted=True, **common)")],
    "不看条目是否开着": [(CH, "        await A.check_round_open(svc, t, student, subject, unit, now)\n", "")],
    "不核对票据属于谁": [(CH, "    if t.student != student or t.subject != subject:", "    if False:")],
    "不限学科": [(CH, "    if subject not in HINT_SUBJECTS:", "    if False:")],
    "开关关着照聊": [(CH, "if not svc.chat_enabled or not svc.hints_ready", "if not svc.hints_ready")],
    "提示表不在照聊": [(CH, "if not svc.chat_enabled or not svc.hints_ready", "if not svc.chat_enabled")],
    "取题不看开关": [(SV, "if hintable and self.chat_enabled else {}", "if hintable else {}")],
    "聊过不记等级": [(CH, "    if status == REPLY:\n", "    if False:\n")],
    "固定的话也记等级": [(CH, "    if status == REPLY:\n", "    if True:\n")],
    "记等级失败照给": [(CH, "        await _record_level(svc, student, subject, unit, t.item_id) ",
                 "        try:\n            await _record_level(svc, student, subject, unit, t.item_id)\n        except Exception:\n            pass ")],
    "重试再写一行": [(CH, "[1] < H.MAX_LEVEL:", "[1] < 99:")],
    "记成没给出": [(CH, "item_id, H.MAX_LEVEL, True)", "item_id, H.MAX_LEVEL, False)")],
    "提示原文当老师的话": [(CH, 'if data["model_version"].startswith("algo:aya-hint-ladder@"):', "if False:"),
                   (CH, "status is None or ", ""), (CH, "None)\n    # 转介", "REPLY)\n    # 转介")],
    "平台不核对结果": [(CH, '        await verify_output(svc.pool, "teach", req, data)', "        pass"), (CH, 'or not segs[0]["text"].strip()', "")],
    "转介标记不核对": [(CH, '(result["referral_triggered"] is True) != (status == REFERRAL)', "False")],
    "历史带上不认的键": [(CH, 'set(h) != {"role", "text"} or ', "")],
    "历史不看先后": [(CH, ' or h["role"] != role', "")],
    "历史不限轮数": [(CH, "MAX_HISTORY = 6 ", "MAX_HISTORY = 40 ")],
    "学生的话不限长": [(CH, "MAX_MESSAGE = 200", "MAX_MESSAGE = 400")],
    "历史不发": [(CH, 'return [*turns, ("student", message)]', 'return [("student", message)]')],
    "轮次 ID 每次不同": [(CH, 'A.v4_shaped(f"{key}|turn|{i}")', "str(uuid.uuid4())")],
    "等级随记录变": [(CH, "        level = H.MAX_LEVEL\n", "        level = max(asked, 0)\n")],
    "确定的拒绝当暂时失败": [(CH, "if e.status not in DEFINITE or e.retryable:", "if True:")],
    "日志带学生": [(CH, '"event": "practice_chat", "subject": subject', '"event": "practice_chat", "student": student, "subject": subject')],
    "staging 也能打开": [("learning/config.py", 'if chat_raw == "1" and env not in ALLOWED_ENVS:', "if False:")],
}


def _copy(tmp: Path) -> Path:
    root = tmp / "repo"
    dst = root / "services" / "learning"
    shutil.copytree(HERE, dst, ignore=shutil.ignore_patterns("__pycache__", ".venv", ".cache", "*.pyc"))
    for name in ("db", "adapters", "packages", "evals", "docs", "deploy", "apps"):  # deploy：LT-05 指标登记清单（tests/test_obs.py 只读）；apps：T35 请求体导出文件（只读）
        (root / name).symlink_to(REPO / name)
    return dst


def _run(dst: Path, tests: list[str]) -> tuple[int, str]:
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "PYTHONDONTWRITEBYTECODE": "1", "LEARNING_TEST_STRICT": "1",
           "HOME": os.environ.get("HOME", "/tmp")}
    r = subprocess.run([str(HERE / ".venv/bin/python"), "-m", "pytest", "-q", "-x", "-p", "no:cacheprovider", *tests],
                       cwd=dst, capture_output=True, text=True, env=env, timeout=900)
    return r.returncode, r.stdout[-2000:]


def one(name: str, edits: list[tuple[str, str, str]], tests: list[str]) -> str | None:
    with tempfile.TemporaryDirectory(prefix="practice-mut.") as t:
        dst = _copy(Path(t))
        for fname, pattern, replacement in edits:
            f = dst / fname
            # 变异目标必须在复制出来的 services/learning 里：软链接回主仓的 deploy/ 等一律拒绝（否则会改到主仓文件）
            if fname.startswith(("deploy/", "../", "/")) or f.is_symlink() or not f.resolve().is_relative_to(dst.resolve()):
                return f"变异目标不在复制的目录里（{fname}）：{name}"
            text = f.read_text(encoding="utf-8")
            if pattern not in text:
                return f"变异本身写错（找不到原文）：{name}"
            f.write_text(text.replace(pattern, replacement, 1), encoding="utf-8")
        rc, _ = _run(dst, tests)
        if rc != 1:
            return f"{'漏检' if rc == 0 else f'不是被断言发现（退出码 {rc}）'}：{name}"
    return None


def group(label: str, mutations: dict[str, list[tuple[str, str, str]]], tests: list[str], workers: int) -> int:
    with tempfile.TemporaryDirectory(prefix="practice-mut.") as t:
        rc, out = _run(_copy(Path(t)), tests)
    if rc != 0:
        print(out)
        print(f"practice-mutation（{label}）：失败（对照组没有通过，rc={rc}）")
        return 1
    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(lambda kv: one(kv[0], kv[1], tests), mutations.items()))
    missed = [r for r in results if r]
    for m in missed:
        print(f"  {m}")
    if missed:
        print(f"practice-mutation（{label}）：失败，{len(missed)}/{len(mutations)} 个变异没有被发现")
        return 1
    print(f"practice-mutation（{label}）：通过（{len(mutations)} 个变异全部被发现）")
    return 0


def main() -> int:
    if not (HERE / ".venv/bin/python").exists():
        print("practice-mutation: 跳过（没有安装学习服务依赖）")
        return 3
    rc = group("纯函数", PURE, PURE_TESTS, 6)
    if rc:
        return rc
    rc = group("题面来源（PLT-12）", PRESENT, PRESENT_TESTS, 6)
    if rc:
        return rc
    if not (HERE / DB_TESTS[0]).exists():
        print("practice-mutation（库上）：跳过（PR 2 的测试还没有合入）")
        return 0
    from glob import glob
    if not (os.environ.get("PGBIN") or glob("/usr/lib/postgresql/*/bin/initdb")):
        print("practice-mutation（库上）：跳过（本机没有 Postgres 服务端）")
        return 3
    rc = group("再练提示", HINT, HINT_TESTS, 4)
    if rc:
        return rc
    rc = group("讲题对话", CHAT, CHAT_TESTS, 4)
    if rc:
        return rc
    return group("库上", DB, DB_TESTS, 4)


if __name__ == "__main__":
    sys.exit(main())
