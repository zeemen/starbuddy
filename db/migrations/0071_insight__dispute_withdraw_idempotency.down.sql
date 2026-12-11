-- 0071 回滚：幂等记录的（工具, 结果类型）约束退回 0070 的两对。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：先把洞察服务退回到不带 insight.dispute_withdraw 的上一版（否则撤回的幂等记录写入会被约束拒绝，只记日志、不改结果）；
-- 回滚会删除撤回工具已有的幂等记录（24 小时内同 key 的重试会再执行一次撤回：撤回对已撤回的异议返回现状，结果不变）。
DELETE FROM insight.tool_idempotency WHERE tool = 'insight.dispute_withdraw';
ALTER TABLE insight.tool_idempotency DROP CONSTRAINT tool_idempotency_kind;
ALTER TABLE insight.tool_idempotency ADD CONSTRAINT tool_idempotency_kind
  CHECK ((tool, result_kind) IN (('insight.dispute', 'dispute'), ('insight.predict', 'prediction')));
