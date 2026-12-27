-- 0098 platform · 只触发 1 次的转介记录 90 天后删除（specs/referral-retention/spec.md）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移；会自动删除个人数据）。不在任何共享环境执行。
-- 请以单事务执行（psql -1）。
-- 依赖：0097（保留期清理函数，权限与属主沿用）。
-- 依据：CLAUDE.md 规则 8、13；用户 2026-12-27 决定“触发 2 次及以上才打电话”“只触发 1 次的 90 天后自动删”（docs/ops/referral-followup.md 第 8 节）。
--
-- 问题：只触发 1 次的不打电话，也没有合适的结果可标，0097 只删跟进完的，这类记录会一直留着。
-- 做法：替换清理函数，多删一类：没跟进完、没人领取、只触发过 1 次、最近一次触发超过 90 天，而且这个学生没有别的没跟进完的记录
--   （两个入口的次数加起来算，各 1 次就是 2 次，要打电话，不能删）。够 2 次的、领取了的，没跟进完就不管多久都不删。
--   查出要删的行时加锁，跳过正被别的事务改的行：删的同时学生又触发、或有人在领取，这一行留下，下次再看。

CREATE OR REPLACE FUNCTION platform.retention_purge_referral_notice(p_now timestamptz, p_batch integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_n integer;
BEGIN
  PERFORM platform.retention_args_ok(p_now, p_batch);
  DELETE FROM platform.referral_notice n
   WHERE n.id IN (SELECT x.id FROM platform.referral_notice x
                   WHERE x.resolved_at < p_now - interval '180 days'
                      OR (x.resolved_at IS NULL AND x.taken_by IS NULL AND x.times = 1 AND x.last_at < p_now - interval '90 days'
                          AND NOT EXISTS (SELECT 1 FROM platform.referral_notice o
                                           WHERE o.student_id = x.student_id AND o.id <> x.id AND o.resolved_at IS NULL))
                   ORDER BY coalesce(x.resolved_at, x.last_at) LIMIT p_batch FOR UPDATE OF x SKIP LOCKED);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
COMMENT ON FUNCTION platform.retention_purge_referral_notice(timestamp with time zone, integer) IS
  '转介记录保留期清理（0097、0098）：每次至多 p_batch 行；删跟进完（resolved_at）超过 180 天的，和同一学生总共只触发 1 次、没人领取、超过 90 天的；其余没跟进完的不删；只授 starbuddy_scheduler';
