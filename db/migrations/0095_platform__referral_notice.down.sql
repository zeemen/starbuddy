-- 0095 回滚：删掉五个函数与转介记录表，收回 staff 权限 referral_followup。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：没跟进完的转介记录会一起删掉，回滚前先由跟进人处理完，或另行抄出未处理的条目。
-- 学习服务不用重启：之后的转介话术照常给，只是记不进，日志里会有 referral_record_failed。
DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'referral_notice';
DROP FUNCTION platform.resolve_referral(uuid, text);
DROP FUNCTION platform.take_referral(uuid);
DROP FUNCTION platform.referral_open_list();
DROP FUNCTION platform.referral_overview();
DROP FUNCTION platform.record_referral(uuid, text);
DROP FUNCTION platform.referral_current_follower();
DROP TABLE platform.referral_notice;
DELETE FROM platform.staff_permission WHERE permission = 'referral_followup';
ALTER TABLE platform.staff_permission DROP CONSTRAINT staff_permission_permission_check;
ALTER TABLE platform.staff_permission ADD CONSTRAINT staff_permission_permission_check
  CHECK (permission IN ('policy_source_admin', 'cohort_correction'));
COMMENT ON TABLE platform.staff_permission IS
  'staff 的附加权限（0048）：只由迁移或 DBA 授予与收回；审核台签字身份只读自己的权限。policy_source_admin（维护官方来源清单，0048）、'
  'cohort_correction（客服更正学生届别，0049）';
