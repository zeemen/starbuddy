-- 0080 连续使用提醒计时落库（specs/b22-in-process-state PR 2）。全部合成数据（规则 8）。
-- 自建家长 gR、学生 sR（会话由超级用户直接插入，学生模式的签发流程在 79k 覆盖）。
-- 时钟：把 platform.auth_now() 换成读 t.zy_clock 的版本以便推进时间。整个文件在一个事务里，结束回滚（时钟函数一并恢复）。
-- 用 79m 的 t.m_as（以某角色、某账号执行）。
\set gR '''7c000000-0000-4000-8000-0000000000a1'''
\set sR '''7c000000-0000-4000-8000-0000000000c1'''
\set sR2 '''7c000000-0000-4000-8000-0000000000c2'''
BEGIN;
CREATE TABLE t.zy_clock (now timestamptz NOT NULL);
INSERT INTO t.zy_clock VALUES ('2027-05-01 02:00:00+00');
GRANT SELECT ON t.zy_clock TO starbuddy_authz;
CREATE OR REPLACE FUNCTION platform.auth_now() RETURNS timestamptz
  LANGUAGE sql VOLATILE SET search_path = pg_catalog AS $$ SELECT now FROM t.zy_clock $$;
CREATE FUNCTION t.zy_advance(p interval) RETURNS void LANGUAGE sql AS $$ UPDATE t.zy_clock SET now = now + p $$;
-- 直接插入一条会话（超级用户），令牌为 p_tok
CREATE FUNCTION t.zy_session(p_tok text, p_acct uuid, p_origin text, p_issued_by uuid, p_idle interval DEFAULT interval '1 hour')
  RETURNS void LANGUAGE sql AS $$
  INSERT INTO platform.auth_session (token_hash, account_id, origin, issued_by_account, created_at, last_seen_at, expires_at, idle_timeout)
  SELECT sha256(convert_to(p_tok, 'UTF8')), p_acct, p_origin, p_issued_by, c.now, c.now, c.now + interval '1 day', p_idle FROM t.zy_clock c $$;
-- touch：返回“开始时间距现在的整分钟数”（不足 1 分钟舍去，与 BFF 一致；无行为 NULL）
CREATE FUNCTION t.zy_touch(p_tok text, p_break text DEFAULT '10 minutes') RETURNS integer LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', NULL, format(
    'SELECT floor(extract(epoch FROM now - since) / 60)::integer::text FROM platform.auth_session_rest_touch(%L, %L::interval)', p_tok, p_break))::integer $$;
CREATE FUNCTION t.zy_ack(p_tok text) RETURNS timestamptz LANGUAGE sql AS $$
  SELECT t.m_as('starbuddy_bff', NULL, format('SELECT platform.auth_session_rest_ack(%L)::text', p_tok))::timestamptz $$;
CREATE FUNCTION t.zy_row(p_tok text) RETURNS platform.auth_session LANGUAGE sql AS $$
  SELECT s FROM platform.auth_session s WHERE s.token_hash = sha256(convert_to(p_tok, 'UTF8')) $$;

INSERT INTO platform.account (id, kind) VALUES (:gR, 'guardian'), (:sR, 'student'), (:sR2, 'student');
\set tS '''7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a7a'''
\set tS2 '''7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b7b'''
\set tG '''7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c7c'''
SELECT t.zy_session(:tS, :sR, 'guardian_handoff', :gR);
SELECT t.zy_session(:tS2, :sR2, 'guardian_handoff', :gR);
SELECT t.zy_session(:tG, :gR, 'otp', NULL);

-- ================= 一、签名与权限 =================
SELECT t.ok((SELECT bool_and(p.prosecdef AND pg_get_userbyid(p.proowner) = 'starbuddy_authz' AND p.proconfig IS NOT NULL)
               FROM pg_proc p WHERE p.oid IN ('platform.auth_session_rest_touch(text, interval)'::regprocedure,
                                              'platform.auth_session_rest_ack(text)'::regprocedure)),
            '提醒计时两个函数：SECURITY DEFINER，属主 authz，search_path 固定');
