-- 0077 回滚：insight.submit_exam_plan 恢复 0034 原文（不再核对范围节点在不在地图里），删除 insight.exam_scope_on_map。
-- 已按 0077 录入的考试安排都满足 0034 的核对，回滚不动数据。请以单事务执行（psql -1）。

CREATE OR REPLACE FUNCTION insight.submit_exam_plan(p_student uuid, p_subject platform.subject, p_exam_type text, p_exam_date date,
                                                    p_full_score numeric, p_scope_node_ids text[]) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  v_role text := insight.onboarding_role(p_student);
  v_today date := (now() AT TIME ZONE 'Asia/Shanghai')::date;
  v_id uuid;
BEGIN
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_subject IS NULL OR p_exam_type IS NULL OR p_exam_date IS NULL OR p_exam_date < v_today OR p_exam_date > v_today + 366
     OR p_full_score IS NULL OR p_full_score NOT BETWEEN 1 AND 300 OR p_full_score % 1 <> 0
     OR NOT insight.valid_node_ids(p_scope_node_ids, 1, 64) THEN
    RAISE EXCEPTION '考试日期、满分或范围节点不合要求' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('insight.exam_plan:' || p_student::text, 0));
  SELECT e.id INTO v_id FROM insight.exam_record e
   WHERE e.student_id = p_student AND e.subject = p_subject AND e.exam_type = p_exam_type AND e.exam_date = p_exam_date
     AND e.raw_score IS NULL AND e.superseded_at IS NULL;
  IF FOUND THEN
    RETURN v_id;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('insight.exam_record:' || p_student::text || ':' || v_role, 0));
  IF (SELECT count(*) FROM insight.exam_record e WHERE e.student_id = p_student AND e.entered_by_role = v_role
         AND e.created_at > now() - interval '24 hours') >= 50 THEN
    RAISE EXCEPTION '考试记录写入过多' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  INSERT INTO insight.exam_record (student_id, subject, exam_type, exam_date, full_score, raw_score, scope_node_ids,
                                   entered_by_role, entered_by_account_id, source_type)
  VALUES (p_student, p_subject, p_exam_type, p_exam_date, p_full_score, NULL, p_scope_node_ids,
          v_role, platform.current_account_id(), v_role::insight.source_type)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

DROP FUNCTION insight.exam_scope_on_map(platform.subject, text[]);
