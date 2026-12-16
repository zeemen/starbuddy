-- 0079 删除确认要求的近期登录（specs/b22-in-process-state PR 1）。全部合成数据（规则 8）：号码用未分配的国家码 +999。
-- 自建家长 gZ（经验证码登录注册）、停用前的家长 gY、学生账号 sZ（学生模式会话由超级用户直接插入）。
-- 时钟：把 platform.auth_now() 换成读 t.zx_clock 的版本以便推进时间。整个文件在一个事务里，结束回滚（时钟函数一并恢复）。
-- 用 79m 的 t.m_as（以某角色、某账号执行）。
\set sZ '''7b000000-0000-4000-8000-0000000000c1'''
\set pZ '''+99900000951'''
\set pY '''+99900000952'''
\set pW '''+99900000953'''
BEGIN;
CREATE TABLE t.zx_clock (now timestamptz NOT NULL);
INSERT INTO t.zx_clock VALUES ('2027-04-01 02:00:00+00');
GRANT SELECT ON t.zx_clock TO starbuddy_authz;
CREATE OR REPLACE FUNCTION platform.auth_now() RETURNS timestamptz
  LANGUAGE sql VOLATILE SET search_path = pg_catalog AS $$ SELECT now FROM t.zx_clock $$;
CREATE FUNCTION t.zx_advance(p interval) RETURNS void LANGUAGE sql AS $$ UPDATE t.zx_clock SET now = now + p $$;
-- 申请并登录（BFF 身份）；返回令牌。会话绝对与空闲时长可调，用来测过期
CREATE FUNCTION t.zx_login(p_phone text, p_abs integer DEFAULT 7 * 86400, p_idle integer DEFAULT 86400, p_prev text DEFAULT NULL)
  RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_mac bytea := sha256(convert_to('otp:' || p_phone || ':135790', 'UTF8'));
BEGIN
  PERFORM t.m_as('starbuddy_bff', NULL, format('SELECT platform.auth_otp_issue(%L, %L::bytea, 300, 5)::text', p_phone, v_mac));
  RETURN t.m_as('starbuddy_bff', NULL, format('SELECT session_token FROM platform.auth_otp_login(%L, %L::bytea, %s, %s, %L)',
                                              p_phone, v_mac, p_abs, p_idle, p_prev));
END $$;
CREATE FUNCTION t.zx_recent(p_token text, p_window text DEFAULT '10 minutes') RETURNS boolean LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', NULL, format('SELECT platform.auth_session_recent_login(%L, %L::interval)::text', p_token, p_window))::boolean $$;
CREATE FUNCTION t.zx_row(p_token text) RETURNS platform.auth_session LANGUAGE sql AS $$
  SELECT s FROM platform.auth_session s WHERE s.token_hash = sha256(convert_to(p_token, 'UTF8')) $$;

-- ================= 一、签名与权限 =================
SELECT t.ok((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'starbuddy_authz' AND p.proconfig IS NOT NULL AND p.provolatile = 's'
               FROM pg_proc p WHERE p.oid = 'platform.auth_session_recent_login(text, interval)'::regprocedure),
            '近期登录函数：SECURITY DEFINER、STABLE，属主 authz，search_path 固定');
SELECT t.ok(has_function_privilege('starbuddy_bff', 'platform.auth_session_recent_login(text, interval)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_learning', 'platform.auth_session_recent_login(text, interval)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_insight', 'platform.auth_session_recent_login(text, interval)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_review', 'platform.auth_session_recent_login(text, interval)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_scheduler', 'platform.auth_session_recent_login(text, interval)', 'EXECUTE'),
            '近期登录函数只授 BFF');
SELECT t.ok(NOT has_table_privilege('starbuddy_bff', 'platform.auth_session', 'SELECT'),
            'BFF 仍然读不到会话表，只能经函数');

-- ================= 二、窗口 =================
SELECT t.zx_login(:pZ) AS tz \gset
SELECT t.ok(t.zx_recent(:'tz'), '刚经验证码登录：是近期登录');
SELECT t.zx_advance(interval '9 minutes 59 seconds');
SELECT t.ok(t.zx_recent(:'tz'), '登录后 9 分 59 秒：仍是近期登录');
SELECT t.zx_advance(interval '1 second');
SELECT t.ok(NOT t.zx_recent(:'tz'), '登录后整 10 分钟：不再是近期登录（窗口左开）');
SELECT t.ok(t.zx_recent(:'tz', '1 hour'), '窗口由调用方传入：1 小时窗口内仍算');
SELECT t.ok(t.m_as('starbuddy_bff', NULL, format('SELECT account_id::text FROM platform.auth_session_resolve(%L)', :'tz')) IS NOT NULL,
            '会话本身仍有效（只是不再“近期”）');

-- 重新登录：本设备旧令牌作废，新会话的签发时间就是登录时刻
SELECT t.zx_login(:pZ, p_prev => :'tz') AS tz2 \gset
SELECT t.ok(t.zx_recent(:'tz2') AND NOT t.zx_recent(:'tz', '1 hour'), '重新登录：新会话是近期登录，被替换的旧会话不是');

