-- 0088 14 周岁以上学生本人的导出与删除（specs/b16-student-self-data-rights 第三节第 1 条、第五节验收）。全部合成数据（规则 8）。
-- 导出用夹具学生 S1（账号 a1，2012-03 出生，家长 gA）与 S2（账号 b1，2013-05 出生，家长 gB）；
-- 删除另建合成学生 S9（2010-01 出生，家长 g9）与 S8（2010-02 出生，家长 g8），免得删掉夹具数据。
-- 时钟：把 platform.auth_now() 换成读 t.zze_clock 的版本（年龄与近期学生模式按它算），导出与删除请求的时间仍用事务时间 now()。
-- 整个文件在一个事务里，结束回滚（时钟函数一并恢复）。用 79m 的 t.m_as（以某角色、某账号执行）。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set aS1 '''a1000000-0000-4000-8000-0000000000a1'''
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set aS2 '''b1000000-0000-4000-8000-0000000000b1'''
\set gA '''a0000000-0000-4000-8000-00000000000a'''
\set gB '''b0000000-0000-4000-8000-00000000000b'''
\set S9 '''f0880000-0000-4000-8000-0000000000c9'''
\set aS9 '''f0880000-0000-4000-8000-0000000000a9'''
\set g9 '''f0880000-0000-4000-8000-0000000000b9'''
\set H9 '''f0880000-0000-4000-8000-0000000000d9'''
\set S8 '''f0880000-0000-4000-8000-0000000000c8'''
\set aS8 '''f0880000-0000-4000-8000-0000000000a8'''
\set g8 '''f0880000-0000-4000-8000-0000000000b8'''
\set H8 '''f0880000-0000-4000-8000-0000000000d8'''
\set GOAL '''through.g9.near_term_goal'''
\set G6 '''middle.g6.stated_interests'''
BEGIN;
CREATE TABLE t.zze_clock (now timestamptz NOT NULL);
INSERT INTO t.zze_clock VALUES ('2027-04-01 02:00:00+00');
GRANT SELECT ON t.zze_clock TO starbuddy_authz;
CREATE OR REPLACE FUNCTION platform.auth_now() RETURNS timestamptz
  LANGUAGE sql VOLATILE SET search_path = pg_catalog AS $$ SELECT now FROM t.zze_clock $$;
CREATE FUNCTION t.zze_at(p timestamptz) RETURNS void LANGUAGE sql AS $$ UPDATE t.zze_clock SET now = p $$;
CREATE FUNCTION t.ze(p_acct uuid, p_sql text) RETURNS text LANGUAGE sql AS $$ SELECT t.m_as('starbuddy_bff', p_acct, p_sql) $$;

INSERT INTO platform.account (id, kind) VALUES (:g9, 'guardian'), (:aS9, 'student'), (:g8, 'guardian'), (:aS8, 'student');
INSERT INTO platform.household (id, created_by_account) VALUES (:H9, :g9), (:H8, :g8);
INSERT INTO platform.student_profile (id, account_id, household_id, grade, region, birth_year_month) VALUES
  (:S9, :aS9, :H9, 9, 'nanjing', '2010-01-01'), (:S8, :aS8, :H8, 9, 'nanjing', '2010-02-01');
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES
  (:g9, :S9, 'household_creator'), (:g8, :S8, 'household_creator');

-- ================= 一、签名与权限 =================
SELECT t.ok((SELECT bool_and(p.prosecdef AND pg_get_userbyid(p.proowner) = 'starbuddy_authz'
                             AND coalesce((SELECT bool_or(c ~ '^search_path=.*pg_temp$') FROM unnest(p.proconfig) c), false))
               FROM pg_proc p WHERE p.oid IN ('platform.student_self_rights_eligible(uuid)'::regprocedure, 'platform.own_student_id()'::regprocedure,
                                              'platform.auth_session_recent_handoff(text, interval)'::regprocedure,
                                              'platform.export_build(uuid, text)'::regprocedure, 'platform.export_own_data()'::regprocedure,
                                              'platform.request_own_erasure()'::regprocedure, 'platform.confirm_own_erasure(uuid)'::regprocedure,
                                              'platform.cancel_own_erasure(uuid)'::regprocedure)),
            '0088 八个函数：SECURITY DEFINER，属主 authz，search_path 固定且以 pg_temp 结尾');
