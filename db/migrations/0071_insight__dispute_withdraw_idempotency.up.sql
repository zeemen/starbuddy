-- 0071：异议撤回工具 insight.dispute_withdraw 的幂等记录（specs/sie-deletion-generation 第二节第 3 步 3c，2026-12-09 用户经菜单确认口径）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移）。请以单事务执行（psql -1）。依赖 0032（异议）、0070（幂等表）。
--
-- 问题：3c 新增契约工具 insight.dispute_withdraw（撤回本人发起、未结束的异议，带幂等键）。洞察服务按 0070 把它的幂等记录写进
--   insight.tool_idempotency，结果 ID 是那条异议的 ID（result_kind = 'dispute'）；0070 的约束 tool_idempotency_kind 只收
--   （insight.dispute, dispute）与（insight.predict, prediction）两对，撤回的记录会被拒。
-- 做法：只把这条约束换成三对，加上（insight.dispute_withdraw, dispute）。守卫 insight.tool_idempotency_guard 按 result_kind 核对
--   结果属于同一学生，'dispute' 已覆盖，不用改；表、授权、策略、删除覆盖与保留期清理都不变。
-- 撤回本身不需要新的库函数或权限：0032 的流转表已有（open / verifying → withdrawn，结论码 withdrawn_by_raiser），
--   洞察服务已有 insight.dispute 的 status、result_note_code 列级 UPDATE；守卫照旧把关终态不可改、每次修改都是一次流转。
--   “只撤回本人发起的”由洞察服务按 actor 核对 raised_by / raised_by_role（库里另无按提出人限定的约束，见 lessons 待人确认）。
ALTER TABLE insight.tool_idempotency DROP CONSTRAINT tool_idempotency_kind;
ALTER TABLE insight.tool_idempotency ADD CONSTRAINT tool_idempotency_kind
  CHECK ((tool, result_kind) IN (('insight.dispute', 'dispute'), ('insight.dispute_withdraw', 'dispute'), ('insight.predict', 'prediction')));
