-- 0090 platform · 复测任务加原因 slip_followup（“那次只是失误”的同节点练习；specs/t28-dispute-followups 第三节 PR 1；w13 T28）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移）。请以单事务执行（psql -1）。不在任何共享环境执行。
-- 依赖：0037（platform.retest_task）。排在 0089 之后。
--
-- 问题：SIE-03 的“那次只是失误”（insight.dispute.kind = one_off_slip）默认要触发一次同节点练习（SIE-03 spec 待人确认 #2），
-- 0037 的任务原因里没有对应的值，实现时只做了“记录 + 观察 14 天后结案”（SIE-03 lessons PR② 偏离 3）。
-- 做法（spec 第五节 2026-12-19 按默认确认）：
--   - retest_task.reason 的 CHECK 加 slip_followup，其余六个值不变；
--   - 它不属于任何复测轮次（rung 为空，retest_task_rung_reason 自然成立），不引用掌握记录；“每单元每种原因最多一条开着的任务”
--     （retest_task_open_uq）照旧适用；守卫 retest_task_guard 不按原因分支，不用改；
--   - 只由学习服务写（经 learning-internal 1.2.0 候选的 /internal/v1/verification，只认洞察服务令牌），掌握重算不管理它
--     （与 verify_self_report 一样）；作答用途写 practice（证据权重不变，spec 第五节 #5），前端显示成普通复测，不带原因。
--   - 不改权限、RLS、守卫与已有数据；不动个人层表清单（retest_task 早已登记，删除随学生级联）。
-- 回滚见 0090 down（有 slip_followup 的行就中止，由人处理）。

ALTER TABLE platform.retest_task DROP CONSTRAINT retest_task_reason_check;
ALTER TABLE platform.retest_task ADD CONSTRAINT retest_task_reason_check
  CHECK (reason IN ('scheduled', 'early', 'decay', 'hint_followup', 'verify_in_platform', 'verify_self_report', 'slip_followup'));

COMMENT ON COLUMN platform.retest_task.reason IS
  '任务原因：复测轮 scheduled / early、衰减 decay、提示后变式 hint_followup、平台内验证 verify_in_platform（这五种由掌握重算管理）；'
  '“我其实会”的自述验证 verify_self_report、“那次只是失误”的同节点练习 slip_followup（0090）由洞察服务经学习服务建，重算不碰';
