-- 0086 模型路由接口的计量核对 platform.route_meter_check（specs/b06-route-meter-check 第三节第 1 条、第五节 #1）。
-- 全部合成数据（规则 8）：本文件自建一户一名学生、一份测试额度配置与两个额度桶；预留与自练计次以超级用户直写（触发器与约束照常生效），
-- 时间取 70 号换上的计量时钟（platform.meter_now() 读 t.clock）。整个文件在一个事务里，结束回滚（拨钟也随之回滚）。
-- 判据：只按 usage_id；预留未释放且 reserved_at 在最近 60 分钟内（自练计次按 occurred_at）→ live，超过 → stale，已释放 → released，
-- 没有记录 → none；只返回状态编码；只授 starbuddy_learning（越权调用 42501）；只读。
\set G '''f0860000-0000-4000-8000-0000000000a1'''
\set aS '''f0860000-0000-4000-8000-0000000000a2'''
\set H '''f0860000-0000-4000-8000-0000000000b1'''
\set S '''f0860000-0000-4000-8000-0000000000c1'''
\set SUB '''f0860000-0000-4000-8000-0000000000d1'''
\set EG '''f0860000-0000-4000-8000-0000000000e1'''
\set ED '''f0860000-0000-4000-8000-0000000000e2'''
\set U1 '''f0860000-0000-4000-8000-000000000101'''
\set U2 '''f0860000-0000-4000-8000-000000000102'''
\set U3 '''f0860000-0000-4000-8000-000000000103'''
\set U4 '''f0860000-0000-4000-8000-000000000104'''
\set U5 '''f0860000-0000-4000-8000-000000000105'''
\set U6 '''f0860000-0000-4000-8000-000000000106'''
\set U7 '''f0860000-0000-4000-8000-000000000107'''
\set U8 '''f0860000-0000-4000-8000-000000000108'''
\set U9 '''f0860000-0000-4000-8000-000000000109'''
\set U10 '''f0860000-0000-4000-8000-000000000110'''
\set FP '''0000000000000000000000000000000000000000000000000000000000000086'''
BEGIN;

-- ================= 夹具：一户一名学生、测试额度配置、两个额度桶 =================
INSERT INTO platform.account (id, kind) VALUES (:G, 'guardian'), (:aS, 'student');
INSERT INTO platform.household (id, created_by_account) VALUES (:H, :G);
INSERT INTO platform.student_profile (id, account_id, household_id, grade, region) VALUES (:S, :aS, :H, 9, 'nanjing');
INSERT INTO platform.plan_config (version, note_code) VALUES ('rmc-test@1', 'db_test');
INSERT INTO platform.plan_allowance (config_version, tier, resource_type, quantity, fair_use)
SELECT 'rmc-test@1', tier, resource_type, quantity, fair_use FROM platform.plan_allowance WHERE config_version = 'ch8-hypothesis@1';
INSERT INTO platform.plan_feature (config_version, tier, feature_code, value_code)
SELECT 'rmc-test@1', tier, feature_code, value_code FROM platform.plan_feature WHERE config_version = 'ch8-hypothesis@1';
UPDATE platform.plan_config SET status = 'published', published_at = now() WHERE version = 'rmc-test@1';
INSERT INTO platform.subscription (id, household_id, student_id, tier, config_version, source, period_start, period_end)
VALUES (:SUB, :H, :S, 'pro', 'rmc-test@1', 'pilot_virtual', platform.meter_now() - interval '1 day', platform.meter_now() + interval '20 days');
INSERT INTO platform.entitlement (id, subscription_id, student_id, resource_type, period_start, period_end, granted)
SELECT x.id, :SUB, :S, x.res, s.period_start, s.period_end, 20
  FROM platform.subscription s, (VALUES (:EG::uuid, 'mistake_analysis'), (:ED::uuid, 'diagnosis_full')) x(id, res)
 WHERE s.id = :SUB;

-- 预留（有效期一律为预留后 5 分钟）：
-- U1 grade 预留中，1 分钟前；U2 diagnose 已结算，30 分钟前（诊断会话第一题后即结算）；U3 diagnose 已过期，50 分钟前（会话在有效期内开始）；
-- U4 grade 已释放，1 分钟前；U5 grade 已结算，61 分钟前；U6 grade 预留中（过期任务还没跑），正好 60 分钟前；U7 grade 已结算，59 分 59 秒前
INSERT INTO platform.usage_reservation (usage_id, idempotency_key, request_fingerprint, entitlement_id, student_id, resource_type,
                                        reserved_qty, source_method, reserved_at, expires_at)