SELECT t.ok(NOT EXISTS (
  SELECT 1 FROM unnest(ARRAY['platform.auth_session_rest_touch(text, interval)', 'platform.auth_session_rest_ack(text)']) f(sig),
                unnest(ARRAY['starbuddy_learning', 'starbuddy_insight', 'starbuddy_review', 'starbuddy_scheduler', 'starbuddy_kge']) r(role)
   WHERE has_function_privilege(r.role, f.sig, 'EXECUTE'))
  AND has_function_privilege('starbuddy_bff', 'platform.auth_session_rest_touch(text, interval)', 'EXECUTE')
  AND has_function_privilege('starbuddy_bff', 'platform.auth_session_rest_ack(text)', 'EXECUTE'),
  '提醒计时两个函数只授 BFF');
SELECT t.ok(NOT has_table_privilege('starbuddy_bff', 'platform.auth_session', 'SELECT')
            AND NOT has_column_privilege('starbuddy_bff', 'platform.auth_session', 'rest_since', 'UPDATE'),
            'BFF 仍然没有会话表的读写权限，只能经函数');

-- ================= 二、计时规则 =================
SELECT t.ok((t.zy_row(:tS)).rest_since IS NULL, '新会话：没有计时记录');
SELECT t.ok(t.zy_touch(:tS) = 0, '第一次请求：从现在起计');
SELECT t.zy_advance(interval '9 minutes');
SELECT t.ok(t.zy_touch(:tS) = 9, '隔 9 分钟（不到建议休息的 10 分钟）：累计 9 分钟');
SELECT t.zy_advance(interval '9 minutes 59 seconds');
SELECT t.ok(t.zy_touch(:tS) = 18, '再隔 9 分 59 秒：累计 18 分 59 秒，按整分钟是 18');
SELECT t.ok((t.zy_row(:tS)).rest_last = (SELECT now FROM t.zy_clock), '最近一次请求时间记为现在');
SELECT t.zy_advance(interval '10 minutes');
SELECT t.ok(t.zy_touch(:tS) = 0, '停了整 10 分钟：视为休息过，从头计');
SELECT t.zy_advance(interval '5 minutes');
SELECT t.ok(t.zy_touch(:tS, '4 minutes') = 0, '建议休息时长由调用方传入：停 5 分钟 ≥ 4 分钟，从头计');
SELECT t.zy_advance(interval '5 minutes');
SELECT t.ok(t.zy_touch(:tS, '6 minutes') = 5, '停 5 分钟 < 6 分钟：累计');
-- 时钟倒退到开始时间之前：从头计
SELECT (t.zy_row(:tS)).rest_since AS since0 \gset
SELECT t.zy_advance(interval '-6 minutes');
SELECT t.ok(t.zy_touch(:tS) = 0 AND (t.zy_row(:tS)).rest_since < :'since0'::timestamptz, '时钟早于开始时间：从头计');
SELECT t.zy_advance(interval '6 minutes');

-- 确认休息（“知道了”）：从现在起重新计
SELECT t.zy_advance(interval '3 minutes');
SELECT t.ok(t.zy_touch(:tS) = 9, '确认前累计 9 分钟');
SELECT t.ok(t.zy_ack(:tS) = (SELECT now FROM t.zy_clock), '确认休息：返回新的开始时间（现在）');
SELECT t.ok(t.zy_touch(:tS) = 0, '确认后：从头计');
SELECT t.ok(t.zy_ack(:tS2) = (SELECT now FROM t.zy_clock) AND (t.zy_row(:tS2)).rest_last = (SELECT now FROM t.zy_clock),
            '没有计时记录的会话也能确认（两列一起写）');
-- 各会话独立
SELECT t.zy_advance(interval '7 minutes');
SELECT t.ok(t.zy_touch(:tS2) = 7 AND t.zy_touch(:tS) = 7, '两个学生会话各计各的');
-- 计时不刷新会话的最近活动时间（续期只由 auth_session_resolve 做）
SELECT t.ok((t.zy_row(:tS)).last_seen_at < (SELECT now FROM t.zy_clock), '计时不刷新 last_seen_at');

