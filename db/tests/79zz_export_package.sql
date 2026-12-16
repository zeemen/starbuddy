-- 0081 导出包暂存落库（specs/b22-in-process-state PR 3）。全部合成数据（规则 8）。
-- 用夹具学生 S1（家长 gA 绑定、已同意）与 S2（家长 gB），另由超级用户给 S1 加一位共同家长 gA3、让 gA 也绑定 S2。
-- 导出任务经 platform.export_student_data 以家长身份真实建立（每个学生 24 小时 10 次上限，本文件 S1 用 7 次、S2 用 2 次）。
-- 时钟：函数用 now()（事务时间，本文件整段一个事务里不变），过期与占用超时由超级用户改行模拟。整个文件在一个事务里，结束回滚。
-- 用 79m 的 t.m_as（以某角色、某账号执行）。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set gA '''a0000000-0000-4000-8000-00000000000a'''
\set gB '''b0000000-0000-4000-8000-00000000000b'''
\set gA3 '''a3000000-0000-4000-8000-0000000000a3'''
BEGIN;
INSERT INTO platform.account (id, kind) VALUES (:gA3, 'guardian');
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES (:gA3, :S1, 'invite');
-- gA 也绑定 S2（同一家长的两个孩子）：占用时只靠“学生对得上”拦住拿兄妹路径兑换
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES (:gA, :S2, 'invite');

-- 家长导出一次：返回 任务 ID、凭据
CREATE FUNCTION t.zz_export(p_acct uuid, p_student uuid) RETURNS jsonb LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT platform.export_student_data(%L)::text', p_student))::jsonb $$;
CREATE FUNCTION t.zz_put(p_acct uuid, p_ref text, p_job uuid, p_student uuid, p_body text DEFAULT '{"format":"starbuddy-export@1"}')
  RETURNS boolean LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT platform.export_package_put(%L, %L, %L, convert_to(%L, ''UTF8''))::text',
                                                p_ref, p_job, p_student, p_body))::boolean $$;
-- 占用：返回 “第几次:占用序号:包”，拿不到为 NULL
CREATE FUNCTION t.zz_claim(p_acct uuid, p_ref text, p_job uuid, p_student uuid) RETURNS text LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format(
    'SELECT attempt || '':'' || claim_seq || '':'' || convert_from(body, ''UTF8'') FROM platform.export_package_claim(%L, %L, %L)',
    p_ref, p_job, p_student)) $$;
CREATE FUNCTION t.zz_finish(p_acct uuid, p_ref text, p_seq integer, p_delivered boolean) RETURNS text LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', p_acct, format('SELECT platform.export_package_finish(%L, %s, %L)', p_ref, p_seq, p_delivered)) $$;
CREATE FUNCTION t.zz_row(p_ref text) RETURNS platform.export_package LANGUAGE sql AS $$
  SELECT e FROM platform.export_package e WHERE e.download_ref_digest = sha256(convert_to(p_ref, 'UTF8')) $$;
CREATE FUNCTION t.zz_exists(p_ref text) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM platform.export_package e WHERE e.download_ref_digest = sha256(convert_to(p_ref, 'UTF8'))) $$;
-- 超级用户把占用拨到已超时 / 把暂存拨到已过期
CREATE FUNCTION t.zz_claim_timeout(p_ref text) RETURNS void LANGUAGE sql AS $$
  UPDATE platform.export_package SET claim_until = now() - interval '1 second'
   WHERE download_ref_digest = sha256(convert_to(p_ref, 'UTF8')) $$;
CREATE FUNCTION t.zz_expire(p_ref text) RETURNS void LANGUAGE sql AS $$
  UPDATE platform.export_package SET created_at = now() - interval '2 hours', expires_at = now() - interval '1 hour', claim_until = NULL
   WHERE download_ref_digest = sha256(convert_to(p_ref, 'UTF8')) $$;

