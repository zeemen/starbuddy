-- 0078 读一场考试安排的范围节点（specs/sie-exam-scope PR 3b）。全部合成数据（规则 8）。
-- 学生 S1（c1，账号 a1，家长 gA）、S2（c2，账号 b1，家长 gB）；gC 没有绑定。整个文件在一个事务里，结束回滚。
-- 跑到这里时数学已发布合成地图 0.2.0（知识点 MATH.ALG.T.*，见 79zv）。用 79m 的 t.m_as（以某角色、某账号执行）。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set aS1 '''a1000000-0000-4000-8000-0000000000a1'''
\set aS2 '''b1000000-0000-4000-8000-0000000000b1'''
\set gA '''a0000000-0000-4000-8000-00000000000a'''
\set gB '''b0000000-0000-4000-8000-00000000000b'''
\set gC '''cc000000-0000-4000-8000-0000000000cc'''
BEGIN;
CREATE FUNCTION t.zw_plan(p_acct uuid, p_student uuid, p_days integer, p_nodes text[]) RETURNS uuid LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.submit_exam_plan(%L, ''aya'', ''midterm'', %L, 100, %L)::text',
    p_student, (now() AT TIME ZONE 'Asia/Shanghai')::date + p_days, p_nodes))::uuid $$;
CREATE FUNCTION t.zw_read(p_acct uuid, p_student uuid, p_plan uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.exam_plan_scope(%L, %L)::text', p_student, p_plan))::jsonb $$;

-- ================= 一、签名与权限 =================
SELECT t.ok((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'starbuddy_authz' AND p.proconfig IS NOT NULL AND p.provolatile = 's'
               FROM pg_proc p WHERE p.oid = 'insight.exam_plan_scope(uuid, uuid)'::regprocedure),
            '读范围函数：SECURITY DEFINER、STABLE，属主 authz，search_path 固定');
SELECT t.ok(has_function_privilege('starbuddy_bff', 'insight.exam_plan_scope(uuid, uuid)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_insight', 'insight.exam_plan_scope(uuid, uuid)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_learning', 'insight.exam_plan_scope(uuid, uuid)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_scheduler', 'insight.exam_plan_scope(uuid, uuid)', 'EXECUTE'),
            '读范围函数只授 BFF');
SELECT t.ok(NOT has_table_privilege('starbuddy_bff', 'insight.exam_record', 'SELECT'),
            'BFF 仍然没有考试记录的表读权限，只能经函数');

-- ================= 二、读到什么 =================
SELECT t.zw_plan(:aS1, :S1, 50, ARRAY['MATH.ALG.T.X', 'MATH.ALG.T.Y']) AS self_plan \gset
SELECT t.zw_plan(:gA, :S1, 51, ARRAY['MATH.ALG.T.Z']) AS guardian_plan \gset
SELECT t.zw_plan(:aS2, :S2, 52, ARRAY['MATH.ALG.T.X']) AS other_plan \gset
SELECT t.zw_plan(:gA, :S1, 53, ARRAY['MATH.ALG.T.M']) AS guardian_plan2 \gset

SELECT t.ok(t.zw_read(:aS1, :S1, :'self_plan') = '{"subject": "aya", "scope_node_ids": ["MATH.ALG.T.X", "MATH.ALG.T.Y"]}'::jsonb,
            '学生读自己录的安排：只有学科与范围节点（按录入顺序），没有录入人、录入方与时间');
SELECT t.ok(t.zw_read(:gA, :S1, :'self_plan') = t.zw_read(:aS1, :S1, :'self_plan'),
            '家长读孩子录的安排：与学生读到的相同');
SELECT t.ok(t.zw_read(:gA, :S1, :'guardian_plan') = '{"subject": "aya", "scope_node_ids": ["MATH.ALG.T.Z"]}'::jsonb,
            '家长读自己录的安排');

-- ================= 三、谁读不到（一律 NULL，分不出是哪一种） =================
SELECT t.ok(t.zw_read(:aS1, :S1, :'guardian_plan') IS NULL,
            '学生读家长录的安排：NULL（与 0073 exam_plans 同一口径，2026-12-13 用户确认）');
SELECT t.ok(t.zw_read(:gB, :S1, :'self_plan') IS NULL AND t.zw_read(:gC, :S1, :'self_plan') IS NULL,
            '别家家长、没有绑定的家长：NULL');
SELECT t.ok(t.zw_read(:aS2, :S1, :'self_plan') IS NULL, '别的学生读：NULL');
SELECT t.ok(t.zw_read(:aS1, :S1, :'other_plan') IS NULL AND t.zw_read(:gA, :S1, :'other_plan') IS NULL,
            '别的学生的安排配本学生 ID：NULL（安排须属于该学生）');
SELECT t.ok(t.zw_read(:aS1, :S1, gen_random_uuid()) IS NULL AND t.zw_read(:aS1, :S1, NULL) IS NULL,
            '不存在的安排、空安排 ID：NULL');
SELECT t.ok(t.zw_read(:aS1, gen_random_uuid(), :'self_plan') IS NULL, '不存在的学生：NULL');

-- 成绩行不返回：按安排录成绩后，读成绩行 ID 为 NULL，读安排照旧
SELECT t.m_as('starbuddy_bff', :aS1, format('SELECT insight.submit_exam_score(%L, %L, 80)::text', :S1, :'self_plan')) AS score_row \gset
SELECT t.ok(t.zw_read(:aS1, :S1, :'score_row') IS NULL AND t.zw_read(:gA, :S1, :'score_row') IS NULL
            AND t.zw_read(:aS1, :S1, :'self_plan') IS NOT NULL,
            '成绩行不返回（只读考试安排）；安排本身照旧能读');

-- 已被替换的安排不返回（守卫只允许把当前行标为已被替换）
UPDATE insight.exam_record SET superseded_at = now() WHERE id = :'guardian_plan';
SELECT t.ok(t.zw_read(:gA, :S1, :'guardian_plan') IS NULL, '已被替换的安排：NULL');

-- 解除绑定后家长读不到（包括自己录的）
SELECT t.ok(t.zw_read(:gA, :S1, :'guardian_plan2') IS NOT NULL, '解除绑定前：家长读自己录的另一场安排');
UPDATE platform.guardian_student_link SET status = 'revoked' WHERE guardian_account_id = :gA AND student_id = :S1;
SELECT t.ok(t.zw_read(:gA, :S1, :'self_plan') IS NULL AND t.zw_read(:gA, :S1, :'guardian_plan2') IS NULL,
            '解除绑定后的家长：孩子录的、自己录的都是 NULL');

ROLLBACK;
