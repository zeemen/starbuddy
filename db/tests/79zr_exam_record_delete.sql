-- 0072 考试记录逐条删除（specs/sie-guardian-item-deletion PR 2）。全部合成数据（规则 8）。
-- 学生 S1（c1，账号 a1，家长 gA）、S2（c2，账号 b1，家长 gB）；gC 没有绑定。整个文件在一个事务里，结束回滚。
-- 用 79m 的 t.m_as（以某角色、某账号执行）与 t.m_raise（以洞察服务身份提异议）。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set aS1 '''a1000000-0000-4000-8000-0000000000a1'''
\set aS2 '''b1000000-0000-4000-8000-0000000000b1'''
\set gA '''a0000000-0000-4000-8000-00000000000a'''
\set gB '''b0000000-0000-4000-8000-00000000000b'''
\set gC '''cc000000-0000-4000-8000-0000000000cc'''
\set EX '''d1e20000-0000-4000-8000-000000000e21'''
\set DN '''d1e20000-0000-4000-8000-000000000e22'''
BEGIN;
SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today \gset
CREATE FUNCTION t.zr_score(p_acct uuid, p_student uuid, p_raw numeric) RETURNS uuid LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format(
    'SELECT insight.submit_exam_record(%L, ''aya'', ''monthly'', ''2026-09-20'', 100, %L, NULL, NULL, NULL)::text', p_student, p_raw))::uuid $$;
CREATE FUNCTION t.zr_plan(p_acct uuid, p_student uuid, p_date date, p_type text) RETURNS uuid LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.submit_exam_plan(%L, ''aya'', %L, %L, 100, ''{MATH.FUNC.QUAD.GRAPH}'')::text',
                                                  p_student, p_type, p_date))::uuid $$;
CREATE FUNCTION t.zr_del(p_acct uuid, p_student uuid, p_record uuid) RETURNS text LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.delete_exam_record(%L, %L)::text', p_student, p_record)) $$;
CREATE FUNCTION t.zr_exists(p_record uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM insight.exam_record WHERE id = p_record) $$;

-- ================= 一、签名与权限 =================
SELECT t.ok((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'starbuddy_authz' AND p.proconfig IS NOT NULL
               FROM pg_proc p WHERE p.oid = 'insight.delete_exam_record(uuid, uuid)'::regprocedure),
            '删除函数：SECURITY DEFINER，属主 authz，search_path 固定');
SELECT t.ok(has_function_privilege('starbuddy_bff', 'insight.delete_exam_record(uuid, uuid)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_insight', 'insight.delete_exam_record(uuid, uuid)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_learning', 'insight.delete_exam_record(uuid, uuid)', 'EXECUTE'),
            '删除函数只授 BFF');
SELECT t.ok(NOT has_table_privilege('starbuddy_bff', 'insight.exam_record', 'DELETE')
            AND NOT has_table_privilege('starbuddy_insight', 'insight.exam_record', 'DELETE')
            AND NOT has_table_privilege('starbuddy_bff', 'insight.exam_prediction', 'DELETE')
            AND NOT has_table_privilege('starbuddy_bff', 'insight.exam_reconciliation', 'DELETE'),
            'BFF 与洞察服务没有考试记录、预测、对账卡的 DELETE 权限，只能经删除函数');

-- ================= 二、谁能删 =================
SELECT t.zr_score(:aS1, :S1, 61) AS r_self \gset
SELECT t.zr_score(:gA, :S1, 62) AS r_guard \gset
SELECT t.throws_like(format('SELECT t.zr_del(%L, %L, %L)', :gA, :S1, :'r_self'), 'P0002', 'NOTHING_TO_DELETE',
                     '家长删不了孩子录的成绩（只有录入人能删）');
SELECT t.throws_like(format('SELECT t.zr_del(%L, %L, %L)', :aS1, :S1, :'r_guard'), 'P0002', 'NOTHING_TO_DELETE',
                     '学生删不了家长录的成绩');
SELECT t.throws_like(format('SELECT t.zr_del(%L, %L, %L)', :aS1, :S1, gen_random_uuid()), 'P0002', 'NOTHING_TO_DELETE',
                     '不存在的记录：与别人录的同一个错（不泄露存在性）');
SELECT t.throws_like(format('SELECT t.zr_del(%L, %L, %L)', :aS2, :S2, :'r_self'), 'P0002', 'NOTHING_TO_DELETE',
                     '用自己的学生 ID 删别的学生的记录：同一个错');
