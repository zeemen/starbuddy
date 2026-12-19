-- 0090 回滚：复测任务的原因去掉 slip_followup，恢复 0037 的六个值与列注释（0037 没有列注释，回滚后同样没有）。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：表里只要还有 slip_followup 的行（不论开着还是已关闭），CHECK 就加不回去，所以先核对、有就中止并报出条数，
-- 由人决定怎么处理（这些行只是练习任务，不是证据；作答与证据在 attempt / evidence_event，不受影响）后再回滚。
-- 回滚前先停掉洞察服务建练习的入口（PR 2 上线后）；学习服务收到 slip_followup 会因 CHECK 失败回 500，不用改镜像。

DO $$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM platform.retest_task WHERE reason = 'slip_followup';
  IF n > 0 THEN
    RAISE EXCEPTION '0090 回滚中止：platform.retest_task 里还有 % 条 slip_followup 任务，由人处理后再回滚', n
      USING ERRCODE = 'check_violation';
  END IF;
END $$;

COMMENT ON COLUMN platform.retest_task.reason IS NULL;
ALTER TABLE platform.retest_task DROP CONSTRAINT retest_task_reason_check;
ALTER TABLE platform.retest_task ADD CONSTRAINT retest_task_reason_check
  CHECK (reason IN ('scheduled', 'early', 'decay', 'hint_followup', 'verify_in_platform', 'verify_self_report'));
