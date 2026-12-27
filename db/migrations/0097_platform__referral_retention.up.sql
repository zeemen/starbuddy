-- 0097 platform · 转介记录保留期清理（specs/referral-retention/spec.md）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移；会自动删除个人数据）。不在任何共享环境执行。
-- 请以单事务执行（psql -1）。
-- 依赖：0063（retention_args_ok 与保留期清理的写法）、0095（转介记录）、0096（查看记录列，随行一起删除）。
-- 依据：CLAUDE.md 规则 8、13；用户 2026-12-27 决定“跟进完 180 天后删除”。
--
-- 问题：跟进完的转介记录一直留着，只在家庭申请删除数据时才删。
-- 做法：platform.retention_purge_referral_notice：只删标记结果（resolved_at）超过 180 天的，按时间先后、每次至多一批；
--   没跟进完的不管多久都不删；不按学生删；只授定时任务。每日的 retention-purge 任务与 0063、0070、0081 的清理函数一起调用。

GRANT DELETE ON platform.referral_notice TO starbuddy_authz;

CREATE FUNCTION platform.retention_purge_referral_notice(p_now timestamptz, p_batch integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_n integer;
BEGIN
  PERFORM platform.retention_args_ok(p_now, p_batch);
  DELETE FROM platform.referral_notice n
   WHERE n.id IN (SELECT x.id FROM platform.referral_notice x
                   WHERE x.resolved_at < p_now - interval '180 days' ORDER BY x.resolved_at LIMIT p_batch);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
ALTER FUNCTION platform.retention_purge_referral_notice(timestamptz, integer) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.retention_purge_referral_notice(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.retention_purge_referral_notice(timestamptz, integer) TO starbuddy_scheduler;
COMMENT ON FUNCTION platform.retention_purge_referral_notice(timestamp with time zone, integer) IS
  '转介记录保留期清理（0097）：每次至多 p_batch 行，只删跟进完（resolved_at）超过 180 天的；没跟进完的不删；只授 starbuddy_scheduler';
