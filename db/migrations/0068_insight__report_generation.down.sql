-- 回滚 0068：视图恢复 0034 的版本，写入函数恢复 0022 的三参数版本，删掉代号列与索引。
-- 请以单事务执行（psql -1）。BFF 要同时回到调用三参数版本的提交。

CREATE OR REPLACE FUNCTION insight.onboarding_view(p_student uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  v_role text := insight.onboarding_role(p_student);
  v_me uuid := platform.current_account_id();
BEGIN
  IF v_role IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'role', v_role,
    'reports', CASE v_role
      WHEN 'self' THEN (SELECT coalesce(jsonb_object_agg(r.field_id, r.value), '{}') FROM insight.self_report r
                         WHERE r.student_id = p_student AND r.superseded_at IS NULL)
      ELSE (SELECT coalesce(jsonb_object_agg(r.field_id, r.value), '{}') FROM insight.guardian_report r
             WHERE r.student_id = p_student AND r.guardian_account_id = v_me AND r.superseded_at IS NULL) END,
    'exams', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                'id', e.id, 'subject', e.subject, 'exam_type', e.exam_type, 'exam_date', e.exam_date,
                'full_score', e.full_score, 'raw_score', e.raw_score, 'scope_note', e.scope_note, 'entered_by_role', e.entered_by_role,
                'rank_band', CASE WHEN v_role = 'guardian' THEN e.rank_band END,
                'difficulty_note', CASE WHEN v_role = 'guardian' THEN e.difficulty_note END)) ORDER BY e.exam_date DESC, e.created_at DESC), '[]')
               FROM insight.exam_record e
              WHERE e.student_id = p_student AND e.superseded_at IS NULL AND e.raw_score IS NOT NULL
                AND (v_role = 'guardian' OR e.entered_by_account_id = v_me)),
    'textbooks', (SELECT coalesce(jsonb_object_agg(t.subject, t.textbook_version), '{}') FROM platform.student_subject_textbook t
                   WHERE t.student_id = p_student AND t.updated_by = v_me),
    'progress', (SELECT coalesce(jsonb_agg(jsonb_build_object('step', p.step, 'status', p.status) ORDER BY p.at, p.id), '[]')
                   FROM insight.onboarding_progress p WHERE p.student_id = p_student AND p.respondent_account_id = v_me));
END $$;

DROP FUNCTION insight.submit_self_report(uuid, text, jsonb, integer);
DROP FUNCTION insight.submit_guardian_report(uuid, text, jsonb, integer);

CREATE FUNCTION insight.submit_self_report(p_student uuid, p_field text, p_value jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE v_id uuid;
BEGIN
  IF p_student IS NULL OR NOT platform.is_self_student(p_student) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM insight.report_field WHERE field_id = p_field AND respondent = 'self')
     OR p_value IS NULL OR NOT insight.valid_report_value(p_field, p_value) THEN
    RAISE EXCEPTION '字段或取值不合要求' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('insight.self_report:' || p_student::text || ':' || p_field, 0));
  UPDATE insight.self_report SET superseded_at = now() WHERE student_id = p_student AND field_id = p_field AND superseded_at IS NULL;
  INSERT INTO insight.self_report (student_id, field_id, value, respondent_account_id)
  VALUES (p_student, p_field, p_value, platform.current_account_id()) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION insight.submit_guardian_report(p_student uuid, p_field text, p_value jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE v_id uuid;
BEGIN
  IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM insight.report_field WHERE field_id = p_field AND respondent = 'guardian')
     OR p_value IS NULL OR NOT insight.valid_report_value(p_field, p_value) THEN
    RAISE EXCEPTION '字段或取值不合要求' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('insight.guardian_report:' || p_student::text || ':' || platform.current_account_id()::text
                                                  || ':' || p_field, 0));
  UPDATE insight.guardian_report SET superseded_at = now()
   WHERE student_id = p_student AND guardian_account_id = platform.current_account_id() AND field_id = p_field AND superseded_at IS NULL;
  INSERT INTO insight.guardian_report (student_id, guardian_account_id, field_id, value)
  VALUES (p_student, platform.current_account_id(), p_field, p_value) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

ALTER FUNCTION insight.submit_self_report(uuid, text, jsonb) OWNER TO starbuddy_authz;
ALTER FUNCTION insight.submit_guardian_report(uuid, text, jsonb) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION insight.submit_self_report(uuid, text, jsonb), insight.submit_guardian_report(uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION insight.submit_self_report(uuid, text, jsonb), insight.submit_guardian_report(uuid, text, jsonb) TO starbuddy_bff;

DROP INDEX insight.guardian_report_generation_key;
ALTER TABLE insight.guardian_report DROP COLUMN generation;
DROP INDEX insight.self_report_generation_key;
ALTER TABLE insight.self_report DROP COLUMN generation;
