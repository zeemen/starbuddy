"""复核维持原判后写替代判分（specs/review-upheld-replacement-grade 第六节第 4 条）的变异测试：把结案码、照抄与改写的列、
各种跳过、取代原判分、按时间与学科筛、退出码等关键检查逐条改坏，断言 tests/test_review_replace.py 能发现。

做法与错题再练的变异脚本相同（复用 scripts/practice_mutations.py 的临时目录复制与运行）：每个变异在临时目录里改一处源码再跑测试；
只有“测试失败”（退出码 1）算发现。先跑一次不变异的对照组，必须通过。
不列的等价变异：去掉查询里的 status = 'resolved'（0006 的 CHECK 规定结案码非空当且仅当 resolved，结案码条件已蕴含它）。库上测试需要本机 Postgres，没有时退出码 3（Makefile 决定是否算失败）。
"""
from __future__ import annotations

import os
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from glob import glob
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import practice_mutations as PM  # noqa: E402

HERE = PM.HERE
TESTS = ["tests/test_review_replace.py"]
RR, JB = "learning/review_replace.py", "learning/jobs.py"

MUTATIONS: dict[str, list[tuple[str, str, str]]] = {
    # 只处理维持原判
    "不检查结案码（需改判也写）": [(RR, "AND r.resolution_code = $1", "AND r.resolution_code IS NOT NULL AND $1::text IS NOT NULL")],
    # 照抄与改写
    "照抄 human_review_required 与复核原因": [(RR, "verifier_reason_codes, false, '{}'::platform.review_reason[], semantics",
                                         "verifier_reason_codes, human_review_required, review_reasons, semantics")],
    "置信度被抬高": [(RR, "\n       calibrated, confidence,", "\n       calibrated, greatest(confidence, 0.9),")],
    "不写 source_request_id（沿用原判分的）": [(RR, "semantics, evidence_ids, $2::uuid\n  FROM",
                                         "semantics, evidence_ids, (CASE WHEN $2::uuid IS NULL THEN NULL ELSE source_request_id END)\n  FROM")],
    "verdict 不照抄": [(RR, "SELECT student_id, subject, attempt_id, attempt_occurred_at, verdict,",
                      "SELECT student_id, subject, attempt_id, attempt_occurred_at, 'correct',")],
    "写了维度行": [(RR, "        done = await conn.execute(_SUPERSEDE_SQL, grade_id, new_id)",
                   "        await conn.execute(\"INSERT INTO platform.grade_dimension (grade_result_id, dimension_id, score, max_score, judged_by, \"\n"
                   "                           \"subjective, rule_ref, confidence, evidence_ids) SELECT $2::uuid, dimension_id, score, max_score, \"\n"
                   "                           \"judged_by, subjective, rule_ref, confidence, evidence_ids FROM platform.grade_dimension \"\n"
                   "                           \"WHERE grade_result_id = $1::uuid\", grade_id, new_id)\n"
                   "        done = await conn.execute(_SUPERSEDE_SQL, grade_id, new_id)")],
    "不更新原行的 superseded_by": [(RR, "        done = await conn.execute(_SUPERSEDE_SQL, grade_id, new_id)", '        done = "UPDATE 1"')],
    # 跳过
    "不跳过申诉": [(RR, 'if APPEAL in (row["review_reasons"] or ()) or APPEAL in (task_reasons or ()):', "if False:")],
    "申诉只看判分的复核原因": [(RR, ' or APPEAL in (task_reasons or ()):', ":")],
    "不跳过 needs_review": [(RR, 'if row["verdict"] == "needs_review":', "if False:")],
    "不跳过验证器边界": [(RR, 'if row["verifier_boundary"]:', "if False:")],
    "不跳过原本不需复核的": [(RR, 'if not row["human_review_required"]:', "if False:")],
    "锁行后不判已被取代": [(RR, 'if row is None or row["superseded"]:', "if row is None:")],
    "查询不排除已被取代的原判分": [(RR, " AND g.superseded_by IS NULL", "")],
    # 筛选
    "--since 不生效": [(RR, "OR r.resolved_at >= $2::timestamptz)", "OR true)")],
    "--subject 不生效": [(RR, "OR r.subject::text = ANY($3::text[]))", "OR true)")],
    # 命令行
    "失败不影响退出码": [(JB, 'out.get("failed_units") or out.get("failed") or', 'out.get("failed_units") or')],
    "review-replace 也要求掌握配置": [(JB, "    if args.job == \"review-replace\":\n        return await _with_pool(", "    if False:\n        return await _with_pool(")],
    "--since 不要求时区": [(JB, '        if since.tzinfo is None:\n            raise JobError("--since 必须带时区")', "        pass")],
}


def main() -> int:
    if not (HERE / ".venv/bin/python").exists():
        print("review-replace-mutation: 跳过（没有安装学习服务依赖）")
        return 3
    if not (os.environ.get("PGBIN") or glob("/usr/lib/postgresql/*/bin/initdb")):
        print("review-replace-mutation: 跳过（本机没有 Postgres 服务端）")
        return 3
    with tempfile.TemporaryDirectory(prefix="review-replace-mut.") as t:
        rc, out = PM._run(PM._copy(Path(t)), TESTS)
    if rc != 0:
        print(out)
        print(f"review-replace-mutation：失败（对照组没有通过，rc={rc}）")
        return 1
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda kv: PM.one(kv[0], kv[1], TESTS), MUTATIONS.items()))
    missed = [r for r in results if r]
    for m in missed:
        print(f"  {m}")
    if missed:
        print(f"review-replace-mutation：失败，{len(missed)}/{len(MUTATIONS)} 个变异没有被发现")
        return 1
    print(f"review-replace-mutation：通过（{len(MUTATIONS)} 个变异全部被发现）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
