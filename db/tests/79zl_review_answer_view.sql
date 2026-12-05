-- 0065 复核人单条查看作答原文 platform.review_task_answer 与查看审计 platform.review_answer_view
-- （specs/review-answer-view/spec.md 第八节库测试：本人领取的判分任务才返回原文并记审计；其余一律报错、不记审计；
-- 非教研身份调不了；审核台身份不能直接读写审计表与证据表；审计随复核任务删除；选择题只给选项）。
-- 全部合成数据（规则 8）：学生 c1（10 号夹具，作答 a7 → 证据 e1 “2(x-1)”）；staff 5f（在用，10 号夹具）、5e（在用，76 建）、
-- 5d（已停用，79b 建）。其余证据、作答、判分与复核任务在本文件里写。删除请求的覆盖（审计行随删除请求删除、回执计数）在 79q。
-- 整个文件在一个事务里，结束回滚。
\set sf '''5f000000-0000-4000-8000-00000000005f'''
\set se '''5e000000-0000-4000-8000-00000000005e'''
\set sdis '''5d000000-0000-4000-8000-00000000005d'''
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set G1 '''f0650000-0000-4000-8000-000000000001'''
\set G2 '''f0650000-0000-4000-8000-000000000002'''
\set G3 '''f0650000-0000-4000-8000-000000000003'''
\set A2 '''f0650000-0000-4000-8000-0000000000a2'''
\set A3 '''f0650000-0000-4000-8000-0000000000a3'''
\set E2 '''f0650000-0000-4000-8000-0000000000e2'''
\set T4 '''f0650000-0000-4000-8000-000000000104'''
BEGIN;

