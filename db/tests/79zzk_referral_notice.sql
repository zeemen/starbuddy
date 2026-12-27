-- 0095 转介记录（specs/t6-referral-record 第二节、第六节）。全部合成数据（规则 8）；整个文件在一个事务里，结束回滚。
-- 判据：只有学习服务能记；谁都不能直接读写表；同一入口未跟进的只有一条；没有权限的教研只看得到汇总；领取才给学生 ID；
-- 只有领取人能标记结果；导出只给学生本人；随删除请求删。用 79m 的 t.m_as（以某角色、某账号执行）。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set aS1 '''a1000000-0000-4000-8000-0000000000a1'''
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set gA '''a0000000-0000-4000-8000-00000000000a'''
\set sf '''5f000000-0000-4000-8000-00000000005f'''
\set se '''5e000000-0000-4000-8000-00000000005e'''
\set sd '''5d000000-0000-4000-8000-00000000005d'''
\set sn '''f6000000-0000-4000-8000-0000000000f6'''
BEGIN;
CREATE FUNCTION t.rr(p_acct uuid, p_sql text) RETURNS text LANGUAGE sql AS $$ SELECT t.m_as('starbuddy_review', p_acct, p_sql) $$;
CREATE FUNCTION t.rec(p_student uuid, p_source text) RETURNS text LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_learning', NULL, format('SELECT platform.record_referral(%L, %L)::text', p_student, p_source)) $$;
-- 0048 的守卫只收 staff 账号；5d 是停用的（79b 建）
INSERT INTO platform.staff_permission (staff_id, permission, granted_by) VALUES
  (:sf, 'referral_followup', 'synthetic-dba'), (:se, 'referral_followup', 'synthetic-dba'), (:sd, 'referral_followup', 'synthetic-dba'),
  (:sn, 'cohort_correction', 'synthetic-dba');  -- 有别的权限不算

-- ================= 记 =================
SELECT t.rec(:S1, 'practice_chat');
SELECT t.rec(:S1, 'practice_chat');
SELECT t.rec(:S1, 'entry');
SELECT t.rec(:S2, 'entry');
SELECT t.ok((SELECT array_agg(source || ':' || times ORDER BY source) FROM platform.referral_notice WHERE student_id = :S1) = '{entry:1,practice_chat:2}',
            '转介记录：同一入口未跟进的只有一条，再触发加次数；不同入口各一条');
SELECT t.throws(format('SELECT t.rec(%L, ''other'')', :S1), '23514', '转介记录：入口只收登记过的两种');
SELECT t.throws_like(format('SELECT t.rec(%L, ''entry'')', gen_random_uuid()), '42501', 'not allowed', '转介记录：不存在的学生写不进');
SELECT t.ok((SELECT array_agg(attname::text ORDER BY attname) FROM pg_attribute WHERE attrelid = 'platform.referral_notice'::regclass AND attnum > 0 AND NOT attisdropped)
            = '{contact_views,first_at,id,last_at,outcome,resolved_at,seen_by,source,student_id,taken_at,taken_by,times}',
            '转介记录：没有存原话、置信度、理由的列（加列要先改规格）');

-- ================= 权限 =================
SELECT t.ok(NOT has_table_privilege(r, 'platform.referral_notice', 'SELECT, INSERT, UPDATE, DELETE')
            AND NOT has_any_column_privilege(r, 'platform.referral_notice', 'SELECT, INSERT, UPDATE'), format('转介记录：%s 不能直接读写表', r))
  FROM unnest(ARRAY['starbuddy_bff', 'starbuddy_learning', 'starbuddy_insight', 'starbuddy_review', 'starbuddy_scheduler', 'starbuddy_report', 'starbuddy_kge']) r;
