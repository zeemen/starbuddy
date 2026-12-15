-- 0079 回滚：删除 platform.auth_session_recent_login。只删一个读函数，不动数据。请以单事务执行（psql -1）。
-- 回滚前先把 BFF 退回进程内记录近期登录的版本（否则删除确认一律返回“需要重新登录”）。

DROP FUNCTION platform.auth_session_recent_login(text, interval);