SELECT t.ok((SELECT bool_and(has_function_privilege('starbuddy_bff', f, 'EXECUTE'))
               FROM unnest(ARRAY['platform.student_self_rights_eligible(uuid)', 'platform.auth_session_recent_handoff(text, interval)',
                                 'platform.export_own_data()', 'platform.request_own_erasure()', 'platform.confirm_own_erasure(uuid)',
                                 'platform.cancel_own_erasure(uuid)']) f)
            AND NOT has_function_privilege('starbuddy_bff', 'platform.export_build(uuid, text)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_bff', 'platform.own_student_id()', 'EXECUTE'),
            'BFF 能调用六个对外函数；导出构建与“当前学生”两个内部函数不授 BFF（不能绕过授权按任意学生、任意受众导出）');
SELECT t.ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['platform.student_self_rights_eligible(uuid)', 'platform.own_student_id()',
                             'platform.auth_session_recent_handoff(text, interval)', 'platform.export_build(uuid, text)',
                             'platform.export_own_data()', 'platform.request_own_erasure()', 'platform.confirm_own_erasure(uuid)',
                             'platform.cancel_own_erasure(uuid)']) f(sig),
                unnest(ARRAY['starbuddy_learning', 'starbuddy_insight', 'starbuddy_review', 'starbuddy_scheduler', 'starbuddy_kge',
                             'starbuddy_report', 'starbuddy_eraser']) r(role)
   WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.role) AND has_function_privilege(r.role, f.sig, 'EXECUTE')),
  'BFF 以外的应用角色都不能调用 0088 的函数');

SELECT t.ok((SELECT a.attnotnull AND NOT a.atthasdef FROM pg_attribute a
              WHERE a.attrelid = 'platform.personal_table_registry'::regclass AND a.attname = 'export_audience'),
            '清单的导出受众不可空、没有默认值：新登记的表必须写明给谁导出');
SELECT t.ok((SELECT array_agg(nspname || '.' || relname ORDER BY nspname, relname) FROM platform.personal_table_registry WHERE export_audience = 'guardian')
            = ARRAY['insight.guardian_goal', 'insight.guardian_report', 'platform.guardian_report'],
            '只给家长的恰好是家长目标、家长观察、家长留言三张表');

-- ================= 二、年龄与本人 =================
CREATE FUNCTION t.zze_ok(p_acct uuid, p_student uuid) RETURNS boolean LANGUAGE sql AS $$
  SELECT t.ze(p_acct, format('SELECT platform.student_self_rights_eligible(%L)::text', p_student))::boolean $$;
SELECT t.ok(t.zze_ok(:aS1, :S1), '满 14 周岁的学生本人：符合');
SELECT t.ok(NOT t.zze_ok(:aS2, :S2), '不满 14 周岁（2013-05 出生，时钟 2027-04-01）：不符合');
SELECT t.ok(NOT t.zze_ok(:gA, :S1), '家长会话：不符合（本人入口只认学生本人）');
SELECT t.ok(NOT t.zze_ok(:aS1, :S2), '学生对别的学生：不符合');
SELECT t.ok(NOT t.zze_ok(:aS1, NULL), '没有学生：不符合');
-- 生日当月最后一天按北京时间算：2012-03 出生 → 2026-03-31 起满 14
SELECT t.zze_at('2026-03-30 15:59:00+00');
SELECT t.ok(NOT t.zze_ok(:aS1, :S1), '北京时间 2026-03-30 23:59：还差一天，不符合');
SELECT t.zze_at('2026-03-30 16:00:00+00');
SELECT t.ok(t.zze_ok(:aS1, :S1), '北京时间 2026-03-31 00:00：满 14，符合');
SELECT t.zze_at('2027-04-01 02:00:00+00');
UPDATE platform.student_profile SET birth_year_month = NULL WHERE id = :S1;
SELECT t.ok(NOT t.zze_ok(:aS1, :S1), '出生年月为空：按不满 14 处理');
UPDATE platform.student_profile SET birth_year_month = '2012-03-01' WHERE id = :S1;
UPDATE platform.account SET status = 'disabled' WHERE id = :aS1;
SELECT t.ok(NOT t.zze_ok(:aS1, :S1), '学生账号已停用：不符合');
UPDATE platform.account SET status = 'active' WHERE id = :aS1;