SELECT t.throws_like(format('SELECT t.zr_del(%L, %L, %L)', :gB, :S1, :'r_guard'), '42501', 'not allowed', '另一户的家长：42501');
SELECT t.throws_like(format('SELECT t.zr_del(%L, %L, %L)', :gC, :S1, :'r_guard'), '42501', 'not allowed', '没有绑定的家长：42501');
SELECT t.throws_like(format('SELECT t.zr_del(%L, %L, %L)', :aS2, :S1, :'r_self'), '42501', 'not allowed', '别的学生：42501');
SELECT t.throws_like(format('SELECT t.zr_del(%L, %L, %L)', :aS1, gen_random_uuid(), :'r_self'), '42501', 'not allowed',
                     '不存在的学生与无权同一个错');
SELECT t.throws_like(format('SELECT t.zr_del(%L, %L, NULL)', :aS1, :S1), '42501', 'not allowed', '记录 ID 为空：42501');
SELECT t.ok(t.zr_exists(:'r_self') AND t.zr_exists(:'r_guard'), '被拒的删除不动任何记录');

SELECT t.zr_del(:aS1, :S1, :'r_self');
SELECT t.ok(NOT t.zr_exists(:'r_self') AND t.zr_exists(:'r_guard'), '学生删自己录的成绩：物理删除，家长录的那条不动');
SELECT t.throws_like(format('SELECT t.zr_del(%L, %L, %L)', :aS1, :S1, :'r_self'), 'P0002', 'NOTHING_TO_DELETE', '删过的再删：没有可删的');
SELECT t.zr_del(:gA, :S1, :'r_guard');
SELECT t.ok(NOT t.zr_exists(:'r_guard'), '已绑定家长删自己录的成绩');
SELECT t.ok(t.zr_score(:aS1, :S1, 61) IS NOT NULL, '删完同一场考试可以重新录入（不留墓碑）');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM insight.exam_record WHERE id IN (:'r_self', :'r_guard')),
            '库里不留被删记录的任何副本');
-- 第二位家长：临时把 gC 绑定到 S1
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES (:gC, :S1, 'invite');
SELECT t.zr_score(:gA, :S1, 63) AS r_ga \gset
SELECT t.throws_like(format('SELECT t.zr_del(%L, %L, %L)', :gC, :S1, :'r_ga'), 'P0002', 'NOTHING_TO_DELETE',
                     '同一学生的另一位家长删不了 gA 录的成绩（只限录入人本人，不只看身份）');
SELECT t.ok(t.zr_exists(:'r_ga'), '另一位家长的删除不动这条记录');

-- ================= 三、删考试安排：成绩行断开，预测与对账卡级联 =================
INSERT INTO insight.claim_template (template_key, version, target_type, max_visibility, max_ttl, text_template, status, reviewed_by, reviewed_at) VALUES
  ('test.zr.exam', 1, 'exam', '{agent,student,guardian}', '60 days', '合成模板：考试区间', 'approved', 'test-reviewer', now()),
  ('test.zr.node', 1, 'node', '{agent,student,guardian}', '60 days', '合成模板：节点', 'approved', 'test-reviewer', now());
SET LOCAL ROLE starbuddy_insight;
INSERT INTO insight.claim (id, student_id, subject, target_type, target_id, template_key, template_version, confidence, source_type,
                           status, change_reason, visibility, expires_at) VALUES
  (:EX, :S1, 'aya', 'exam', 'midterm', 'test.zr.exam', 1, 0.6, 'objective', 'hypothesis', 'created', '{agent,student,guardian}', now() + interval '30 days'),
  (:DN, :S1, 'aya', 'node', 'MATH.FUNC.QUAD.GRAPH', 'test.zr.node', 1, 0.6, 'objective', 'established', 'created', '{agent,student,guardian}', now() + interval '30 days');
RESET ROLE;
SELECT t.zr_plan(:aS1, :S1, (:'today'::date + 9), 'midterm') AS plan1 \gset
SELECT t.zr_plan(:aS1, :S1, (:'today'::date + 11), 'final') AS plan2 \gset
-- 预测在考前写；成绩与对账卡要等考后。用超级用户关掉守卫、直接造出“已冻结的预测、按安排录的成绩、对账卡”（只为测级联）
ALTER TABLE insight.exam_prediction DISABLE TRIGGER exam_prediction_guard;
ALTER TABLE insight.exam_record DISABLE TRIGGER USER;
ALTER TABLE insight.exam_reconciliation DISABLE TRIGGER exam_reconciliation_guard;
INSERT INTO insight.exam_prediction (student_id, exam_record_id, claim_id, interval_low, interval_high, basis, evidence_ids, algorithm_version, frozen_at)
SELECT :S1, p, :EX, 60, 80, '{"nodes": 2}', '{e1000000-0000-4000-8000-000000000001}', 'sie-predict@0.1.0', now()
  FROM unnest(ARRAY[:'plan1'::uuid, :'plan2'::uuid]) p;