-- ================= 一、签名与权限 =================
SELECT t.ok((SELECT bool_and(p.prosecdef AND pg_get_userbyid(p.proowner) = 'starbuddy_authz'
                             AND coalesce((SELECT bool_or(c ~ '^search_path=.*pg_temp$') FROM unnest(p.proconfig) c), false))
               FROM pg_proc p WHERE p.oid IN ('platform.export_package_put(text, uuid, uuid, bytea)'::regprocedure,
                                              'platform.export_package_claim(text, uuid, uuid)'::regprocedure,
                                              'platform.export_package_finish(text, integer, boolean)'::regprocedure,
                                              'platform.export_package_drop(bytea)'::regprocedure,
                                              'platform.export_package_purge(uuid, uuid)'::regprocedure,
                                              'platform.export_package_on_erasure_confirm()'::regprocedure,
                                              'platform.export_package_on_unlink()'::regprocedure,
                                              'platform.retention_purge_export_package(timestamptz, integer)'::regprocedure)),
            '导出包八个函数：SECURITY DEFINER，属主 authz，search_path 固定且以 pg_temp 结尾');
SELECT t.ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['platform.export_package_put(text, uuid, uuid, bytea)', 'platform.export_package_claim(text, uuid, uuid)',
                             'platform.export_package_finish(text, integer, boolean)']) f(sig),
                unnest(ARRAY['starbuddy_learning', 'starbuddy_insight', 'starbuddy_review', 'starbuddy_scheduler', 'starbuddy_kge',
                             'starbuddy_report', 'starbuddy_eraser']) r(role)
   WHERE has_function_privilege(r.role, f.sig, 'EXECUTE'))
  AND (SELECT bool_and(has_function_privilege('starbuddy_bff', f, 'EXECUTE'))
         FROM unnest(ARRAY['platform.export_package_put(text, uuid, uuid, bytea)', 'platform.export_package_claim(text, uuid, uuid)',
                           'platform.export_package_finish(text, integer, boolean)']) f),
  '暂存、占用、结算三个函数只授 BFF');
SELECT t.ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['platform.export_package_drop(bytea)', 'platform.export_package_purge(uuid, uuid)',
                             'platform.export_package_on_erasure_confirm()', 'platform.export_package_on_unlink()']) f(sig),
                unnest(ARRAY['starbuddy_bff', 'starbuddy_learning', 'starbuddy_insight', 'starbuddy_review', 'starbuddy_scheduler',
                             'starbuddy_kge', 'starbuddy_report', 'starbuddy_eraser']) r(role)
   WHERE has_function_privilege(r.role, f.sig, 'EXECUTE')),
  '两个内部删除函数与两个触发器函数不授任何应用角色（BFF 不能按学生清别人的暂存）');
SELECT t.ok(has_function_privilege('starbuddy_scheduler', 'platform.retention_purge_export_package(timestamptz, integer)', 'EXECUTE')
            AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['starbuddy_bff', 'starbuddy_learning', 'starbuddy_insight', 'starbuddy_review',
                                                       'starbuddy_kge', 'starbuddy_report', 'starbuddy_eraser']) r
                             WHERE has_function_privilege(r, 'platform.retention_purge_export_package(timestamptz, integer)', 'EXECUTE')),
            '保留期清理只授定时任务');
SELECT t.ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['starbuddy_bff', 'starbuddy_learning', 'starbuddy_insight', 'starbuddy_review', 'starbuddy_scheduler',
                             'starbuddy_kge', 'starbuddy_report']) r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
   WHERE has_table_privilege(r, 'platform.export_package', p))
  AND NOT has_column_privilege('starbuddy_eraser', 'platform.export_package', 'body', 'SELECT')
  AND has_table_privilege('starbuddy_eraser', 'platform.export_package', 'DELETE'),
  '应用角色都没有导出包表的表权限（只经函数）；删除执行身份只有 DELETE 与学生键列，读不到包');
SELECT t.ok((SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE oid = 'platform.export_package'::regclass),
            '导出包表开 RLS 且 FORCE');
SELECT t.ok(EXISTS (SELECT 1 FROM platform.personal_table_registry g
                     WHERE g.nspname = 'platform' AND g.relname = 'export_package' AND g.strategy = 'delete' AND g.export_topic IS NULL),
            '登记进个人层表清单：随删除请求删除，不进导出包');

