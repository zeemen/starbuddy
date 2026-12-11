-- 0073 建档视图列出可逐条删除的考试记录（specs/sie-guardian-item-deletion PR 3-1）。全部合成数据（规则 8）。
-- 学生 S1（c1，账号 a1，家长 gA；本文件临时把 gC 也绑到 S1）、S2（c2，账号 b1，家长 gB）。整个文件在一个事务里，结束回滚。
-- 用 79m 的 t.m_as（以某角色、某账号执行）。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set aS1 '''a1000000-0000-4000-8000-0000000000a1'''
\set aS2 '''b1000000-0000-4000-8000-0000000000b1'''
\set gA '''a0000000-0000-4000-8000-00000000000a'''
\set gB '''b0000000-0000-4000-8000-00000000000b'''
\set gC '''cc000000-0000-4000-8000-0000000000cc'''
BEGIN;
SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today \gset
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES (:gC, :S1, 'invite');
CREATE FUNCTION t.zs_view(p_acct uuid, p_student uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.onboarding_view(%L)::text', p_student))::jsonb $$;
CREATE FUNCTION t.zs_score(p_acct uuid, p_student uuid, p_raw numeric) RETURNS uuid LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format(
    'SELECT insight.submit_exam_record(%L, ''aya'', ''monthly'', ''2026-09-20'', 100, %L, NULL, NULL, NULL)::text', p_student, p_raw))::uuid $$;
CREATE FUNCTION t.zs_plan(p_acct uuid, p_student uuid, p_date date, p_type text) RETURNS uuid LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.submit_exam_plan(%L, ''aya'', %L, %L, 100, ''{MATH.FUNC.QUAD.GRAPH}'')::text',
                                                  p_student, p_type, p_date))::uuid $$;
CREATE FUNCTION t.zs_del(p_acct uuid, p_student uuid, p_record uuid) RETURNS text LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.delete_exam_record(%L, %L)::text', p_student, p_record)) $$;
-- 视图里某一组（exams / exam_plans）中某条记录的 mine；不在列表里为 NULL
CREATE FUNCTION t.zs_mine(p_view jsonb, p_key text, p_record uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT (x ->> 'mine')::boolean FROM jsonb_array_elements(p_view -> p_key) x WHERE x ->> 'id' = p_record::text $$;

-- 各方录一条成绩、一场安排（S1）；S2 也录一条，验证不串户
SELECT t.zs_score(:aS1, :S1, 61) AS sc_self \gset
SELECT t.zs_score(:gA, :S1, 62) AS sc_ga \gset
SELECT t.zs_score(:gC, :S1, 63) AS sc_gc \gset
SELECT t.zs_plan(:aS1, :S1, (:'today'::date + 20), 'midterm') AS pl_self \gset
SELECT t.zs_plan(:gA, :S1, (:'today'::date + 30), 'final') AS pl_ga \gset
SELECT t.zs_score(:aS2, :S2, 70) AS sc_s2 \gset
SELECT t.zs_plan(:aS2, :S2, (:'today'::date + 20), 'midterm') AS pl_s2 \gset

-- ================= 一、学生本人 =================
SELECT t.zs_view(:aS1, :S1) AS v_self \gset
SELECT t.ok(t.zs_mine(:'v_self', 'exams', :'sc_self') IS TRUE AND t.zs_mine(:'v_self', 'exam_plans', :'pl_self') IS TRUE,
            '学生看到自己录的成绩与安排，都标 mine');
SELECT t.ok(t.zs_mine(:'v_self', 'exams', :'sc_ga') IS NULL AND t.zs_mine(:'v_self', 'exams', :'sc_gc') IS NULL
            AND t.zs_mine(:'v_self', 'exam_plans', :'pl_ga') IS NULL,
            '学生看不到家长录的成绩与安排（可见范围与 0069 的 exams 相同）');
SELECT t.ok((SELECT bool_and((x ->> 'mine')::boolean) FROM jsonb_array_elements((:'v_self'::jsonb -> 'exams') || (:'v_self'::jsonb -> 'exam_plans')) x)
            AND t.zs_mine(:'v_self', 'exams', :'sc_s2') IS NULL AND t.zs_mine(:'v_self', 'exam_plans', :'pl_s2') IS NULL,
            '学生视图里每条都是自己录的（mine 全为 true），不含别的学生的');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(:'v_self'::jsonb -> 'exams') x WHERE x ->> 'id' = :'pl_self'),
            '安排不出现在 exams 里（exams 仍只列有成绩的行，0069 的 raw_score 必填不变）');
SELECT t.ok(t.zs_mine(:'v_self', 'exam_plans', :'sc_self') IS NULL, '成绩不出现在 exam_plans 里');