-- 建议休息时长的上下界
SELECT t.throws(format('SELECT t.zy_touch(%L, %L)', :tS, '59 seconds'), '22023', '建议休息短于 1 分钟：拒绝');
SELECT t.throws(format('SELECT t.zy_touch(%L, %L)', :tS, '241 minutes'), '22023', '建议休息长于 240 分钟：拒绝');
SELECT t.throws(format('SELECT t.m_as(%L, NULL, %L)', 'starbuddy_bff',
                       'SELECT count(*)::text FROM platform.auth_session_rest_touch(''x'', NULL)'), '22023', '建议休息为空：拒绝');

-- ================= 三、只认有效的学生会话 =================
SELECT t.ok(t.zy_touch(:tG) IS NULL AND t.zy_ack(:tG) IS NULL AND (t.zy_row(:tG)).rest_since IS NULL,
            '家长会话：touch 无行、ack 为空、不写计时');
SELECT t.ok(t.zy_touch(NULL) IS NULL AND t.zy_touch('not-a-token') IS NULL AND t.zy_touch(repeat('0', 64)) IS NULL
            AND t.zy_ack(NULL) IS NULL AND t.zy_ack(repeat('0', 64)) IS NULL AND t.zy_touch(upper(:tS)) IS NULL,
            '空令牌、格式不对、不存在、大小写不同：都返回空');
-- 已登出
SELECT t.m_as('starbuddy_bff', NULL, format('SELECT platform.auth_session_revoke(%L)::text', :tS2));
SELECT (t.zy_row(:tS2)).rest_last AS last2 \gset
SELECT t.zy_advance(interval '1 minute');
SELECT t.ok(t.zy_touch(:tS2) IS NULL AND t.zy_ack(:tS2) IS NULL AND (t.zy_row(:tS2)).rest_last = :'last2'::timestamptz,
            '已登出的学生会话：返回空，计时不变');
-- 账号停用
UPDATE platform.account SET status = 'disabled' WHERE id = :sR;
SELECT t.ok(t.zy_touch(:tS) IS NULL AND t.zy_ack(:tS) IS NULL, '学生账号停用：返回空');
UPDATE platform.account SET status = 'active' WHERE id = :sR;
SELECT t.ok(t.zy_touch(:tS) IS NOT NULL, '恢复后照常');
-- 空闲超时（空闲 1 小时，61 分钟没有任何请求）与绝对期限（1 天）
SELECT t.zy_advance(interval '61 minutes');
SELECT t.ok(t.zy_touch(:tS) IS NULL, '空闲超时的会话：返回空');
\set tS3 '''7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d7d'''
SELECT t.zy_session(:tS3, :sR, 'guardian_handoff', :gR, interval '1 day');
SELECT t.zy_advance(interval '23 hours 59 minutes');
SELECT t.m_as('starbuddy_bff', NULL, format('SELECT account_id::text FROM platform.auth_session_resolve(%L)', :tS3));
SELECT t.zy_advance(interval '2 minutes');
SELECT t.ok(t.zy_touch(:tS3) IS NULL, '超过绝对期限的会话：返回空');
-- 来源与账号类型不符（只能由超级用户造出来）：学生模式来源挂在家长账号上
\set tX '''7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e7e'''
SELECT t.zy_session(:tX, :gR, 'guardian_handoff', :gR);
SELECT t.ok(t.zy_touch(:tX) IS NULL AND t.zy_ack(:tX) IS NULL, '学生模式来源的会话挂在家长账号上：返回空');
\set tY '''7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f'''
SELECT t.zy_session(:tY, :sR, 'otp', NULL);
SELECT t.ok(t.zy_touch(:tY) IS NULL AND t.zy_ack(:tY) IS NULL AND (t.zy_row(:tY)).rest_since IS NULL,
            '验证码来源的会话挂在学生账号上：返回空、不写计时（只认学生模式会话）');

-- ================= 四、约束 =================
SELECT t.throws(format($$UPDATE platform.auth_session SET rest_since = NULL WHERE token_hash = sha256(convert_to(%L, 'UTF8'))$$, :tS),
                '23514', '两列同空同非空');
SELECT t.throws(format($$UPDATE platform.auth_session SET rest_last = rest_since - interval '1 second' WHERE token_hash = sha256(convert_to(%L, 'UTF8'))$$, :tS),
                '23514', '最近一次请求不早于开始时间');

ROLLBACK;
