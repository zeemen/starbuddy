-- 0066 复核“需改判”：改判结案 platform.resolve_review_task_regrade、改判记录 platform.review_regrade、读改判 platform.review_task_regrade、
-- 普通结案不再接受 regrade_required、取代检查把复核结案与新判分绑定（specs/review-regrade/spec.md 第三节第 1–3、5 条与第八节库测试）。
-- 全部合成数据（规则 8）：学生 c1（10 号夹具，作答 a7 → 证据 e1 “2(x-1)”）；staff 5f（在用，10 号夹具）、5e（在用，76 建）、
-- 5d（已停用，79b 建）。其余判分与复核任务在本文件里写。删除请求的覆盖（改判记录随删除请求删除、回执计数）在 79q。
-- 整个文件在一个事务里，结束回滚。
\set sf '''5f000000-0000-4000-8000-00000000005f'''
\set se '''5e000000-0000-4000-8000-00000000005e'''
\set sdis '''5d000000-0000-4000-8000-00000000005d'''
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set A7 '''a7000000-0000-4000-8000-0000000000a7'''
\set E1 '''e1000000-0000-4000-8000-000000000001'''
\set G1 '''f0660000-0000-4000-8000-000000000001'''
\set G2 '''f0660000-0000-4000-8000-000000000002'''
\set G3 '''f0660000-0000-4000-8000-000000000003'''
\set G3B '''f0660000-0000-4000-8000-000000000033'''
\set G4 '''f0660000-0000-4000-8000-000000000004'''
\set G6 '''f0660000-0000-4000-8000-000000000006'''
\set G7 '''f0660000-0000-4000-8000-000000000007'''
\set G8 '''f0660000-0000-4000-8000-000000000008'''
\set T4 '''f0660000-0000-4000-8000-000000000104'''
\set T5 '''f0660000-0000-4000-8000-000000000105'''
BEGIN;

