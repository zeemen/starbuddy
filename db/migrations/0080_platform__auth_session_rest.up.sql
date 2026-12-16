-- 0080：连续使用提醒的计时落到会话表（specs/b22-in-process-state PR 2；第五节第 2 条按默认：只对学生会话，2026-12-15 用户确认）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、权限）。请以单事务执行（psql -1）。
-- 依赖 0029（platform.auth_session、auth_now、auth_token_hash）。
--
-- 问题：学生连续使用 N 分钟后壳顶部出现休息提醒（specs/unified-shell-sprint4 第 10 节），计时原来记在 BFF 进程内
--   （services/bff/src/shell/rest.ts 的 MemoryRestStore）：多实例时各记各的、重启从头计，所以 dev / test 以外没声明单实例部署就不启用。
-- 做法：
--   1. platform.auth_session 加两列 rest_since、rest_last（可空；旧会话为空即“从头计”）。只记两个时间戳，不记页面、不记做了什么；
--      不是关于学生的陈述，不进画像（规则 11、12）；随会话整行由 0063 的留存清理与 0035 的删除执行清掉，不另加清理。
--   2. platform.auth_session_rest_touch(令牌, 建议休息时长) RETURNS TABLE (since, now)：
--      规则照搬 rest.ts 的 restState：没有记录、距上次请求已停了 ≥ 建议休息时长、或时钟早于开始时间，从现在起重新计；否则累计。
--      无论哪种，最近一次请求时间记为现在。返回开始时间与现在，由 BFF 按配置的连续分钟数判断是否提醒（阈值不进库）。
--   3. platform.auth_session_rest_ack(令牌) RETURNS timestamptz：学生点“知道了”，从现在起重新计；返回新的开始时间。
--   4. 两个函数都只认有效的学生会话（origin = 'guardian_handoff'，口径同 auth_session_resolve：未撤销、未过期、账号 active 且是学生）；
--      家长会话、无效令牌一律返回空（touch 无行、ack 为 NULL），不区分原因；时钟用 platform.auth_now()。
--   5. 建议休息时长卡在 1 分钟到 240 分钟（shell.json 的 break_minutes 上下界），越界 22023。
--   6. SECURITY DEFINER，属主 starbuddy_authz，只授 starbuddy_bff；BFF 仍然没有会话表的任何表权限。
-- 不改任何已有函数；auth_session_resolve 仍只刷新 last_seen_at。

ALTER TABLE platform.auth_session ADD COLUMN rest_since timestamptz, ADD COLUMN rest_last timestamptz;
ALTER TABLE platform.auth_session ADD CONSTRAINT auth_session_rest_pair CHECK ((rest_since IS NULL) = (rest_last IS NULL)),
  ADD CONSTRAINT auth_session_rest_order CHECK (rest_last >= rest_since);
COMMENT ON COLUMN platform.auth_session.rest_since IS '连续使用提醒：本轮连续使用的开始时间（0080，只用于学生会话的休息提醒，不是计量时长）';
COMMENT ON COLUMN platform.auth_session.rest_last IS '连续使用提醒：最近一次壳内请求的时间（0080）';

CREATE FUNCTION platform.auth_session_rest_touch(p_token text, p_break interval)
  RETURNS TABLE (since timestamptz, now timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  v_now timestamptz := platform.auth_now();
  v_hash bytea := platform.auth_token_hash(p_token);
  v_since timestamptz;
BEGIN
  IF p_break IS NULL OR p_break < interval '1 minute' OR p_break > interval '240 minutes' THEN
    RAISE EXCEPTION 'invalid rest break' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_hash IS NULL THEN
    RETURN;
  END IF;
  UPDATE platform.auth_session s
     SET rest_since = CASE WHEN s.rest_since IS NULL OR v_now - s.rest_last >= p_break OR v_now < s.rest_since
                           THEN v_now ELSE s.rest_since END,
         rest_last = v_now
   WHERE s.token_hash = v_hash
     AND s.revoked_at IS NULL AND s.expires_at > v_now AND s.last_seen_at + s.idle_timeout > v_now
     AND s.origin = 'guardian_handoff'
     AND EXISTS (SELECT 1 FROM platform.account a WHERE a.id = s.account_id AND a.status = 'active' AND a.kind = 'student')
  RETURNING s.rest_since INTO v_since;
  IF v_since IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT v_since, v_now;
END $$;

CREATE FUNCTION platform.auth_session_rest_ack(p_token text) RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  v_now timestamptz := platform.auth_now();
  v_hash bytea := platform.auth_token_hash(p_token);
  v_since timestamptz;
BEGIN
  IF v_hash IS NULL THEN
    RETURN NULL;
  END IF;
  UPDATE platform.auth_session s SET rest_since = v_now, rest_last = v_now
   WHERE s.token_hash = v_hash
     AND s.revoked_at IS NULL AND s.expires_at > v_now AND s.last_seen_at + s.idle_timeout > v_now
     AND s.origin = 'guardian_handoff'
     AND EXISTS (SELECT 1 FROM platform.account a WHERE a.id = s.account_id AND a.status = 'active' AND a.kind = 'student')
  RETURNING s.rest_since INTO v_since;
  RETURN v_since;
END $$;

ALTER FUNCTION platform.auth_session_rest_touch(text, interval) OWNER TO starbuddy_authz;
ALTER FUNCTION platform.auth_session_rest_ack(text) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.auth_session_rest_touch(text, interval), platform.auth_session_rest_ack(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.auth_session_rest_touch(text, interval), platform.auth_session_rest_ack(text) TO starbuddy_bff;
COMMENT ON FUNCTION platform.auth_session_rest_touch(text, interval) IS
  '连续使用提醒计时（0080，specs/b22-in-process-state PR 2）：只认有效的学生会话；停够建议休息时长或时钟倒退从头计，返回开始时间与现在';
COMMENT ON FUNCTION platform.auth_session_rest_ack(text) IS
  '连续使用提醒“知道了”（0080）：只认有效的学生会话，从现在起重新计；其他返回 NULL';