-- ================= 三、本人导出 =================
CREATE FUNCTION t.zze_put(p_student uuid, p_acct uuid, p_field text, p_value text) RETURNS void LANGUAGE sql AS $$
  SELECT t.ze(p_acct, format('SELECT insight.submit_self_report(%L, %L, %L, %s)::text',
                             p_student, p_field, p_value, t.gen_self(p_student, p_field))) $$;
SELECT t.zze_put(:S1, :aS1, :GOAL, '{"text": "合成：本人导出目标"}');
SELECT t.zze_put(:S1, :aS1, :G6, '{"text": "合成：只给自己看的兴趣"}');
SELECT t.ze(:aS1, 'SELECT platform.export_own_data()::text')::jsonb AS mine \gset
SELECT t.ze(:gA, format('SELECT platform.export_student_data(%L)::text', :S1))::jsonb AS theirs \gset
SELECT t.ok((:'mine'::jsonb ->> 'student_id') = :S1 AND (:'mine'::jsonb ->> 'status') = 'ready'
            AND (:'mine'::jsonb ->> 'download_ref') ~ '^dl_[0-9a-f]{64}$', '本人导出：学生取自会话，返回一次性下载凭据');
SELECT t.ok(NOT (:'mine'::jsonb -> 'topics') ?| ARRAY['guardian_goals', 'guardian_observations', 'guardian_notes'],
            '本人导出不含家长目标、家长观察、家长留言三个只给家长的主题');
SELECT t.ok((:'theirs'::jsonb -> 'topics') ?& ARRAY['guardian_goals', 'guardian_observations', 'guardian_notes'],
            '家长导出照旧含这三个主题');
SELECT t.ok((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(:'mine'::jsonb -> 'topics') k)
            = (SELECT array_agg(export_topic ORDER BY export_topic) FROM platform.personal_table_registry
                WHERE export_topic IS NOT NULL AND export_audience IN ('both', 'student')),
            '本人导出的主题恰好是清单里给学生的（both 与 student）');
SELECT t.ok((SELECT array_agg(x ->> 'field_id' ORDER BY x ->> 'field_id') FROM jsonb_array_elements(:'mine'::jsonb -> 'topics' -> 'child_self_reports') x)
            = (SELECT array_agg(field_id ORDER BY field_id) FROM insight.self_report
                WHERE student_id = :S1 AND superseded_at IS NULL AND value IS NOT NULL)
            AND :'mine'::jsonb -> 'topics' -> 'child_self_reports' @> '[{"field_id": "middle.g6.stated_interests"}]',
            '本人导出含本人全部有效的自述（含不给家长看的 middle.g6）：'
            || coalesce((SELECT string_agg(x ->> 'field_id', ',') FROM jsonb_array_elements(:'mine'::jsonb -> 'topics' -> 'child_self_reports') x), '空'));
SELECT t.ok(position('只给自己看的兴趣' IN :'theirs') = 0
            AND NOT :'theirs'::jsonb -> 'topics' -> 'child_self_reports' @> '[{"field_id": "middle.g6.stated_interests"}]'
            AND :'theirs'::jsonb -> 'topics' -> 'child_self_reports' @> '[{"field_id": "through.g9.near_term_goal"}]',
            '家长导出的孩子自述仍只有已对家长生效的项（不含 middle.g6）');
