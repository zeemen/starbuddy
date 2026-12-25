-- 0094 回滚：个人层表清单去掉再练提示记录，删除表。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：看过提示、还没作答的记录会一起删掉，之后作答按“没用提示”上报；已经作答的不受影响（等级在 platform.attempt 里）。
-- 先关掉 BFF 的提示开关，执行后重启学习服务（它只在启动时查这张表在不在）。
DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'practice_hint';
DROP TABLE platform.practice_hint;
