-- 0096 转介跟进人查看监护人手机号（specs/referral-contact）。全部合成数据（规则 8）；整个文件在一个事务里，结束回滚。
-- 判据：只有当前领取人、只在没跟进完时能看；只给有效绑定且未停用的监护人；每看一次记一条；记录里没有手机号，也不进导出包。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set aS1 '''a1000000-0000-4000-8000-0000000000a1'''
\set sf '''5f000000-0000-4000-8000-00000000005f'''
\set se '''5e000000-0000-4000-8000-00000000005e'''
\set sd '''5d000000-0000-4000-8000-00000000005d'''
\set sn '''f6000000-0000-4000-8000-0000000000f6'''
\set g1 '''96000000-0000-4000-8000-0000000000a1'''
\set g2 '''96000000-0000-4000-8000-0000000000a2'''
\set g3 '''96000000-0000-4000-8000-0000000000a3'''
\set s9 '''96000000-0000-4000-8000-0000000000c1'''
\set h9 '''96000000-0000-4000-8000-0000000000b1'''
\set a9 '''96000000-0000-4000-8000-0000000000a9'''
BEGIN;
CREATE FUNCTION t.rr(p_acct uuid, p_sql text) RETURNS text LANGUAGE sql AS $$ SELECT t.m_as('starbuddy_review', p_acct, p_sql) $$;
INSERT INTO platform.staff_permission (staff_id, permission, granted_by) VALUES
  (:sf, 'referral_followup', 'synthetic-dba'), (:se, 'referral_followup', 'synthetic-dba'), (:sd, 'referral_followup', 'synthetic-dba'),
  (:sn, 'cohort_correction', 'synthetic-dba');
-- 一个学生、三位监护人：建档的、受邀的、已解除绑定的
INSERT INTO platform.account (id, kind) VALUES (:g1, 'guardian'), (:g2, 'guardian'), (:g3, 'guardian'), (:a9, 'student');
INSERT INTO platform.account_contact (account_id, phone_e164, verified_at) VALUES
  (:g1, '+99900009601', now()), (:g2, '+99900009602', now()), (:g3, '+99900009603', now());
INSERT INTO platform.household (id, created_by_account) VALUES (:h9, :g1);
INSERT INTO platform.student_profile (id, account_id, household_id, grade, region, birth_year_month) VALUES (:s9, :a9, :h9, 8, 'nanjing', '2013-03-01');
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, status, granted_via, created_at, revoked_at) VALUES
  (:g1, :s9, 'active', 'household_creator', now() - interval '3 days', NULL), (:g2, :s9, 'active', 'invite', now() - interval '2 days', NULL),
  (:g3, :s9, 'revoked', 'invite', now() - interval '1 day', now());
SELECT t.m_as('starbuddy_learning', NULL, format('SELECT platform.record_referral(%L, ''entry'')::text', :s9));
SELECT id AS "R9" FROM platform.referral_notice WHERE student_id = :s9 \gset
SELECT format('SELECT platform.referral_contact(%L)::text', :'R9') AS q \gset

-- ================= 谁能看 =================
SELECT t.ok((SELECT array_agg(r) FROM unnest(ARRAY['starbuddy_bff', 'starbuddy_learning', 'starbuddy_insight', 'starbuddy_review', 'starbuddy_scheduler',
               'starbuddy_report', 'starbuddy_kge']) r WHERE has_function_privilege(r, 'platform.referral_contact(uuid)', 'EXECUTE')) = '{starbuddy_review}',
            '监护人手机号：只有审核台角色能调');
SELECT t.ok(NOT has_table_privilege('starbuddy_review', 'platform.account_contact', 'SELECT')
            AND NOT has_any_column_privilege('starbuddy_review', 'platform.account_contact', 'SELECT'), '监护人手机号：审核台角色不能直接读联系方式表');
SELECT t.throws(format('SELECT t.rr(%L, %L)', a, :'q'), '42501', '监护人手机号：没有权限、停用的教研与学生账号都看不到')
  FROM unnest(ARRAY[:sn, :sd, :aS1]::uuid[]) a;
SELECT t.throws(format('SELECT t.rr(%L, %L)', :sf, :'q'), '23514', '监护人手机号：没领取不能看');
SELECT t.rr(:se, format('SELECT platform.take_referral(%L)::text', :'R9'));
SELECT t.throws(format('SELECT t.rr(%L, %L)', :sf, :'q'), '23514', '监护人手机号：别人领取的不能看');
SELECT t.ok((SELECT contact_views = '[]' FROM platform.referral_notice WHERE id = :'R9'), '监护人手机号：没看成的不留查看记录');
SELECT t.throws(format('SELECT t.rr(%L, %L)', :se, format('SELECT platform.referral_contact(%L)::text', gen_random_uuid())), 'P0002',
                '监护人手机号：记录不存在');

-- ================= 看到什么、留什么 =================
SELECT t.rr(:se, :'q')::jsonb AS c1 \gset
SELECT t.ok(:'c1'::jsonb = jsonb_build_object('id', :'R9', 'phones', jsonb_build_array('+99900009601', '+99900009602')),
            '监护人手机号：只给有效绑定的监护人，先绑定的在前；只有手机号，没有账号与绑定方式');
SELECT t.rr(:se, :'q');
SELECT t.ok((SELECT jsonb_array_length(contact_views) = 2 AND contact_views -> 0 ->> 'by' = :se AND contact_views -> 0 ? 'at'
                    AND position('+999' IN contact_views::text) = 0 AND seen_by = ARRAY[:se::uuid]
               FROM platform.referral_notice WHERE id = :'R9'), '监护人手机号：每看一次记一条，记下谁与什么时候，不存手机号');
UPDATE platform.account SET status = 'disabled' WHERE id = :g1;
SELECT t.ok(t.rr(:se, :'q')::jsonb -> 'phones' = '["+99900009602"]', '监护人手机号：停用的监护人账号不给');
UPDATE platform.guardian_student_link SET status = 'revoked', revoked_at = now() WHERE student_id = :s9 AND status = 'active';
SELECT t.ok(t.rr(:se, :'q')::jsonb -> 'phones' = '[]', '监护人手机号：没有有效绑定时是空的，不报错');
-- 接手之后，先前的领取人不能再看
SELECT t.rr(:sf, format('SELECT platform.take_referral(%L)::text', :'R9'));
SELECT t.throws(format('SELECT t.rr(%L, %L)', :se, :'q'), '23514', '监护人手机号：被接手后，先前的领取人不能再看');
SELECT t.rr(:sf, format('SELECT platform.resolve_referral(%L, ''guardian_contacted'')::text', :'R9'));
SELECT t.throws(format('SELECT t.rr(%L, %L)', :sf, :'q'), 'P0002', '监护人手机号：跟进完就不能再看');

-- ================= 导出 =================
SELECT set_config('app.account_id', :a9, true);
SELECT t.ok((SELECT position('contact_views' IN x::text) = 0 AND position(:se IN x::text) = 0 AND jsonb_array_length(x) = 1
               FROM (SELECT platform.export_build(:s9, 'student') -> 'topics' -> 'referral_notices' AS x) e), '监护人手机号：查看记录不进导出包');
SELECT set_config('app.account_id', '', true);
ROLLBACK;