SELECT t.ok((SELECT requested_by = :aS1::uuid AND topics = ARRAY(SELECT jsonb_object_keys(:'mine'::jsonb -> 'topics') ORDER BY 1)
               FROM platform.export_job WHERE id = (:'mine'::jsonb ->> 'export_job_id')::uuid),
            '导出任务记下发起的学生账号与主题');
SELECT t.ok(current_setting('starbuddy.export_audience', true) IS DISTINCT FROM 'student'
            AND current_setting('starbuddy.export_audience', true) IS DISTINCT FROM 'guardian',
            '导出结束后受众变量已清空');
SELECT t.throws(format('SELECT t.ze(%L, %L)', :aS2, 'SELECT platform.export_own_data()::text'), '42501', '不满 14 周岁的学生不能本人导出');
SELECT t.throws(format('SELECT t.ze(%L, %L)', :gA, 'SELECT platform.export_own_data()::text'), '42501', '家长会话不能调本人导出');
SELECT t.throws(format('SELECT t.ze(%L, %L)', :aS1, format('SELECT platform.export_student_data(%L)::text', :S1)), '42501',
                '学生不能调家长导出');
-- 本人导出的包由本人兑换（0081 的占用口径加上本人）
SELECT t.ok(t.ze(:aS1, format('SELECT platform.export_package_put(%L, %L, %L, convert_to(%L, ''UTF8''))::text',
                              :'mine'::jsonb ->> 'download_ref', :'mine'::jsonb ->> 'export_job_id', :S1, '{"format":"starbuddy-export@1"}'))::boolean,
            '本人暂存导出包');
SELECT t.ok(t.ze(:aS1, format('SELECT convert_from(body, ''UTF8'') FROM platform.export_package_claim(%L, %L, %L)',
                              :'mine'::jsonb ->> 'download_ref', :'mine'::jsonb ->> 'export_job_id', :S1)) = '{"format":"starbuddy-export@1"}',
            '本人兑换自己的导出包');
SELECT t.ok(t.ze(:gA, format('SELECT convert_from(body, ''UTF8'') FROM platform.export_package_claim(%L, %L, %L)',
                             :'mine'::jsonb ->> 'download_ref', :'mine'::jsonb ->> 'export_job_id', :S1)) IS NULL,
            '家长拿孩子的凭据兑换不到（凭据只认发起账号）');

-- 判断分受众：只对学生可见的判断只进本人导出，只对家长可见的只进家长导出（S9，合成模板与判断，写法同 79p）
INSERT INTO insight.claim_template (template_key, version, target_type, max_visibility, max_ttl, text_template, status, reviewed_by, reviewed_at)
VALUES ('test.zze.node', 1, 'node', '{agent,student,guardian}', '60 days', '合成模板：本人导出测试', 'approved', 'test-reviewer', now());
SET LOCAL ROLE starbuddy_insight;
INSERT INTO insight.claim (id, student_id, subject, target_type, target_id, template_key, template_version, confidence, source_type,
                           status, change_reason, visibility, expires_at) VALUES
  ('f088c000-0000-4000-8000-000000000001', :S9, 'aya', 'node', 'K-QF-0301', 'test.zze.node', 1, 0.6, 'objective', 'established', 'created', '{agent,student}', now() + interval '30 days'),
  ('f088c000-0000-4000-8000-000000000002', :S9, 'aya', 'node', 'K-QF-0302', 'test.zze.node', 1, 0.6, 'objective', 'established', 'created', '{agent,guardian}', now() + interval '30 days');
RESET ROLE;
SELECT t.ze(:aS9, 'SELECT platform.export_own_data()::text')::jsonb AS mine9 \gset
SELECT t.ze(:g9, format('SELECT platform.export_student_data(%L)::text', :S9))::jsonb AS theirs9 \gset
SELECT t.ok((SELECT array_agg(x ->> 'target_id') FROM jsonb_array_elements(:'mine9'::jsonb -> 'topics' -> 'statements') x) = ARRAY['K-QF-0301'],
            '本人导出的判断只含对学生可见的');
