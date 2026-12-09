-- 0070 洞察服务写入工具的持久幂等（specs/sie-deletion-generation 第二节第 3 步 3b）；0071 撤回工具的记录（3c）。
-- 全部合成数据（规则 8）：79m 已提交的两条异议（S1、S2 各一条），本文件在事务里给 S1 补一条考试预测。整个文件在一个事务里，结束回滚。
-- 过期的做法：超级用户以 session_replication_role = replica 跳过守卫，把 created_at / expires_at 一起改到过去（与 79p 改时钟同一思路）。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set aS1 '''a1000000-0000-4000-8000-0000000000a1'''
\set K1 '''syn-idem-key-0000000001'''
\set K2 '''syn-idem-key-0000000002'''
\set K3 '''syn-idem-key-0000000003'''
\set K4 '''syn-idem-key-0000000004'''
\set DG1 '''1111111111111111111111111111111111111111111111111111111111111111'''
\set DG2 '''2222222222222222222222222222222222222222222222222222222222222222'''
BEGIN;
SELECT id AS d1 FROM insight.dispute WHERE student_id = :S1 ORDER BY created_at, id LIMIT 1 \gset
SELECT id AS d2 FROM insight.dispute WHERE student_id = :S2 ORDER BY created_at, id LIMIT 1 \gset

-- ================= 一、表、权限与清单 =================
SELECT t.ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'insight.tool_idempotency'::regclass),
            'RLS 开启且强制');
SELECT t.ok(has_table_privilege('starbuddy_insight', 'insight.tool_idempotency', 'SELECT')
            AND has_table_privilege('starbuddy_insight', 'insight.tool_idempotency', 'INSERT')
            AND NOT has_table_privilege('starbuddy_insight', 'insight.tool_idempotency', 'DELETE')
            AND NOT has_column_privilege('starbuddy_insight', 'insight.tool_idempotency', 'idempotency_key', 'UPDATE')
            AND NOT has_column_privilege('starbuddy_insight', 'insight.tool_idempotency', 'student_id', 'UPDATE')
            AND has_column_privilege('starbuddy_insight', 'insight.tool_idempotency', 'request_digest', 'UPDATE'),
            '洞察服务：读、插入、只改指纹 / 结果 / 时间列；没有 DELETE，改不了键');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['starbuddy_bff', 'starbuddy_learning', 'starbuddy_review', 'starbuddy_scheduler',
                                                   'starbuddy_kge', 'starbuddy_kge_read', 'starbuddy_report']) r(role)
                         WHERE has_table_privilege(r.role, 'insight.tool_idempotency', 'SELECT, INSERT, UPDATE, DELETE')),
            '其他应用角色对幂等表没有任何权限');
SELECT t.ok((SELECT strategy = 'delete' AND erase_scope = 'claim_ledger' AND export_topic IS NULL
               FROM platform.personal_table_registry WHERE nspname = 'insight' AND relname = 'tool_idempotency'),
            '登记进个人层表清单：随删除请求删除，不进导出包');

-- ================= 二、插入：时间由库里定，结果必须属于同一学生 =================
SELECT t.ok(t.m_as('starbuddy_insight', NULL, format($$INSERT INTO insight.tool_idempotency (caller, tool, student_id, idempotency_key,
              request_digest, result_kind, result_id, created_at, expires_at)
              VALUES ('bff', 'insight.dispute', %L, %L, %L, 'dispute', %L, now() - interval '3 days', now() + interval '30 days') RETURNING 'ok'$$,
              :S1, :K1, :DG1, :'d1')) = 'ok', '洞察服务写一条异议的幂等记录');
