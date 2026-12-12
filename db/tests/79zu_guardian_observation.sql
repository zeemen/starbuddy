-- 0076 家长观察 outer.g8 五项改落 insight.guardian_report（specs/sie-guardian-observation）。全部合成数据（规则 8）。
-- 学生 S2（c2，账号 b1，家长 gB；本文件临时把 gC 也绑到 S2 当第二位家长），无关家长 gA（S1 的家长）。整个文件在一个事务里，结束回滚。
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set aS2 '''b1000000-0000-4000-8000-0000000000b1'''
\set gA '''a0000000-0000-4000-8000-00000000000a'''
\set gB '''b0000000-0000-4000-8000-00000000000b'''
\set gC '''cc000000-0000-4000-8000-0000000000cc'''
\set F '''outer.g8.sleep_schedule'''
BEGIN;
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES (:gC, :S2, 'invite');
-- 家长按当前代号写一条
CREATE FUNCTION t.zu_put(p_acct uuid, p_student uuid, p_field text, p_value text) RETURNS text LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.submit_guardian_report(%L, %L, %L, %s)::text',
                                                p_student, p_field, p_value, t.gen_guardian(p_student, p_acct, p_field))) $$;
CREATE FUNCTION t.zu_view(p_acct uuid, p_student uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT insight.onboarding_view(%L)::text', p_student))::jsonb $$;
CREATE FUNCTION t.zu_fields() RETURNS SETOF text LANGUAGE sql IMMUTABLE AS $$
  VALUES ('outer.g8.study_routine'), ('outer.g8.sleep_schedule'), ('outer.g8.accompany_style'), ('outer.g8.expectation'),
         ('outer.g8.school_communication') $$;

-- ================= 一、白名单、取值形状与建档步骤 =================
SELECT t.ok((SELECT count(*) FROM insight.report_field r JOIN t.zu_fields() f(id) ON f.id = r.field_id) = 5
            AND NOT EXISTS (SELECT 1 FROM insight.report_field r JOIN t.zu_fields() f(id) ON f.id = r.field_id WHERE r.respondent <> 'guardian'),
            '五项都在白名单的家长一侧，自述一侧没有');
SELECT t.ok((SELECT bool_and(insight.valid_report_value(f, '{"text": "合成：工作日九点半前睡"}')) FROM t.zu_fields() f), '五项都收 {"text": …}');
SELECT t.ok((SELECT bool_and(insight.valid_report_value(f, jsonb_build_object('text', repeat('字', 200)))) FROM t.zu_fields() f)
            AND NOT (SELECT bool_or(insight.valid_report_value(f, jsonb_build_object('text', repeat('字', 201)))) FROM t.zu_fields() f),
            '原文上限 200 字：200 字收，201 字拒');
SELECT t.ok(NOT (SELECT bool_or(insight.valid_report_value(f, v)) FROM t.zu_fields() f,
                   (VALUES ('{"text": ""}'::jsonb), ('{"text": "合成", "note": "多一个键"}'), ('{"note": "合成"}'), ('{"text": 3}'),
                           ('{"text": ["合成"]}'), (jsonb_build_object('text', '合成' || chr(10) || '换行')), ('"合成"'), ('{}')) v(v)),
            '空串、多键、换错键、非字符串、控制字符、非对象都拒');
SELECT t.ok(insight.valid_report_value('outer.g8.cooperation_capacity', '{"level": "regular"}')
            AND insight.valid_report_value('through.g9.near_term_goal', '{"text": "合成目标"}')
            AND NOT insight.valid_report_value('outer.g8.cooperation_capacity', '{"text": "合成"}')
            AND NOT insight.valid_report_value('outer.g8.unknown_topic', '{"text": "合成"}'),
            '原有字段的形状不变；白名单外的字段仍拒');
SELECT t.ok(pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'onboarding_progress_step_check'
                                    AND conrelid = 'insight.onboarding_progress'::regclass))
              ~ 'routine.*sleep.*accompany.*expectation'
            AND pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'onboarding_progress_step_check'
                                    AND conrelid = 'insight.onboarding_progress'::regclass)) !~ 'school_communication',
            '建档进度加四个步骤名；家校沟通不进建档步骤（第七节第 4 条）');
