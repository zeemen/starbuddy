-- 0097、0098 转介记录保留期清理（specs/referral-retention）。全部合成数据（规则 8）；整个文件在一个事务里，结束回滚。
-- 判据：跟进完超过 180 天的删；同一学生总共只触发 1 次、没人领取、超过 90 天的删（0098）；其余没跟进完的不管多久都不删；分批、先删最早的；只授定时任务；时钟不能晚于现在。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set sf '''5f000000-0000-4000-8000-00000000005f'''
BEGIN;
DELETE FROM platform.referral_notice;
INSERT INTO platform.referral_notice (id, student_id, source, first_at, last_at, taken_by, taken_at, outcome, resolved_at) VALUES
  ('97000000-0000-4000-8000-000000000001', :S1, 'entry', now() - interval '400 days', now() - interval '400 days', :sf, now() - interval '399 days', 'false_alarm', now() - interval '300 days'),
  ('97000000-0000-4000-8000-000000000002', :S1, 'entry', now() - interval '400 days', now() - interval '400 days', :sf, now() - interval '399 days', 'other_channel', now() - interval '181 days'),
  ('97000000-0000-4000-8000-000000000003', :S1, 'entry', now() - interval '400 days', now() - interval '400 days', :sf, now() - interval '399 days', 'other_channel', now() - interval '180 days'),
  ('97000000-0000-4000-8000-000000000004', :S1, 'entry', now() - interval '400 days', now() - interval '400 days', :sf, now() - interval '399 days', NULL, NULL),
  ('97000000-0000-4000-8000-000000000005', :S2, 'entry', now() - interval '400 days', now() - interval '400 days', NULL, NULL, NULL, NULL);
UPDATE platform.referral_notice SET times = 2 WHERE id = '97000000-0000-4000-8000-000000000005';
CREATE FUNCTION t.left_ids() RETURNS text LANGUAGE sql AS $$ SELECT string_agg(right(id::text, 1), '' ORDER BY id) FROM platform.referral_notice $$;

SELECT t.ok((SELECT array_agg(r) FROM unnest(ARRAY['starbuddy_bff', 'starbuddy_learning', 'starbuddy_insight', 'starbuddy_review', 'starbuddy_scheduler',
               'starbuddy_report', 'starbuddy_kge']) r
              WHERE has_function_privilege(r, 'platform.retention_purge_referral_notice(timestamptz, integer)', 'EXECUTE')) = '{starbuddy_scheduler}',
            '转介保留期：只授定时任务');
SELECT t.throws(format('SELECT t.m_as(%L, NULL, %L)', 'starbuddy_scheduler', q), '22023', '转介保留期：未来时钟与超出范围的批量都拒绝')
  FROM unnest(ARRAY['SELECT platform.retention_purge_referral_notice(now() + interval ''1 minute'', 10)::text',
                    'SELECT platform.retention_purge_referral_notice(now(), 0)::text', 'SELECT platform.retention_purge_referral_notice(now(), 10001)::text']) q;
SELECT t.m_as('starbuddy_scheduler', NULL, 'SELECT platform.retention_purge_referral_notice(now(), 1)::text') AS p1 \gset
SELECT t.ok(:'p1' = '1' AND t.left_ids() = '2345', '转介保留期：每次至多一批，先删最早跟进完的');
SELECT t.m_as('starbuddy_scheduler', NULL, 'SELECT platform.retention_purge_referral_notice(now(), 10)::text') AS p2 \gset
SELECT t.ok(:'p2' = '1' AND t.left_ids() = '345', '转介保留期：只删跟进完超过 180 天的，正好 180 天的还在，没跟进完的再久也不删');
SELECT t.ok(t.m_as('starbuddy_scheduler', NULL, 'SELECT platform.retention_purge_referral_notice(now(), 10)::text') = '0', '转介保留期：没有到期的返回 0');

-- 0098：只触发 1 次的。先清空，每个学生一种情形
DELETE FROM platform.referral_notice;
INSERT INTO platform.account (id, kind)
  SELECT ('98a00000-0000-4000-8000-00000000000' || i)::uuid, 'student' FROM generate_series(1, 6) i;
INSERT INTO platform.student_profile (id, account_id, household_id, grade, region, textbook_version, birth_year_month)
  SELECT ('98000000-0000-4000-8000-00000000000' || i)::uuid, ('98a00000-0000-4000-8000-00000000000' || i)::uuid,
         (SELECT household_id FROM platform.student_profile WHERE id = :S1), 8, 'nanjing', 'bubian-2024', '2013-04-01' FROM generate_series(1, 6) i;
INSERT INTO platform.referral_notice (id, student_id, source, first_at, last_at, times, taken_by, taken_at, outcome, resolved_at)
SELECT ('98000000-0000-4000-8000-00000000000' || v.k)::uuid, ('98000000-0000-4000-8000-00000000000' || v.s)::uuid, v.src,
       now() - make_interval(days => v.d), now() - make_interval(days => v.d), v.n,
       CASE WHEN v.taken THEN :sf::uuid END, CASE WHEN v.taken THEN now() - interval '1 day' END,
       CASE WHEN v.done THEN 'false_alarm' END, CASE WHEN v.done THEN now() - interval '1 day' END
  FROM (VALUES (1, 1, 'entry', 91, 1, false, false),           -- 1 次、没人领取、超过 90 天：删
               (2, 2, 'entry', 90, 1, false, false),           -- 正好 90 天：留
               (3, 3, 'entry', 400, 2, false, false),          -- 够 2 次没处理：留
               (4, 4, 'entry', 400, 1, true, false),           -- 有人领取：留
               (5, 5, 'entry', 400, 1, false, false),          -- 两个入口各 1 次，加起来 2 次：都留
               (6, 5, 'practice_chat', 400, 1, false, false),
               (7, 6, 'entry', 400, 1, false, false),          -- 另一条已跟进完，不算在内：删这一条
               (8, 6, 'practice_chat', 400, 1, true, true)) v(k, s, src, d, n, taken, done);
SELECT t.m_as('starbuddy_scheduler', NULL, 'SELECT platform.retention_purge_referral_notice(now(), 1)::text') AS p3 \gset
SELECT t.ok(:'p3' = '1' AND t.left_ids() = '1234568', '转介保留期：只触发 1 次的也按批删，先删最早的');
SELECT t.m_as('starbuddy_scheduler', NULL, 'SELECT platform.retention_purge_referral_notice(now(), 10)::text') AS p4 \gset
SELECT t.ok(:'p4' = '1' AND t.left_ids() = '234568',
            '转介保留期：只触发 1 次、没人领取、超过 90 天的删；正好 90 天、够 2 次、有人领取、两个入口加起来 2 次的都留');
ROLLBACK;