SELECT t.ok((SELECT array_agg(x ->> 'target_id') FROM jsonb_array_elements(:'theirs9'::jsonb -> 'topics' -> 'statements') x) = ARRAY['K-QF-0302'],
            '家长导出的判断只含对家长可见的（口径不变）');

-- ================= 四、本人删除：发起、确认、撤回 =================
CREATE FUNCTION t.zze_req(p_acct uuid) RETURNS uuid LANGUAGE sql AS $$
  SELECT t.ze(p_acct, 'SELECT platform.request_own_erasure()::text')::uuid $$;
SELECT t.zze_req(:aS9) AS r1 \gset
SELECT t.ok((SELECT requested_by_kind = 'student' AND requested_by = :aS9::uuid AND status = 'pending' FROM platform.erasure_request WHERE id = :'r1'),
            '本人发起：类型 student，发起人是学生本人账号');
SELECT t.ok(t.zze_req(:aS9) = :'r1'::uuid, '本人重复发起返回同一条（幂等）');
SELECT t.throws(format('SELECT t.ze(%L, %L)', :aS2, 'SELECT platform.request_own_erasure()::text'), '42501', '不满 14 周岁不能本人发起');
SELECT t.throws(format('SELECT t.ze(%L, %L)', :g9, 'SELECT platform.request_own_erasure()::text'), '42501', '家长不能调本人发起');
-- 家长对本人的请求：能看到，不能借用、确认、撤回
SELECT t.throws_like(format('SELECT t.ze(%L, %L)', :g9, format('SELECT platform.request_erasure(%L)::text', :S9)), '23514', '未结束',
                     '本人已有未结束的请求：家长再发起冲突（不借用本人那一条）');
SELECT t.throws(format('SELECT t.ze(%L, %L)', :g9, format('SELECT platform.confirm_erasure(%L)::text', :'r1')), '42501', '家长不能确认本人的请求');
SELECT t.throws(format('SELECT t.ze(%L, %L)', :g9, format('SELECT platform.cancel_erasure(%L)::text', :'r1')), '42501', '家长不能撤回本人的请求');
SELECT t.ok(t.ze(:g9, 'SELECT string_agg(requested_by_kind || '':'' || status, '','') FROM platform.erasure_request') = 'student:pending',
            '家长读得到孩子本人发起的请求与状态（知情）');
SELECT t.ok(t.ze(:aS9, 'SELECT string_agg(id::text, '','') FROM platform.erasure_request') = :'r1', '本人读得到自己发起的请求');
SELECT t.ok(t.ze(:aS1, 'SELECT count(*)::text FROM platform.erasure_request')::int = 0, '别的学生读不到');
SELECT t.ok(t.ze(:gA, 'SELECT count(*)::text FROM platform.erasure_request WHERE student_id = ''f0880000-0000-4000-8000-0000000000c9''')::int = 0,
            '别户家长读不到');
-- 确认
SELECT t.throws(format('SELECT t.ze(%L, %L)', :aS1, format('SELECT platform.confirm_own_erasure(%L)::text', :'r1')), '42501',
                '别的学生不能确认');
SELECT t.throws(format('SELECT t.ze(%L, %L)', :aS9, format('SELECT platform.confirm_own_erasure(%L)::text', gen_random_uuid())), '42501',
                '不存在的请求与别人的请求同一个错');
SELECT t.ze(:aS9, format('SELECT platform.confirm_own_erasure(%L)::text', :'r1'))::timestamptz AS r1_until \gset
SELECT t.ok((SELECT confirmed_at IS NOT NULL AND cooling_off_until = confirmed_at + interval '7 days' AND cooling_off_until = :'r1_until'::timestamptz
               FROM platform.erasure_request WHERE id = :'r1'), '本人确认：冷静期 7 天');
