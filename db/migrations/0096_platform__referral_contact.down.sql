-- 0096 回滚：删掉查看监护人手机号的函数与查看记录这一列。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：谁看过手机号的记录会一起删掉，需要留底时先抄出；转介记录本身不受影响。审核台不用重启，点“显示监护人手机号”会提示还没有开通。
DROP FUNCTION platform.referral_contact(uuid);
ALTER TABLE platform.referral_notice DROP COLUMN contact_views;
COMMENT ON COLUMN platform.account_contact.phone_e164 IS
  '只用于登录。存明文还是哈希 / 加密待 ADR 10（spec 待人确认 #3）；禁止用于任何数据关联（规则 5）';