SELECT t.ok((SELECT created_at = now() AND expires_at = now() + interval '24 hours'
               FROM insight.tool_idempotency WHERE student_id = :S1 AND idempotency_key = :K1),
            '请求里带的时间不算：created_at 是当前时间，expires_at 固定 24 小时后');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_insight', NULL, %L)$$,
                       format($f$INSERT INTO insight.tool_idempotency (caller, tool, student_id, idempotency_key, request_digest, result_kind,
                                 result_id, expires_at) VALUES ('bff', 'insight.dispute', %L, %L, %L, 'dispute', %L, now()) RETURNING 'ok'$f$,
                              :S1, :K2, :DG1, :'d2')),
                '23503', '结果 ID 属于别的学生（S2 的异议记在 S1 名下）：拒绝');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_insight', NULL, %L)$$,
                       format($f$INSERT INTO insight.tool_idempotency (caller, tool, student_id, idempotency_key, request_digest, result_kind,
                                 result_id, expires_at) VALUES ('bff', 'insight.dispute', %L, %L, %L, 'dispute', gen_random_uuid(), now()) RETURNING 'ok'$f$,
                              :S1, :K2, :DG1)),
                '23503', '结果 ID 不存在：拒绝');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_insight', NULL, %L)$$,
                       format($f$INSERT INTO insight.tool_idempotency (caller, tool, student_id, idempotency_key, request_digest, result_kind,
                                 result_id, expires_at) VALUES ('bff', 'insight.predict', %L, %L, %L, 'dispute', %L, now()) RETURNING 'ok'$f$,
                              :S1, :K2, :DG1, :'d1')),
                '23514', '工具与结果类型对不上（预测工具记异议）：拒绝');
-- 0071：撤回工具 insight.dispute_withdraw 的记录也是异议 ID（3c）
SELECT t.ok(t.m_as('starbuddy_insight', NULL, format($$INSERT INTO insight.tool_idempotency (caller, tool, student_id, idempotency_key,
              request_digest, result_kind, result_id, expires_at)
              VALUES ('bff', 'insight.dispute_withdraw', %L, %L, %L, 'dispute', %L, now()) RETURNING 'ok'$$,
              :S1, :K3, :DG1, :'d1')) = 'ok', '撤回工具记一条异议的幂等记录（0071）');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_insight', NULL, %L)$$,
                       format($f$INSERT INTO insight.tool_idempotency (caller, tool, student_id, idempotency_key, request_digest, result_kind,
                                 result_id, expires_at) VALUES ('bff', 'insight.dispute_withdraw', %L, %L, %L, 'dispute', %L, now()) RETURNING 'ok'$f$,
                              :S1, :K4, :DG1, :'d2')),
                '23503', '撤回工具的结果也要属于同一学生（S2 的异议记在 S1 名下）：拒绝');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_insight', NULL, %L)$$,
                       format($f$INSERT INTO insight.tool_idempotency (caller, tool, student_id, idempotency_key, request_digest, result_kind,
                                 result_id, expires_at) VALUES ('bff', 'insight.dispute', %L, 'short', %L, 'dispute', %L, now()) RETURNING 'ok'$f$,
                              :S1, :DG1, :'d1')),
                '23514', '幂等键不合契约形状：拒绝');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_insight', NULL, %L)$$,
                       format($f$INSERT INTO insight.tool_idempotency (caller, tool, student_id, idempotency_key, request_digest, result_kind,
                                 result_id, expires_at) VALUES ('bff', 'insight.dispute', %L, %L, %L, 'dispute', %L, now()) RETURNING 'ok'$f$,
                              :S1, :K1, :DG2, :'d1')),
                '23505', '同一个键再插一次：主键冲突');

-- ================= 三、改写：只能改已过期的行 =================
SELECT t.throws(format($$SELECT t.m_as('starbuddy_insight', NULL, %L)$$,
                       format($f$UPDATE insight.tool_idempotency SET request_digest = %L WHERE student_id = %L AND idempotency_key = %L RETURNING 'ok'$f$,
                              :DG2, :S1, :K1)),
                '23514', '未过期的记录不能改写（守卫）');
SELECT t.ok(t.m_as('starbuddy_insight', NULL, format($$WITH u AS (INSERT INTO insight.tool_idempotency AS x (caller, tool, student_id, idempotency_key,
              request_digest, result_kind, result_id, expires_at) VALUES ('bff', 'insight.dispute', %L, %L, %L, 'dispute', %L, now())
              ON CONFLICT (caller, tool, student_id, idempotency_key) DO UPDATE SET request_digest = EXCLUDED.request_digest
              WHERE x.expires_at <= now() RETURNING 1) SELECT count(*)::text FROM u$$, :S1, :K1, :DG2, :'d1')) = '0',
            '洞察服务的写法（冲突时只改已过期的行）：未过期时一行都不改');
