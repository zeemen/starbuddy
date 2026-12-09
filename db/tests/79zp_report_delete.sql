-- 0069 建档答案逐条删除（specs/sie-deletion-generation 第二节第 3 步 3a）。两会话交错（删除与带旧代号的写入并发）在 race_sie.sh 的 S9。
-- 全部合成数据（规则 8）：学生 S2（c2，账号 b1），家长 gB；临时把 gC 绑定到 S2 当第二位家长。整个文件在一个事务里，结束回滚。
-- 前面的文件可能已给 S2 写过这些字段（已提交），所以起点 b0 / g0 现读，不写死。
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set aS2 '''b1000000-0000-4000-8000-0000000000b1'''
\set gB '''b0000000-0000-4000-8000-00000000000b'''
\set gC '''cc000000-0000-4000-8000-0000000000cc'''
\set SF '''middle.g6.self_pain_points'''
\set GF '''outer.g1.devices'''
BEGIN;
SELECT t.gen_self(:S2, :SF) AS b0 \gset
SELECT t.gen_guardian(:S2, :gB, :GF) AS g0 \gset

-- ================= 一、签名与权限 =================
SELECT t.ok((SELECT bool_and(p.prosecdef AND pg_get_userbyid(p.proowner) = 'starbuddy_authz' AND p.proconfig IS NOT NULL)
               FROM pg_proc p WHERE p.oid IN ('insight.delete_self_report(uuid, text, integer)'::regprocedure,
                                              'insight.delete_guardian_report(uuid, text, integer)'::regprocedure)),
            '两个删除函数：SECURITY DEFINER，属主 authz，search_path 固定');
SELECT t.ok(NOT has_table_privilege('starbuddy_bff', 'insight.self_report', 'DELETE')
            AND NOT has_table_privilege('starbuddy_bff', 'insight.guardian_report', 'DELETE'),
            'BFF 没有两张表的 DELETE 权限，只能经删除函数');

-- ================= 二、学生删自己的自述 =================
SELECT t.ok(t.m_as('starbuddy_bff', :aS2, format($$SELECT insight.submit_self_report(%L, %L, '{"points": ["concept"]}', %s)::text$$,
                                                  :S2, :SF, :b0)) IS NOT NULL, '先写一条（之后删掉它）');
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                            format($f$SELECT insight.delete_self_report(%L, %L, %s)::text$f$, :S2, :SF, :b0)),
                     '55000', 'STALE_GENERATION', '拿着写入前的旧代号删：55000 STALE_GENERATION（过期页面删不掉更新的值）');
SELECT t.ok((SELECT value IS NOT NULL FROM insight.self_report WHERE student_id = :S2 AND field_id = :SF AND superseded_at IS NULL),
            '被拒的删除不动当前值');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                       format($f$SELECT insight.delete_self_report(%L, %L, NULL)::text$f$, :S2, :SF)),
                '22023', '代号为空：不合要求');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                       format($f$SELECT insight.delete_self_report(%L, 'outer.g8.cooperation_capacity', %s)::text$f$, :S2, :b0 + 1)),
                '22023', '学生删家长字段：不合要求（自述没有这个字段）');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gB,
                       format($f$SELECT insight.delete_self_report(%L, %L, %s)::text$f$, :S2, :SF, :b0 + 1)),
                '42501', '家长不能删孩子的自述（3a 口径：家长读不到孩子的自述）');
SELECT t.ok(t.m_as('starbuddy_bff', :aS2, format($$SELECT insight.delete_self_report(%L, %L, %s)::text$$, :S2, :SF, :b0 + 1))::int = :b0 + 2,
            '带上读到的代号删除：返回墓碑的代号（旧代号加一）');
