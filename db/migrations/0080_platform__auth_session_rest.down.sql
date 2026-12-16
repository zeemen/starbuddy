-- 0080 回滚：删除连续使用提醒的两个函数与会话表上的两列。请以单事务执行（psql -1）。
-- 回滚前先把 BFF 退回进程内计时的镜像（否则学生壳的提醒接口出错）；两列只是提醒计时，删掉后各会话从头计，不影响登录与计量。

DROP FUNCTION platform.auth_session_rest_ack(text);
DROP FUNCTION platform.auth_session_rest_touch(text, interval);
ALTER TABLE platform.auth_session DROP CONSTRAINT auth_session_rest_order, DROP CONSTRAINT auth_session_rest_pair,
  DROP COLUMN rest_last, DROP COLUMN rest_since;