SELECT t.ok((SELECT array_agg(r || ' ' || f ORDER BY r, f) FROM unnest(ARRAY['starbuddy_bff', 'starbuddy_learning', 'starbuddy_insight', 'starbuddy_review',
               'starbuddy_scheduler', 'starbuddy_report', 'starbuddy_kge']) r,
               unnest(ARRAY['record_referral(uuid,text)', 'referral_overview()', 'referral_open_list()', 'take_referral(uuid)', 'resolve_referral(uuid,text)']) f
              WHERE has_function_privilege(r, 'platform.' || f, 'EXECUTE'))
            = ARRAY['starbuddy_learning record_referral(uuid,text)', 'starbuddy_review referral_open_list()', 'starbuddy_review referral_overview()',
                    'starbuddy_review resolve_referral(uuid,text)', 'starbuddy_review take_referral(uuid)'],
            '转介记录：学习服务只能记，审核台只能看汇总、列、领、结，其余角色都不能调');

-- ================= 汇总：在职教研都能看，不含学生 =================
SELECT t.rr(:sn, 'SELECT platform.referral_overview()::text')::jsonb AS ov \gset
SELECT t.ok((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(:'ov'::jsonb) k) = '{followers,oldest_at,open,untaken}'
            AND (:'ov'::jsonb ->> 'open')::int = 3 AND (:'ov'::jsonb ->> 'untaken')::int = 3 AND (:'ov'::jsonb ->> 'followers')::int = 2,
            '转介汇总：没有权限的在职教研看得到条数与跟进人数（停用的不算），看不到是谁');
SELECT t.throws(format('SELECT t.rr(%L, %L)', :sd, 'SELECT platform.referral_overview()::text'), '42501', '转介汇总：停用的账号看不到');
SELECT t.throws(format('SELECT t.rr(%L, %L)', :aS1, 'SELECT platform.referral_overview()::text'), '42501', '转介汇总：学生账号看不到');

-- ================= 列表、领取、标记：只给有权限的在职教研 =================
SELECT id AS "R1" FROM platform.referral_notice WHERE student_id = :S1 AND source = 'practice_chat' \gset
SELECT id AS "R2" FROM platform.referral_notice WHERE student_id = :S2 \gset
SELECT t.throws(format('SELECT t.rr(%L, %L)', a, q), '42501', format('转介：没有权限或已停用的账号不能调（%s）', left(q, 40)))
  FROM unnest(ARRAY[:sn, :sd]::uuid[]) a,
       unnest(ARRAY['SELECT platform.referral_open_list()::text', format('SELECT platform.take_referral(%L)::text', :'R1'),
                    format('SELECT platform.resolve_referral(%L, ''false_alarm'')::text', :'R1')]) q;
SELECT t.rr(:sf, 'SELECT platform.referral_open_list()::text')::jsonb AS li \gset
SELECT t.ok(jsonb_array_length(:'li'::jsonb) = 3 AND position(:S1 IN :'li') = 0 AND position(:S2 IN :'li') = 0
            AND (SELECT bool_and((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(e) k) = '{first_at,id,last_at,mine,source,student_ref,taken,times}'
                                 AND e ->> 'student_ref' ~ '^s-[0-9a-f]{12}$') FROM jsonb_array_elements(:'li'::jsonb) e),
            '转介列表：只给不透明指针，不给学生 ID');
SELECT t.throws(format('SELECT t.rr(%L, %L)', :sf, format('SELECT platform.resolve_referral(%L, ''false_alarm'')::text', :'R1')), '23514',
                '转介：没领取不能标记结果');
SELECT t.rr(:sf, format('SELECT platform.take_referral(%L)::text', :'R1'))::jsonb AS tk \gset
SELECT t.ok(:'tk'::jsonb ->> 'student_id' = :S1 AND (:'tk'::jsonb ->> 'times')::int = 2
            AND (SELECT taken_by = :sf::uuid AND seen_by = ARRAY[:sf::uuid] FROM platform.referral_notice WHERE id = :'R1'),
            '转介领取：返回学生 ID，记下领取人与看过的人');