SELECT u, gen_random_uuid()::text, :FP, CASE m WHEN 'diagnose' THEN :ED::uuid ELSE :EG::uuid END, :S,
       CASE m WHEN 'diagnose' THEN 'diagnosis_full' ELSE 'mistake_analysis' END, 1, m,
       platform.meter_now() - ago, platform.meter_now() - ago + interval '5 minutes'
  FROM (VALUES (:U1::uuid, 'grade', interval '1 minute'), (:U2, 'diagnose', interval '30 minutes'), (:U3, 'diagnose', interval '50 minutes'),
               (:U4, 'grade', interval '1 minute'), (:U5, 'grade', interval '61 minutes'), (:U6, 'grade', interval '60 minutes'),
               (:U7, 'grade', interval '59 minutes 59 seconds')) x(u, m, ago);
UPDATE platform.usage_reservation SET state = 'settled', settled_qty = 1, finished_at = platform.meter_now() WHERE usage_id IN (:U2, :U5, :U7);
UPDATE platform.usage_reservation SET state = 'expired', finished_at = platform.meter_now() WHERE usage_id = :U3;
UPDATE platform.usage_reservation SET state = 'released', finished_at = platform.meter_now() WHERE usage_id = :U4;
-- 题库自练计次：U8 刚才；U9 61 分钟前
INSERT INTO platform.practice_log (usage_id, idempotency_key, student_id, occurred_at)
VALUES (:U8, gen_random_uuid()::text, :S, platform.meter_now()), (:U9, gen_random_uuid()::text, :S, platform.meter_now() - interval '61 minutes');

-- 调用辅助：以某个角色调用核对函数（SET LOCAL ROLE 在 t.throws 的子事务里失败时随之回滚）
CREATE FUNCTION t.rmc_as(r text, u uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', r);
  v := platform.route_meter_check(u);
  RESET ROLE;
  RETURN v;
END $$;
CREATE FUNCTION t.rmc(u uuid) RETURNS text LANGUAGE sql AS $$ SELECT t.rmc_as('starbuddy_learning', u) $$;

SELECT (SELECT count(*) FROM platform.usage_ledger) AS ledger_before,
       (SELECT string_agg(usage_id::text || ':' || state::text, ',' ORDER BY usage_id) FROM platform.usage_reservation WHERE student_id = :S) AS states_before,
       (SELECT string_agg(id::text || ':' || reserved || ':' || settled, ',' ORDER BY id) FROM platform.entitlement WHERE subscription_id = :SUB) AS buckets_before,
       (SELECT count(*) FROM platform.practice_log WHERE student_id = :S) AS practice_before \gset

-- ================= 一、函数属性与授权 =================
SELECT t.ok((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'starbuddy_authz' AND p.provolatile = 's'
                    AND coalesce('search_path=pg_catalog, platform, pg_temp' = ANY (p.proconfig), false)
               FROM pg_proc p WHERE p.oid = 'platform.route_meter_check(uuid)'::regprocedure),
            '路由计量核对：SECURITY DEFINER、属主 starbuddy_authz、STABLE（只读）、search_path 固定且以 pg_temp 结尾');
SELECT t.ok(pg_get_function_result('platform.route_meter_check(uuid)'::regprocedure) = 'text'
            AND pg_get_function_arguments('platform.route_meter_check(uuid)'::regprocedure) = 'p_usage uuid',
            '路由计量核对：只收 usage_id，只返回一个文本状态编码（没有学生、额度、时间的参数或输出）');
SELECT t.ok(has_function_privilege('starbuddy_learning', 'platform.route_meter_check(uuid)', 'EXECUTE')
            AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['starbuddy_bff', 'starbuddy_review', 'starbuddy_scheduler', 'starbuddy_insight',
                                                       'starbuddy_kge', 'starbuddy_report']) r(role)
                             WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.role)
                               AND has_function_privilege(r.role, 'platform.route_meter_check(uuid)', 'EXECUTE')),
            '路由计量核对只授学习服务：BFF、复核、定时任务、洞察、知识服务、报表角色都不能执行');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
                         WHERE p.oid = 'platform.route_meter_check(uuid)'::regprocedure AND a.grantee = 0),
            'PUBLIC 不能执行路由计量核对');
