-- 0074 家长读、导出、逐条删孩子的 5 项自述（specs/sie-guardian-item-deletion 第十节）。全部合成数据（规则 8）。
-- 学生 S2（c2，账号 b1，家长 gB；本文件临时把 gC 也绑到 S2，结尾再解除），无关家长 gA（S1 的家长）。整个文件在一个事务里，结束回滚。
-- 同一事务里 now() 不变，回答的填写时间都等于 now()：“生效前填的”与“生效后填的”用把生效时间设在 now() 之后 / 之前来模拟。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set aS2 '''b1000000-0000-4000-8000-0000000000b1'''
\set gA '''a0000000-0000-4000-8000-00000000000a'''
\set gB '''b0000000-0000-4000-8000-00000000000b'''
\set gC '''cc000000-0000-4000-8000-0000000000cc'''
\set GOAL '''through.g9.near_term_goal'''
\set DEV '''outer.g1.devices'''
\set G6 '''middle.g6.stated_interests'''
BEGIN;
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES (:gC, :S2, 'invite');
CREATE FUNCTION t.zt_read(p_acct uuid, p_student uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.child_self_reports(%L)::text', p_student))::jsonb $$;
-- 学生本人写一条（带当前代号）
CREATE FUNCTION t.zt_put(p_student uuid, p_acct uuid, p_field text, p_value text) RETURNS void LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.submit_self_report(%L, %L, %L, %s)::text',
                                                p_student, p_field, p_value, t.gen_self(p_student, p_field))) $$;
