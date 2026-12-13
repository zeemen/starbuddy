-- 0077 考试安排的范围节点必须在该学科当前已发布地图里（specs/sie-exam-scope 第二节第 3 条、第七节第 2 条）。全部合成数据（规则 8）。
-- 跑到这里时数学已发布的是合成地图 0.2.0（领域 MATH.ALG、主题 MATH.ALG.T、知识点 MATH.ALG.T.*）；76 发布过的 0.1.0
-- （MATH.FUNC.QUAD.*）已撤下。学生 S1（账号 a1，家长 gA）。整个文件在一个事务里，结束回滚。用 79m 的 t.m_as。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set aS1 '''a1000000-0000-4000-8000-0000000000a1'''
\set gA '''a0000000-0000-4000-8000-00000000000a'''
BEGIN;
SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date AS today \gset
CREATE FUNCTION t.zv_plan(p_acct uuid, p_subject text, p_days integer, p_nodes text[]) RETURNS uuid LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.submit_exam_plan(%L, %L, ''midterm'', %L, 100, %L)::text',
    'c1000000-0000-4000-8000-0000000000c1', p_subject, (now() AT TIME ZONE 'Asia/Shanghai')::date + p_days, p_nodes))::uuid $$;

-- 前提：本文件依赖的地图状态
SELECT t.ok((SELECT v.version FROM kge.map_version v WHERE v.subject = 'aya' AND v.status = 'published') = '0.2.0'
            AND EXISTS (SELECT 1 FROM kge.map_version v JOIN kge.knowledge_node n ON n.map_version_id = v.id
                         WHERE v.status = 'published' AND n.id = 'MATH.ALG.T.X' AND n.level = 'node' AND n.status = 'active')
            AND EXISTS (SELECT 1 FROM kge.map_version v JOIN kge.knowledge_node n ON n.map_version_id = v.id
                         WHERE v.subject = 'aya' AND v.status = 'retired' AND n.id = 'MATH.FUNC.QUAD.GRAPH')
            AND NOT EXISTS (SELECT 1 FROM kge.map_version v JOIN kge.knowledge_node n ON n.map_version_id = v.id
                             WHERE v.status = 'published' AND n.id = 'MATH.FUNC.QUAD.GRAPH'),
            '前提：数学已发布 0.2.0（含知识点 MATH.ALG.T.X），MATH.FUNC.QUAD.GRAPH 只在已撤下的版本里');

-- 合法：已发布地图里 active 的知识点层节点，学生、家长都能录
SELECT t.ok(t.zv_plan(:aS1, 'aya', 30, ARRAY['MATH.ALG.T.X', 'MATH.ALG.T.Y']) IS NOT NULL, '学生录：两个已发布地图里的知识点，通过');
SELECT t.ok(t.zv_plan(:gA, 'aya', 31, ARRAY['MATH.ALG.T.Z']) IS NOT NULL, '家长录：已发布地图里的知识点，通过');

-- 不合法：各种不在当前地图知识点层的 ID（格式都合法，0034 的核对放行，0077 拒绝）
SELECT t.throws_like(format('SELECT t.zv_plan(%L, ''aya'', 32, ARRAY[''MATH.ALG.T.NOPE''])', :aS1),
                     '22023', '不在当前知识地图', '地图里没有的编号：拒绝');
SELECT t.throws_like(format('SELECT t.zv_plan(%L, ''aya'', 32, ARRAY[''MATH.ALG.T.X'', ''MATH.ALG.T.NOPE''])', :aS1),
                     '22023', '不在当前知识地图', '一个合法、一个不在地图里：整条拒绝');
SELECT t.throws_like(format('SELECT t.zv_plan(%L, ''aya'', 32, ARRAY[''MATH.ALG.T''])', :aS1),
                     '22023', '不在当前知识地图', '主题层（topic）：拒绝，范围只存知识点');
SELECT t.throws_like(format('SELECT t.zv_plan(%L, ''aya'', 32, ARRAY[''MATH.ALG''])', :aS1),
                     '22023', '不在当前知识地图', '领域层（domain）：拒绝');