SELECT t.throws(format($$SELECT t.rmc_as('starbuddy_bff', %L)$$, :U1), '42501', 'BFF 角色调用路由计量核对被拒（越权）');
SELECT t.throws(format($$SELECT t.rmc_as('starbuddy_review', %L)$$, :U1), '42501', '复核角色调用路由计量核对被拒');
SELECT t.ok(NOT has_table_privilege('starbuddy_learning', 'platform.usage_reservation', 'SELECT')
            AND NOT has_any_column_privilege('starbuddy_learning', 'platform.usage_reservation', 'SELECT')
            AND NOT has_table_privilege('starbuddy_learning', 'platform.practice_log', 'SELECT')
            AND NOT has_any_column_privilege('starbuddy_learning', 'platform.practice_log', 'SELECT'),
            '学习服务对预留与自练计次仍没有表级或列级读权限（0086 只开这一个函数）');

-- ================= 二、各状态编码（60 分钟窗口） =================
SELECT t.ok(t.rmc(:U1) = 'live', '预留中、1 分钟前 → live');
SELECT t.ok(t.rmc(:U2) = 'live', '诊断预留已结算（第一题后即结算）、30 分钟前 → live');
SELECT t.ok(t.rmc(:U3) = 'live', '诊断预留已过期（会话在有效期内开始）、50 分钟前 → live');
SELECT t.ok(t.rmc(:U4) = 'released', '预留已释放 → released（不论时间）');
SELECT t.ok(t.rmc(:U5) = 'stale', '已结算、61 分钟前 → stale');
SELECT t.ok(t.rmc(:U6) = 'stale', '边界：正好 60 分钟前 → stale（窗口不含左端点）');
SELECT t.ok(t.rmc(:U7) = 'live', '边界：59 分 59 秒前 → live');
SELECT t.ok(t.rmc(:U8) = 'live', '题库自练计次、刚才 → live');
SELECT t.ok(t.rmc(:U9) = 'stale', '题库自练计次、61 分钟前 → stale');
SELECT t.ok(t.rmc(:U10) = 'none' AND t.rmc(gen_random_uuid()) = 'none', '没有记录 → none');
SELECT t.ok(t.rmc(NULL) = 'none', 'usage_id 为空 → none');
-- 拨钟：61 分钟之后，刚才还 live 的预留与计次都变 stale；已释放的仍是 released
UPDATE t.clock SET now = now + interval '61 minutes';
SELECT t.ok(t.rmc(:U1) = 'stale' AND t.rmc(:U2) = 'stale' AND t.rmc(:U8) = 'stale' AND t.rmc(:U4) = 'released',
            '按 platform.meter_now() 计时：拨钟 61 分钟后 live 的都变 stale，released 不变');
UPDATE t.clock SET now = now - interval '61 minutes';

-- ================= 三、不泄露、只读 =================
SELECT t.ok(NOT EXISTS (SELECT 1 FROM (SELECT t.rmc(u) AS v FROM unnest(ARRAY[:U1, :U2, :U3, :U4, :U5, :U6, :U7, :U8, :U9, :U10]::uuid[]) u) x
                         WHERE x.v IS NULL OR x.v NOT IN ('live', 'stale', 'released', 'none')),
            '返回值都只是四个状态编码之一（没有学生、数量、时间或空值）');
SELECT t.ok((SELECT count(*) FROM platform.usage_ledger) = :'ledger_before'::bigint
            AND (SELECT string_agg(usage_id::text || ':' || state::text, ',' ORDER BY usage_id)
                   FROM platform.usage_reservation WHERE student_id = :S) = :'states_before'
            AND (SELECT string_agg(id::text || ':' || reserved || ':' || settled, ',' ORDER BY id)
                   FROM platform.entitlement WHERE subscription_id = :SUB) = :'buckets_before'
            AND (SELECT count(*) FROM platform.practice_log WHERE student_id = :S) = :'practice_before'::bigint,
            '路由计量核对只读：预留状态（U6 过期未处理仍是 reserved）、额度桶、流水、自练计次都没有变化');

ROLLBACK;
DROP FUNCTION IF EXISTS t.rmc(uuid);
DROP FUNCTION IF EXISTS t.rmc_as(text, uuid);