-- 以某个应用角色执行一句（不设账号）
CREATE FUNCTION t.rg_role(p_role text, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_prev text := current_user; v_out text;
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  EXECUTE p_sql INTO v_out;
  EXECUTE format('SET LOCAL ROLE %I', v_prev);
  RETURN v_out;
END $$;
-- 以 staff 身份改判结案、读改判记录、查看原文、领取、放回
CREATE FUNCTION t.rg(p_staff uuid, p_task uuid, p_verdict text, p_score numeric, p_reason text) RETURNS text LANGUAGE sql AS $$
  SELECT t.as_staff(p_staff, format('SELECT platform.resolve_review_task_regrade(%L, %L, %L, %L)::text', p_task, p_verdict, p_score, p_reason)) $$;
CREATE FUNCTION t.rg_read(p_staff uuid, p_task uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT t.as_staff(p_staff, format('SELECT platform.review_task_regrade(%L)::text', p_task))::jsonb $$;
CREATE FUNCTION t.rg_do(p_staff uuid, p_fn text, p_task uuid) RETURNS text LANGUAGE sql AS $$
  SELECT t.as_staff(p_staff, format('SELECT platform.%I(%L)::text', p_fn, p_task)) $$;
CREATE FUNCTION t.rg_count(p_task uuid) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM platform.review_regrade WHERE review_task_id = p_task $$;
-- 学习服务写一条判分（同一作答 a7）：结论、总分、满分、置信度、是否待复核、来源请求
CREATE FUNCTION t.rg_grade(p_id uuid, p_verdict text, p_score numeric, p_max numeric, p_conf numeric, p_review boolean, p_src uuid,
                           p_reasons text DEFAULT '{subjective_dimension}')
  RETURNS text LANGUAGE sql AS $$
  SELECT t.rg_role('starbuddy_learning', format($q$INSERT INTO platform.grade_result (id, student_id, subject, attempt_id,
    attempt_occurred_at, verdict, rubric_version, score_total, max_total, calibrated, confidence, source_version, model_version,
    human_review_required, review_reasons, semantics, evidence_ids, source_request_id)
    VALUES (%L, 'c1000000-0000-4000-8000-0000000000c1', 'aya', 'a7000000-0000-4000-8000-0000000000a7', '2026-10-08 11:30:00+00', %L,
            'aya-symbolic-ts@0.1.0', %L, %L, true, %L, 'rubric:aya-symbolic-ts@0.1.0', 'algo:aya-symbolic-ts@0.1.0', %L,
            CASE WHEN %L THEN %L::platform.review_reason[] ELSE '{}' END, 'formal',
            '{e1000000-0000-4000-8000-000000000001}', %L) RETURNING id::text$q$,
    p_id, p_verdict, p_score, p_max, p_conf, p_review, p_review, p_reasons, p_src)) $$;
-- 学习服务把 p_old 取代为 p_new（取代检查立即执行）
CREATE FUNCTION t.rg_supersede(p_old uuid, p_new uuid) RETURNS text LANGUAGE sql AS $$
  SELECT t.rg_role('starbuddy_learning', format($q$UPDATE platform.grade_result SET superseded_by = %L WHERE id = %L RETURNING id::text$q$,
                                                p_new, p_old)) $$;
GRANT EXECUTE ON FUNCTION t.rg_role(text, text), t.rg(uuid, uuid, text, numeric, text), t.rg_read(uuid, uuid), t.rg_do(uuid, text, uuid),
  t.rg_count(uuid), t.rg_grade(uuid, text, numeric, numeric, numeric, boolean, uuid, text), t.rg_supersede(uuid, uuid) TO PUBLIC;
SET CONSTRAINTS platform.check_supersede_target IMMEDIATE;

-- ================= 夹具：学习服务写待复核的判分与复核任务 =================
SELECT t.rg_grade(:G1, 'partial', 1, 2, 0.9, true, gen_random_uuid());
SELECT t.rg_grade(:G2, 'partial', 1, 2, 0.9, true, gen_random_uuid(), '{subjective_dimension,student_appeal}');
SELECT t.rg_grade(:G3, 'partial', 1, 2, 0.9, true, gen_random_uuid());
SELECT t.rg_grade(:G6, 'partial', 1, 2, 0.9, true, gen_random_uuid());
SELECT t.rg_grade(:G7, 'partial', 1, 2, 0.9, true, gen_random_uuid());
SELECT t.rg_grade(:G8, 'partial', 1, 2, 0.9, true, gen_random_uuid());
SELECT t.rg_grade(:G4, 'correct', 2, 2, 0.95, false, gen_random_uuid());
SET ROLE starbuddy_learning;
INSERT INTO platform.review_task (subject, student_id, source_kind, source_id, reasons) VALUES
  ('aya', :S1, 'grade_result', :G1, '{subjective_dimension}'),
  ('aya', :S1, 'grade_result', :G2, '{subjective_dimension,student_appeal}'),
  ('aya', :S1, 'grade_result', :G3, '{subjective_dimension}'),
  ('aya', :S1, 'grade_result', :G6, '{subjective_dimension}'),
  ('aya', :S1, 'grade_result', :G7, '{subjective_dimension}'),
  ('aya', :S1, 'grade_result', :G8, '{subjective_dimension}');
RESET ROLE;
SELECT max(id::text) FILTER (WHERE source_id = :G1) AS "T1", max(id::text) FILTER (WHERE source_id = :G2) AS "T2",
       max(id::text) FILTER (WHERE source_id = :G3) AS "T3", max(id::text) FILTER (WHERE source_id = :G6) AS "T6",
       max(id::text) FILTER (WHERE source_id = :G7) AS "T7", max(id::text) FILTER (WHERE source_id = :G8) AS "T8"
  FROM platform.review_task WHERE source_kind = 'grade_result' AND source_id IN (:G1, :G2, :G3, :G6, :G7, :G8) \gset
-- 不需复核的判分的抽检任务、来源不是判分的任务（学习服务没有入口，以超级用户写）
INSERT INTO platform.review_task (id, subject, student_id, source_kind, source_id, reasons) VALUES
  (:T4, 'aya', :S1, 'grade_result', :G4, '{spot_check}');
INSERT INTO platform.review_task (id, subject, student_id, source_kind, source_id, reasons)
SELECT :T5, 'aya', :S1, 'skill_observation', o.id, '{spot_check}' FROM platform.skill_observation o WHERE o.student_id = :S1 LIMIT 1;

-- ================= 原因码白名单 =================
SELECT t.ok(t.as_staff(:sf, 'SELECT string_agg(code, '','' ORDER BY code) FROM platform.review_regrade_reason')
              = 'answer_misread,rubric_misapplied,score_miscalculated,verifier_undecidable',
            '审核台读得到改判原因码白名单（默认四个）');

-- ================= 改判结案：授权与前提 =================
SELECT t.throws_like(format('SELECT t.rg(%L, %L, %L, %L, %L)', :sf, :'T1', 'correct', 2, 'answer_misread'), '23514', '只能给自己领取',
                     '未领取的任务不能改判');
-- 5e 领取、看过原文后放回；5f 再领取：别人看过不算本人看过
SELECT t.rg_do(:se, 'take_review_task', :'T1');
SELECT t.rg_do(:se, 'review_task_answer', :'T1');
SELECT t.rg_do(:se, 'release_review_task', :'T1');
SELECT t.rg_do(:sf, 'take_review_task', :'T1');
SELECT t.throws_like(format('SELECT t.rg(%L, %L, %L, %L, %L)', :se, :'T1', 'correct', 2, 'answer_misread'), '23514', '只能给自己领取',
                     '别人领取的任务不能改判');
SELECT t.throws(format('SELECT t.rg(%L, %L, %L, %L, %L)', :sdis, :'T1', 'correct', 2, 'answer_misread'), '42501', '已停用的 staff 不能改判');
SELECT t.throws_like(format('SELECT t.rg(%L, %L, %L, %L, %L)', :sf, gen_random_uuid(), 'correct', 2, 'answer_misread'), 'P0002', '复核任务不存在',
                     '不存在的任务');
SELECT t.throws(format('SELECT t.rg(%L, %L, NULL, %L, %L)', :sf, :'T1', 2, 'answer_misread'), '22023', '结论为空');
SELECT t.throws(format('SELECT t.rg(%L, %L, %L, NULL, %L)', :sf, :'T1', 'correct', 'answer_misread'), '22023', '分数为空');
SELECT t.throws(format('SELECT t.rg(%L, %L, %L, %L, NULL)', :sf, :'T1', 'correct', 2), '22023', '原因码为空');
SELECT t.throws_like(format('SELECT t.rg(%L, %L, %L, %L, %L)', :sf, :'T1', 'correct', 2, 'answer_misread'), '23514', '先查看',
                     '本人没看过原文不能改判（别人看过不算）');
SELECT t.rg_do(:sf, 'review_task_answer', :'T1');

-- 结论、分数、原因码
SELECT t.throws_like(format('SELECT t.rg(%L, %L, %L, %L, %L)', :sf, :'T1', v, s, 'answer_misread'), '22023', m, format('%s %s 被拒', v, s))
  FROM (VALUES ('needs_review', 1::numeric, '结论只能是'), ('excellent', 2, '结论只能是'),
               ('correct', 1, '分数与结论不一致'), ('incorrect', 1, '分数与结论不一致'), ('partial', 0, '分数与结论不一致'),
               ('partial', 2, '分数与结论不一致'), ('partial', -1, '分数与结论不一致'), ('partial', 3, '分数与结论不一致'),
               ('correct', 3, '分数与结论不一致')) x(v, s, m);
SELECT t.throws_like(format('SELECT t.rg(%L, %L, %L, %L, %L)', :sf, :'T1', 'correct', 2, 'teacher_said_so'), '22023', '原因码不在白名单',
                     '原因码不在白名单被拒');
SELECT t.ok(t.rg_count(:'T1') = 0 AND (SELECT status = 'in_progress' AND resolution_code IS NULL FROM platform.review_task WHERE id = :'T1'),
            '被拒的改判不写记录、不结案');

-- 普通结案不接受 regrade_required
SELECT t.throws_like(format('SELECT t.as_staff(%L, %L)', :sf, format('SELECT platform.resolve_review_task(%L, %L)::text', :'T1', 'regrade_required')),
                     '23514', '需要改判请填写新结论与分数', '普通结案不接受“需要改判”');

-- 成功：写记录并以 regrade_required 结案
SELECT t.rg(:sf, :'T1', 'correct', 2, 'answer_misread');
SELECT t.ok((SELECT staff_account = :sf::uuid AND verdict = 'correct' AND score_total = 2 AND max_total = 2 AND reason_code = 'answer_misread'
                    AND created_at = now() FROM platform.review_regrade WHERE review_task_id = :'T1'),
            '改判记录：本人、结论、总分、满分快照、原因码、时间');
SELECT t.ok((SELECT status = 'resolved' AND resolution_code = 'regrade_required' AND resolved_by_account = :sf::uuid AND resolved_at = now()
               FROM platform.review_task WHERE id = :'T1'),
            '同一事务以“需要改判”结案');
SELECT t.ok((SELECT superseded_by IS NULL AND verdict = 'partial' AND score_total = 1 FROM platform.grade_result WHERE id = :G1),
            '改判结案不改原判分（改判后的判分由学习服务另写，PR 2）');
SELECT t.throws_like(format('SELECT t.rg(%L, %L, %L, %L, %L)', :sf, :'T1', 'incorrect', 0, 'answer_misread'), '23514', '只能给自己领取',
                     '已结案的任务不能再改判');
SELECT t.ok(t.rg_count(:'T1') = 1, '一条任务至多一条改判记录');

-- 含学生申诉
SELECT t.rg_do(:sf, 'take_review_task', :'T2');
SELECT t.rg_do(:sf, 'review_task_answer', :'T2');
SELECT t.throws_like(format('SELECT t.rg(%L, %L, %L, %L, %L)', :sf, :'T2', 'correct', 2, 'answer_misread'), '23514', '学生申诉',
                     '含学生申诉的任务不能改判');
-- 原判分已被取代（被一条仍待复核的判分取代，原有规则放行）
SELECT t.rg_grade(:G3B, 'partial', 1, 2, 0.8, true, gen_random_uuid());
SELECT t.ok(t.rg_supersede(:G3, :G3B) = :G3, '待复核的判分被另一条待复核的判分取代：原有规则照常放行');
SELECT t.rg_do(:sf, 'take_review_task', :'T3');
SELECT t.rg_do(:sf, 'review_task_answer', :'T3');
SELECT t.throws_like(format('SELECT t.rg(%L, %L, %L, %L, %L)', :sf, :'T3', 'correct', 2, 'answer_misread'), '23514', '已被取代',
                     '原判分已被取代不能改判');
-- 原判分不需复核（抽检任务）
SELECT t.rg_do(:sf, 'take_review_task', :T4);
SELECT t.rg_do(:sf, 'review_task_answer', :T4);
SELECT t.throws_like(format('SELECT t.rg(%L, %L, %L, %L, %L)', :sf, :T4, 'incorrect', 0, 'answer_misread'), '23514', '不需复核',
                     '抽检到的不需复核的判分不能改判（第九节 #5：只处理待复核判分）');
-- 来源不是判分
SELECT t.rg_do(:sf, 'take_review_task', :T5);
SELECT t.throws_like(format('SELECT t.rg(%L, %L, %L, %L, %L)', :sf, :T5, 'correct', 2, 'answer_misread'), '23514', '只有判分复核任务',
                     '来源不是判分的任务不能改判');
SELECT t.ok((SELECT count(*) FROM platform.review_regrade) = 1, '被拒的改判都不写记录');

-- ================= 读改判记录 =================
SELECT t.ok(t.rg_read(:sf, :'T1') - 'created_at' = jsonb_build_object('verdict', 'correct', 'score_total', 2, 'max_total', 2,
                                                                      'reason_code', 'answer_misread', 'by_me', true, 'applied', false)
            AND (t.rg_read(:sf, :'T1') ->> 'created_at')::timestamptz = now(),
            '读改判：结论、总分、满分、原因码、时间、是本人改的、改判后的判分还没写出');
SELECT t.ok((t.rg_read(:se, :'T1') ->> 'by_me')::boolean = false, '别人读：不是本人改的（不给改判人 ID）');
SELECT t.ok(NOT (t.rg_read(:sf, :'T1') ?| ARRAY['staff_account', 'student_id', 'student_ref', 'review_task_id']), '读改判不给账号与学生 ID');
SELECT t.ok(t.rg_read(:sf, :'T2') IS NULL, '没有改判记录时为 NULL');
SELECT t.throws_like(format('SELECT t.rg_read(%L, %L)', :sf, gen_random_uuid()), 'P0002', '复核任务不存在', '读改判：不存在的任务');
SELECT t.throws(format('SELECT t.as_staff(%L, ''SELECT platform.review_task_regrade(NULL)::text'')', :sf), '22023', '读改判：任务为空');
SELECT t.throws(format('SELECT t.rg_read(%L, %L)', :sdis, :'T1'), '42501', '已停用的 staff 读不了改判');

-- ================= 取代检查：复核结案与新判分绑定 =================
-- 需要改判：新判分须来自这次结案、结论与总分等于改判记录、满分与置信度不变
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001a1', 'partial', 1, 2, 0.9, false, :'T1');
SELECT t.throws(format('SELECT t.rg_supersede(%L, %L)', :G1, 'f0660000-0000-4000-8000-0000000001a1'), '23514',
                '需要改判：结论与分数仍是原判分（不是改判记录）不能取代');
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001a2', 'correct', 2, 2, 0.95, false, :'T1');
SELECT t.throws(format('SELECT t.rg_supersede(%L, %L)', :G1, 'f0660000-0000-4000-8000-0000000001a2'), '23514', '需要改判：置信度被提升不能取代');
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001a3', 'correct', 2, 2, 0.9, false, gen_random_uuid());
SELECT t.throws(format('SELECT t.rg_supersede(%L, %L)', :G1, 'f0660000-0000-4000-8000-0000000001a3'), '23514',
                '需要改判：来源不是这次结案不能取代');
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001a4', 'correct', 3, 3, 0.9, false, :'T1');
SELECT t.throws(format('SELECT t.rg_supersede(%L, %L)', :G1, 'f0660000-0000-4000-8000-0000000001a4'), '23514', '需要改判：满分变了不能取代');
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001a5', 'incorrect', 0, 2, 0.9, false, :'T1');
SELECT t.throws(format('SELECT t.rg_supersede(%L, %L)', :G1, 'f0660000-0000-4000-8000-0000000001a5'), '23514', '需要改判：结论不是改判记录的不能取代');
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001a6', 'correct', 2, 2, 0.9, false, :'T1');
SELECT t.ok(t.rg_supersede(:G1, 'f0660000-0000-4000-8000-0000000001a6') = :G1, '需要改判：与改判记录一致的判分可以取代');
SELECT t.ok((t.rg_read(:sf, :'T1') ->> 'applied')::boolean, '读改判：改判后的判分已写出');

-- 维持原判：新判分须来自这次结案、结论、总分、满分、置信度都与原判分相同
SELECT t.rg_do(:sf, 'take_review_task', :'T6');
SELECT t.as_staff(:sf, format('SELECT platform.resolve_review_task(%L, %L)::text', :'T6', 'upheld'));
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001b1', 'correct', 2, 2, 0.9, false, :'T6');
SELECT t.throws(format('SELECT t.rg_supersede(%L, %L)', :G6, 'f0660000-0000-4000-8000-0000000001b1'), '23514', '维持原判：结论与分数变了不能取代');
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001b2', 'partial', 1, 2, 0.9, false, gen_random_uuid());
SELECT t.throws(format('SELECT t.rg_supersede(%L, %L)', :G6, 'f0660000-0000-4000-8000-0000000001b2'), '23514', '维持原判：来源不是这次结案不能取代');
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001b3', 'partial', 1, 2, 0.9, false, :'T1');
SELECT t.throws(format('SELECT t.rg_supersede(%L, %L)', :G6, 'f0660000-0000-4000-8000-0000000001b3'), '23514',
                '维持原判：来源是另一条判分的结案不能取代');
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001b5', 'partial', 1, 3, 0.9, false, :'T6');
SELECT t.throws(format('SELECT t.rg_supersede(%L, %L)', :G6, 'f0660000-0000-4000-8000-0000000001b5'), '23514', '维持原判：只有满分变了也不能取代');
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001b4', 'partial', 1, 2, 0.9, false, :'T6');
SELECT t.ok(t.rg_supersede(:G6, 'f0660000-0000-4000-8000-0000000001b4') = :G6, '维持原判：照抄原判分、来源是这次结案的判分可以取代');
SELECT t.ok(t.rg_read(:sf, :'T6') IS NULL, '维持原判没有改判记录');

-- 其他结案码：不能放行不需复核的判分取代
SELECT t.rg_do(:sf, 'take_review_task', :'T7');
SELECT t.as_staff(:sf, format('SELECT platform.resolve_review_task(%L, %L)::text', :'T7', 'content_issue'));
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001c1', 'partial', 1, 2, 0.9, false, :'T7');
SELECT t.throws(format('SELECT t.rg_supersede(%L, %L)', :G7, 'f0660000-0000-4000-8000-0000000001c1'), '23514',
                '“题目或 Rubric 有问题”结案：不能用不需复核的判分取代');
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001c2', 'partial', 1, 2, 0.9, true, gen_random_uuid());
SELECT t.ok(t.rg_supersede(:G7, 'f0660000-0000-4000-8000-0000000001c2') = :G7, '仍待复核的判分照常可以取代（原有规则）');

-- 改判之后原判分被另一条仍待复核的判分取代（原有规则放行）：读改判标出改判后的判分没有写出
SELECT t.rg_do(:sf, 'take_review_task', :'T8');
SELECT t.rg_do(:sf, 'review_task_answer', :'T8');
SELECT t.rg(:sf, :'T8', 'incorrect', 0, 'rubric_misapplied');
SELECT t.rg_grade('f0660000-0000-4000-8000-0000000001d1', 'partial', 1, 2, 0.8, true, gen_random_uuid());
SELECT t.ok(t.rg_supersede(:G8, 'f0660000-0000-4000-8000-0000000001d1') = :G8, '改判后原判分仍可被待复核的判分取代（原有规则）');
SELECT t.ok(NOT (t.rg_read(:sf, :'T8') ->> 'applied')::boolean, '读改判：取代原判分的不是这次改判写出的判分，applied 为 false');

-- ================= 权限 =================
SELECT t.ok(NOT has_function_privilege(r, f, 'EXECUTE'), format('%s 调不了 %s', r, f))
  FROM unnest(ARRAY['starbuddy_learning', 'starbuddy_insight', 'starbuddy_bff', 'starbuddy_scheduler', 'starbuddy_kge']) r,
       unnest(ARRAY['platform.resolve_review_task_regrade(uuid, text, numeric, text)', 'platform.review_task_regrade(uuid)']) f;
SELECT t.ok(has_function_privilege('starbuddy_review', f, 'EXECUTE'), format('审核台身份能调 %s', f))
  FROM unnest(ARRAY['platform.resolve_review_task_regrade(uuid, text, numeric, text)', 'platform.review_task_regrade(uuid)']) f;
SELECT t.ok((SELECT p.prosecdef AND p.provolatile = v AND pg_get_userbyid(p.proowner) = 'starbuddy_authz'
                    AND p.proconfig = ARRAY['search_path=pg_catalog, platform, pg_temp']
               FROM pg_proc p WHERE p.oid = f::regprocedure),
            format('%s：SECURITY DEFINER、属主 authz、search_path 固定且以 pg_temp 结尾', f))
  FROM (VALUES ('platform.resolve_review_task_regrade(uuid, text, numeric, text)', 'v'), ('platform.review_task_regrade(uuid)', 's')) x(f, v);
SELECT t.throws(format('SELECT t.as_staff(%L, ''SELECT count(*)::text FROM platform.review_regrade'')', :sf), '42501', '审核台身份不能直接读改判记录');
SELECT t.throws(format('SELECT t.as_staff(%L, %L)', :sf,
                       format('INSERT INTO platform.review_regrade (review_task_id, staff_account, verdict, score_total, max_total, reason_code) '
                              'VALUES (%L, %L, ''correct'', 2, 2, ''answer_misread'') RETURNING id::text', :'T2', :sf)),
                '42501', '审核台身份不能直接写改判记录（只能经改判结案）');
SELECT t.ok(NOT has_table_privilege(r, 'platform.review_regrade', p), format('%s 没有改判记录的 %s', r, p))
  FROM unnest(ARRAY['starbuddy_insight', 'starbuddy_bff', 'starbuddy_scheduler', 'starbuddy_review']) r,
       unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p;
SELECT t.ok(NOT has_table_privilege('starbuddy_learning', 'platform.review_regrade', p), format('学习服务没有改判记录的 %s', p))
  FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p;
SELECT t.ok(has_column_privilege('starbuddy_learning', 'platform.review_regrade', c, 'SELECT') = (c <> ALL (ARRAY['id', 'staff_account', 'created_at'])),
            format('学习服务对改判记录 %s 列的读权限只给写判分要用的列', c))
  FROM unnest(ARRAY['id', 'review_task_id', 'staff_account', 'verdict', 'score_total', 'max_total', 'reason_code', 'created_at']) c;
SELECT t.ok(t.rg_role('starbuddy_learning', format('SELECT verdict || '' '' || score_total FROM platform.review_regrade WHERE review_task_id = %L', :'T1'))
              = 'correct 2',
            '学习服务按策略读得到改判记录（PR 2 写改判后的判分用）');
SELECT t.throws(format($$SELECT t.rg_role('starbuddy_learning', %L)$$,
                       format('UPDATE platform.review_regrade SET score_total = 0 WHERE review_task_id = %L RETURNING id::text', :'T1')),
                '42501', '学习服务不能改改判记录');
SELECT t.ok(NOT has_table_privilege('starbuddy_authz', 'platform.review_regrade', 'UPDATE')
            AND NOT has_table_privilege('starbuddy_authz', 'platform.review_regrade', 'DELETE'),
            '函数属主只能插入与读改判记录，不能改、删');
SELECT t.ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'platform.review_regrade'::regclass)
            AND (SELECT array_agg(polname ORDER BY polname) FROM pg_policy WHERE polrelid = 'platform.review_regrade'::regclass)
                = ARRAY['review_regrade_learning_read']::name[],
            '改判记录 RLS 打开并强制，只有学习服务的只读策略');
