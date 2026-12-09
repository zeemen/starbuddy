-- 0070 回滚：删除保留期清理函数；个人层表清单去掉 insight.tool_idempotency；删除表与守卫。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：回滚会删除全部幂等记录。回滚前先把洞察服务与定时任务退回到上一版（进程内缓存、不调 0070 的清理函数），
-- 否则写入工具读不到这张表会回 500、保留期清理会报函数不存在。
DROP FUNCTION insight.retention_purge_tool_idempotency(timestamptz, integer);
DELETE FROM platform.personal_table_registry WHERE nspname = 'insight' AND relname = 'tool_idempotency';
-- 表级、列级授权、策略与触发器随表删除
DROP TABLE insight.tool_idempotency;
DROP FUNCTION insight.tool_idempotency_guard();
