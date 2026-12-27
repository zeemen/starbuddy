-- 0097 回滚：删掉转介记录保留期清理函数，收回删除权限。已经删掉的记录不会恢复。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：调度器镜像如果已经带这张表的清理，回滚后 retention-purge 会报函数不存在、退出码非 0，先换回旧镜像。
DROP FUNCTION platform.retention_purge_referral_notice(timestamptz, integer);
REVOKE DELETE ON platform.referral_notice FROM starbuddy_authz;