CREATE FUNCTION t.zt_del(p_acct uuid, p_student uuid, p_field text, p_gen integer) RETURNS integer LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.delete_self_report(%L, %L, %s)::text', p_student, p_field, p_gen))::integer $$;
CREATE FUNCTION t.zt_export(p_acct uuid, p_student uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT platform.export_student_data(%L)::text', p_student))::jsonb $$;
-- 设生效时间（只由迁移写；测试以迁移执行者身份模拟 PR 5 的生效迁移）
CREATE FUNCTION t.zt_since(p_at timestamptz) RETURNS void LANGUAGE sql AS $$
  UPDATE insight.guardian_visible_self_field SET visible_since = p_at $$;

-- ================= 一、签名、权限与名单 =================
SELECT t.ok((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'starbuddy_authz' AND p.proconfig IS NOT NULL
               FROM pg_proc p WHERE p.oid = 'insight.child_self_reports(uuid)'::regprocedure),
            '读取函数：SECURITY DEFINER，属主 authz，search_path 固定');
SELECT t.ok(has_function_privilege('starbuddy_bff', 'insight.child_self_reports(uuid)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_insight', 'insight.child_self_reports(uuid)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_learning', 'insight.child_self_reports(uuid)', 'EXECUTE'),
            '读取函数只授 BFF');
SELECT t.ok(NOT has_function_privilege('starbuddy_bff', 'insight.self_report_guardian_visible(text, timestamptz)', 'EXECUTE')
            AND NOT has_table_privilege('starbuddy_bff', 'insight.guardian_visible_self_field', 'SELECT')
            AND NOT has_table_privilege('starbuddy_bff', 'insight.self_report', 'SELECT'),
            'BFF 不能直接调可见判断、读名单或读自述表');
SELECT t.ok((SELECT array_agg(field_id ORDER BY field_id) FROM insight.guardian_visible_self_field)
            = ARRAY['outer.g1.devices', 'outer.g1.tutoring', 'outer.g1.weekly_available_time', 'through.g9.focus_subject', 'through.g9.near_term_goal']
            AND NOT EXISTS (SELECT 1 FROM insight.guardian_visible_self_field WHERE field_id LIKE 'middle.g6.%'),
            '名单恰好是字典里家长可见的 5 项自述，不含 middle.g6');
-- 0074 把生效时间留空，0075（与学生端提示改文案同一次上线）设为执行时刻；本文件先置空，按 0074 的状态测“没生效”，再逐段设
SELECT t.ok(NOT EXISTS (SELECT 1 FROM insight.guardian_visible_self_field WHERE visible_since IS NULL OR visible_since > now()),
            '0075 之后 5 项都已生效，生效时间不晚于现在');
SELECT t.zt_since(NULL);
SELECT t.throws('INSERT INTO insight.guardian_visible_self_field (field_id) VALUES (''middle.g6.made_up'')', '23503',
                '名单只能是自述白名单里的字段（外键到 insight.report_field）');

-- 孩子填三项：两项在名单内，一项是 middle.g6（不在名单）
SELECT t.zt_put(:S2, :aS2, :GOAL, '{"text": "合成：下次月考数学进步"}');
SELECT t.zt_put(:S2, :aS2, :DEV, '{"devices": ["tablet"]}');
SELECT t.zt_put(:S2, :aS2, :G6, '{"text": "合成兴趣不给家长"}');

-- ================= 二、没生效 =================
SELECT t.ok(t.zt_read(:gB, :S2) = '{}'::jsonb, '没生效：家长读不到任何一项');
SELECT t.throws(format($$SELECT t.zt_del(%L, %L, %L, %s)$$, :gB, :S2, :GOAL, t.gen_self(:S2, :GOAL)), 'P0002',
                '没生效：家长删不了（与没有值同一个 P0002，不透露填没填）');
SELECT t.zt_export(:gB, :S2) AS ex0 \gset
SELECT t.ok((:'ex0'::jsonb -> 'topics' -> 'child_self_reports') = '[]'::jsonb AND position('合成：下次月考' IN :'ex0') = 0,
            '没生效：导出主题在，但一行也没有');

-- ================= 三、生效前填的回答（填写时间早于生效时间）=================
SELECT t.zt_since(now() + interval '1 second');
SELECT t.ok(t.zt_read(:gB, :S2) = '{}'::jsonb, '生效前填的回答：家长读不到（孩子当时被告知家长看不到）');
SELECT t.throws(format($$SELECT t.zt_del(%L, %L, %L, %s)$$, :gB, :S2, :GOAL, t.gen_self(:S2, :GOAL)), 'P0002',
                '生效前填的回答：家长删不了');
SELECT t.throws(format($$SELECT t.zt_del(%L, %L, %L, %s)$$, :gB, :S2, :GOAL, t.gen_self(:S2, :GOAL) + 7), 'P0002',
                '带错代号也是 P0002，不是 55000（看不到的回答不透露代号）');
SELECT t.ok(jsonb_array_length(t.zt_export(:gB, :S2) -> 'topics' -> 'child_self_reports') = 0, '生效前填的回答：不导出');

-- ================= 四、生效后填的回答 =================
SELECT t.zt_since(now() - interval '1 second');
SELECT t.zt_read(:gB, :S2) AS r1 \gset
SELECT t.ok((:'r1'::jsonb -> :GOAL -> 'value' ->> 'text') = '合成：下次月考数学进步'
            AND (:'r1'::jsonb -> :GOAL ->> 'generation')::int = t.gen_self(:S2, :GOAL)
            AND (:'r1'::jsonb -> :GOAL ->> 'answered_at') IS NOT NULL
            AND (:'r1'::jsonb -> :DEV -> 'value' -> 'devices') = '["tablet"]'::jsonb,
            '家长 gB 读到孩子对名单内两项的当前回答（值、代号、填写时间）');
SELECT t.ok(NOT (:'r1'::jsonb ? :G6) AND position('合成兴趣不给家长' IN :'r1') = 0,
            '名单外的自述（middle.g6）家长仍读不到');
SELECT t.ok(NOT (:'r1'::jsonb -> :GOAL ? 'respondent_account_id') AND position(:aS2 IN :'r1') = 0,
            '不回填写人账号');
SELECT t.ok(t.zt_read(:gC, :S2) = :'r1'::jsonb, '第二位绑定家长读到的相同');
SELECT t.throws(format($$SELECT t.zt_read(%L, %L)$$, :gA, :S2), '42501', '别家家长：42501');
SELECT t.throws(format($$SELECT t.zt_read(%L, %L)$$, :aS2, :S2), '42501', '学生本人不走这个函数（看自己的走建档视图）：42501');
SELECT t.throws(format($$SELECT t.zt_read(%L, %L)$$, :gB, :S1), '42501', '家长读别的学生：42501');

-- 孩子改了一次：家长只看到当前值
SELECT t.zt_put(:S2, :aS2, :GOAL, '{"text": "合成：改过的目标"}');
SELECT t.ok((t.zt_read(:gB, :S2) -> :GOAL -> 'value' ->> 'text') = '合成：改过的目标'
            AND (t.zt_read(:gB, :S2) -> :GOAL ->> 'generation')::int = t.gen_self(:S2, :GOAL),
            '孩子改过之后家长看到新值与新代号');

-- ================= 五、导出：只导当前值 =================
SELECT t.zt_export(:gB, :S2) AS ex1 \gset
SELECT t.ok((SELECT array_agg(x ->> 'field_id' ORDER BY x ->> 'field_id') FROM jsonb_array_elements(:'ex1'::jsonb -> 'topics' -> 'child_self_reports') x)
            = ARRAY['outer.g1.devices', 'through.g9.near_term_goal'],
            '导出只含名单内、对家长可见的两项');
SELECT t.ok(position('合成：改过的目标' IN :'ex1') > 0 AND position('合成：下次月考数学进步' IN :'ex1') = 0,
            '只导当前值，不导改过的历史');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(:'ex1'::jsonb -> 'topics' -> 'child_self_reports') x, jsonb_object_keys(x) k
                         WHERE k NOT IN ('field_id', 'value', 'created_at'))
            AND position('合成兴趣不给家长' IN :'ex1') = 0 AND position(:aS2 IN :'ex1') = 0,
            '导出只有字段、值、填写时间三列；不含名单外自述与填写人账号');