SELECT t.rr(:sf, format('SELECT platform.take_referral(%L)::text', :'R1'));
SELECT t.rr(:se, format('SELECT platform.take_referral(%L)::text', :'R1'));
SELECT t.ok((SELECT taken_by = :se::uuid AND seen_by = ARRAY[:sf, :se]::uuid[] FROM platform.referral_notice WHERE id = :'R1'),
            '转介领取：别的跟进人可以接手，先看过的人留在记录里，重复领取不重复记');
SELECT t.throws(format('SELECT t.rr(%L, %L)', :sf, format('SELECT platform.resolve_referral(%L, ''false_alarm'')::text', :'R1')), '23514',
                '转介：已被接手的，原来的领取人不能标记');
SELECT t.throws(format('SELECT t.rr(%L, %L)', :se, format('SELECT platform.resolve_referral(%L, ''depressed'')::text', :'R1')), '23514',
                '转介：结果只收三种，不能写对学生状态的判断');
SELECT t.throws(format('SELECT t.rr(%L, %L)', :se, format('SELECT platform.resolve_referral(%L, NULL)::text', :'R1')), '22023', '转介：结果不能为空');
SELECT t.rr(:se, format('SELECT platform.resolve_referral(%L, ''guardian_contacted'')::text', :'R1'));
SELECT t.ok((SELECT outcome = 'guardian_contacted' AND resolved_at = now() FROM platform.referral_notice WHERE id = :'R1')
            AND jsonb_array_length(t.rr(:se, 'SELECT platform.referral_open_list()::text')::jsonb) = 2, '转介：标记后不再出现在列表里');
SELECT t.throws(format('SELECT t.rr(%L, %L)', :se, format('SELECT platform.take_referral(%L)::text', :'R1')), 'P0002', '转介：跟进完的不能再领取');
SELECT t.throws(format('SELECT t.rr(%L, %L)', :se, format('SELECT platform.resolve_referral(%L, ''false_alarm'')::text', :'R1')), 'P0002', '转介：跟进完的不能再改结果');
SELECT t.rec(:S1, 'practice_chat');
SELECT t.ok((SELECT count(*) = 2 AND count(*) FILTER (WHERE resolved_at IS NULL AND times = 1 AND taken_by IS NULL) = 1
               FROM platform.referral_notice WHERE student_id = :S1 AND source = 'practice_chat'), '转介记录：跟进完再触发，另开一条');

-- ================= 导出与删除 =================
SELECT t.ok(NOT (t.p_bff(:gA, format('SELECT platform.export_student_data(%L)::text', :S1))::jsonb -> 'topics' ? 'referral_notices'),
            '转介记录：不进家长的导出包');
-- 本人导出要满 14 周岁，时钟口径在 79zze；这里直接以属主身份构建学生受众的包
SELECT set_config('app.account_id', :aS1, true);
SELECT platform.export_build(:S1, 'student') -> 'topics' -> 'referral_notices' AS ex \gset
SELECT t.ok(jsonb_array_length(:'ex'::jsonb) = 3
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(:'ex'::jsonb) e, jsonb_object_keys(e) k
                             WHERE k NOT IN ('source', 'first_at', 'last_at', 'times', 'resolved_at')),
            '转介记录：进学生本人的导出包，不含跟进人与结果');
SELECT set_config('app.account_id', '', true);
SELECT t.ok(EXISTS (SELECT 1 FROM platform.personal_table_registry WHERE relname = 'referral_notice' AND strategy = 'delete' AND erase_scope = 'evidence'),
            '转介记录：登记为随删除请求删除');
UPDATE platform.student_profile SET erased_at = now() WHERE id = :S2;
SELECT t.throws_like(format('SELECT t.rec(%L, ''practice_chat'')', :S2), '42501', 'not allowed', '转介记录：已删除的学生写不进');
SELECT t.throws_like(format('SELECT t.rec(%L, ''entry'')', :S2), '42501', 'not allowed', '转介记录：已删除的学生，已有的那条也不再加次数');
ROLLBACK;