-- 以某个应用角色执行一句（不设账号）
CREATE FUNCTION t.av_role(p_role text, p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_prev text := current_user; v_out text;
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', p_role);
  EXECUTE p_sql INTO v_out;
  EXECUTE format('SET LOCAL ROLE %I', v_prev);
  RETURN v_out;
END $$;
-- 以 staff 身份查看作答原文
CREATE FUNCTION t.av_answer(p_staff uuid, p_task uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT t.as_staff(p_staff, format('SELECT platform.review_task_answer(%L)::text', p_task))::jsonb $$;
CREATE FUNCTION t.av_count(p_task uuid) RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM platform.review_answer_view WHERE review_task_id = p_task $$;
GRANT EXECUTE ON FUNCTION t.av_role(text, text), t.av_answer(uuid, uuid), t.av_count(uuid) TO PUBLIC;

-- ================= 夹具：学习服务写判分与复核任务 =================
SET ROLE starbuddy_learning;
-- 选择题作答：证据 E2（response_choice）→ 作答 A2；没有作答证据的作答 A3（0004 没有这条外键）
INSERT INTO platform.evidence_event (evidence_id, occurred_at, student_id, subject, kind, item_id, skill_local_id, admission, payload,
  source_method, request_id, request_idempotency_key)
VALUES (:E2, '2026-10-10 11:30:00+00', :S1, 'aya', 'response_choice', 'synthetic-0301-07', 'K-QF-0301', 'admitted', '{"choice": "B"}',
        'grade', gen_random_uuid(), 'synthetic-0065-choice-0001');
INSERT INTO platform.attempt (attempt_id, occurred_at, student_id, subject, item_id, response_evidence_id, request_idempotency_key) VALUES
  (:A2, '2026-10-10 11:30:00+00', :S1, 'aya', 'synthetic-0301-07', :E2, 'synthetic-0065-choice-0001'),
  (:A3, '2026-10-11 11:30:00+00', :S1, 'aya', 'synthetic-0301-07', gen_random_uuid(), 'synthetic-0065-missing-0001');
INSERT INTO platform.grade_result (id, student_id, subject, attempt_id, attempt_occurred_at, verdict, rubric_version, score_total,
  max_total, calibrated, confidence, source_version, model_version, human_review_required, review_reasons, semantics, evidence_ids,
  source_request_id)
SELECT g, :S1, 'aya', a, at, 'partial', 'aya-symbolic-ts@0.1.0', 1, 2, true, 0.9, 'rubric:aya-symbolic-ts@0.1.0',
       'algo:aya-symbolic-ts@0.1.0', true, '{student_appeal}', 'formal', ARRAY[e], gen_random_uuid()
  FROM (VALUES (:G1::uuid, 'a7000000-0000-4000-8000-0000000000a7'::uuid, '2026-10-08 11:30:00+00'::timestamptz, 'e1000000-0000-4000-8000-000000000001'::uuid),
               (:G2::uuid, :A2::uuid, '2026-10-10 11:30:00+00'::timestamptz, :E2::uuid),
               (:G3::uuid, :A3::uuid, '2026-10-11 11:30:00+00'::timestamptz, :E2::uuid)) v(g, a, at, e);
INSERT INTO platform.review_task (subject, student_id, source_kind, source_id, reasons) VALUES
  ('aya', :S1, 'grade_result', :G1, '{student_appeal}'),
  ('aya', :S1, 'grade_result', :G2, '{student_appeal}'),
  ('aya', :S1, 'grade_result', :G3, '{student_appeal}');
RESET ROLE;
SELECT max(id::text) FILTER (WHERE source_id = :G1) AS "T1", max(id::text) FILTER (WHERE source_id = :G2) AS "T2",
       max(id::text) FILTER (WHERE source_id = :G3) AS "T3"
  FROM platform.review_task WHERE source_kind = 'grade_result' AND source_id IN (:G1, :G2, :G3) \gset
-- 来源不是判分的复核任务（观测的抽检；学习服务没有入口，以超级用户写）
INSERT INTO platform.review_task (id, subject, student_id, source_kind, source_id, reasons)
SELECT :T4, 'aya', :S1, 'skill_observation', o.id, '{spot_check}' FROM platform.skill_observation o WHERE o.student_id = :S1 LIMIT 1;

-- ================= 授权：本人领取、尚未结案的判分任务 =================
SELECT t.throws_like(format('SELECT t.av_answer(%L, %L)', :sf, :'T1'), '23514', '只能查看自己领取',
                     '未领取（open）的任务看不到原文');
SELECT t.ok(t.av_count(:'T1') = 0, '未领取时被拒，不记审计');

SELECT t.as_staff(:sf, format('SELECT platform.take_review_task(%L)::text', :'T1'));
SELECT t.ok(t.av_answer(:sf, :'T1') = jsonb_build_object('task_id', :'T1', 'subject', 'aya', 'item_id', 'synthetic-0301-07',
                                                     'answered_at', '2026-10-08T11:30:00+00:00'::timestamptz, 'kind', 'response_text',
                                                     'text', '2(x-1)', 'choice', NULL),
            '本人领取的判分任务：返回学科、题目 ID、作答时间、证据类型与原文');
SELECT t.ok(t.av_count(:'T1') = 1
            AND (SELECT staff_account = :sf::uuid AND viewed_at = now() FROM platform.review_answer_view WHERE review_task_id = :'T1'),
            '查看一次，同一事务写一行审计（谁、哪条任务、什么时候）');
SELECT t.ok(position(:S1 IN t.av_answer(:sf, :'T1')::text) = 0 AND position(replace(:S1, '-', '') IN t.av_answer(:sf, :'T1')::text) = 0
            AND NOT (t.av_answer(:sf, :'T1') ?| ARRAY['student_id', 'student_ref', 'evidence_id', 'attempt_id']),
            '返回里没有学生 ID、学生指针、证据与作答 ID');
SELECT t.ok(t.av_count(:'T1') = 4, '每次查看都记一行（再看三次，共四行）');

SELECT t.throws_like(format('SELECT t.av_answer(%L, %L)', :se, :'T1'), '23514', '只能查看自己领取', '别人领取的任务看不到原文');
SELECT t.throws(format('SELECT t.av_answer(%L, %L)', :sdis, :'T1'), '42501', '已停用的 staff 看不到原文');
SELECT t.throws_like(format('SELECT t.av_answer(%L, %L)', :sf, gen_random_uuid()), 'P0002', '复核任务不存在', '不存在的任务');
SELECT t.throws(format('SELECT t.as_staff(%L, ''SELECT platform.review_task_answer(NULL)::text'')', :sf), '22023', '任务为空');
SELECT t.ok(t.av_count(:'T1') = 4 AND (SELECT count(*) FROM platform.review_answer_view) = 4, '被拒的调用都不记审计');

-- 来源不是判分
SELECT t.as_staff(:sf, format('SELECT platform.take_review_task(%L)::text', :T4));
SELECT t.throws_like(format('SELECT t.av_answer(%L, %L)', :sf, :T4), '23514', '只有判分复核任务', '观测、错因、画像异议任务没有作答原文可看');
SELECT t.ok(t.av_count(:T4) = 0, '来源不是判分：不记审计');

-- 选择题：只给选项
SELECT t.as_staff(:sf, format('SELECT platform.take_review_task(%L)::text', :'T2'));
SELECT t.ok(t.av_answer(:sf, :'T2') ->> 'kind' = 'response_choice' AND t.av_answer(:sf, :'T2') -> 'choice' = '"B"'::jsonb
            AND t.av_answer(:sf, :'T2') -> 'text' = 'null'::jsonb,
            '选择题作答只返回选项');

-- 作答证据不存在：报错、不记审计
SELECT t.as_staff(:sf, format('SELECT platform.take_review_task(%L)::text', :'T3'));
SELECT t.throws_like(format('SELECT t.av_answer(%L, %L)', :sf, :'T3'), 'P0002', '没有可查看的作答原文', '作答证据不存在');
SELECT t.ok(t.av_count(:'T3') = 0, '没有原文：不记审计');

-- 放回、结案之后都看不到
SELECT t.as_staff(:sf, format('SELECT platform.release_review_task(%L)::text', :'T2'));
SELECT t.throws_like(format('SELECT t.av_answer(%L, %L)', :sf, :'T2'), '23514', '只能查看自己领取', '放回之后看不到原文');
SELECT t.as_staff(:sf, format('SELECT platform.resolve_review_task(%L, ''upheld'')::text', :'T1'));
SELECT t.throws_like(format('SELECT t.av_answer(%L, %L)', :sf, :'T1'), '23514', '只能查看自己领取', '结案之后看不到原文');
SELECT t.ok(t.av_count(:'T1') = 4, '结案后被拒，审计不增加');

-- ================= 权限：只有审核台身份能调；审核台身份不能直接读写审计表与证据 =================
SELECT t.ok(NOT has_function_privilege(r, 'platform.review_task_answer(uuid)', 'EXECUTE'), format('%s 调不了查看作答原文', r))
  FROM unnest(ARRAY['starbuddy_learning', 'starbuddy_insight', 'starbuddy_bff', 'starbuddy_scheduler', 'starbuddy_kge']) r;
SELECT t.ok(has_function_privilege('starbuddy_review', 'platform.review_task_answer(uuid)', 'EXECUTE'), '审核台身份能调查看作答原文');
SELECT t.ok((SELECT p.prosecdef AND p.provolatile = 'v' AND pg_get_userbyid(p.proowner) = 'starbuddy_authz'
                    AND p.proconfig = ARRAY['search_path=pg_catalog, platform, pg_temp']
               FROM pg_proc p WHERE p.oid = 'platform.review_task_answer(uuid)'::regprocedure),
            '查看函数：SECURITY DEFINER、VOLATILE、属主 authz、search_path 固定且以 pg_temp 结尾');
SELECT t.throws(format('SELECT t.as_staff(%L, ''SELECT count(*)::text FROM platform.review_answer_view'')', :sf), '42501', '审核台身份不能读审计表');
SELECT t.throws(format('SELECT t.as_staff(%L, %L)', :sf,
                       format('INSERT INTO platform.review_answer_view (review_task_id, staff_account) VALUES (%L, %L) RETURNING id::text', :'T2', :sf)),
                '42501', '审核台身份不能直接写审计（只能经查看函数）');
SELECT t.throws(format('SELECT t.as_staff(%L, ''DELETE FROM platform.review_answer_view RETURNING id::text'')', :sf), '42501', '审核台身份不能删审计');
SELECT t.throws(format('SELECT t.as_staff(%L, ''SELECT count(*)::text FROM platform.evidence_event'')', :sf), '42501', '审核台身份不能直接读证据表');
SELECT t.ok(NOT has_table_privilege(r, 'platform.review_answer_view', p), format('%s 没有审计表的 %s', r, p))
  FROM unnest(ARRAY['starbuddy_learning', 'starbuddy_insight', 'starbuddy_bff', 'starbuddy_scheduler', 'starbuddy_review']) r,
       unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p;
SELECT t.ok(NOT has_table_privilege('starbuddy_authz', 'platform.review_answer_view', 'UPDATE')
            AND NOT has_table_privilege('starbuddy_authz', 'platform.review_answer_view', 'DELETE')
            AND NOT has_table_privilege('starbuddy_authz', 'platform.review_answer_view', 'SELECT'),
            '函数属主只能插入审计，不能改、删、读整表');
SELECT t.ok(has_column_privilege('starbuddy_authz', 'platform.review_answer_view', c, 'SELECT') = (c IN ('review_task_id', 'staff_account')),
            format('函数属主对审计 %s 列的读权限：只读任务与教研账号（0066 改判结案核对本人看过原文）', c))
  FROM unnest(ARRAY['id', 'review_task_id', 'staff_account', 'viewed_at']) c;
SELECT t.ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'platform.review_answer_view'::regclass)
            AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'platform.review_answer_view'::regclass),
            '审计表 RLS 打开并强制，没有策略');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'platform' AND table_name = 'review_answer_view'
                         AND column_name NOT IN ('id', 'review_task_id', 'staff_account', 'viewed_at')),
            '审计表只有四列：不存原文、不存学生 ID');

-- ================= 删除：清单登记；审计随复核任务删除 =================
SELECT t.ok(EXISTS (SELECT 1 FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'review_answer_view'
                      AND strategy = 'delete' AND erase_scope = 'evidence' AND export_topic IS NULL
                      AND delete_order < (SELECT delete_order FROM platform.personal_table_registry WHERE relname = 'review_task')),
            '审计表登记进个人层表清单：随删除请求删除、先于复核任务、不进导出包');
DELETE FROM platform.review_task WHERE id = :'T1';
SELECT t.ok(t.av_count(:'T1') = 0, '删除复核任务时审计行级联删除');

ROLLBACK;