-- ================= 六、家长逐条删 =================
SELECT t.gen_self(:S2, :GOAL) AS g1 \gset
SELECT t.throws(format($$SELECT t.zt_del(%L, %L, %L, %s)$$, :gB, :S2, :GOAL, :g1 - 1), '55000', '家长带旧代号删：55000 STALE_GENERATION');
SELECT t.throws(format($$SELECT t.zt_del(%L, %L, %L, %s)$$, :gB, :S2, :G6, t.gen_self(:S2, :G6)), '42501',
                '家长删名单外的自述（middle.g6）：42501，与 0069 相同');
SELECT t.throws(format($$SELECT t.zt_del(%L, %L, %L, %s)$$, :gA, :S2, :GOAL, :g1), '42501', '别家家长删：42501');
SELECT t.throws(format($$SELECT t.zt_del(%L, %L, 'outer.g1.tutoring', %s)$$, :gB, :S2, t.gen_self(:S2, 'outer.g1.tutoring')), 'P0002',
                '名单内但孩子没填的：P0002');
SELECT t.ok(t.zt_del(:gB, :S2, :GOAL, :g1) = :g1 + 1, '家长删孩子的回答：返回墓碑代号');
SELECT t.ok((SELECT count(*) = 1 AND bool_and(value IS NULL) AND bool_and(respondent_account_id = :gB::uuid)
               FROM insight.self_report WHERE student_id = :S2 AND field_id = :GOAL),
            '历史全删，只留一条墓碑，墓碑记删除的家长（第十节第 3 条）');
SELECT t.ok(NOT (t.zt_read(:gB, :S2) ? :GOAL) AND NOT (t.zt_read(:gC, :S2) ? :GOAL), '删后两位家长都读不到这一项');
SELECT t.ok(NOT ((t.m_as('starbuddy_bff', :aS2, format('SELECT insight.onboarding_view(%L)::text', :S2))::jsonb -> 'reports') ? :GOAL),
            '学生自己的建档视图里这一题也没了');
SELECT t.throws(format($$SELECT t.zt_del(%L, %L, %L, %s)$$, :gC, :S2, :GOAL, :g1 + 1), 'P0002', '另一位家长再删：P0002（已经没有值）');
SELECT t.zt_put(:S2, :aS2, :GOAL, '{"text": "合成：删后重填"}');
SELECT t.ok((t.zt_read(:gB, :S2) -> :GOAL -> 'value' ->> 'text') = '合成：删后重填'
            AND (t.zt_read(:gB, :S2) -> :GOAL ->> 'generation')::int = :g1 + 2,
            '孩子带墓碑代号重填，家长又能看到');
SELECT t.gen_self(:S2, :DEV) AS d0 \gset
SELECT t.ok(t.zt_del(:aS2, :S2, :DEV, :d0) = :d0 + 1, '学生本人照样能删自己的');
SELECT t.ok((SELECT respondent_account_id = :aS2::uuid FROM insight.self_report WHERE student_id = :S2 AND field_id = :DEV),
            '学生删的墓碑记学生本人');

-- ================= 七、解除绑定 =================
UPDATE platform.guardian_student_link SET status = 'revoked' WHERE guardian_account_id = :gC AND student_id = :S2 AND status = 'active';
SELECT t.throws(format($$SELECT t.zt_read(%L, %L)$$, :gC, :S2), '42501', '解除绑定后读不到');
SELECT t.throws(format($$SELECT t.zt_del(%L, %L, %L, %s)$$, :gC, :S2, :GOAL, t.gen_self(:S2, :GOAL)), '42501', '解除绑定后删不了');

ROLLBACK;