-- ================= 二、家长：看到全部，mine 区分“我 / 孩子 / 另一位家长” =================
SELECT t.zs_view(:gA, :S1) AS v_ga \gset
SELECT t.ok(t.zs_mine(:'v_ga', 'exams', :'sc_ga') IS TRUE AND t.zs_mine(:'v_ga', 'exams', :'sc_self') IS FALSE
            AND t.zs_mine(:'v_ga', 'exams', :'sc_gc') IS FALSE,
            '家长 gA：自己录的成绩 mine = true，孩子录的与另一位家长录的 mine = false');
SELECT t.ok(t.zs_mine(:'v_ga', 'exam_plans', :'pl_ga') IS TRUE AND t.zs_mine(:'v_ga', 'exam_plans', :'pl_self') IS FALSE,
            '家长 gA：安排同样标 mine');
SELECT t.zs_view(:gC, :S1) AS v_gc \gset
SELECT t.ok(t.zs_mine(:'v_gc', 'exams', :'sc_gc') IS TRUE AND t.zs_mine(:'v_gc', 'exams', :'sc_ga') IS FALSE
            AND t.zs_mine(:'v_gc', 'exam_plans', :'pl_ga') IS FALSE,
            '第二位家长 gC：只有自己录的标 mine（两位家长录的不再都只显示为 guardian）');
SELECT t.ok((SELECT bool_and(x ->> 'entered_by_role' = 'guardian') FROM jsonb_array_elements(:'v_gc'::jsonb -> 'exams') x
              WHERE x ->> 'id' IN (:'sc_ga', :'sc_gc')),
            '录入方仍只给 self / guardian');
SELECT t.ok(position(:gA IN :'v_gc') = 0 AND position(:gC IN :'v_ga') = 0 AND position(:aS1 IN :'v_ga') = 0
            AND position('entered_by_account_id' IN :'v_ga') = 0,
            '视图不出现任何录入人账号 ID（mine 只给真假）');
SELECT t.ok((SELECT bool_and(NOT (x ? 'raw_score') AND NOT (x ? 'scope_node_ids') AND NOT (x ? 'rank_band')
                             AND (x ?& ARRAY['id', 'subject', 'exam_type', 'exam_date', 'full_score', 'entered_by_role', 'mine']))
               FROM jsonb_array_elements(:'v_ga'::jsonb -> 'exam_plans') x),
            '安排只给 id、科目、类型、日期、满分、录入方、mine（不给范围节点）');
SELECT t.ok(t.zs_mine(:'v_ga', 'exams', :'sc_s2') IS NULL AND t.zs_mine(:'v_ga', 'exam_plans', :'pl_s2') IS NULL,
            '家长看不到别的学生的记录');
SELECT t.ok(t.zs_view(:gB, :S1) IS NULL AND t.zs_view(:aS2, :S1) IS NULL, '另一户家长、别的学生：视图为 NULL（同 0022）');

-- ================= 三、mine 与删除函数一致：标 mine 的能删，不标的删不了 =================
SELECT t.throws_like(format('SELECT t.zs_del(%L, %L, %L)', :gA, :S1, :'sc_self'), 'P0002', 'NOTHING_TO_DELETE',
                     'gA 视图里 mine = false 的（孩子录的成绩）删不了');
SELECT t.throws_like(format('SELECT t.zs_del(%L, %L, %L)', :gA, :S1, :'sc_gc'), 'P0002', 'NOTHING_TO_DELETE',
                     'gA 视图里 mine = false 的（另一位家长录的成绩）删不了');
SELECT t.throws_like(format('SELECT t.zs_del(%L, %L, %L)', :gA, :S1, :'pl_self'), 'P0002', 'NOTHING_TO_DELETE',
                     'gA 视图里 mine = false 的（孩子录的安排）删不了');
SELECT t.m_as('starbuddy_bff', :gA, format('SELECT insight.delete_exam_record(%L, %L)::text', :S1, :'pl_ga'));
SELECT t.m_as('starbuddy_bff', :gA, format('SELECT insight.delete_exam_record(%L, %L)::text', :S1, :'sc_ga'));
SELECT t.zs_view(:gA, :S1) AS v_ga2 \gset
SELECT t.ok(t.zs_mine(:'v_ga2', 'exam_plans', :'pl_ga') IS NULL AND t.zs_mine(:'v_ga2', 'exams', :'sc_ga') IS NULL
            AND t.zs_mine(:'v_ga2', 'exams', :'sc_self') IS FALSE AND t.zs_mine(:'v_ga2', 'exam_plans', :'pl_self') IS FALSE,
            'mine = true 的两条都删掉了，视图不再列出；其余不动');
SELECT t.m_as('starbuddy_bff', :aS1, format('SELECT insight.delete_exam_record(%L, %L)::text', :S1, :'pl_self'));
SELECT t.ok(t.zs_mine(t.zs_view(:aS1, :S1), 'exam_plans', :'pl_self') IS NULL, '学生删掉自己的安排后，安排列表里不再有它');

ROLLBACK;
