-- 0081 回滚：删除两个触发器与触发器函数、BFF 与定时任务的函数、内部删除函数；个人层表清单去掉 platform.export_package；删除表。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：回滚会删除全部未兑换的导出包（家长需要重新导出）。回滚前先把 BFF 与定时任务退回到上一版
-- （进程内暂存、保留期清理不调 0081 的函数），否则导出会回 500、保留期清理会报函数不存在。
DROP TRIGGER export_package_on_erasure_confirm ON platform.erasure_request;
DROP TRIGGER export_package_on_unlink ON platform.guardian_student_link;
DROP FUNCTION platform.export_package_on_erasure_confirm();
DROP FUNCTION platform.export_package_on_unlink();
DROP FUNCTION platform.retention_purge_export_package(timestamptz, integer);
DROP FUNCTION platform.export_package_put(text, uuid, uuid, bytea);
DROP FUNCTION platform.export_package_claim(text, uuid, uuid);
DROP FUNCTION platform.export_package_finish(text, integer, boolean);
DROP FUNCTION platform.export_package_purge(uuid, uuid);
DROP FUNCTION platform.export_package_drop(bytea);
DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'export_package';
-- 表级、列级授权、策略与触发器（删除封口）随表删除
DROP TABLE platform.export_package;