-- 纯读：不刷新最近活动时间
SELECT (t.zx_row(:'tz2')).last_seen_at AS seen0 \gset
SELECT t.zx_advance(interval '30 seconds');
SELECT t.zx_recent(:'tz2');
SELECT t.ok((t.zx_row(:'tz2')).last_seen_at = :'seen0'::timestamptz, '查近期登录不刷新 last_seen_at');

-- 时钟回拨：签发时间在“现在”之后不算
SELECT t.zx_advance(interval '-2 minutes');
SELECT t.ok(NOT t.zx_recent(:'tz2'), '签发时间晚于当前时钟：不算近期登录');
SELECT t.zx_advance(interval '2 minutes');

-- 窗口上下界
SELECT t.throws(format('SELECT t.zx_recent(%L, %L)', :'tz2', '59 seconds'), '22023', '窗口短于 1 分钟：拒绝');
SELECT t.throws(format('SELECT t.zx_recent(%L, %L)', :'tz2', '1 hour 1 second'), '22023', '窗口长于 1 小时：拒绝');
SELECT t.throws(format('SELECT t.m_as(%L, NULL, %L)', 'starbuddy_bff', 'SELECT platform.auth_session_recent_login(''x'', NULL)::text'),
                '22023', '窗口为空：拒绝');

-- ================= 三、无效会话一律 false =================
SELECT t.ok(NOT t.zx_recent(NULL) AND NOT t.zx_recent('not-a-token') AND NOT t.zx_recent(repeat('0', 64))
            AND NOT t.zx_recent(upper(:'tz2')),
            '空令牌、格式不对、不存在、大小写不同：都不是近期登录');
-- 登出
SELECT t.zx_login(:pY) AS ty \gset
SELECT t.m_as('starbuddy_bff', NULL, format('SELECT platform.auth_session_revoke(%L)::text', :'ty'));
SELECT t.ok(NOT t.zx_recent(:'ty'), '已登出的会话：不算');
-- 账号停用
SELECT t.zx_login(:pY) AS ty2 \gset
SELECT t.ok(t.zx_recent(:'ty2'), '停用前：算');
UPDATE platform.account SET status = 'disabled' WHERE id = (t.zx_row(:'ty2')).account_id;
SELECT t.ok(NOT t.zx_recent(:'ty2'), '账号停用后：不算');
-- 空闲超时（空闲 60 秒，签发后 61 秒没有任何请求）
SELECT t.zx_login(:pW, p_abs => 3600, p_idle => 60) AS tw \gset
SELECT t.zx_advance(interval '61 seconds');
SELECT t.ok(NOT t.zx_recent(:'tw'), '空闲超时的会话：窗口内也不算');
-- 绝对期限（绝对 300 秒，空闲 300 秒；签发后 301 秒，仍在 10 分钟窗口内）
SELECT t.zx_login(:pW, p_abs => 300, p_idle => 300, p_prev => :'tw') AS tw2 \gset
SELECT t.zx_advance(interval '200 seconds');
SELECT t.m_as('starbuddy_bff', NULL, format('SELECT account_id::text FROM platform.auth_session_resolve(%L)', :'tw2'));
SELECT t.zx_advance(interval '101 seconds');
SELECT t.ok(NOT t.zx_recent(:'tw2'), '超过绝对期限的会话：窗口内也不算');

-- 学生模式会话（guardian_handoff）：刚签发也不算（只认家长经验证码登录）
INSERT INTO platform.account (id, kind) VALUES (:sZ, 'student');
INSERT INTO platform.auth_session (token_hash, account_id, origin, issued_by_account, created_at, last_seen_at, expires_at, idle_timeout)
VALUES (sha256(convert_to(repeat('5a', 32), 'UTF8')), :sZ, 'guardian_handoff', (t.zx_row(:'tz2')).account_id,
        (SELECT now FROM t.zx_clock), (SELECT now FROM t.zx_clock), (SELECT now FROM t.zx_clock) + interval '1 day', interval '1 hour');
SELECT t.ok(t.m_as('starbuddy_bff', NULL, format('SELECT origin FROM platform.auth_session_resolve(%L)', repeat('5a', 32))) = 'guardian_handoff',
            '学生模式会话本身有效');
SELECT t.ok(NOT t.zx_recent(repeat('5a', 32)), '学生模式会话：刚签发也不算近期登录');
-- 来源与账号类型不符（只能由超级用户造出来）：不算（纵深防御，口径同 auth_session_resolve）
INSERT INTO platform.auth_session (token_hash, account_id, origin, issued_by_account, created_at, last_seen_at, expires_at, idle_timeout)
VALUES (sha256(convert_to(repeat('5b', 32), 'UTF8')), :sZ, 'otp', NULL,
        (SELECT now FROM t.zx_clock), (SELECT now FROM t.zx_clock), (SELECT now FROM t.zx_clock) + interval '1 day', interval '1 hour');
SELECT t.ok(NOT t.zx_recent(repeat('5b', 32)), '验证码来源的会话挂在学生账号上：不算');

ROLLBACK;