SELECT t.ok((SELECT count(*) FROM insight.self_report WHERE student_id = :S2 AND field_id = :SF) = 1
            AND (SELECT value IS NULL AND superseded_at IS NULL AND generation = :b0 + 2
                   FROM insight.self_report WHERE student_id = :S2 AND field_id = :SF),
            '这个字段的历史全部物理删除，只剩一条不带值的墓碑');
SELECT t.ok(coalesce(current_setting('starbuddy.report_delete', true), '') = '', '删完放行参数已清空');
SELECT t.ok(NOT ((t.m_as('starbuddy_bff', :aS2, format('SELECT insight.onboarding_view(%L)::text', :S2))::jsonb -> 'reports') ? :SF)
            AND (t.m_as('starbuddy_bff', :aS2, format('SELECT insight.onboarding_view(%L)::text', :S2))::jsonb
                  -> 'generations' ->> :SF)::int = :b0 + 2,
            '建档视图不再列出这个答案，代号仍是墓碑的代号');
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                            format($f$SELECT insight.delete_self_report(%L, %L, %s)::text$f$, :S2, :SF, :b0 + 2)),
                     'P0002', 'NOTHING_TO_DELETE', '已经删过（当前是墓碑）再删：P0002 NOTHING_TO_DELETE');
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                            format($f$SELECT insight.delete_self_report(%L, 'middle.g6.learning_mode_preference', %s)::text$f$,
                                   :S2, t.gen_self(:S2, 'middle.g6.learning_mode_preference'))),
                     'P0002', 'NOTHING_TO_DELETE', '从没写过的字段（或只有墓碑）删除：P0002 NOTHING_TO_DELETE');

-- 墓碑挡住旧值复活
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                            format($f$SELECT insight.submit_self_report(%L, %L, '{"points": ["time"]}', %s)::text$f$, :S2, :SF, :b0 + 1)),
                     '55000', 'STALE_GENERATION', '删除前打开的页面拿旧代号提交：被拒，删掉的值不会被写回');
SELECT t.ok(t.m_as('starbuddy_bff', :aS2, format($$SELECT insight.submit_self_report(%L, %L, '{"points": ["writing"]}', %s)::text$$,
                                                  :S2, :SF, :b0 + 2)) IS NOT NULL, '带墓碑的代号可以重新写');
SELECT t.ok((SELECT array_agg((generation - :b0)::text || ':' || coalesce(value::text, '墓碑') || ':' || (superseded_at IS NULL)::text ORDER BY generation)
               FROM insight.self_report WHERE student_id = :S2 AND field_id = :SF)
            = ARRAY['2:墓碑:false', '3:{"points": ["writing"]}:true'],
            '重新写之后：墓碑成为历史，新值代号接着加一');

-- ================= 三、家长删自己写的观察，各删各的 =================
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES (:gC, :S2, 'invite');
SELECT t.ok(t.m_as('starbuddy_bff', :gB, format($$SELECT insight.submit_guardian_report(%L, %L, '{"devices": ["phone"]}', %s)::text$$,
                                                 :S2, :GF, :g0)) IS NOT NULL, '家长 gB 写一条');
SELECT t.ok(t.m_as('starbuddy_bff', :gC, format($$SELECT insight.submit_guardian_report(%L, %L, '{"devices": ["tablet"]}', %s)::text$$,
                                                 :S2, :GF, t.gen_guardian(:S2, :gC, :GF))) IS NOT NULL, '家长 gC 写同一字段');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                       format($f$SELECT insight.delete_guardian_report(%L, %L, %s)::text$f$, :S2, :GF, :g0 + 1)),
                '42501', '学生不能删家长的观察');
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gB,
                            format($f$SELECT insight.delete_guardian_report(%L, %L, %s)::text$f$, :S2, :GF, :g0)),
                     '55000', 'STALE_GENERATION', '家长拿写入前的旧代号删：55000 STALE_GENERATION');
SELECT t.ok(t.m_as('starbuddy_bff', :gB, format($$SELECT insight.delete_guardian_report(%L, %L, %s)::text$$, :S2, :GF, :g0 + 1))::int = :g0 + 2,
            'gB 删自己的观察：返回墓碑代号');
