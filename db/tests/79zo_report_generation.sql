-- 0068 学生自述与家长观察的代号与过期版本拒绝（specs/sie-deletion-generation 第二节第 2 步第 1、2 条，PR 2b）。
-- 两会话交错（拿着旧代号的并发提交被拒）在 db/tests/race_sie.sh 的场景 S8。全部合成数据（规则 8）：
-- 学生 S2（c2，账号 b1），家长 gB；临时把 gC 绑定到 S2 当第二位家长。整个文件在一个事务里，结束回滚。
-- 前面的文件可能已给 S2 写过这些字段（已提交），所以起点 b0 / g0 现读，不写死。
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set aS2 '''b1000000-0000-4000-8000-0000000000b1'''
\set gB '''b0000000-0000-4000-8000-00000000000b'''
\set gC '''cc000000-0000-4000-8000-0000000000cc'''
BEGIN;
SELECT t.gen_self(:S2, 'middle.g6.stated_interests') AS b0 \gset
SELECT t.gen_guardian(:S2, :gB, 'outer.g1.tutoring') AS g0 \gset

-- ================= 一、签名：只有带代号的四参数版本 =================
SELECT t.ok(to_regprocedure('insight.submit_self_report(uuid, text, jsonb)') IS NULL
            AND to_regprocedure('insight.submit_guardian_report(uuid, text, jsonb)') IS NULL,
            '三参数的旧版本已删除：不带代号的写入无处可走');
SELECT t.ok((SELECT bool_and(p.prosecdef AND pg_get_userbyid(p.proowner) = 'starbuddy_authz' AND p.proconfig IS NOT NULL)
               FROM pg_proc p WHERE p.oid IN ('insight.submit_self_report(uuid, text, jsonb, integer)'::regprocedure,
                                              'insight.submit_guardian_report(uuid, text, jsonb, integer)'::regprocedure)),
            '四参数版本：SECURITY DEFINER，属主 authz，search_path 固定');

-- ================= 二、学生自述：代号逐次加一，旧代号被拒 =================
SELECT t.ok(t.m_as('starbuddy_bff', :aS2, format($$SELECT insight.submit_self_report(%L, 'middle.g6.stated_interests', '{"text": "合成兴趣一"}', %s)::text$$,
                                                  :S2, :b0)) IS NOT NULL,
            '带上读到的代号可以写');
SELECT t.ok((SELECT generation FROM insight.self_report WHERE student_id = :S2 AND field_id = 'middle.g6.stated_interests' AND superseded_at IS NULL)
            = :b0 + 1, '新行的代号是读到的代号加一');
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                            format($f$SELECT insight.submit_self_report(%L, 'middle.g6.stated_interests', '{"text": "过期页面"}', %s)::text$f$, :S2, :b0)),
                     '55000', 'STALE_GENERATION', '拿着旧代号提交：55000 STALE_GENERATION');
SELECT t.ok((SELECT value ->> 'text' FROM insight.self_report WHERE student_id = :S2 AND field_id = 'middle.g6.stated_interests' AND superseded_at IS NULL)
            = '合成兴趣一' AND (SELECT max(generation) FROM insight.self_report WHERE student_id = :S2 AND field_id = 'middle.g6.stated_interests') = :b0 + 1,
            '被拒的旧代号写入不留行，当前值不变');
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                            format($f$SELECT insight.submit_self_report(%L, 'middle.g6.stated_interests', '{"text": "跳号"}', %s)::text$f$, :S2, :b0 + 5)),
                     '55000', 'STALE_GENERATION', '代号比当前大（不是读来的）同样被拒');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                       format($f$SELECT insight.submit_self_report(%L, 'middle.g6.stated_interests', '{"text": "x"}', NULL)::text$f$, :S2)),
                '22023', '代号为空：取值不合要求');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                       format($f$SELECT insight.submit_self_report(%L, 'middle.g6.stated_interests', '{"text": "x"}', -1)::text$f$, :S2)),
                '22023', '代号为负：取值不合要求');
SELECT t.ok(t.m_as('starbuddy_bff', :aS2, format($$SELECT insight.submit_self_report(%L, 'middle.g6.stated_interests', '{"text": "合成兴趣二"}', %s)::text$$,
                                                  :S2, :b0 + 1)) IS NOT NULL, '带上新代号再改可以写');