SELECT t.throws_like(format('SELECT t.zv_plan(%L, ''aya'', 32, ARRAY[''MATH.FUNC.QUAD.GRAPH''])', :aS1),
                     '22023', '不在当前知识地图', '只在已撤下版本里的知识点：拒绝');
SELECT t.throws_like(format('SELECT t.zv_plan(%L, ''wenli'', 32, ARRAY[''MATH.ALG.T.X''])', :aS1),
                     '22023', '不在当前知识地图', '别科的知识点（数学节点录成语文考试）：拒绝');
-- 撤下的节点（同一已发布版本里 status 不是 active）：已发布版本的节点受守卫保护不能改，这里在事务里暂停触发器
-- （session_replication_role = replica，只影响本会话、随 ROLLBACK 作废）临时改状态，验证后改回
SET session_replication_role = replica;
UPDATE kge.knowledge_node n SET status = 'deprecated'
  FROM kge.map_version v WHERE n.map_version_id = v.id AND v.status = 'published' AND v.subject = 'aya' AND n.id = 'MATH.ALG.T.M';
SET session_replication_role = origin;
SELECT t.throws_like(format('SELECT t.zv_plan(%L, ''aya'', 32, ARRAY[''MATH.ALG.T.M''])', :aS1),
                     '22023', '不在当前知识地图', '已发布版本里撤下（非 active）的知识点：拒绝');
SET session_replication_role = replica;
UPDATE kge.knowledge_node n SET status = 'active'
  FROM kge.map_version v WHERE n.map_version_id = v.id AND v.status = 'published' AND v.subject = 'aya' AND n.id = 'MATH.ALG.T.M';
SET session_replication_role = origin;
SELECT t.ok(t.zv_plan(:aS1, 'aya', 33, ARRAY['MATH.ALG.T.M']) IS NOT NULL, '改回 active 后同一知识点通过');

-- 格式不合法仍由 0034 的核对先拒绝（原来的错误信息不变）
SELECT t.throws_like(format('SELECT t.zv_plan(%L, ''aya'', 32, ARRAY[''math.lower''])', :aS1),
                     '22023', '范围节点不合要求', '格式不合法：仍是 0034 的错误信息');

-- 核对函数本身：空数组、空学科都不算；只有属主能执行（不给任何应用角色）
SELECT t.ok(NOT insight.exam_scope_on_map('aya', '{}') AND insight.exam_scope_on_map(NULL, ARRAY['MATH.ALG.T.X']) IS NOT TRUE
            AND insight.exam_scope_on_map('aya', ARRAY['MATH.ALG.T.X']),
            '核对函数：空数组、空学科为否，合法知识点为是');
SELECT t.ok(NOT has_function_privilege('starbuddy_bff', 'insight.exam_scope_on_map(platform.subject, text[])', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_learning', 'insight.exam_scope_on_map(platform.subject, text[])', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_insight', 'insight.exam_scope_on_map(platform.subject, text[])', 'EXECUTE'),
            '核对函数不授予任何应用角色（只在 submit_exam_plan 里由属主调用）');

-- 已存的安排不受影响：库里直接写一条范围不在地图里的旧安排（模拟 0077 之前录的），成绩照样能按它录
INSERT INTO insight.exam_record (student_id, subject, exam_type, exam_date, full_score, raw_score, scope_node_ids,
                                 entered_by_role, entered_by_account_id, source_type)
VALUES (:S1, 'aya', 'final', :'today'::date + 40, 100, NULL, '{MATH.FUNC.QUAD.GRAPH}', 'self', :aS1, 'self')
RETURNING id AS old_plan \gset
SELECT t.ok(t.m_as('starbuddy_bff', :aS1, format('SELECT insight.submit_exam_score(%L, %L, 80)::text', :S1, :'old_plan')) IS NOT NULL,
            '0077 之前录的旧安排（范围已不在地图里）：成绩照样能录，不追溯');

ROLLBACK;
