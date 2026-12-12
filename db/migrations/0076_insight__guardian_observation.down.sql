-- 0076 回退：去掉 outer.g8 五项的白名单与取值形状、四个建档步骤，恢复 BFF 对 platform.guardian_report 的写入。
-- 已有这五项的家长观察或这四个步骤的进度时中止（不替家长删数据）：先经逐条删除清掉，或保留 0076。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM insight.guardian_report WHERE field_id IN ('outer.g8.study_routine', 'outer.g8.sleep_schedule', 'outer.g8.accompany_style', 'outer.g8.expectation', 'outer.g8.school_communication')) THEN
    RAISE EXCEPTION '0076 回滚中止：insight.guardian_report 里已有 outer.g8 五项的家长观察';
  END IF;
  IF EXISTS (SELECT 1 FROM insight.onboarding_progress WHERE step IN ('routine', 'sleep', 'accompany', 'expectation')) THEN
    RAISE EXCEPTION '0076 回滚中止：insight.onboarding_progress 里已有 0076 新增步骤的进度';
  END IF;
END $$;

COMMENT ON TABLE platform.guardian_report IS NULL;
CREATE POLICY greport_write ON platform.guardian_report FOR INSERT TO starbuddy_bff
  WITH CHECK (guardian_account_id = platform.current_account_id() AND platform.is_linked_guardian(student_id));  -- 0006 原文
GRANT INSERT ON platform.guardian_report TO starbuddy_bff;

ALTER TABLE insight.onboarding_progress DROP CONSTRAINT onboarding_progress_step_check;
ALTER TABLE insight.onboarding_progress ADD CONSTRAINT onboarding_progress_step_check
  CHECK (step IN ('onboarding', 'focus_subject', 'goal', 'time', 'mode', 'pain_points', 'textbooks', 'exam', 'devices', 'tutoring', 'cooperation'));

-- 0022 原文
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
    ELSE false
  END $$;

DELETE FROM insight.report_field WHERE respondent = 'guardian' AND field_id IN ('outer.g8.study_routine', 'outer.g8.sleep_schedule', 'outer.g8.accompany_style', 'outer.g8.expectation', 'outer.g8.school_communication');
