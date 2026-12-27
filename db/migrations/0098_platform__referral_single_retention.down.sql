-- 0098 回滚：清理函数恢复成 0097 的版本（只删跟进完超过 180 天的）。已经删掉的记录不会恢复。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
CREATE OR REPLACE FUNCTION platform.retention_purge_referral_notice(p_now timestamptz, p_batch integer) RETURNS integer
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
COMMENT ON FUNCTION platform.retention_purge_referral_notice(timestamp with time zone, integer) IS
  '转介记录保留期清理（0097）：每次至多 p_batch 行，只删跟进完（resolved_at）超过 180 天的；没跟进完的不删；只授 starbuddy_scheduler';
