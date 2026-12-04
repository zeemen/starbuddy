-- 0065 回滚：个人层表清单去掉查看审计；删除查看函数、审计表与补充的授权。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：回滚会删除全部查看审计，请先导出 platform.review_answer_view。
-- 审核台调用 platform.review_task_answer 的接口（review-answer-view PR 2）回滚后回 503，其余功能不受影响。
DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'review_answer_view';
DROP FUNCTION platform.review_task_answer(uuid);
DROP TABLE platform.review_answer_view;
REVOKE SELECT (evidence_id, occurred_at, student_id, kind, payload) ON platform.evidence_event FROM starbuddy_authz;
REVOKE SELECT (id) ON platform.review_task FROM starbuddy_eraser;
