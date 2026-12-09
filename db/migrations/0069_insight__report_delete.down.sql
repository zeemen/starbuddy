-- 0069 回退：恢复 0068 的建档视图与 0035 的守卫，删掉两个删除函数；墓碑行删掉（回退后 value 重新不许为空）。
-- 被逐条删除的答案回退后也找不回来（历史行已物理删除），这是删除的本意。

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
    'generations', CASE v_role
      WHEN 'self' THEN (SELECT coalesce(jsonb_object_agg(g.field_id, g.n), '{}')
                          FROM (SELECT r.field_id, max(r.generation) AS n FROM insight.self_report r
                                 WHERE r.student_id = p_student GROUP BY r.field_id) g)
      ELSE (SELECT coalesce(jsonb_object_agg(g.field_id, g.n), '{}')
              FROM (SELECT r.field_id, max(r.generation) AS n FROM insight.guardian_report r
                     WHERE r.student_id = p_student AND r.guardian_account_id = v_me GROUP BY r.field_id) g) END,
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

DROP FUNCTION insight.delete_self_report(uuid, text, integer);
DROP FUNCTION insight.delete_guardian_report(uuid, text, integer);

CREATE OR REPLACE FUNCTION insight.guard_fact_update() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN  -- 分两层：条件里的函数调用不会短路，只在删除时才调用
    IF platform.erasure_in_progress(OLD.student_id) THEN
      RETURN OLD;
    END IF;
  END IF;
  IF TG_OP = 'DELETE' OR TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION '建档事实只追加，不能删除' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
     OR (to_jsonb(NEW) - 'superseded_at') IS DISTINCT FROM (to_jsonb(OLD) - 'superseded_at') THEN
    RAISE EXCEPTION '建档事实只能把当前行标为已被替换' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

REVOKE DELETE ON insight.self_report, insight.guardian_report FROM starbuddy_authz;

ALTER TABLE insight.self_report DISABLE TRIGGER guard_fact_update;
ALTER TABLE insight.guardian_report DISABLE TRIGGER guard_fact_update;
DELETE FROM insight.self_report WHERE value IS NULL;
DELETE FROM insight.guardian_report WHERE value IS NULL;
ALTER TABLE insight.self_report ENABLE TRIGGER guard_fact_update;
ALTER TABLE insight.guardian_report ENABLE TRIGGER guard_fact_update;

ALTER TABLE insight.self_report DROP CONSTRAINT self_report_value,
  ADD CONSTRAINT self_report_value CHECK (insight.valid_report_value(field_id, value)), ALTER COLUMN value SET NOT NULL;
ALTER TABLE insight.guardian_report DROP CONSTRAINT guardian_report_value,
  ADD CONSTRAINT guardian_report_value CHECK (insight.valid_report_value(field_id, value)), ALTER COLUMN value SET NOT NULL;
COMMENT ON COLUMN insight.self_report.value IS NULL;
COMMENT ON COLUMN insight.guardian_report.value IS NULL;
