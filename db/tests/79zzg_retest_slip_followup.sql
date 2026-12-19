-- 0090 复测任务加原因 slip_followup（specs/t28-dispute-followups 第三节 PR 1）。
-- 全部合成数据（规则 8）：本文件自建一户一名学生，以学习服务角色建、撤任务（RLS 照常生效）。整个文件在一个事务里，结束回滚
-- （不留 slip_followup 行：run.sh 末尾在有数据时再单独 down → up 最近的迁移，0090 down 遇到这类行会中止）。
-- 判据：新原因能建；不带轮次、不引用掌握记录；每单元最多一条开着的（与其他原因各算各的）；撤销后可再建；原因枚举之外的值仍被拒绝。
\set G '''f0900000-0000-4000-8000-0000000000a1'''
\set aS '''f0900000-0000-4000-8000-0000000000a2'''
\set H '''f0900000-0000-4000-8000-0000000000b1'''
\set S '''f0900000-0000-4000-8000-0000000000c1'''
\set T1 '''f0900000-0000-4000-8000-0000000000d1'''
\set T2 '''f0900000-0000-4000-8000-0000000000d2'''
BEGIN;

INSERT INTO platform.account (id, kind) VALUES (:G, 'guardian'), (:aS, 'student');
INSERT INTO platform.household (id, created_by_account) VALUES (:H, :G);
INSERT INTO platform.student_profile (id, account_id, household_id, grade, region) VALUES (:S, :aS, :H, 9, 'nanjing');

-- 以学习服务角色建一条任务 / 撤销一条任务（SET LOCAL ROLE 在 t.throws_like 的子事务里失败时随之回滚）
CREATE FUNCTION t.sf_task(p_reason text, p_level text DEFAULT 'apply', p_rung text DEFAULT NULL, p_id uuid DEFAULT gen_random_uuid())
  RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  SET LOCAL ROLE starbuddy_learning;
  INSERT INTO platform.retest_task (id, student_id, subject, node_id, cognitive_level, rung, reason, due_at)
  VALUES (p_id, 'f0900000-0000-4000-8000-0000000000c1', 'aya', 'MATH.FUNC.QUAD.GRAPH', p_level, p_rung, p_reason, now())
  RETURNING id INTO v;
  RESET ROLE;
  RETURN v;
END $$;
CREATE FUNCTION t.sf_cancel(p_id uuid) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text;
BEGIN
  SET LOCAL ROLE starbuddy_learning;
  UPDATE platform.retest_task SET status = 'cancelled' WHERE id = p_id AND status = 'open' RETURNING status INTO v;
  RESET ROLE;
  RETURN v;
END $$;

-- ================= 一、约束与注释 =================
SELECT t.ok((SELECT pg_get_constraintdef(c.oid) LIKE '%slip_followup%' AND pg_get_constraintdef(c.oid) LIKE '%verify_self_report%'
               FROM pg_constraint c WHERE c.conrelid = 'platform.retest_task'::regclass AND c.conname = 'retest_task_reason_check'),
            '原因枚举（retest_task_reason_check）含 slip_followup，原有的值还在');
SELECT t.ok((SELECT array_agg(m[1] ORDER BY m[1] COLLATE "C")
               FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') m
              WHERE c.conrelid = 'platform.retest_task'::regclass AND c.conname = 'retest_task_reason_check')
              = ARRAY['decay', 'early', 'hint_followup', 'scheduled', 'slip_followup', 'verify_in_platform', 'verify_self_report'],
            '原因枚举正好是 0037 的六个值加 slip_followup');
SELECT t.ok(col_description('platform.retest_task'::regclass,
                            (SELECT attnum FROM pg_attribute WHERE attrelid = 'platform.retest_task'::regclass AND attname = 'reason'))
              LIKE '%slip_followup%',
            '原因列的注释写明 slip_followup 由洞察服务经学习服务建、重算不碰');

-- ================= 二、建与唯一 =================
SELECT t.ok(t.sf_task('slip_followup', 'apply', NULL, :T1) = :T1, '学习服务能建 slip_followup 任务（不带轮次、不引用掌握记录）');
SELECT t.ok((SELECT status = 'open' AND rung IS NULL AND scheduled_by_estimate_id IS NULL AND closed_at IS NULL
               FROM platform.retest_task WHERE id = :T1),
            '新建的 slip_followup 任务开着、没有轮次与掌握记录引用');
SELECT t.throws_like($$SELECT t.sf_task('slip_followup')$$, '23505', 'retest_task_open_uq',
                     '同一单元最多一条开着的 slip_followup 任务');
SELECT t.ok(t.sf_task('verify_self_report') IS NOT NULL, '同一单元的自述验证任务与它各算各的');
SELECT t.ok(t.sf_task('slip_followup', 'understand') IS NOT NULL, '同一节点的另一层次可以另有一条');
SELECT t.throws_like($$SELECT t.sf_task('slip_followup', 'know', 'rung0')$$, '23514', 'retest_task_rung_reason',
                     'slip_followup 带轮次：拒绝（不属于任何复测轮）');
SELECT t.throws_like($$SELECT t.sf_task('slip')$$, '23514', 'retest_task_reason_check', '原因枚举之外的值仍被拒绝');

-- ================= 三、撤销 =================
SELECT t.ok(t.sf_cancel(:T1) = 'cancelled', '学习服务能撤销 slip_followup 任务');
SELECT t.ok((SELECT closed_at IS NOT NULL FROM platform.retest_task WHERE id = :T1), '撤销后关闭时间由库写');
SELECT t.ok(t.sf_task('slip_followup', 'apply', NULL, :T2) = :T2, '撤销之后同一单元可再建一条');
SELECT t.throws_like(format('UPDATE platform.retest_task SET reason = %L WHERE id = %L', 'verify_self_report', :T2), '23514',
                     '只能改状态与关闭作答', '任务原因建好后不能改（0037 守卫照旧生效）');

ROLLBACK;