SELECT t.ok(t.ze(:aS9, format('SELECT platform.confirm_own_erasure(%L)::text', :'r1'))::timestamptz = :'r1_until'::timestamptz,
            '重复确认返回原冷静期（幂等）');
-- 撤回
SELECT t.throws(format('SELECT t.ze(%L, %L)', :aS1, format('SELECT platform.cancel_own_erasure(%L)::text', :'r1')), '42501', '别的学生不能撤回');
SELECT t.ze(:aS9, format('SELECT platform.cancel_own_erasure(%L)::text', :'r1'));
SELECT t.ok((SELECT status = 'cancelled' AND cancel_reason = 'self' AND cancelled_by = :aS9::uuid FROM platform.erasure_request WHERE id = :'r1'),
            '本人撤回：原因 self，撤回人是本人');
SELECT t.ze(:aS9, format('SELECT platform.cancel_own_erasure(%L)::text', :'r1'));
SELECT t.ok((SELECT cancelled_by = :aS9::uuid FROM platform.erasure_request WHERE id = :'r1'), '重复撤回是幂等的');
SELECT t.throws(format('SELECT t.ze(%L, %L)', :aS9, format('SELECT platform.confirm_own_erasure(%L)::text', :'r1')), '23514',
                '已撤回的请求不能再确认');
-- 家长发起的请求：本人不能借用、确认、撤回，也读不到
SELECT t.ze(:g9, format('SELECT platform.request_erasure(%L)::text', :S9))::uuid AS rg \gset
SELECT t.throws_like(format('SELECT t.ze(%L, %L)', :aS9, 'SELECT platform.request_own_erasure()::text'), '23514', '未结束',
                     '家长已有未结束的请求：本人再发起冲突');
SELECT t.throws(format('SELECT t.ze(%L, %L)', :aS9, format('SELECT platform.confirm_own_erasure(%L)::text', :'rg')), '42501',
                '本人不能确认家长发起的请求');
SELECT t.throws(format('SELECT t.ze(%L, %L)', :aS9, format('SELECT platform.cancel_own_erasure(%L)::text', :'rg')), '42501',
                '本人不能撤回家长发起的请求');
SELECT t.ok(t.ze(:aS9, format('SELECT count(*)::text FROM platform.erasure_request WHERE id = %L', :'rg'))::int = 0,
            '本人读不到家长发起的请求（维持 0035 的口径）');
SELECT t.ok(t.ze(:g9, format('SELECT platform.request_erasure(%L)::text', :S9))::uuid = :'rg'::uuid, '家长重复发起仍返回自己那一条');
SELECT t.ze(:g9, format('SELECT platform.cancel_erasure(%L)::text', :'rg'));
-- 发起次数（与家长合计，24 小时 5 次）：r1、rg 已用 2 次
SELECT t.zze_req(:aS9) AS r3 \gset
SELECT t.ze(:aS9, format('SELECT platform.cancel_own_erasure(%L)::text', :'r3'));
SELECT t.zze_req(:aS9) AS r4 \gset
SELECT t.ze(:aS9, format('SELECT platform.cancel_own_erasure(%L)::text', :'r4'));
SELECT t.zze_req(:aS9) AS r5 \gset
SELECT t.ze(:aS9, format('SELECT platform.cancel_own_erasure(%L)::text', :'r5'));
SELECT t.throws(format('SELECT t.ze(%L, %L)', :aS9, 'SELECT platform.request_own_erasure()::text'), '54000', '24 小时内第 6 次发起被拒（与家长合计）');

-- ================= 五、守卫与约束 =================
SELECT t.throws(format($$INSERT INTO platform.erasure_request (student_id, requested_by, requested_by_kind) VALUES (%L, %L, 'student')$$, :S8, :g8),
                '23514', '学生发起的请求，发起人必须是该学生本人账号');
SELECT t.throws(format($$INSERT INTO platform.erasure_request (student_id, requested_by, requested_by_kind) VALUES (%L, %L, 'guardian')$$, :S8, :aS8),
                '23514', '家长发起的请求，发起人必须是家长账号');
