-- 0093 题目登记加题型（specs/t3b-formal-mode-gaps）。
-- 全部合成数据（规则 8）；整个文件在一个事务里，结束回滚。
-- 判据：学习服务登记时可以写题型，编码只收契约里的四种，可以留空；登记之后学习服务改不了（没有该列的 UPDATE 权），BFF 只读。
\set CV '''f0930000-0000-4000-8000-0000000000a1'''
BEGIN;
SET LOCAL ROLE starbuddy_learning;
INSERT INTO platform.curriculum_version (id, region, exam_year, grade, textbook_version, subject, content_version)
VALUES (:CV, 'nanjing', 2027, 9, 'syn-item-type', 'aya', '0.0.93');
INSERT INTO platform.item (subject, item_id, curriculum_version_id, admission, item_type) VALUES
  ('aya', 'SYN-TYPE-1', :CV, 'pending_review', 'single_choice'), ('aya', 'SYN-TYPE-2', :CV, 'pending_review', 'multi_choice'),
  ('aya', 'SYN-TYPE-3', :CV, 'pending_review', 'fill_blank'), ('aya', 'SYN-TYPE-4', :CV, 'pending_review', 'short_answer'),
  ('aya', 'SYN-TYPE-5', :CV, 'pending_review', NULL);
SELECT t.ok((SELECT count(*) = 5 AND count(item_type) = 4 FROM platform.item WHERE curriculum_version_id = :CV), '题型：四种编码与空值都能登记');
SELECT t.throws($$INSERT INTO platform.item (subject, item_id, curriculum_version_id, admission, item_type)
                  VALUES ('aya', 'SYN-TYPE-6', 'f0930000-0000-4000-8000-0000000000a1', 'pending_review', 'essay')$$,
                '23514', '题型：契约外的编码拒绝登记');
SELECT t.throws($$UPDATE platform.item SET item_type = 'fill_blank' WHERE item_id = 'SYN-TYPE-1'$$, '42501', '题型：登记后学习服务改不了');
RESET ROLE;
SELECT t.ok(NOT has_column_privilege('starbuddy_bff', 'platform.item', 'item_type', 'INSERT, UPDATE')
            AND NOT has_column_privilege('starbuddy_insight', 'platform.item', 'item_type', 'INSERT, UPDATE'), '题型：BFF 与洞察服务不能写');
ROLLBACK;
