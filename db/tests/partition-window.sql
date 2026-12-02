-- 测试库的分区窗口（specs/test-time-robustness）：只在一次性测试库里执行，不是迁移。
-- 四张按月分区表（证据、作答、计量流水、调用记录）在迁移里只预建到 2027-12，之后靠定时任务每天调
-- platform.ensure_partitions_ahead（迁移草稿 0062）往后续建。一次性测试库从不跑定时任务，所以真实时间一过 2027-12，
-- 任何按 now() 写这几张表的测试都会因为“没有分区”失败（日期炸弹）。
-- 这里在迁移之后补齐“当前 UTC 月往前 12 个月、往后 6 个月”的分区，相当于定时任务已经按时跑了一年；
-- 已有的分区不动（ensure_monthly_partitions 只建缺的）。以超级用户执行，建出的分区属主与父表相同（父表也是超级用户建的）。
SET TIME ZONE 'UTC';
DO $$
DECLARE p text;
BEGIN
  FOREACH p IN ARRAY ARRAY['platform.evidence_event', 'platform.attempt', 'platform.usage_ledger', 'platform.model_call_log'] LOOP
    PERFORM platform.ensure_monthly_partitions(p::regclass, (date_trunc('month', now()) - interval '12 months')::date, 19);
  END LOOP;
END $$;
