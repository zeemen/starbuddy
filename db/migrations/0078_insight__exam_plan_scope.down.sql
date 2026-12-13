-- 0078 回滚：删除 insight.exam_plan_scope。只删一个读函数，不动数据。请以单事务执行（psql -1）。
-- 回滚前先把前端、BFF 退回不调用它的版本（否则考试详情页的范围一栏显示“暂时看不到”）。

DROP FUNCTION insight.exam_plan_scope(uuid, uuid);
