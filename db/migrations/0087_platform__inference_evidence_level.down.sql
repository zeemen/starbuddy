-- 0087 回滚：删掉能力观测与错因的证据等级列（列上的约束、注释与洞察服务的列权限随列删除）。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：回滚后立即重启学习服务（启动检查发现没有这一列，按旧语句写、不带等级）。回滚到重启之间，
-- 运行中的学习服务写观测与错因会因列不存在而失败（请求回错、可重试）。已写的等级随列删除，不可恢复。

ALTER TABLE platform.error_attribution DROP COLUMN evidence_level;
ALTER TABLE platform.skill_observation DROP COLUMN evidence_level;