SELECT t.m_as('starbuddy_bff', :gB, format($$SELECT insight.record_onboarding_step(%L, 'sleep', 'skipped')::text$$, :S2));
SELECT t.ok(EXISTS (SELECT 1 FROM insight.onboarding_progress WHERE student_id = :S2 AND respondent_account_id = :gB AND step = 'sleep'),
            '家长能记新步骤的进度');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gB,
                       format($f$SELECT insight.record_onboarding_step(%L, 'school_communication', 'started')::text$f$, :S2)),
                '23514', '不在步骤列表里的名字仍拒');

-- ================= 二、旧表停用 =================
SELECT t.ok(NOT has_table_privilege('starbuddy_bff', 'platform.guardian_report', 'INSERT')
            AND has_table_privilege('starbuddy_bff', 'platform.guardian_report', 'SELECT')
            AND has_table_privilege('starbuddy_bff', 'platform.guardian_report', 'DELETE')
            AND NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'platform.guardian_report'::regclass AND polname = 'greport_write'),
            '旧表：BFF 没有 INSERT、写入策略已去掉；读、删照旧（第七节第 3 条）');
SELECT t.ok(obj_description('platform.guardian_report'::regclass, 'pg_class') ~ '已停用', '旧表注释写明停用');

-- ================= 三、家长写、读、改 =================
SELECT t.ok(t.zu_put(:gB, :S2, f, '{"text": "合成：' || f || '"}') IS NOT NULL, format('家长 gB 写 %s', f)) FROM t.zu_fields() f;
SELECT t.ok((SELECT count(*) FROM insight.guardian_report r JOIN t.zu_fields() f(id) ON f.id = r.field_id
              WHERE r.student_id = :S2 AND r.guardian_account_id = :gB AND r.superseded_at IS NULL AND r.source_type = 'guardian') = 5,
            '五项各一条当前值，来源记 guardian（规则 6）');
SELECT t.ok((SELECT bool_and(t.zu_view(:gB, :S2) -> 'reports' -> f ->> 'text' = '合成：' || f) FROM t.zu_fields() f),
            '家长自己的建档视图列出五项原文');
SELECT t.ok(t.zu_put(:gB, :S2, :F, '{"text": "合成：改过的作息"}') IS NOT NULL
            AND t.zu_view(:gB, :S2) -> 'reports' -> :F ->> 'text' = '合成：改过的作息',
            '改写：建档视图给出新值');
SELECT t.ok((SELECT count(*) FROM insight.guardian_report WHERE student_id = :S2 AND guardian_account_id = :gB AND field_id = :F
               AND superseded_at IS NULL) = 1
            AND (SELECT count(*) FROM insight.guardian_report WHERE student_id = :S2 AND guardian_account_id = :gB AND field_id = :F) = 2,
            '改写：旧值作废留作历史，只剩一条当前值');
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gB,
                            format($f$SELECT insight.submit_guardian_report(%L, %L, '{"text": "合成：过期页面"}', %s)::text$f$,
                                   :S2, :F, t.gen_guardian(:S2, :gB, :F) - 1)),
                     '55000', 'STALE_GENERATION', '拿着旧代号写：55000 STALE_GENERATION');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gB,
                       format($f$SELECT insight.submit_guardian_report(%L, %L, '{"text": ""}', %s)::text$f$,
                              :S2, :F, t.gen_guardian(:S2, :gB, :F))),
                '22023', '空原文：不合要求');