-- ================= 二、暂存 =================
SELECT t.zz_export(:gA, :S1) AS x1 \gset
SELECT :'x1'::jsonb ->> 'download_ref' AS r1, :'x1'::jsonb ->> 'export_job_id' AS j1 \gset
SELECT t.throws_like(format('SELECT t.zz_put(%L, %L, %L, %L)', :gA3, :'r1', :'j1', :S1), '42501', 'not allowed',
                     '暂存：不是发起导出的家长（同一学生的另一位绑定家长）不收');
SELECT t.throws_like(format('SELECT t.zz_put(%L, %L, %L, %L)', :gA, :'r1', gen_random_uuid(), :S1), '42501', 'not allowed',
                     '暂存：任务对不上不收');
SELECT t.throws_like(format('SELECT t.zz_put(%L, %L, %L, %L)', :gA, :'r1', :'j1', :S2), '42501', 'not allowed', '暂存：学生对不上不收');
SELECT t.throws_like(format('SELECT t.zz_put(%L, %L, %L, %L)', :gA, 'dl_' || repeat('0', 64), :'j1', :S1), '42501', 'not allowed',
                     '暂存：凭据对不上（摘要不等）不收');
SELECT t.throws_like(format('SELECT t.zz_put(%L, %L, %L, %L)', :gA, 'dl_XYZ', :'j1', :S1), '22023', 'invalid',
                     '暂存：凭据格式不对 22023');
SELECT t.throws_like(format('SELECT t.zz_put(%L, %L, %L, %L, %L)', :gA, :'r1', :'j1', :S1, ''), '22023', 'invalid',
                     '暂存：空包 22023');
SELECT t.ok(t.zz_put(:gA, :'r1', :'j1', :S1, '{"p":1}'), '暂存：发起导出的家长、刚建的任务，收下');
SELECT t.ok((t.zz_row(:'r1')).expires_at = now() + interval '1 hour'
            AND (SELECT j.expires_at FROM platform.export_job j WHERE j.id = :'j1'::uuid) = now() + interval '24 hours',
            '暂存最长 1 小时（库里的下载凭据 24 小时失效，暂存不留那么久）');
SELECT t.ok((t.zz_row(:'r1')).account_id = :gA::uuid AND (t.zz_row(:'r1')).attempts = 0 AND (t.zz_row(:'r1')).claim_until IS NULL,
            '暂存记下发起账号（取当前账号）；还没占用');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM platform.export_package e WHERE position(convert_to(:'r1', 'UTF8') IN e.body) > 0
                                                                  OR position(convert_to(:'r1', 'UTF8') IN e.download_ref_digest) > 0),
            '库里不存凭据原文');
SELECT t.throws(format('SELECT t.zz_put(%L, %L, %L, %L)', :gA, :'r1', :'j1', :S1), '23505', '同一凭据不能暂存两次');

-- ================= 三、占用—提交—释放 =================
SELECT t.ok(t.zz_claim(:gA3, :'r1', :'j1'::uuid, :S1) IS NULL, '占用：同一学生的另一位绑定家长拿同一凭据也拿不到');
SELECT t.ok(t.zz_claim(:gB, :'r1', :'j1'::uuid, :S1) IS NULL, '占用：别的家长拿不到');
SELECT t.ok(t.zz_claim(:gA, :'r1', gen_random_uuid(), :S1) IS NULL, '占用：任务对不上拿不到');
SELECT t.ok(t.zz_claim(:gA, :'r1', :'j1'::uuid, :S2) IS NULL, '占用：学生对不上拿不到（同一家长绑定的另一个孩子）');
SELECT t.ok(t.zz_claim(:gA, 'dl_XYZ', :'j1'::uuid, :S1) IS NULL, '占用：凭据格式不对拿不到（不报错）');
SELECT t.ok((t.zz_row(:'r1')).attempts = 0, '对不上的占用不消耗次数');
SELECT t.ok(t.zz_claim(:gA, :'r1', :'j1'::uuid, :S1) = '1:1:{"p":1}', '占用：都对上，拿到包（第 1 次，序号 1）');
SELECT t.ok((t.zz_row(:'r1')).claim_until = now() + interval '2 minutes', '占用 2 分钟');
SELECT t.ok(t.zz_claim(:gA, :'r1', :'j1'::uuid, :S1) IS NULL, '占用中：同一凭据同时只放行一个');
SELECT t.ok(t.zz_finish(:gA3, :'r1', 1, false) = 'stale' AND (t.zz_row(:'r1')).claim_until IS NOT NULL,
            '结算：别的账号释放不了（stale，什么也不改）');
