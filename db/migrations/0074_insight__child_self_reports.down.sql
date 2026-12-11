-- 0074 回退：去掉家长读、导出、删孩子自述，恢复 0069 的学生删除函数与 0022 的表注释
UPDATE platform.personal_table_registry SET export_topic = NULL, export_columns = NULL, export_filter = NULL
 WHERE nspname = 'insight' AND relname = 'self_report';

-- 0069 原文
CREATE OR REPLACE FUNCTION insight.delete_self_report(p_student uuid, p_field text, p_expected_generation integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  v_gen integer;
BEGIN
  IF p_student IS NULL OR NOT platform.is_self_student(p_student) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM insight.report_field WHERE field_id = p_field AND respondent = 'self')
     OR p_expected_generation IS NULL OR p_expected_generation < 0 THEN
    RAISE EXCEPTION '字段或代号不合要求' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('insight.self_report:' || p_student::text || ':' || p_field, 0));
  SELECT coalesce(max(r.generation), 0) INTO v_gen FROM insight.self_report r WHERE r.student_id = p_student AND r.field_id = p_field;
  IF v_gen <> p_expected_generation THEN
    RAISE EXCEPTION 'STALE_GENERATION' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM insight.self_report r WHERE r.student_id = p_student AND r.field_id = p_field
                    AND r.superseded_at IS NULL AND r.value IS NOT NULL) THEN
    RAISE EXCEPTION 'NOTHING_TO_DELETE' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM set_config('starbuddy.report_delete', 'self_report:' || p_student::text || ':' || p_field, true);
  DELETE FROM insight.self_report WHERE student_id = p_student AND field_id = p_field;
  PERFORM set_config('starbuddy.report_delete', '', true);
  INSERT INTO insight.self_report (student_id, field_id, value, respondent_account_id, generation)
  VALUES (p_student, p_field, NULL, platform.current_account_id(), v_gen + 1);
  RETURN v_gen + 1;
END $$;
COMMENT ON FUNCTION insight.delete_self_report(uuid, text, integer) IS
  '学生删自己的一条自述（0069）：代号对不上 55000 STALE_GENERATION，没有当前值 P0002 NOTHING_TO_DELETE；历史全删，只留墓碑，返回墓碑代号';

DROP FUNCTION insight.child_self_reports(uuid);
DROP FUNCTION insight.self_report_guardian_visible(text, timestamptz);
DROP TABLE insight.guardian_visible_self_field;

COMMENT ON TABLE insight.self_report IS '学生自述（0022，SIE-01）：只由学生本人经 insight.submit_self_report 写入；家长读不到原文';