SELECT t.ok((SELECT array_agg(generation ORDER BY generation) FROM insight.self_report
                  WHERE student_id = :S2 AND field_id = 'middle.g6.stated_interests' AND generation > :b0) = ARRAY[:b0 + 1, :b0 + 2],
            '再改之后代号接着加一，旧行保留为历史');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gB,
                       format($f$SELECT insight.submit_self_report(%L, 'middle.g6.stated_interests', '{"text": "x"}', %s)::text$f$, :S2, :b0 + 2)),
                '42501', '代号对得上也不能越权：家长仍不能写学生自述');

-- ================= 三、视图：generations 带出调用者自己那一方的代号 =================
SELECT t.ok((t.m_as('starbuddy_bff', :aS2, format('SELECT insight.onboarding_view(%L)::text', :S2))::jsonb
               #>> '{generations,middle.g6.stated_interests}')::int = :b0 + 2,
            '学生的建档视图带出自己字段的最大代号');
SELECT t.ok(NOT ((t.m_as('starbuddy_bff', :aS2, format('SELECT insight.onboarding_view(%L)::text', :S2))::jsonb -> 'generations') ? 'outer.g8.cooperation_capacity')
            AND NOT ((t.m_as('starbuddy_bff', :gB, format('SELECT insight.onboarding_view(%L)::text', :S2))::jsonb -> 'generations') ? 'middle.g6.stated_interests'),
            '代号也互不可见：学生看不到家长字段的代号，家长看不到学生字段的代号');

-- ================= 四、家长观察：按每位家长各计各的 =================
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES (:gC, :S2, 'invite');
SELECT t.ok(t.m_as('starbuddy_bff', :gB, format($$SELECT insight.submit_guardian_report(%L, 'outer.g1.tutoring', '{"subjects": ["aya"]}', %s)::text$$,
                                                 :S2, :g0)) IS NOT NULL,
            '家长带上读到的代号可以写');
SELECT t.ok(t.m_as('starbuddy_bff', :gC, format($$SELECT insight.submit_guardian_report(%L, 'outer.g1.tutoring', '{"subjects": ["wenli"]}', %s)::text$$,
                                                 :S2, t.gen_guardian(:S2, :gC, 'outer.g1.tutoring'))) IS NOT NULL,
            '另一位家长写同一字段，用自己的代号，不受第一位家长的影响（不互相 409）');
SELECT t.ok(t.m_as('starbuddy_bff', :gC, format($$SELECT insight.submit_guardian_report(%L, 'outer.g1.tutoring', '{"subjects": ["zhixing"]}', %s)::text$$,
                                                 :S2, t.gen_guardian(:S2, :gC, 'outer.g1.tutoring'))) IS NOT NULL,
            '另一位家长再改一次（它的代号比第一位家长的大，下面能看出视图是否按家长分开）');
SELECT t.ok((SELECT generation FROM insight.guardian_report WHERE student_id = :S2 AND guardian_account_id = :gB AND field_id = 'outer.g1.tutoring'
               AND superseded_at IS NULL) = :g0 + 1
            AND (t.m_as('starbuddy_bff', :gB, format('SELECT insight.onboarding_view(%L)::text', :S2))::jsonb #>> '{generations,outer.g1.tutoring}')::int = :g0 + 1,
            '第二位家长写了两次，第一位家长的代号与视图里的代号都不变');
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gB,
                            format($f$SELECT insight.submit_guardian_report(%L, 'outer.g1.tutoring', '{"subjects": ["zhixing"]}', %s)::text$f$, :S2, :g0)),
                     '55000', 'STALE_GENERATION', '家长拿着旧代号提交：55000 STALE_GENERATION');

-- ================= 五、代号不能改：只追加守卫按全部列比较 =================
SELECT t.throws($$UPDATE insight.self_report SET generation = generation + 10
                   WHERE student_id = 'c2000000-0000-4000-8000-0000000000c2' AND field_id = 'middle.g6.stated_interests' AND superseded_at IS NULL$$,
                '42501', '代号不能改（超级用户直接改也被只追加守卫拒绝）');
SELECT t.throws($$UPDATE insight.guardian_report SET superseded_at = now(), generation = 999
                   WHERE student_id = 'c2000000-0000-4000-8000-0000000000c2' AND field_id = 'outer.g1.tutoring' AND superseded_at IS NULL$$,
                '42501', '标为已替换时也不能顺手改代号');
SELECT t.ok((SELECT count(*) FROM pg_constraint WHERE conname IN ('self_report_generation', 'guardian_report_generation') AND contype = 'c') = 2
            AND to_regclass('insight.self_report_generation_key') IS NOT NULL AND to_regclass('insight.guardian_report_generation_key') IS NOT NULL,
            '代号从 1 起（检查约束），同一键下不重号（唯一索引）');
ROLLBACK;