-- ================= 四、谁读不到、谁写不了 =================
SELECT t.ok(NOT (t.zu_view(:gC, :S2) -> 'reports') ? :F, '同一学生的另一位家长 gC 看不到 gB 写的');
SELECT t.ok(NOT (t.zu_view(:aS2, :S2) -> 'reports') ? :F, '学生本人的建档视图里没有家长观察');
SELECT t.ok(NOT has_table_privilege('starbuddy_bff', 'insight.guardian_report', 'SELECT'), 'BFF 不能直接读家长观察表，只能经建档视图');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                       format($f$SELECT insight.submit_guardian_report(%L, %L, '{"text": "合成"}', 0)::text$f$, :S2, :F)),
                '42501', '学生写不了家长观察');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                       format($f$SELECT insight.submit_self_report(%L, %L, '{"text": "合成"}', 0)::text$f$, :S2, :F)),
                '22023', '这五项没有学生自述一侧');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gA,
                       format($f$SELECT insight.submit_guardian_report(%L, %L, '{"text": "合成"}', 0)::text$f$, :S2, :F)),
                '42501', '没绑定的家长写不了');
SELECT t.ok(t.zu_put(:gC, :S2, :F, '{"text": "合成：gC 的看法"}') IS NOT NULL
            AND t.zu_view(:gC, :S2) -> 'reports' -> :F ->> 'text' = '合成：gC 的看法'
            AND t.zu_view(:gB, :S2) -> 'reports' -> :F ->> 'text' = '合成：改过的作息',
            '两位家长各存各的，说法不同两边都存、不合并（规则 6）');

-- ================= 五、逐条删除与导出 =================
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gA,
                            format($f$SELECT insight.delete_guardian_report(%L, %L, %s)::text$f$, :S2, :F, t.gen_guardian(:S2, :gB, :F))),
                     '42501', 'not allowed', '没绑定的家长删不了');
SELECT t.ok(t.m_as('starbuddy_bff', :gC, format($$SELECT insight.delete_guardian_report(%L, %L, %s)::text$$,
                                                 :S2, :F, t.gen_guardian(:S2, :gC, :F)))::int > 0
            AND t.zu_view(:gB, :S2) -> 'reports' -> :F ->> 'text' = '合成：改过的作息',
            'gC 删自己的那条，gB 的不受影响');
SELECT t.ok(t.m_as('starbuddy_bff', :gB, format($$SELECT insight.delete_guardian_report(%L, %L, %s)::text$$,
                                                 :S2, :F, t.gen_guardian(:S2, :gB, :F)))::int > 0
            AND NOT (t.zu_view(:gB, :S2) -> 'reports') ? :F,
            'gB 逐条删除：建档视图不再列出');
-- 与删除调用分开一条语句：同一语句里的子查询用语句开始时的快照，看不到删除结果
SELECT t.ok(NOT EXISTS (SELECT 1 FROM insight.guardian_report WHERE student_id = :S2 AND field_id = :F AND value IS NOT NULL),
            '两位家长都删过：表里只剩不带值的墓碑');
SELECT t.ok(t.zu_put(:gB, :S2, :F, '{"text": "合成：删后重填"}') IS NOT NULL
            AND t.zu_view(:gB, :S2) -> 'reports' -> :F ->> 'text' = '合成：删后重填', '删后能重新填写');
SELECT t.m_as('starbuddy_bff', :gB, format('SELECT platform.export_student_data(%L)::text', :S2)) AS ex \gset
SELECT t.ok((SELECT count(*) FROM jsonb_array_elements(:'ex'::jsonb -> 'topics' -> 'guardian_observations') o
              WHERE o ->> 'field_id' IN (SELECT * FROM t.zu_fields()) AND o ->> 'superseded_at' IS NULL) = 5,
            '导出（guardian_observations）含 gB 自己写的五项当前值');
SELECT t.ok(position('gC 的看法' IN :'ex') = 0, '导出不含另一位家长写的');

-- ================= 六、删除封口 =================
UPDATE platform.student_profile SET erased_at = now() WHERE id = :S2;
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gB,
                            format($f$SELECT insight.submit_guardian_report(%L, 'outer.g8.expectation', '{"text": "合成"}', %s)::text$f$,
                                   :S2, t.gen_guardian(:S2, :gB, 'outer.g8.expectation'))),
                     '42501', 'not allowed', '已删除的档案：五项也写不进（删除封口 0067）');
UPDATE platform.student_profile SET erased_at = NULL WHERE id = :S2;

ROLLBACK;