SELECT t.ok((SELECT count(*) FROM insight.guardian_report WHERE student_id = :S2 AND guardian_account_id = :gB AND field_id = :GF) = 1
            AND (SELECT value IS NULL FROM insight.guardian_report WHERE student_id = :S2 AND guardian_account_id = :gB AND field_id = :GF),
            'gB 这个字段只剩墓碑');
SELECT t.ok((SELECT value ->> 0 FROM (SELECT value -> 'devices' AS value FROM insight.guardian_report
               WHERE student_id = :S2 AND guardian_account_id = :gC AND field_id = :GF AND superseded_at IS NULL) x) = 'tablet',
            'gC 写的同一字段不受影响（家长不能删另一位家长的观察）');
SELECT t.ok(NOT ((t.m_as('starbuddy_bff', :gB, format('SELECT insight.onboarding_view(%L)::text', :S2))::jsonb -> 'reports') ? :GF)
            AND (t.m_as('starbuddy_bff', :gC, format('SELECT insight.onboarding_view(%L)::text', :S2))::jsonb -> 'reports') ? :GF,
            '视图：gB 看不到自己删掉的答案，gC 照常看到自己的');
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gB,
                            format($f$SELECT insight.submit_guardian_report(%L, %L, '{"devices": ["phone"]}', %s)::text$f$, :S2, :GF, :g0 + 1)),
                     '55000', 'STALE_GENERATION', '家长拿删除前的旧代号提交：被拒');

-- ================= 四、守卫：只有删除函数能删 =================
SELECT t.throws(format($$DELETE FROM insight.self_report WHERE student_id = %L AND field_id = %L$$, :S2, :SF),
                '42501', '超级用户直接删：只追加守卫拒绝');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_authz', NULL, %L)$$,
                       format($f$WITH c AS (SELECT set_config('starbuddy.report_delete', %L, true))
                                 DELETE FROM insight.self_report WHERE student_id = %L AND field_id = %L AND EXISTS (SELECT 1 FROM c) RETURNING id::text$f$,
                              'self_report:' || :S2 || ':middle.g6.stated_interests', :S2, :SF)),
                '42501', '放行参数写的是别的字段：守卫拒绝（参数必须与被删的行对上）');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_authz', NULL, %L)$$,
                       format($f$WITH c AS (SELECT set_config('starbuddy.report_delete', %L, true))
                                 DELETE FROM insight.guardian_report WHERE student_id = %L AND guardian_account_id = %L AND field_id = %L
                                   AND EXISTS (SELECT 1 FROM c) RETURNING id::text$f$,
                              'guardian_report:' || :S2 || ':' || :gB || ':' || :GF, :S2, :gC, :GF)),
                '42501', '放行参数写的是 gB：删不了 gC 的行');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                       format($f$WITH c AS (SELECT set_config('starbuddy.report_delete', %L, true))
                                 DELETE FROM insight.self_report WHERE student_id = %L AND field_id = %L AND EXISTS (SELECT 1 FROM c) RETURNING id::text$f$,
                              'self_report:' || :S2 || ':' || :SF, :S2, :SF)),
                '42501', 'BFF 自己设了放行参数也删不了（没有 DELETE 权限）');
SELECT t.throws($$UPDATE insight.self_report SET value = NULL
                   WHERE student_id = 'c2000000-0000-4000-8000-0000000000c2' AND field_id = 'middle.g6.self_pain_points' AND superseded_at IS NULL$$,
                '42501', '不能把当前值改成空来冒充墓碑');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :aS2,
                       format($f$SELECT insight.submit_self_report(%L, %L, NULL, %s)::text$f$, :S2, :SF, :b0 + 3)),
                '22023', '写入函数不收空值：墓碑只能由删除函数写');
ROLLBACK;