SELECT t.ok(t.zz_finish(:gA3, :'r1', 1, true) = 'stale' AND t.zz_exists(:'r1'), '结算：别的账号也作废不了');
SELECT t.ok(t.zz_finish(:gA, :'r1', 1, false) = 'released' AND (t.zz_row(:'r1')).claim_until IS NULL, '没写完：解除占用');
SELECT t.ok(t.zz_claim(:gA, :'r1', :'j1'::uuid, :S1) = '2:2:{"p":1}', '释放后同一凭据可再兑换，拿到同一份包（第 2 次）');
SELECT t.ok(t.zz_finish(:gA, :'r1', 2, true) = 'delivered' AND NOT t.zz_exists(:'r1'), '写完：作废');
SELECT t.ok(t.zz_claim(:gA, :'r1', :'j1'::uuid, :S1) IS NULL, '作废后拿不到');
SELECT t.ok(t.zz_finish(:gA, :'r1', 2, false) = 'stale' AND t.zz_finish(:gA, :'r1', 2, true) = 'delivered',
            '已作废的凭据：释放 stale、再确认不报错');
SELECT t.throws(format('SELECT t.zz_finish(%L, %L, 0, false)', :gA, :'r1'), '22023', '结算：占用序号必须 ≥ 1');

-- 次数：最多 3 次，第 3 次没写完即作废
SELECT t.zz_export(:gA, :S1) AS x2 \gset
SELECT :'x2'::jsonb ->> 'download_ref' AS r2, :'x2'::jsonb ->> 'export_job_id' AS j2 \gset
SELECT t.ok(t.zz_put(:gA, :'r2', :'j2', :S1), '第二份包暂存');
SELECT t.ok(t.zz_claim(:gA, :'r2', :'j2'::uuid, :S1) LIKE '1:1:%' AND t.zz_finish(:gA, :'r2', 1, false) = 'released'
            AND t.zz_claim(:gA, :'r2', :'j2'::uuid, :S1) LIKE '2:2:%' AND t.zz_finish(:gA, :'r2', 2, false) = 'released'
            AND t.zz_claim(:gA, :'r2', :'j2'::uuid, :S1) LIKE '3:3:%',
            '释放两次之后还能占用第 3 次');
SELECT t.ok(t.zz_finish(:gA, :'r2', 3, false) = 'released_final' AND NOT t.zz_exists(:'r2'), '第 3 次没写完：作废（released_final）');

-- 占用超时：视为已释放；超时也算一次；旧占用的释放不解除新占用；旧占用写完照样作废
SELECT t.zz_export(:gA, :S1) AS x3 \gset
SELECT :'x3'::jsonb ->> 'download_ref' AS r3, :'x3'::jsonb ->> 'export_job_id' AS j3 \gset
SELECT t.ok(t.zz_put(:gA, :'r3', :'j3', :S1), '第三份包暂存');
SELECT t.ok(t.zz_claim(:gA, :'r3', :'j3'::uuid, :S1) LIKE '1:1:%', '占用（旧）');
SELECT t.zz_claim_timeout(:'r3');
SELECT t.ok(t.zz_claim(:gA, :'r3', :'j3'::uuid, :S1) LIKE '2:2:%', '旧占用超时：放行新占用，超时也算一次');
SELECT t.ok(t.zz_finish(:gA, :'r3', 1, false) = 'stale' AND (t.zz_row(:'r3')).claim_until > now(),
            '旧占用晚到的释放：stale，不解除新占用');
SELECT t.ok(t.zz_claim(:gA, :'r3', :'j3'::uuid, :S1) IS NULL, '新占用仍有效');
SELECT t.ok(t.zz_finish(:gA, :'r3', 1, true) = 'delivered' AND NOT t.zz_exists(:'r3'),
            '旧占用写完（超时之后才写完）：照样作废，包已送达过一次');