SELECT t.ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'platform.review_regrade_reason'::regclass),
            '原因码表 RLS 打开并强制');
SELECT t.ok((SELECT array_agg(column_name::text ORDER BY column_name) FROM information_schema.columns
              WHERE table_schema = 'platform' AND table_name = 'review_regrade')
            = ARRAY['created_at', 'id', 'max_total', 'reason_code', 'review_task_id', 'score_total', 'staff_account', 'verdict'],
            '改判记录只有八列：不收自由文本、不存学生 ID');
SELECT t.throws($$INSERT INTO platform.review_regrade (review_task_id, staff_account, verdict, score_total, max_total, reason_code)
                  SELECT id, '5f000000-0000-4000-8000-00000000005f', 'partial', 2, 2, 'answer_misread' FROM platform.review_task
                   WHERE source_id = 'f0660000-0000-4000-8000-000000000002'$$,
                '23514', '表约束兜底：部分正确的分数须在 0 与满分之间');

-- ================= 删除：清单登记；改判记录随复核任务删除 =================
SELECT t.ok(EXISTS (SELECT 1 FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'review_regrade'
                      AND strategy = 'delete' AND erase_scope = 'evidence' AND export_topic IS NULL
                      AND delete_order < (SELECT delete_order FROM platform.personal_table_registry WHERE relname = 'review_task')),
            '改判记录登记进个人层表清单：随删除请求删除、先于复核任务、不进导出包');
DELETE FROM platform.review_task WHERE id = :'T1';
SELECT t.ok(t.rg_count(:'T1') = 0, '删除复核任务时改判记录级联删除');

ROLLBACK;