INSERT INTO insight.exam_record (student_id, subject, exam_type, exam_date, full_score, raw_score, scope_node_ids, plan_record_id,
                                 entered_by_role, entered_by_account_id, source_type)
VALUES (:S1, 'aya', 'midterm', :'today'::date + 9, 100, 70, '{MATH.FUNC.QUAD.GRAPH}', :'plan1', 'guardian', :gA, 'guardian'),
       (:S1, 'aya', 'final', :'today'::date + 11, 100, 72, '{MATH.FUNC.QUAD.GRAPH}', :'plan2', 'self', :aS1, 'self');
SELECT id AS score1 FROM insight.exam_record WHERE plan_record_id = :'plan1' \gset
SELECT id AS score2 FROM insight.exam_record WHERE plan_record_id = :'plan2' \gset
INSERT INTO insight.exam_reconciliation (student_id, prediction_id, exam_record_id, in_interval, adjustments, audience, sentences, algorithm_version)
SELECT :S1, p.id, CASE p.exam_record_id WHEN :'plan1'::uuid THEN :'score1'::uuid ELSE :'score2'::uuid END, true, '{none}', '{student,guardian}',
       jsonb_build_array(jsonb_build_object('claim_id', :DN, 'template_key', 'test.zr.node')), 'sie-reconcile@0.1.0'
  FROM insight.exam_prediction p WHERE p.exam_record_id IN (:'plan1', :'plan2');
ALTER TABLE insight.exam_prediction ENABLE TRIGGER exam_prediction_guard;
ALTER TABLE insight.exam_record ENABLE TRIGGER USER;
ALTER TABLE insight.exam_reconciliation ENABLE TRIGGER exam_reconciliation_guard;
SELECT t.ok((SELECT count(*) FROM insight.exam_reconciliation WHERE exam_record_id IN (:'score1', :'score2')) = 2, '起点：两场考试各有预测、成绩与对账卡');

-- 学生删自己录的安排 1；成绩 1 是家长录的
SELECT t.zr_del(:aS1, :S1, :'plan1');
SELECT t.ok(NOT t.zr_exists(:'plan1'), '考试安排已删除');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM insight.exam_prediction WHERE exam_record_id = :'plan1'), '预测随安排级联删除');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM insight.exam_reconciliation WHERE exam_record_id = :'score1'), '对账卡随预测级联删除');
SELECT t.ok((SELECT plan_record_id IS NULL AND raw_score = 70 AND entered_by_role = 'guardian' AND entered_by_account_id = :gA::uuid
               AND superseded_at IS NULL FROM insight.exam_record WHERE id = :'score1'),
            '家长录的成绩保留，只断开与安排的关联，其余不变（删自己录的不受对方录的成绩阻挡）');

-- ================= 四、守卫只认删除函数 =================
SELECT t.throws_like(format('DELETE FROM insight.exam_record WHERE id = %L', :'plan2'), '42501', '只追加',
                     '超级用户直接删考试记录：守卫拒绝（不是整档删除，也没经删除函数）');
SELECT t.throws_like(format($$SELECT set_config('starbuddy.report_delete', 'exam_record:%s:%s', true);
                              DELETE FROM insight.exam_record WHERE id = %L$$, :S1, :'plan2', :'plan2'), '42501', '只追加',
                     '自己设了放行参数，但当前角色不是删除函数的属主：仍然拒绝');
SELECT t.throws_like(format($$SELECT set_config('starbuddy.report_delete', 'exam_record:%s:%s', true);
                              DELETE FROM insight.exam_prediction WHERE exam_record_id = %L$$, :S2, :'plan2', :'plan2'),
                     '42501', '预测只随删除请求删除', '放行参数里的学生不是这条预测的学生：预测守卫不放行');
SELECT t.throws_like(format($$SELECT set_config('starbuddy.report_delete', 'exam_record:%s:%s', true);
                              DELETE FROM insight.exam_reconciliation WHERE student_id = %L$$, :S2, gen_random_uuid(), :S1),
                     '42501', '对账卡只随删除请求删除', '放行参数里的学生不对：对账卡守卫不放行');
SELECT set_config('starbuddy.report_delete', '', true);
SELECT t.ok((SELECT count(*) FROM insight.exam_reconciliation WHERE exam_record_id = :'score2') = 1
            AND EXISTS (SELECT 1 FROM insight.exam_prediction WHERE exam_record_id = :'plan2'), '以上被拒的删除没动预测与对账卡');
