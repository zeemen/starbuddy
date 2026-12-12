-- 0076：家长观察 outer.g8 五项改落 insight.guardian_report（specs/sie-guardian-observation，第七节 2026-12-12 用户经菜单确认，全部按默认）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、权限、画像可见范围）。请以单事务执行（psql -1）。
-- 依赖 0006（platform.guardian_report）、0022（白名单、取值形状、建档进度）、0068（代号）、0069（逐条删除）。
--
-- 问题：字段字典 outer.g8 的作息与学习安排、作息时间、陪读方式、家长期望、家校沟通五项标 planned，指向 0006 的 platform.guardian_report，
--   但仓库里从没有服务读写那张表：没有代号、没有逐条删除函数，家长填不了也删不掉。
-- 做法：
--   1. 五项加进白名单 insight.report_field（guardian 一侧），写入、读、逐条删除、导出、整档删除沿用 0068 / 0069 / 0035；
--   2. 取值都是原文 {"text": …}，1–200 字、不含控制字符（与 through.g9.near_term_goal 同一个校验；结构化等有消费方时再加，第七节第 2 条）；
--   3. 建档进度加四个步骤名（家校沟通不进建档步骤，只在建档首页随时可填，第七节第 4 条）；
--   4. platform.guardian_report 留表，收回 BFF 的 INSERT，注释写明停用——同一事实只在 insight.guardian_report（规则 2；删表另议，第七节第 3 条）。
-- 不接任何消费方：学习、洞察服务只有 0022 起就有的读权限，没有代码读这五项（第七节第 5 条）。

INSERT INTO insight.report_field (field_id, respondent) VALUES
  ('outer.g8.study_routine', 'guardian'),
  ('outer.g8.sleep_schedule', 'guardian'),
  ('outer.g8.accompany_style', 'guardian'),
  ('outer.g8.expectation', 'guardian'),
  ('outer.g8.school_communication', 'guardian');

-- 取值形状：0022 原文加五项（只多 WHEN 分支，原有字段不变；表上的 CHECK 引用这个函数，已有行不受影响）
CREATE OR REPLACE FUNCTION insight.valid_report_value(p_field text, p jsonb) RETURNS boolean
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, insight
  AS $$
  SELECT jsonb_typeof(p) = 'object' AND CASE p_field
    WHEN 'outer.g1.weekly_available_time' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['minutes']
      AND jsonb_typeof(p -> 'minutes') = 'number' AND (p ->> 'minutes')::numeric BETWEEN 0 AND 4200 AND (p ->> 'minutes')::numeric % 1 = 0
    WHEN 'outer.g1.devices' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['devices']
      AND insight.valid_set(p -> 'devices', ARRAY['phone', 'tablet', 'computer', 'none'], 1)
    WHEN 'outer.g1.tutoring' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['subjects']
      AND insight.valid_set(p -> 'subjects', ARRAY['wenli', 'aya', 'zhixing', 'echo', 'other'], 0)
    WHEN 'outer.g8.cooperation_capacity' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['level']
      AND (p ->> 'level') IN ('none', 'occasional', 'regular')
    WHEN 'middle.g6.learning_mode_preference' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['mode']
      AND (p ->> 'mode') IN ('step_by_step', 'explain_then_practice', 'independent', 'challenge')
    WHEN 'middle.g6.self_pain_points' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) IN ('{points}', '{note,points}')
      AND insight.valid_set(p -> 'points', ARRAY['concept', 'decompose', 'read_question', 'time', 'writing'], 0)
      AND (NOT p ? 'note' OR insight.valid_text(p -> 'note'))
    WHEN 'middle.g6.stated_interests' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['text']
      AND insight.valid_text(p -> 'text')
    WHEN 'through.g9.focus_subject' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['subject']
      AND (p ->> 'subject') IN ('wenli', 'aya', 'zhixing', 'echo')
    WHEN 'through.g9.near_term_goal' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['text']
      AND insight.valid_text(p -> 'text')
    WHEN 'outer.g8.study_routine' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['text']
      AND insight.valid_text(p -> 'text')
    WHEN 'outer.g8.sleep_schedule' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['text']
      AND insight.valid_text(p -> 'text')
    WHEN 'outer.g8.accompany_style' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['text']
      AND insight.valid_text(p -> 'text')
    WHEN 'outer.g8.expectation' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['text']
      AND insight.valid_text(p -> 'text')
    WHEN 'outer.g8.school_communication' THEN
      (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p) k) = ARRAY['text']
      AND insight.valid_text(p -> 'text')
    ELSE false
  END $$;

ALTER TABLE insight.onboarding_progress DROP CONSTRAINT onboarding_progress_step_check;
ALTER TABLE insight.onboarding_progress ADD CONSTRAINT onboarding_progress_step_check
  CHECK (step IN ('onboarding', 'focus_subject', 'goal', 'time', 'mode', 'pain_points', 'textbooks', 'exam', 'devices', 'tutoring', 'cooperation', 'routine', 'sleep', 'accompany', 'expectation'));  -- 与 apps/web 的建档步骤一致

REVOKE INSERT ON platform.guardian_report FROM starbuddy_bff;
DROP POLICY greport_write ON platform.guardian_report;
COMMENT ON TABLE platform.guardian_report IS
  '已停用（0076）：家长观察的五个自由文本主题改落 insight.guardian_report（字段 outer.g8.*），这里不再写入；留表待删表另议，读、删与整档删除照旧';
