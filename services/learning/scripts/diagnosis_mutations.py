"""自适应诊断（SIE-02a）的变异测试：把选题规则、状态机、幂等与可见范围的关键检查逐条改坏，断言诊断测试能发现。

做法同 scripts/model_router_mutations.py：每个变异在临时目录里改一处（或几处）源码再跑测试；只有“测试失败”（退出码 1）算发现，
收集错误、导入错误不算。临时目录保持仓库结构（services/learning 复制，db、adapters、packages 软链接回仓库），
测试按 parents[3] 找到的迁移、阿鸦适配器都是仓库里的原件。先跑一次不变异的对照组，必须通过。
需要本机 Postgres 与阿鸦适配器依赖（同 make learning-test）；缺依赖时退出码 3（Makefile 决定是否算失败）。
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
TESTS = ["tests/test_diagnosis_engine.py", "tests/test_diagnosis_cover.py", "tests/test_present_item.py", "tests/test_diagnosis_session.py",
         "tests/test_diagnosis_zhixing.py"]
E, SV, SRC, ST, PR, API, APP = ("learning/diagnosis/engine.py", "learning/diagnosis/service.py", "learning/diagnosis/source.py",
                                "learning/diagnosis/store.py", "learning/diagnosis/presenter.py", "learning/diagnosis/api.py",
                                "learning/app.py")
LM = "learning/meter.py"
PF, PI = "learning/diagnosis/profiles.py", "learning/present_item.py"

# 名字 → [(文件, 原文, 替换为), …]
MUTATIONS: dict[str, list[tuple[str, str, str]]] = {
    "答对不跳过前置": [(E, 'for a in sorted(source.ancestors(node)):\n                    status.setdefault(a, "skipped")',
                   'for a in []:\n                    pass')],
    "走弱边（夹具不按强边过滤）": [(SRC, 'for e in doc["edges"] if e["strength"] == "strong"]', 'for e in doc["edges"]]')],
    "知识服务答非所问也接受": [(SRC, 'if res.get("root") != root or res.get("direction") != "up":', "if False:")],
    "超时不停": [(E, "t.elapsed_sec + p.adaptive_step_sec + reserve_sec <= p.time_budget_sec", "True"),
             (E, "t.elapsed_sec + p.process_step_sec <= p.time_budget_sec", "True")],
    "题数不停": [(E, "return t.answered < cap_items and", "return"), (E, "return t.answered < p.item_limit and", "return")],
    "答错不往下追溯": [(E, "pending.update(q for q in source.prereqs(node) if q not in status)", "pass")],
    "不出确认题": [(E, 'if out == "incorrect" and len(items) > 1:', "if False:")],
    "下层优先（不是上层优先）": [(E, "key=lambda n: (-source.height(n), n)", "key=lambda n: (source.height(n), n)")],
    "中断后重放换了判分键（重复判分、重复写证据）": [
        (SV, 'if r["status"] == "succeeded":\n                    recorded = json.loads(r["summary"])\n                    break',
         'if False:\n                    break'),
        (SV, "body = self._grade_body(s, cur, answer, occurred_at, elapsed, keys[n])",
         "body = self._grade_body(s, cur, answer, occurred_at, elapsed, str(uuid.uuid4()))")],
    "续做时新开会话（另占一份额度）": [(SV, "s = await store.open_session(conn, student, subject, lock=True)", "s = None")],
    "过程题不进复核队列": [(SV, "await store.enqueue_process_observation(conn, subject=s.subject, student=s.student_id, step_id=step.id)",
                   "pass")],
    "过程题的书写原文不入库": [(SV, "await self._record_work(conn, s, step, work, occurred_at)", "pass")],
    "作答返回对错": [(SV, '"usage_id": s.usage_id,\n                    "replayed": replayed}',
                  '"usage_id": s.usage_id,\n                    "replayed": replayed, "verdict": recorded.get("verdict")}')],
    "题面带出夹具字段（节点、答案等）": [(PR, "return _clean(view)", "return dict(it)")],
    "探针不核对题目": [(SV, 'or p["item_id"] != cur.item_id\n', "\n")],
    "别的学生能读写这个会话": [(ST, "WHERE id = $1::uuid AND student_id = $2::uuid FOR UPDATE", "WHERE id = $1::uuid AND $2::text IS NOT NULL FOR UPDATE")],
    "暂停中仍可作答": [(E, '    if session_status == "paused":\n        return State.PAUSED\n', "")],
    "合成题面在非 test 环境可用": [(SRC, 'if env != "test":\n        raise RuntimeError', 'if False:\n        raise RuntimeError')],
    # 审查处理（安全审查 S1、S3、S5、S6，契约审查 B1、建议 1–4、9）
    "用时不按墙钟封顶": [(SV, "return max(0, min(reported, before + wall, 7200))", "return reported")],
    "续做不更新续做时间": [(SV, "await store.resume(conn, s.id)", 'await store.set_status(conn, s.id, "active")')],
    "同一步换内容作答不报冲突": [(SV, 'raise err(409, "ANSWER_CONFLICT", "this step was already answered with different content")',
                         "return self._replay(s, step)")],
    "过程原文证据不记到步骤上": [(SV, "await store.set_work_evidence(conn, step.id, evidence_id)", "pass")],
    "过程原文的准入跟题目走": [(SV, '"payload": {"text": work}, "admission": "pending_review"}',
                        '"payload": {"text": work}, "admission": (await store.item_admission(conn, s.subject, step.item_id or "")) or "pending_review"}')],
    "作答按 0.9.0 写入（写入核心应拒）": [(SV, 'GRADE_VERSION = "1.0.0"', 'GRADE_VERSION = "0.9.0"')],
    "合成题面不核对库名": [(APP, 'if not SYNTHETIC_DB.fullmatch(db or ""):', "if False:")],
    "知识服务响应不按契约校验": [(SRC, "if knowledge_contract().validate(schema, out):", "if False:")],
    "前置链到最大深度当作没有更下层": [(SRC, 'if s.get("depth", 0) >= MAX_DEPTH:', "if False:")],
    "版权受限的题也出": [(SRC, '\n                              and i.get("license_state") != "restricted")', ")")],
    "学生 ID 可以放在 URL 里": [(API, 'if "student_ref" in request.query_params:', "if False:")],
    "探针不能按派生键找回": [(SV, 'probe_id = await store.probe_by_key(conn, student, probe_key or "")', "probe_id = None")],
    "放弃时不报已答题数": [(SV, '"item_count": s.item_count, "abandon_reason": reason, "replayed": False}',
                    '"item_count": 0, "abandon_reason": reason, "replayed": False}')],
    # 届别 PR3（specs/policy-decisions-v0.9.1 #12，迁移 0049）：会话中途届别被改、建立时刻的年级变了 → 续做 409
    "续做不核对建立时的选题年级": [(SV, "(s.start_grade is not None and grade != s.start_grade)", "False")],
    "建立会话不记选题年级": [(SV, "created_at=at, start_grade=grade)", "created_at=at, start_grade=None)")],
    "读会话不取选题年级": [(ST, "resumed_at, created_at, start_grade, abandon_reason\"\"\"", "resumed_at, created_at, abandon_reason\"\"\"")],
    "年级越界不报 409": [(SV, "return grade is None or (", "return (grade is not None) and (")],
    "409 不带会话 ID": [(SV, 'extra={"session_id": s.id, "reason": "grade_changed"}', 'extra={"reason": "grade_changed"}')],
    "放弃不记届别变化原因": [(SV, 'reason = "grade_changed" if s.start_grade is not None and grade_changed(s, grade) else None', "reason = None")],
    "视图不带放弃原因": [(SV, '"abandon_reason": s.abandon_reason, "step": None}', '"abandon_reason": None, "step": None}')],
    "重放放弃不返回原因": [(SV, '"abandon_reason": s.abandon_reason,\n                        "replayed": True}', '"abandon_reason": None,\n                        "replayed": True}')],
    # PLT-12：题面来源开关（LEARNING_PRESENT_ITEM_SOURCE=adapter 时题面经阿鸦 present_item；关闭时与合成题面逐字节一致）
    "开关打开诊断仍用合成题面": [(APP, 'if settings.present_item_source == "adapter":\n        # PLT-12：题面改经适配器 present_item',
                          'if False:\n        # PLT-12：题面改经适配器 present_item')],
    "诊断放行名单没有接上": [(APP, "                                      show_unverified=settings.show_unverified_subjects)\n    if presenter is None:",
                      "                                      show_unverified=frozenset())\n    if presenter is None:")],
    "诊断真题在题面来源不对时退回合成题面": [(APP, 'extra=(daofa,)) if settings.diagnosis_presenter == "synthetic" else None', "extra=(daofa,))")],
    "诊断题面不用判分请求的内容版本": [(APP, "return dict(p.content_version) if p is not None else None", "return None")],
    "出题前不检查有没有题面": [(SV, 'if plan.reason != "no_item" and await present_cached(self.presenter, s.subject, plan.item_id or "", profile.formats) is None:',
                         "if False:")],
    "视图的题面不是适配器给的那一份": [(SV, 'item = await present_cached(self.presenter, s.subject, cur.item_id or "", self._profile(s.subject).formats)',
                             'item = await present_cached(self.presenter, s.subject, cur.item_id or "", self._profile(s.subject).formats)\n'
                             '            item = None if item is None else {k: v for k, v in item.items() if k != "rich"}')],
    # PLT-12 审查建议 7：取题面（网络调用）不放在事务与 advisory 锁里
    "选题时在事务内调适配器取题面": [(SV, 'if plan.reason != "no_item" and await present_cached(self.presenter, s.subject, plan.item_id or "", profile.formats) is None:',
                           'if plan.reason != "no_item" and await present_view(self.presenter, s.subject, plan.item_id or "", profile.formats) is None:')],
    "当前题视图在事务内调适配器取题面": [(SV, 'item = await present_cached(self.presenter, s.subject, cur.item_id or "", self._profile(s.subject).formats)',
                              'item = await present_view(self.presenter, s.subject, cur.item_id or "", self._profile(s.subject).formats)')],
    # LT-04 计量核对（决定记录（续）第 2 条）：诊断作答按会话自己的 usage_id 与预留键、方法 diagnose 核对，放行 reserved 与 settled
    "诊断作答按判分键核对（不按会话预留）": [(SV, "return METER.diagnosis_session(s.usage_id, s.idempotency_key)",
                               'return METER.MeterBasis(frozenset({"reserved", "settled", "started_in_time"}), trusted_purpose=True)')],
    "诊断作答不放行已结算的会话预留": [(LM, 'return MeterBasis(frozenset({"reserved", "settled", "started_in_time"}), usage_id=usage_id',
                              'return MeterBasis(frozenset({"reserved", "started_in_time"}), usage_id=usage_id')],
    # 决定记录（再续）第 2 条：在预留有效期内开始的会话放行过期预留（started_in_time，库里比会话创建时间与预留过期时间）；
    # 会话创建于预留过期之后的仍 409
    "诊断作答也放行过期未处理的预留（不看会话开始时间）": [
        (LM, 'return MeterBasis(frozenset({"reserved", "settled", "started_in_time"}), usage_id=usage_id',
         'return MeterBasis(frozenset({"reserved", "settled", "started_in_time", "lapsed"}), usage_id=usage_id')],
    "诊断作答也放行已过期的预留（不看会话开始时间）": [
        (LM, 'return MeterBasis(frozenset({"reserved", "settled", "started_in_time"}), usage_id=usage_id',
         'return MeterBasis(frozenset({"reserved", "settled", "started_in_time", "expired"}), usage_id=usage_id')],
    "诊断作答不放行会话开始后才过期的预留": [
        (LM, 'return MeterBasis(frozenset({"reserved", "settled", "started_in_time"}), usage_id=usage_id',
         'return MeterBasis(frozenset({"reserved", "settled"}), usage_id=usage_id')],
    # 道法诊断会话（specs/zhixing-diagnosis-session PR 1）：学科放行、覆盖式选题、文本作答校验、按学科的判分信封与题型过滤
    "任何学科都放行": [(SV, "if subject not in PROFILES or subject not in self.sources:", "if False:")],
    "没配选题来源的学科也放行": [(SV, "if subject not in PROFILES or subject not in self.sources:", "if subject not in PROFILES:")],
    "道法不出确认题": [(E, 'if room():\n                    out = cur.emit(Planned("adaptive", node, items[1], "confirm"))',
                  'if False:\n                    out = cur.emit(Planned("adaptive", node, items[1], "confirm"))')],
    "道法确认题不以确认为准": [(E, 'if room():\n                    out = cur.emit(Planned("adaptive", node, items[1], "confirm"))',
                       'if room():\n                    cur.emit(Planned("adaptive", node, items[1], "confirm"))')],
    "道法题数不停": [(E, "return t.answered < p.item_limit and t.elapsed_sec + p.adaptive_step_sec <= p.time_budget_sec",
                 "return t.elapsed_sec + p.adaptive_step_sec <= p.time_budget_sec")],
    "道法用时不停": [(E, "return t.answered < p.item_limit and t.elapsed_sec + p.adaptive_step_sec <= p.time_budget_sec",
                 "return t.answered < p.item_limit")],
    "道法无题节点不记 no_item": [(E, 'cur.emit(Planned("adaptive", node, None, "no_item"))\n                status[node] = "no_item"',
                           'status[node] = "no_item"')],
    "道法不明当作答错": [(E, '{"correct": "pass", "incorrect": "fail"}.get(out or "", "unclear")', '"pass" if out == "correct" else "fail"')],
    "道法答错追溯前置": [(E, '            status[node] = {"correct": "pass", "incorrect": "fail"}.get(out or "", "unclear")\n',
                     '            status[node] = {"correct": "pass", "incorrect": "fail"}.get(out or "", "unclear")\n'
                     '            if out == "incorrect":\n'
                     '                for q in source.prereqs(node):\n'
                     '                    if q not in status and room() and source.items(q):\n'
                     '                        status[q] = "fail" if cur.emit(Planned("adaptive", q, source.items(q)[0], "prereq_trace")) != "correct" else "pass"\n')],
    "道法参数用阿鸦的": [(SV, "return self.subject_params.get(subject, self._profile(subject).params)", "return self.params")],
    "道法参数改了不升版本": [(PF, "params=Params(item_limit=8, time_budget_sec=2100", "params=Params(item_limit=10, time_budget_sec=2100")],
    "道法会话记阿鸦的算法版本": [(SV, "algorithm_version=profile.algorithm_version,", "algorithm_version=AYA.algorithm_version,")],
    "道法判分信封用阿鸦的 Rubric 版本": [(SV, '"rubric_version": self._profile(s.subject).rubric_version,', '"rubric_version": RUBRIC_VERSION,')],
    "道法判分信封用阿鸦的内容版本": [(SV, '"content_version": dict(self._profile(s.subject).content_version)},', '"content_version": dict(CONTENT_VERSION)},')],
    "文本作答不核对长度": [(SV, 'or not t.strip() or len(t) > view["max_length"]:', "or not t.strip():")],
    "文本作答收空白": [(SV, 'or not t.strip() or len(t) > view["max_length"]:', 'or len(t) > view["max_length"]:')],
    "文本作答收选择题形状": [(SV, '            t = answer.get("text")\n            if not isinstance(t, str) or not t.strip() or len(t) > view["max_length"]:',
                        '            t = answer.get("text") or "x"\n            if not isinstance(t, str) or not t.strip() or len(t) > view["max_length"]:')],
    "题型过滤失效（再练、复测也拿到简答题面）": [(PI, 'return view if view is not None and view["format"] in formats else None', "return view")],
    "简答题面不封顶 4000 字": [(PI, 'view["max_length"] = min(projected["answer_format"]["max_length"], MAX_TEXT)', 'view["max_length"] = projected["answer_format"]["max_length"]')],
    "合成题面不带道法夹具": [(APP, "presenter = SyntheticPresenter(settings.env, extra=(daofa,))", "presenter = SyntheticPresenter(settings.env)")],
    "道法夹具带上前置边": [(SRC, 'for e in doc["edges"] if e["strength"] == "strong"]', 'for e in doc["edges"] if e["strength"] != "weak"]')],    "诊断作答核对方法写成 grade": [(LM, 'reservation_key, method="diagnose",', 'reservation_key, method="grade",')],
    "诊断作答不核对计量": [(SV, "recorded, _ = await self.ingest.ingest(\"grade\", body, GRADE_VERSION, meter=self._meter(s))",
                     'recorded, _ = await self.ingest.ingest("grade", body, GRADE_VERSION, meter=METER.MeterBasis(frozenset(METER.STATES)))')],
}


def _copy(tmp: Path) -> Path:
    root = tmp / "repo"
    dst = root / "services" / "learning"
    shutil.copytree(HERE, dst, ignore=shutil.ignore_patterns("__pycache__", ".venv", ".cache", "*.pyc"))
    for name in ("db", "adapters", "packages", "evals", "docs"):
        (root / name).symlink_to(REPO / name)
    return dst


def _run(dst: Path) -> tuple[int, str]:
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "PYTHONDONTWRITEBYTECODE": "1", "LEARNING_TEST_STRICT": "1",
           "HOME": os.environ.get("HOME", "/tmp")}
    r = subprocess.run([str(HERE / ".venv/bin/python"), "-m", "pytest", "-q", "-x", "-p", "no:cacheprovider", *TESTS],
                       cwd=dst, capture_output=True, text=True, env=env, timeout=600)
    return r.returncode, r.stdout[-2000:]


def one(name: str, edits: list[tuple[str, str, str]]) -> str | None:
    with tempfile.TemporaryDirectory(prefix="diagnosis-mut.") as t:
        dst = _copy(Path(t))
        for fname, pattern, replacement in edits:
            f = dst / fname
            text = f.read_text(encoding="utf-8")
            if pattern not in text:
                return f"变异本身写错（找不到原文）：{name}"
            f.write_text(text.replace(pattern, replacement, 1), encoding="utf-8")
        rc, _ = _run(dst)
        if rc != 1:
            return f"{'漏检' if rc == 0 else f'不是被断言发现（退出码 {rc}）'}：{name}"
    return None


def main() -> int:
    if not (HERE / ".venv/bin/python").exists():
        print("diagnosis-mutation: 跳过（没有安装学习服务依赖）")
        return 3
    with tempfile.TemporaryDirectory(prefix="diagnosis-mut.") as t:
        rc, out = _run(_copy(Path(t)))
    if rc != 0:
        print(out)
        print(f"diagnosis-mutation: 失败（对照组没有通过，rc={rc}）")
        return 1
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda kv: one(*kv), MUTATIONS.items()))
    missed = [r for r in results if r]
    for m in missed:
        print(f"  {m}")
    if missed:
        print(f"diagnosis-mutation: 失败，{len(missed)}/{len(MUTATIONS)} 个变异没有被发现")
        return 1
    print(f"diagnosis-mutation: 通过（{len(MUTATIONS)} 个变异全部被发现）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
