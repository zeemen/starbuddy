-- 0079：删除二次确认要求的“近期登录”改为查会话签发时间（specs/b22-in-process-state PR 1；第五节第 1 条按默认，2026-12-15 用户确认）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、权限）。请以单事务执行（psql -1）。
-- 依赖 0029（platform.auth_session、auth_now、auth_token_hash）。
--
-- 问题：删除确认要求“本会话 10 分钟内经验证码登录过”（安全审查 H1）。0029 的 auth_session_resolve 不返回签发时间，
--   BFF 又读不到会话表，所以 BFF 把登录时刻记在进程内（services/bff/src/trust/proof.ts 的 RecentLogins）：
--   换实例或重启后一律算“不是近期登录”，家长要重新登录（从严，但多实例时时灵时不灵）。
-- 做法：近期登录就是“这个会话经验证码签发，签发时间在窗口内”。auth_session 已有 origin 与 created_at，不加列，
--   只加一个只读函数 platform.auth_session_recent_login(令牌, 窗口)，SECURITY DEFINER，属主 authz，只授 BFF：
--   1. 会话有效的口径与 auth_session_resolve 相同：未撤销、未过期（绝对与空闲）、账号 active、来源与账号类型相符；
--   2. 只认 origin = 'otp'（家长经验证码登录）；guardian_handoff（学生模式）一律 false；
--   3. 签发时间在 (auth_now() - 窗口, auth_now()] 之内才是 true；其他一律 false，不区分原因；
--   4. 纯读：不刷新 last_seen_at（续期仍只由 auth_session_resolve 做）；时钟用 platform.auth_now()；
--   5. 窗口由 BFF 传入（现值 10 分钟），库里只卡上下界 1 分钟到 1 小时，防止配置写错成“永远算近期”。
-- 同一账号重新登录会签发新会话（旧令牌在本设备作废），新会话的签发时间就是登录时刻，与原来进程内记录的时刻一致。
-- 没有新增表权限，也不改任何已有函数。

CREATE FUNCTION platform.auth_session_recent_login(p_token text, p_window interval) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  v_now timestamptz := platform.auth_now();
  v_hash bytea := platform.auth_token_hash(p_token);
BEGIN
  IF p_window IS NULL OR p_window < interval '1 minute' OR p_window > interval '1 hour' THEN
    RAISE EXCEPTION 'invalid recent-login window' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_hash IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM platform.auth_session s JOIN platform.account a ON a.id = s.account_id
     WHERE s.token_hash = v_hash
       AND s.revoked_at IS NULL AND s.expires_at > v_now AND s.last_seen_at + s.idle_timeout > v_now
       AND a.status = 'active' AND s.origin = 'otp' AND a.kind = 'guardian'
       AND s.created_at > v_now - p_window AND s.created_at <= v_now);
END $$;
ALTER FUNCTION platform.auth_session_recent_login(text, interval) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.auth_session_recent_login(text, interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.auth_session_recent_login(text, interval) TO starbuddy_bff;
COMMENT ON FUNCTION platform.auth_session_recent_login(text, interval) IS
  '删除确认要求的近期登录（0079，specs/b22-in-process-state PR 1）：有效的验证码会话且签发时间在窗口内返回 true，其他一律 false；纯读';