SELECT t.throws(format($$UPDATE platform.erasure_request SET requested_by_kind = 'guardian' WHERE id = %L$$, :'r5'), '23514',
                '发起人类型写入后不能改（已结束的更不能改）');
SELECT t.zze_req(:aS8) AS r8 \gset
SELECT t.throws(format($$UPDATE platform.erasure_request SET requested_by_kind = 'guardian' WHERE id = %L$$, :'r8'), '23514',
                '未结束的请求也不能改发起人类型');
SELECT t.throws(format($$UPDATE platform.erasure_request SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'link_revoked' WHERE id = %L$$, :'r8'),
                '23514', '本人发起的请求不能以“家长解绑”作废');
SELECT t.throws(format($$UPDATE platform.erasure_request SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'self', cancelled_by = %L WHERE id = %L$$,
                       :g8, :'r8'), '23514', '本人撤回的撤回人必须是发起人本人');
SELECT t.throws(format($$UPDATE platform.erasure_request SET status = 'cancelled', cancelled_at = now(), cancel_reason = 'self', cancelled_by = %L WHERE id = %L$$,
                       :g9, :'rg'), '23514', '家长发起的请求不能以“本人撤回”作废');
UPDATE platform.student_profile SET birth_year_month = NULL WHERE id = :S8;
SELECT t.throws(format('SELECT t.ze(%L, %L)', :aS8, format('SELECT platform.confirm_own_erasure(%L)::text', :'r8')), '42501',
                '确认时已不满足本人条件（出生年月被清空）：不能确认');
SELECT t.ze(:aS8, format('SELECT platform.cancel_own_erasure(%L)::text', :'r8'));
SELECT t.ok((SELECT status = 'cancelled' AND cancel_reason = 'self' FROM platform.erasure_request WHERE id = :'r8'),
            '撤回不看年龄：不满足本人条件时本人仍能撤回自己的申请');
UPDATE platform.student_profile SET birth_year_month = '2010-02-01' WHERE id = :S8;
INSERT INTO platform.erasure_request (id, student_id, requested_by, requested_by_kind, requested_at)
VALUES ('f0880000-0000-4000-8000-0000000000e7', :S8, :aS8, 'student', now() - interval '25 hours');
SELECT t.throws_like(format('SELECT t.ze(%L, %L)', :aS8, format('SELECT platform.confirm_own_erasure(%L)::text', 'f0880000-0000-4000-8000-0000000000e7')),
                     '23514', '超时', '发起超过 24 小时：不能再确认');
SELECT t.ze(:aS8, format('SELECT platform.cancel_own_erasure(%L)::text', 'f0880000-0000-4000-8000-0000000000e7'));

-- ================= 六、近期学生模式 =================
CREATE FUNCTION t.zze_recent(p_token text) RETURNS boolean LANGUAGE sql AS $$
  SELECT t.ze(NULL, format('SELECT platform.auth_session_recent_handoff(%L, %L::interval)::text', p_token, '10 minutes'))::boolean $$;
INSERT INTO platform.auth_session (token_hash, account_id, origin, issued_by_account, created_at, last_seen_at, expires_at, idle_timeout)
VALUES (sha256(convert_to(repeat('6a', 32), 'UTF8')), :aS9, 'guardian_handoff', :g9, '2027-04-01 01:55:00+00', '2027-04-01 01:59:00+00',
        '2027-04-02 01:55:00+00', interval '1 hour'),
       (sha256(convert_to(repeat('6b', 32), 'UTF8')), :g9, 'otp', NULL, '2027-04-01 01:55:00+00', '2027-04-01 01:59:00+00',
        '2027-04-02 01:55:00+00', interval '1 hour');
