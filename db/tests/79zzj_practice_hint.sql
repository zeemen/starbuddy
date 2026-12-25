-- 0094 再练提示记录（specs/t5-tutoring 第二节）。
-- 全部合成数据（规则 8）；整个文件在一个事务里，结束回滚。
-- 判据：只有学习服务能写、写进去就改不了；时间只能取库里的；等级只收 0–3；已删除的学生写不进；能导出、随删除删。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set gA '''a0000000-0000-4000-8000-00000000000a'''
BEGIN;
SET LOCAL ROLE starbuddy_learning;
INSERT INTO platform.curriculum_version (id, region, exam_year, grade, textbook_version, subject, content_version)
VALUES ('f0940000-0000-4000-8000-0000000000a1', 'nanjing', 2027, 9, 'syn-hint', 'aya', '0.0.94');
INSERT INTO platform.item (subject, item_id, curriculum_version_id, admission)
VALUES ('aya', 'SYN-HINT-1', 'f0940000-0000-4000-8000-0000000000a1', 'pending_review');
INSERT INTO platform.practice_hint (student_id, subject, item_id, hint_level, given) VALUES
  (:S1, 'aya', 'SYN-HINT-1', 0, true), (:S1, 'aya', 'SYN-HINT-1', 1, false), (:S1, 'aya', 'SYN-HINT-1', 3, true);
SELECT t.ok((SELECT count(*) = 3 AND bool_and(created_at = now()) FROM platform.practice_hint WHERE student_id = :S1),
            '再练提示：学习服务能记 0–3 级，时间取库里的');
SELECT t.throws(format($$INSERT INTO platform.practice_hint (student_id, subject, item_id, hint_level, given) VALUES (%L, 'aya', 'SYN-HINT-1', 4, true)$$, :S1),
                '23514', '再练提示：第 4 级拒绝');
SELECT t.throws(format($$INSERT INTO platform.practice_hint (student_id, subject, item_id, hint_level, given) VALUES (%L, 'aya', 'SYN-HINT-1', -1, true)$$, :S1),
                '23514', '再练提示：负等级拒绝');
SELECT t.throws(format($$INSERT INTO platform.practice_hint (student_id, subject, item_id, hint_level, given) VALUES (%L, 'aya', 'SYN-HINT-NONE', 1, true)$$, :S1),
                '23503', '再练提示：没登记的题拒绝');
SELECT t.throws(format($$INSERT INTO platform.practice_hint (student_id, subject, item_id, hint_level, given, created_at)
                         VALUES (%L, 'aya', 'SYN-HINT-1', 1, true, now() - interval '1 day')$$, :S1),
                '42501', '再练提示：学习服务不能指定时间');
SELECT t.throws($$UPDATE platform.practice_hint SET hint_level = 0$$, '42501', '再练提示：学习服务改不了等级');
SELECT t.throws($$UPDATE platform.practice_hint SET given = false$$, '42501', '再练提示：学习服务改不了有没有给出');
SELECT t.throws($$DELETE FROM platform.practice_hint$$, '42501', '再练提示：学习服务删不了');
RESET ROLE;
SELECT t.ok(NOT has_any_column_privilege(r, 'platform.practice_hint', 'SELECT, INSERT, UPDATE')
            AND NOT has_table_privilege(r, 'platform.practice_hint', 'SELECT, INSERT, UPDATE, DELETE'), format('再练提示：%s 读写不了', r))
  FROM unnest(ARRAY['starbuddy_bff', 'starbuddy_insight', 'starbuddy_review', 'starbuddy_jobs']) r WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r);

-- 导出与删除清单
SELECT t.ok(EXISTS (SELECT 1 FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'practice_hint' AND strategy = 'delete'
                      AND erase_scope = 'evidence' AND export_topic = 'practice_hints'
                      AND export_columns = ARRAY['subject', 'item_id', 'hint_level', 'given', 'created_at']),
            '再练提示：登记进个人层表清单（delete、evidence、导出主题 practice_hints）');
SELECT t.p_bff(:gA, format('SELECT platform.export_student_data(%L)::text', :S1))::jsonb -> 'topics' -> 'practice_hints' AS ex \gset
SELECT t.ok(jsonb_array_length(:'ex'::jsonb) = 3
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(:'ex'::jsonb) e, jsonb_object_keys(e) k
                             WHERE k NOT IN ('subject', 'item_id', 'hint_level', 'given', 'created_at')),
            '再练提示：家长导出能看到自己孩子的三条，只含登记的列');

-- 已删除的学生
UPDATE platform.student_profile SET erased_at = now() WHERE id = :S2;
SET LOCAL ROLE starbuddy_learning;
SELECT t.throws_like(format($$INSERT INTO platform.practice_hint (student_id, subject, item_id, hint_level, given) VALUES (%L, 'aya', 'SYN-HINT-1', 1, true)$$, :S2),
                     '42501', 'not allowed', '再练提示：已删除的学生写不进');
RESET ROLE;
ROLLBACK;
