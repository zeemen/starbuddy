"""复核结案后写替代判分的变异测试：维持原判（specs/review-upheld-replacement-grade 第六节第 4 条）与需要改判（specs/review-regrade
第三节第 4 条），以及写出后立即重算掌握（specs/review-replace-mastery 第四节）。把结案码、照抄与改写的列、改判记录的取用、各种跳过、取代原判分、按时间与学科筛、退出码等关键检查逐条改坏，
断言 tests/test_review_replace.py 能发现。两段写判分的 SQL 有相同的片段时，变异只改第一处（维持原判的 _COPY_SQL 在前）。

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
TESTS = ["tests/test_review_replace.py", "tests/test_review_replace_mastery.py"]
RR, JB = "learning/review_replace.py", "learning/jobs.py"

MUTATIONS: dict[str, list[tuple[str, str, str]]] = {
    # 只处理维持原判与需要改判
    "不检查结案码（其他结案码也写）": [(RR, "AND r.resolution_code = ANY($1::text[])",
                                  "AND r.resolution_code IS NOT NULL AND $1::text[] IS NOT NULL")],
    "需要改判不写（只处理维持原判）": [(RR, "[UPHELD, REGRADE]", "[UPHELD]")],
    "需要改判按维持原判照抄": [(RR, "        if code == REGRADE:\n            new_id", "        if False:\n            new_id")],
    # 需要改判：取自改判记录、照抄、改写
    "改判结论照抄原判分": [(RR, "attempt_occurred_at, $3, rubric_version,", "attempt_occurred_at, verdict || left($3::text, 0), rubric_version,")],
    "改判总分照抄原判分": [(RR, "rubric_version, $4, max_total,", "rubric_version, score_total + 0 * $4::numeric, max_total,")],
    "改判照抄模型版本": [(RR, "source_version, $5, NULL, NULL,", "source_version, model_version || left($5::text, 0), NULL, NULL,")],
    "改判照抄验证器三列": [(RR, "source_version, $5, NULL, NULL,\n       '{}', false,",
                         "source_version, $5, verifier_id, verifier_version,\n       verifier_reason_codes, false,")],
    "改判置信度被抬高": [(RR, "       calibrated, confidence, source_version, $5,", "       calibrated, greatest(confidence, 0.9), source_version, $5,")],
    "改判写成仍需复核": [(RR, "       '{}', false, '{}'::platform.review_reason[], semantics, evidence_ids, $2::uuid",
                       "       '{}', true, '{subjective_dimension}'::platform.review_reason[], semantics, evidence_ids, $2::uuid")],
    "改判不写 source_request_id": [(RR, "'{}'::platform.review_reason[], semantics, evidence_ids, $2::uuid\n  FROM platform.grade_result WHERE id = $1::uuid\nRETURNING id::text\n\"\"\"\n\n_SUPERSEDE",
                                   "'{}'::platform.review_reason[], semantics, evidence_ids, gen_random_uuid()\n  FROM platform.grade_result WHERE id = $1::uuid AND $2::uuid IS NOT NULL\nRETURNING id::text\n\"\"\"\n\n_SUPERSEDE")],
    "改判不跳过没有改判记录的": [(RR, '        if regrade is None:\n            return "skipped_no_regrade"', '        if False:\n            return "skipped_no_regrade"')],
    "改判也跳过 needs_review": [(RR, "    if code == REGRADE:\n        if regrade is None:",
                               '    if row["verdict"] == "needs_review":\n        return "skipped_needs_review"\n    if code == REGRADE:\n        if regrade is None:')],
    "改判也跳过验证器边界": [(RR, "    if code == REGRADE:\n        if regrade is None:",
                           '    if row["verifier_boundary"]:\n        return "skipped_verifier_boundary"\n    if code == REGRADE:\n        if regrade is None:')],
    "改判不跳过申诉": [(RR, '    if APPEAL in (row["review_reasons"] or ()) or APPEAL in (task_reasons or ()):',
                      '    if code != REGRADE and (APPEAL in (row["review_reasons"] or ()) or APPEAL in (task_reasons or ())):')],
    "改判记录按别的任务取": [(RR, "WHERE review_task_id = $1::uuid\"", "WHERE review_task_id <> $1::uuid ORDER BY review_task_id LIMIT 1\"")],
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
    "review-replace 也要求掌握配置": [(JB, '    if args.job == "review-replace":  # 掌握配置可选', '    if args.job == "review-replace" and configs:  # 掌握配置可选')],
    "--since 不要求时区": [(JB, '        if since.tzinfo is None:\n            raise JobError("--since 必须带时区")', "        pass")],
    # 写出后立即重算掌握（specs/review-replace-mastery）
    "写出后不重算": [(RR, "        if engine is not None and written is not None:", "        if False:")],
    "跳过也重算": [(RR, "            return why, None",
                    '            return why, ((row["student_id"], row["subject"], row["attempt_id"]) if row is not None else None)')],
    "重算用错作答（空列表）": [(RR, "return await after_ingest(engine, student, subject, [attempt_id])",
                             "return await after_ingest(engine, student, subject, [])")],
    "入口出错不捕获": [(RR, "    except Exception:  # noqa: BLE001 — 只计数；次日对账补上", "    except ZeroDivisionError:")],
    "重算失败不计 mastery_failed_units": [(RR, 'sum(c.get("failed", 0) for c in mastery.values())', "0")],
    "重算失败不影响退出码": [(JB, '\n                 or out.get("mastery_failed_units")) else 0', ") else 0")],
    "命令行配了掌握配置也不建引擎": [(JB, "engine = MasteryEngine(pool, configs) if configs else None", "engine = None")],
    "命令行不核对配置学科": [(JB, "        if cfg.subject != subject:", "        if False:")],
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