SELECT t.ok((SELECT request_digest = :DG1 FROM insight.tool_idempotency WHERE student_id = :S1 AND idempotency_key = :K1), '指纹仍是原来的');
SET LOCAL session_replication_role = replica;
UPDATE insight.tool_idempotency SET created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour'
 WHERE student_id = :S1 AND idempotency_key = :K1;
SET LOCAL session_replication_role = origin;
SELECT t.ok(t.m_as('starbuddy_insight', NULL, format($$WITH u AS (INSERT INTO insight.tool_idempotency AS x (caller, tool, student_id, idempotency_key,
              request_digest, result_kind, result_id, expires_at) VALUES ('bff', 'insight.dispute', %L, %L, %L, 'dispute', %L, now())
              ON CONFLICT (caller, tool, student_id, idempotency_key) DO UPDATE SET request_digest = EXCLUDED.request_digest,
              result_id = EXCLUDED.result_id, expires_at = EXCLUDED.expires_at
              WHERE x.expires_at <= now() RETURNING 1) SELECT count(*)::text FROM u$$, :S1, :K1, :DG2, :'d1')) = '1',
            '过期之后同一个键可以改写');
SELECT t.ok((SELECT request_digest = :DG2 AND created_at = now() AND expires_at = now() + interval '24 hours'
               FROM insight.tool_idempotency WHERE student_id = :S1 AND idempotency_key = :K1),
            '改写后指纹换新，有效期重新从现在算 24 小时');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_insight', NULL, %L)$$,
                       format($f$UPDATE insight.tool_idempotency SET caller = 'orchestrator' WHERE student_id = %L AND idempotency_key = %L RETURNING 'ok'$f$,
                              :S1, :K1)),
                '42501', '洞察服务改不了键列（没有列级授权）');
SET LOCAL session_replication_role = replica;
UPDATE insight.tool_idempotency SET created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour'
 WHERE student_id = :S1 AND idempotency_key = :K1;
SET LOCAL session_replication_role = origin;
SELECT t.throws_like($$UPDATE insight.tool_idempotency SET student_id = 'c2000000-0000-4000-8000-0000000000c2' WHERE idempotency_key = 'syn-idem-key-0000000001'$$,
                     '23514', 'immutable', '过期的行也不能把键改成别的学生（守卫，超级用户也拦）');

-- ================= 四、预测的幂等记录 =================
INSERT INTO insight.claim_template (template_key, version, target_type, max_visibility, max_ttl, text_template, status, reviewed_by, reviewed_at)
VALUES ('test.idem.exam', 1, 'exam', '{agent}', '60 days', '合成模板：幂等测试考试', 'approved', 'test-reviewer', now());
SELECT t.p_bff(:aS1, format($$SELECT insight.submit_exam_plan(%L, 'aya', 'midterm', %L, 100, ARRAY['MATH.FUNC.QUAD.GRAPH'])::text$$,
                            :S1, (now() AT TIME ZONE 'Asia/Shanghai')::date + 9)) AS plan1 \gset
SELECT t.m_as('starbuddy_insight', NULL, format($$INSERT INTO insight.claim (student_id, subject, target_type, target_id, template_key, template_version,
         value, confidence, evidence_ids, source_type, status, change_reason, visibility, expires_at)
         VALUES (%L, 'aya', 'exam', %L, 'test.idem.exam', 1, '{}', 0.6, '{}', 'objective', 'hypothesis', 'created', '{agent}', now() + interval '30 days')
         RETURNING id::text$$, :S1, :'plan1')) AS pc1 \gset
SELECT t.m_as('starbuddy_insight', NULL, format($$INSERT INTO insight.exam_prediction (student_id, exam_record_id, claim_id, interval_low, interval_high,
         basis, algorithm_version) VALUES (%L, %L, %L, 70, 85, '{}', 'sie-predict@0.1.0') RETURNING id::text$$, :S1, :'plan1', :'pc1')) AS p1 \gset
SELECT t.ok(t.m_as('starbuddy_insight', NULL, format($$INSERT INTO insight.tool_idempotency (caller, tool, student_id, idempotency_key,
              request_digest, result_kind, result_id, expires_at)
              VALUES ('orchestrator', 'insight.predict', %L, %L, %L, 'prediction', %L, now()) RETURNING 'ok'$$, :S1, :K2, :DG1, :'p1')) = 'ok',
            '编排层的预测幂等记录：结果是该学生的预测');