SELECT t.ok(t.zz_finish(:gA, :'r3', 2, false) = 'stale', '新占用之后的释放：stale');

-- 最后一次占用超时也没有结果：下一次兑换作废；过期：拿不到并作废，释放 stale
SELECT t.zz_export(:gA, :S1) AS x4 \gset
SELECT :'x4'::jsonb ->> 'download_ref' AS r4, :'x4'::jsonb ->> 'export_job_id' AS j4 \gset
SELECT t.ok(t.zz_put(:gA, :'r4', :'j4', :S1), '第四份包暂存');
SELECT t.zz_claim(:gA, :'r4', :'j4'::uuid, :S1), t.zz_finish(:gA, :'r4', 1, false),
       t.zz_claim(:gA, :'r4', :'j4'::uuid, :S1), t.zz_finish(:gA, :'r4', 2, false);
SELECT t.ok(t.zz_claim(:gA, :'r4', :'j4'::uuid, :S1) LIKE '3:3:%', '第 3 次占用');
SELECT t.zz_claim_timeout(:'r4');
SELECT t.ok(t.zz_claim(:gA, :'r4', :'j4'::uuid, :S1) IS NULL AND NOT t.zz_exists(:'r4'), '第 3 次占用超时也没写完：下一次兑换时作废');

SELECT t.zz_export(:gA, :S1) AS x5 \gset
SELECT :'x5'::jsonb ->> 'download_ref' AS r5, :'x5'::jsonb ->> 'export_job_id' AS j5 \gset
SELECT t.ok(t.zz_put(:gA, :'r5', :'j5', :S1), '第五份包暂存');
SELECT t.ok(t.zz_claim(:gA, :'r5', :'j5'::uuid, :S1) LIKE '1:1:%', '占用');
SELECT t.zz_expire(:'r5');
SELECT t.ok(t.zz_finish(:gA, :'r5', 1, false) = 'stale' AND t.zz_exists(:'r5'), '过期后的释放：stale');
SELECT t.ok(t.zz_claim(:gA, :'r5', :'j5'::uuid, :S1) IS NULL AND NOT t.zz_exists(:'r5'), '过期：拿不到，并作废');

-- ================= 四、上限 =================
SELECT t.zz_export(:gA, :S1) AS x6 \gset
SELECT :'x6'::jsonb ->> 'download_ref' AS r6, :'x6'::jsonb ->> 'export_job_id' AS j6 \gset
SELECT t.ok(NOT t.zz_put(:gA, :'r6', :'j6', :S1, repeat('x', 8388609)), '单包超 8 MB：不暂存（false）');
SELECT t.ok(t.zz_put(:gA, :'r6', :'j6', :S1, repeat('x', 8388608)), '单包恰好 8 MB：收下');
-- 由超级用户补 7 份 8 MB（任务直接插入，凭据合成）：未过期总量到 64 MB
CREATE TABLE t.zz_jobs AS
  SELECT gen_random_uuid() AS id, 'dl_' || encode(sha256(convert_to('zz-' || i, 'UTF8')), 'hex') AS ref FROM generate_series(1, 199) i;
-- 建于两天前（不占 S2 的“24 小时 10 次”导出上限；任务本身已过期，这些包由超级用户直接写入，不经暂存函数）
INSERT INTO platform.export_job (id, student_id, requested_by, status, download_ref_digest, expires_at, topics, row_count, created_at)
  SELECT j.id, :S2, :gB, 'ready', sha256(convert_to(j.ref, 'UTF8')), now() - interval '1 day', '{}', 0, now() - interval '2 days'
    FROM t.zz_jobs j;
INSERT INTO platform.export_package (download_ref_digest, export_job_id, student_id, account_id, body, expires_at)
  SELECT sha256(convert_to(j.ref, 'UTF8')), j.id, :S2, :gB, convert_to(repeat('y', 8388608), 'UTF8'), now() + interval '1 hour'
    FROM (SELECT * FROM t.zz_jobs ORDER BY ref LIMIT 7) j;
