-- 0067 删除封口（specs/sie-deletion-generation 第二节第 2 步第 3、4 条，PR 2a）：个人层表的统一插入守卫 platform.erasure_fence。
-- 这里断言覆盖面、函数属性与单会话行为；与删除交错的写入（在途写入不复活）在 db/tests/race_sie.sh 的场景 S5、S6，
-- 删除完成后家长侧入口与周报被拒在场景 S7。全部合成数据（规则 8）：学生 S2（c2，账号 b1，家长 gB）。整个文件在一个事务里，结束回滚。
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set aS2 '''b1000000-0000-4000-8000-0000000000b1'''
\set gB '''b0000000-0000-4000-8000-00000000000b'''
BEGIN;

-- ================= 一、覆盖面：清单里 delete、带 student_id 的表都挂了守卫（今日计划快照、讲评课会话用 0055、0064 自己的同类守卫） =================
CREATE FUNCTION t.fz_expected() RETURNS SETOF regclass LANGUAGE sql STABLE AS $$
  SELECT format('%I.%I', r.nspname, r.relname)::regclass FROM platform.personal_table_registry r
   WHERE r.strategy = 'delete'
     AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = format('%I.%I', r.nspname, r.relname)::regclass
                                                AND a.attname = 'student_id' AND NOT a.attisdropped)
     AND (r.nspname, r.relname) NOT IN (('platform', 'today_plan_item'), ('platform', 'lesson_session')) $$;
CREATE FUNCTION t.fz_fenced() RETURNS SETOF regclass LANGUAGE sql STABLE AS $$
  SELECT t.tgrelid::regclass FROM pg_trigger t
   WHERE t.tgname = 'erasure_fence' AND t.tgparentid = 0 AND t.tgfoid = 'platform.erasure_fence()'::regprocedure
     AND t.tgenabled = 'O' AND (t.tgtype & 2) = 2 AND (t.tgtype & 4) = 4 AND (t.tgtype & 1) = 1 $$;  -- BEFORE、INSERT、FOR EACH ROW
SELECT t.ok((SELECT count(*) FROM t.fz_expected()) >= 30, '清单里 delete、带 student_id 的表不少于 30 张（防止发现查询写错成空集）');
SELECT t.ok(NOT EXISTS (SELECT * FROM t.fz_expected() EXCEPT SELECT * FROM t.fz_fenced()),
            format('清单里 delete、带 student_id 的每张表都挂了删除封口守卫（缺：%s）',
                   (SELECT string_agg(x::text, ', ') FROM (SELECT * FROM t.fz_expected() EXCEPT SELECT * FROM t.fz_fenced()) d(x))));
SELECT t.ok(NOT EXISTS (SELECT * FROM t.fz_fenced() EXCEPT SELECT * FROM t.fz_expected()),
            '删除封口守卫只挂在清单里 delete、带 student_id 的表上');
SELECT t.ok(EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'platform.today_plan_item'::regclass AND t.tgname = 'today_plan_item_guard'
                      AND t.tgfoid = 'platform.today_plan_item_guard()'::regprocedure AND t.tgenabled = 'O'),
            '今日计划快照不挂删除封口，仍由 0055 的同类守卫把关');
SELECT t.ok(EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = 'platform.lesson_session'::regclass
                      AND t.tgfoid = 'platform.lesson_session_guard()'::regprocedure AND t.tgenabled = 'O'
                      AND (t.tgtype & 2) = 2 AND (t.tgtype & 4) = 4 AND (t.tgtype & 1) = 1),
            '讲评课会话不挂删除封口，仍由 0064 的同类守卫把关（BEFORE INSERT FOR EACH ROW）');
-- 分区表：守卫随分区下发（每个分区都有继承来的触发器）
SELECT t.ok(NOT EXISTS (SELECT 1 FROM pg_inherits i JOIN pg_class p ON p.oid = i.inhparent
                         WHERE p.oid IN ('platform.attempt'::regclass, 'platform.evidence_event'::regclass)
                           AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = i.inhrelid AND t.tgname = 'erasure_fence'
                                             AND t.tgfoid = 'platform.erasure_fence()'::regprocedure)),
            '作答与证据事件（分区表）的每个分区都继承了删除封口守卫');

-- ================= 二、函数属性 =================
SELECT t.ok((SELECT p.prosecdef AND pg_get_userbyid(p.proowner) = 'starbuddy_authz'
                    AND 'search_path=pg_catalog, platform, pg_temp' = ANY (p.proconfig)
               FROM pg_proc p WHERE p.oid = 'platform.erasure_fence()'::regprocedure),
            '删除封口守卫属主 authz、SECURITY DEFINER、search_path 固定（含 pg_temp 收尾）');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname LIKE 'starbuddy\_%' AND r.rolname <> 'starbuddy_authz'
                         AND has_function_privilege(r.rolname, 'platform.erasure_fence()', 'EXECUTE')),
            '删除封口守卫不授给任何应用角色（只作触发器）');

-- ================= 三、单会话行为：档案已执行删除时，各类写入一律 42501 =================
UPDATE platform.student_profile SET erased_at = now() WHERE id = :S2;
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gB,
                            format($f$SELECT insight.submit_guardian_report(%L, 'outer.g8.cooperation_capacity', '{"level": "regular"}', %s)::text$f$, :S2, t.gen_guardian(:S2, :gB, 'outer.g8.cooperation_capacity'))),
                     '42501', 'not allowed', '已删除的档案：家长不能再写结构化观察');
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gB,
                            format($f$INSERT INTO platform.guardian_report (student_id, guardian_account_id, topic, content)
                                      VALUES (%L, %L, 'study_routine', '合成观察') RETURNING id::text$f$, :S2, :gB)),
                     '42501', 'not allowed', '已删除的档案：家长不能再写自由文本观察（0006）');
SELECT t.throws_like(format($$SELECT t.m_as('starbuddy_bff', %L, %L)$$, :gB,
                            format($f$SELECT insight.submit_exam_record(%L, 'aya', 'monthly', current_date, 100, 90, NULL, NULL, NULL)::text$f$, :S2)),
                     '42501', 'not allowed', '已删除的档案：家长不能再写考试记录');
-- BEFORE ROW 触发器先于非空、外键等约束执行：只给 student_id 也是被守卫拒绝
SELECT t.throws_like(format($$INSERT INTO platform.feedback (student_id) VALUES (%L)$$, :S2),
                     '42501', 'not allowed', '已删除的档案：守卫对超级用户的直接插入同样生效（与写入方无关）');
SELECT t.throws_like($$INSERT INTO insight.behavior_event (student_id) VALUES ('00000000-0000-4000-8000-0000000000aa')$$,
                     '42501', 'not allowed', '不存在的档案与已删除同一个错误');
UPDATE platform.student_profile SET erased_at = NULL WHERE id = :S2;
SELECT t.ok(t.m_as('starbuddy_bff', :gB, format($f$SELECT insight.submit_guardian_report(%L, 'outer.g8.cooperation_capacity', '{"level": "regular"}', %s)::text$f$, :S2, t.gen_guardian(:S2, :gB, 'outer.g8.cooperation_capacity')))
              IS NOT NULL,
            '未删除的档案：家长写结构化观察照常成功（守卫不误拦）');

ROLLBACK;