-- 以删除函数的属主身份、带着放行参数执行一条 SQL（子事务里，出错随之回滚）
CREATE FUNCTION t.zr_as_authz(p_setting text, p_sql text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('starbuddy.report_delete', p_setting, true);
  SET LOCAL ROLE starbuddy_authz;
  EXECUTE p_sql;
  RESET ROLE;
  PERFORM set_config('starbuddy.report_delete', '', true);
END $$;
SELECT t.zr_score(:aS1, :S1, 55) AS r_other \gset
SELECT t.throws_like(format('SELECT t.zr_as_authz(%L, %L)', 'exam_record:' || :S1 || ':' || :'plan2',
                            format('UPDATE insight.exam_record SET raw_score = 0 WHERE id = %L', :'r_other')),
                     '42501', '只能把当前行标为已被替换', '删除函数的属主带着放行参数也改不了成绩（只放行断开关联）');
SELECT t.throws_like(format('SELECT t.zr_as_authz(%L, %L)', 'exam_record:' || :S1 || ':' || :'r_other',
                            format('UPDATE insight.exam_record SET plan_record_id = NULL WHERE id = %L', :'score2')),
                     '42501', '只能把当前行标为已被替换', '放行参数指向的不是这条成绩挂的安排：断不开');
SELECT t.throws_like(format('SELECT t.zr_as_authz(%L, %L)', 'exam_record:' || :S1 || ':' || :'plan2',
                            format('UPDATE insight.exam_record SET plan_record_id = NULL, raw_score = 0 WHERE id = %L', :'score2')),
                     '42501', '只能把当前行标为已被替换', '断开关联时顺带改成绩：拒绝（只放行把 plan_record_id 置空）');
SELECT t.ok((SELECT plan_record_id = :'plan2'::uuid AND raw_score = 72 FROM insight.exam_record WHERE id = :'score2'), '成绩 2 仍挂着安排 2、成绩不变');
SELECT t.throws_like(format('SELECT t.zr_as_authz(%L, %L)', 'exam_record:' || :S1 || ':' || :'plan2',
                            format('DELETE FROM insight.exam_record WHERE id = %L', :'r_other')),
                     '42501', '只追加', '放行参数指向另一条记录：删不了这条');
SELECT t.throws_like(format('SELECT t.zr_as_authz(%L, %L)', 'exam_record:' || :S2 || ':' || :'r_other',
                            format('DELETE FROM insight.exam_record WHERE id = %L', :'r_other')),
                     '42501', '只追加', '放行参数里的学生不对：删不了');
SELECT t.ok(t.zr_exists(:'r_other') AND (SELECT raw_score = 55 FROM insight.exam_record WHERE id = :'r_other'), '以上都没动这条记录');
-- 对照：放行参数完全对上时，同样的调用方式确实能删（证明上面几条是被守卫按内容拒绝，而不是参数拼错）
SELECT t.zr_as_authz('exam_record:' || :S1 || ':' || :'r_other', format('DELETE FROM insight.exam_record WHERE id = %L', :'r_other'));
SELECT t.ok(NOT t.zr_exists(:'r_other'), '对照：放行参数对上的那条记录能删');

-- 学生删自己录的成绩 2：对账卡随成绩级联，预测与安排不动
SELECT t.zr_del(:aS1, :S1, :'score2');
SELECT t.ok(NOT t.zr_exists(:'score2') AND t.zr_exists(:'plan2'), '删成绩：安排不动');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM insight.exam_reconciliation WHERE exam_record_id = :'score2')
            AND EXISTS (SELECT 1 FROM insight.exam_prediction WHERE exam_record_id = :'plan2'),
            '删成绩：对账卡级联删除，预测不动');

-- ================= 五、被“数据有误”异议指着的记录 =================
SELECT t.zr_score(:gA, :S1, 40) AS r_disp \gset
SELECT t.m_raise(:DN, 'data_error', :gA, NULL, 'exam_record', :'r_disp') AS dd \gset
SET LOCAL ROLE starbuddy_insight;
UPDATE insight.claim SET status = 'withdrawn', change_reason = 'fact_corrected' WHERE id = :DN;
RESET ROLE;
CREATE FUNCTION t.zr_close(p_id uuid) RETURNS text LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_insight', NULL, format(
    'UPDATE insight.dispute SET status = ''fact_corrected'', result_note_code = ''fact_corrected'' WHERE id = %L RETURNING id::text', p_id)) $$;
SELECT t.throws_like(format('SELECT t.zr_close(%L)', :'dd'),
                     '23514', '还没有更正行', '记录还在、也没被替换：不能以事实更正结案');
SELECT t.zr_del(:gA, :S1, :'r_disp');
SELECT t.ok((SELECT status = 'verifying' FROM insight.dispute WHERE id = :'dd'), '删除本身不动异议（结案由洞察服务做）');
SELECT t.ok(t.zr_close(:'dd') = :'dd', '录入人删掉了这条记录、判断已撤回：异议可以按事实已更正结案');

ROLLBACK;