SELECT t.zz_export(:gB, :S2) AS y1 \gset
SELECT :'y1'::jsonb ->> 'download_ref' AS q1, :'y1'::jsonb ->> 'export_job_id' AS k1 \gset
SELECT t.ok(NOT t.zz_put(:gB, :'q1', :'k1', :S2, 'z'), '总字节到 64 MB：再暂存 1 字节也不收（false）');
-- 过期的行不算总量
SELECT t.zz_expire(j.ref) FROM (SELECT * FROM t.zz_jobs ORDER BY ref LIMIT 1) j;
SELECT t.ok(t.zz_put(:gB, :'q1', :'k1', :S2, 'z'), '过期的包不算进总量：腾出位置后收下');
-- 条数上限 200：把包换成 1 字节，再补到 200 条
UPDATE platform.export_package SET body = '\x7a' WHERE student_id = :S2::uuid;
INSERT INTO platform.export_package (download_ref_digest, export_job_id, student_id, account_id, body, expires_at)
  SELECT sha256(convert_to(j.ref, 'UTF8')), j.id, :S2, :gB, '\x7a', now() + interval '1 hour'
    FROM (SELECT * FROM t.zz_jobs ORDER BY ref OFFSET 7) j;
SELECT t.ok((SELECT count(*) FROM platform.export_package WHERE expires_at > now()) = 200, '未过期 200 条（S2 的 199 条 + S1 的 1 条）');
SELECT t.zz_export(:gB, :S2) AS y2 \gset
SELECT :'y2'::jsonb ->> 'download_ref' AS q2, :'y2'::jsonb ->> 'export_job_id' AS k2 \gset
SELECT t.ok(NOT t.zz_put(:gB, :'q2', :'k2', :S2, 'z'), '未过期满 200 条：不收（false）');

-- ================= 五、保留期清理 =================
SELECT t.throws(format('SELECT t.m_as(%L, NULL, %L)', 'starbuddy_bff', 'SELECT platform.retention_purge_export_package(now(), 10)::text'),
                '42501', 'BFF 调不了保留期清理');
SELECT t.throws(format('SELECT t.m_as(%L, NULL, %L)', 'starbuddy_scheduler', 'SELECT platform.retention_purge_export_package(now(), 0)::text'),
                '22023', '保留期清理：批量越界 22023');
SELECT t.zz_expire(j.ref) FROM (SELECT * FROM t.zz_jobs ORDER BY ref OFFSET 1 LIMIT 4) j;
SELECT t.ok((SELECT count(*) FROM platform.export_package WHERE expires_at <= now()) = 5, '过期 5 条');
SELECT t.m_as('starbuddy_scheduler', NULL, 'SELECT platform.retention_purge_export_package(now(), 3)::text') AS purged3 \gset
SELECT t.ok(:'purged3'::integer = 3 AND (SELECT count(*) FROM platform.export_package WHERE expires_at <= now()) = 2,
            format('保留期清理：每次至多一批（3 条；实际删 %s 条，剩过期 %s 条）', :'purged3',
                   (SELECT count(*) FROM platform.export_package WHERE expires_at <= now())));
SELECT t.m_as('starbuddy_scheduler', NULL, 'SELECT platform.retention_purge_export_package(now(), 10)::text') AS purged10 \gset
SELECT t.ok(:'purged10'::integer = 2 AND (SELECT count(*) FROM platform.export_package WHERE expires_at <= now()) = 0
            AND (SELECT count(*) FROM platform.export_package) = 196,
            '保留期清理：只删已过期的，未过期的一条不动');
DELETE FROM platform.export_package WHERE student_id = :S2::uuid;

-- ================= 六、随解除绑定与删除确认清掉 =================
SELECT t.ok(t.zz_exists(:'r6'), 'S1 还有一份 gA 发起的包');
SELECT t.zz_export(:gA3, :S1) AS x7 \gset
SELECT :'x7'::jsonb ->> 'download_ref' AS r7, :'x7'::jsonb ->> 'export_job_id' AS j7 \gset
SELECT t.ok(t.zz_put(:gA3, :'r7', :'j7', :S1), '共同家长 gA3 也暂存一份');
-- 解除绑定（家长本人经 BFF 解除）：只清这位家长为这个学生发起的
SELECT t.m_as('starbuddy_bff', :gA3, format(
  'WITH u AS (UPDATE platform.guardian_student_link SET status = ''revoked'' WHERE guardian_account_id = %L AND student_id = %L RETURNING 1) SELECT count(*)::text FROM u',
  :gA3, :S1));