SELECT t.throws(format($$SELECT t.m_as('starbuddy_insight', NULL, %L)$$,
                       format($f$INSERT INTO insight.tool_idempotency (caller, tool, student_id, idempotency_key, request_digest, result_kind,
                                 result_id, expires_at) VALUES ('orchestrator', 'insight.predict', %L, %L, %L, 'prediction', %L, now()) RETURNING 'ok'$f$,
                              :S2, :K2, :DG1, :'p1')),
                '23503', '别的学生名下记这条预测：拒绝');

-- 0071：撤回工具不能记预测（守卫先核对预测属于 S1，再由约束拒绝这一对）
SELECT t.throws(format($$SELECT t.m_as('starbuddy_insight', NULL, %L)$$,
                       format($f$INSERT INTO insight.tool_idempotency (caller, tool, student_id, idempotency_key, request_digest, result_kind,
                                 result_id, expires_at) VALUES ('bff', 'insight.dispute_withdraw', %L, %L, %L, 'prediction', %L, now()) RETURNING 'ok'$f$,
                              :S1, :K4, :DG1, :'p1')),
                '23514', '撤回工具记预测：拒绝（0071 只多放行撤回 → 异议这一对）');

-- ================= 五、保留期清理：只删过期的 =================
-- 此时：K1（S1，异议）已过期；K2（S1，预测）未过期
SELECT t.ok((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'starbuddy_authz' AND p.proconfig IS NOT NULL
               FROM pg_proc p WHERE p.oid = 'insight.retention_purge_tool_idempotency(timestamptz, integer)'::regprocedure)
            AND has_function_privilege('starbuddy_scheduler', 'insight.retention_purge_tool_idempotency(timestamptz, integer)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_insight', 'insight.retention_purge_tool_idempotency(timestamptz, integer)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_bff', 'insight.retention_purge_tool_idempotency(timestamptz, integer)', 'EXECUTE'),
            '清理函数：SECURITY DEFINER、属主 authz、search_path 固定，只授定时任务');
SELECT t.throws($$SELECT t.m_as('starbuddy_scheduler', NULL, 'SELECT insight.retention_purge_tool_idempotency(now() + interval ''1 minute'', 10)::text')$$,
                '22023', 'p_now 晚于数据库时间：拒绝（不能借未来时钟提前删）');
SELECT t.throws($$SELECT t.m_as('starbuddy_scheduler', NULL, 'SELECT insight.retention_purge_tool_idempotency(now(), 0)::text')$$,
                '22023', '批量 0：拒绝');
-- 清理与核对分两条语句（同一条语句里的子查询看的是清理之前的快照）
SELECT t.m_as('starbuddy_scheduler', NULL, 'SELECT insight.retention_purge_tool_idempotency(now(), 10)::text') AS purged \gset
SELECT t.ok(:'purged' = '1'
            AND NOT EXISTS (SELECT 1 FROM insight.tool_idempotency WHERE idempotency_key = :K1)
            AND EXISTS (SELECT 1 FROM insight.tool_idempotency WHERE idempotency_key = :K2),
            '定时任务清理：删掉过期的一条，未过期的保留');
SELECT t.ok(t.m_as('starbuddy_scheduler', NULL, 'SELECT insight.retention_purge_tool_idempotency(now(), 10)::text') = '0',
            '再清一次：没有可删的');

-- ================= 六、删除封口：已删除的学生写不进去 =================
UPDATE platform.student_profile SET erased_at = now() WHERE id = :S2;
SELECT t.throws(format($$SELECT t.m_as('starbuddy_insight', NULL, %L)$$,
                       format($f$INSERT INTO insight.tool_idempotency (caller, tool, student_id, idempotency_key, request_digest, result_kind,
                                 result_id, expires_at) VALUES ('bff', 'insight.dispute', %L, %L, %L, 'dispute', %L, now()) RETURNING 'ok'$f$,
                              :S2, :K1, :DG1, :'d2')),
                '42501', '已执行删除的学生：插入被删除封口拒绝');
ROLLBACK;