SELECT t.ok(t.zze_recent(repeat('6a', 32)), '学生模式会话 5 分钟前签发：算近期');
SELECT t.ok(NOT t.zze_recent(repeat('6b', 32)), '家长验证码会话：不算（本函数只认学生模式）');
INSERT INTO platform.auth_session (token_hash, account_id, origin, issued_by_account, created_at, last_seen_at, expires_at, idle_timeout)
VALUES (sha256(convert_to(repeat('6c', 32), 'UTF8')), :aS9, 'otp', NULL, '2027-04-01 01:55:00+00', '2027-04-01 01:59:00+00',
        '2027-04-02 01:55:00+00', interval '1 hour');
SELECT t.ok(NOT t.zze_recent(repeat('6c', 32)), '验证码来源的会话挂在学生账号上：不算');
SELECT t.ok(NOT t.ze(NULL, format('SELECT platform.auth_session_recent_login(%L, ''10 minutes''::interval)::text', repeat('6a', 32)))::boolean,
            '0079 的近期登录不变：学生模式会话仍不算');
SELECT t.zze_at('2027-04-01 02:05:30+00');
SELECT t.ok(NOT t.zze_recent(repeat('6a', 32)), '签发超过 10 分钟：不算');
SELECT t.zze_at('2027-04-01 02:00:00+00');
SELECT t.ok(NOT t.zze_recent('not-a-token'), '不存在的令牌：不算');
UPDATE platform.auth_session SET revoked_at = '2027-04-01 01:58:00+00', revoked_reason = 'logout' WHERE token_hash = sha256(convert_to(repeat('6a', 32), 'UTF8'));
SELECT t.ok(NOT t.zze_recent(repeat('6a', 32)), '已作废的学生模式会话：不算');
SELECT t.throws(format('SELECT t.ze(NULL, %L)', format('SELECT platform.auth_session_recent_handoff(%L, ''2 hours''::interval)::text', repeat('6a', 32))),
                '22023', '窗口超过 1 小时被拒');

-- ================= 七、执行 =================
-- 冷静期已满的本人请求（以超级用户写入过去的确认时间，模拟 7 天过去）；先把家长解绑，证明本人请求不核对家长绑定
INSERT INTO platform.erasure_request (id, student_id, requested_by, requested_by_kind, requested_at, confirmed_at, cooling_off_until)
VALUES ('f0880000-0000-4000-8000-0000000000e9', :S9, :aS9, 'student', now() - interval '8 days', now() - interval '8 days', now() - interval '1 day');
UPDATE platform.guardian_student_link SET status = 'revoked', revoked_at = now() WHERE student_id = :S9;
-- S8：本人请求冷静期已满，但学生账号已停用
INSERT INTO platform.erasure_request (id, student_id, requested_by, requested_by_kind, requested_at, confirmed_at, cooling_off_until)
VALUES ('f0880000-0000-4000-8000-0000000000e8', :S8, :aS8, 'student', now() - interval '8 days', now() - interval '8 days', now() - interval '1 day');
UPDATE platform.account SET status = 'disabled' WHERE id = :aS8;
SELECT t.ok(t.m_as('starbuddy_scheduler', NULL, 'SELECT platform.execute_due_erasures(now())::text')::int = 1, '定时任务执行 1 条本人请求');
SELECT t.ok((SELECT status = 'executed' AND receipt IS NOT NULL FROM platform.erasure_request WHERE id = 'f0880000-0000-4000-8000-0000000000e9'),
            '本人请求在家长已解绑时照常执行（不核对家长绑定）');
SELECT t.ok((SELECT erased_at IS NOT NULL FROM platform.student_profile WHERE id = :S9)
            AND (SELECT status = 'disabled' FROM platform.account WHERE id = :aS9), '执行后档案标记已删除、学生账号停用');
SELECT t.ok((SELECT status = 'cancelled' AND cancel_reason = 'account_inactive' AND cancelled_by IS NULL
               FROM platform.erasure_request WHERE id = 'f0880000-0000-4000-8000-0000000000e8'),
            '学生账号已停用的本人请求作废（account_inactive），不执行');
SELECT t.ok((SELECT erased_at IS NULL FROM platform.student_profile WHERE id = :S8), '作废的请求没有删除 S8');

ROLLBACK;