SELECT t.ok(NOT t.zz_exists(:'r7') AND t.zz_exists(:'r6'), '解除绑定：清掉这位家长发起的暂存，另一位家长的不动');
-- 兑换时再核一次绑定（触发器失效时的第二道）：解绑后由超级用户放回一份 gA3 的包，gA3 仍拿不到
INSERT INTO platform.export_package (download_ref_digest, export_job_id, student_id, account_id, body, expires_at)
  VALUES (sha256(convert_to(:'r7', 'UTF8')), :'j7', :S1, :gA3, '\x7b7d', now() + interval '1 hour');
SELECT t.ok(t.zz_claim(:gA3, :'r7', :'j7'::uuid, :S1) IS NULL AND (t.zz_row(:'r7')).attempts = 0, '已解除绑定的家长：兑换拿不到（不消耗次数）');
DELETE FROM platform.export_package WHERE account_id = :gA3::uuid;

-- 删除请求：发起时不清；二次确认时清掉该学生全部暂存
SELECT t.m_as('starbuddy_bff', :gA, format('SELECT platform.request_erasure(%L)::text', :S1))::uuid AS e1 \gset
SELECT t.ok(t.zz_exists(:'r6'), '删除请求刚发起（未确认）：暂存不动');
-- 第二道：先停用触发器，确认后包还在，兑换仍拿不到
ALTER TABLE platform.erasure_request DISABLE TRIGGER export_package_on_erasure_confirm;
SELECT t.m_as('starbuddy_bff', :gA, format('SELECT platform.confirm_erasure(%L)::text', :'e1'));
SELECT t.ok(t.zz_exists(:'r6') AND t.zz_claim(:gA, :'r6', :'j6'::uuid, :S1) IS NULL AND (t.zz_row(:'r6')).attempts = 0,
            '删除请求已确认：兑换拿不到（第二道，触发器停用时）');
ALTER TABLE platform.erasure_request ENABLE TRIGGER export_package_on_erasure_confirm;
-- 撤回后重新发起并确认：触发器清掉
SELECT t.m_as('starbuddy_bff', :gA, format('SELECT platform.cancel_erasure(%L)::text', :'e1'));
SELECT t.ok(t.zz_claim(:gA, :'r6', :'j6'::uuid, :S1) LIKE '1:1:%', '撤回删除请求后：兑换恢复');
SELECT t.zz_finish(:gA, :'r6', 1, false);
INSERT INTO platform.export_package (download_ref_digest, export_job_id, student_id, account_id, body, expires_at)
  SELECT sha256(convert_to(j.ref, 'UTF8')), j.id, :S2, :gB, '\x7a', now() + interval '1 hour' FROM (SELECT * FROM t.zz_jobs LIMIT 1) j;
SELECT t.m_as('starbuddy_bff', :gA, format('SELECT platform.request_erasure(%L)::text', :S1))::uuid AS e2 \gset
SELECT t.m_as('starbuddy_bff', :gA, format('SELECT platform.confirm_erasure(%L)::text', :'e2'));
SELECT t.ok(NOT EXISTS (SELECT 1 FROM platform.export_package WHERE student_id = :S1::uuid)
            AND (SELECT count(*) FROM platform.export_package WHERE student_id = :S2::uuid) = 1,
            '删除请求二次确认：清掉该学生全部暂存，别的学生不动');

-- 删除封口（0067）：已删除的学生不能再暂存
UPDATE platform.student_profile SET erased_at = now() WHERE id = :S2::uuid;
SELECT t.throws(format($$INSERT INTO platform.export_package (download_ref_digest, export_job_id, student_id, account_id, body, expires_at)
                         VALUES (sha256('zz-fence'), %L, %L, %L, '\x7a', now() + interval '1 hour')$$,
                       (SELECT id FROM t.zz_jobs ORDER BY id DESC LIMIT 1), :S2, :gB),
                '42501', '删除封口：已删除的学生不能再暂存');
ROLLBACK;
