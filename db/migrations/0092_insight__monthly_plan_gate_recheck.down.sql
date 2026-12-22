-- 0092 回滚：月度计划的两个读时过滤恢复 0054 的版本（不核门槛），删除 insight.monthly_live_node。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。不改表与数据；不用重启服务。

CREATE OR REPLACE FUNCTION insight.monthly_live_student_plan(p_plan jsonb, p_student uuid, p_audience text) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog, insight, pg_temp
  AS $$ SELECT p_plan || jsonb_build_object('priority_nodes',
           (SELECT coalesce(jsonb_agg(e ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(p_plan -> 'priority_nodes') WITH ORDINALITY x(e, o)
             WHERE insight.monthly_live_claim(p_student, e ->> 'claim_id', e ->> 'template_key', (e ->> 'template_version')::integer, p_audience))) $$;

CREATE OR REPLACE FUNCTION insight.monthly_plan_guardian_view(p_student uuid, p_month date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  m insight.monthly_plan;
  v_me uuid := platform.current_account_id();
BEGIN
  IF p_student IS NULL OR p_month IS NULL OR NOT platform.is_linked_guardian(p_student) THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM platform.student_profile s WHERE s.id = p_student AND s.erased_at IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO m FROM insight.monthly_plan x WHERE x.student_id = p_student AND x.month = p_month;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'month', m.month, 'generated_at', m.generated_at, 'config_version', m.config_version, 'template_version', m.template_version,
    'student_plan', insight.monthly_live_student_plan(m.student_plan, p_student, 'guardian'),
    'guardian_notes', m.guardian_notes,
    'review', jsonb_build_object(
      'last_month', CASE WHEN jsonb_typeof(m.review -> 'last_month') = 'object' THEN
                      (m.review -> 'last_month') || jsonb_build_object('lit',
                        (SELECT coalesce(jsonb_agg(e ORDER BY o), '[]'::jsonb)
                           FROM jsonb_array_elements(m.review #> '{last_month,lit}') WITH ORDINALITY x(e, o)
                          WHERE insight.monthly_live_claim(p_student, e ->> 'claim_id', e ->> 'template_key', (e ->> 'template_version')::integer,
                                                           'guardian')))
                    END,
      'score_gaps', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                       'subject', e ->> 'subject', 'exam_type', r.exam_type, 'exam_date', r.exam_date,
                                       'gap_band', insight.monthly_gap_band(ts.target - r.raw_score),
                                       'claim_id', e ->> 'claim_id', 'template_key', e ->> 'template_key',
                                       'template_version', (e ->> 'template_version')::integer, 'copy_key', e ->> 'copy_key') ORDER BY o), '[]'::jsonb)
                       FROM jsonb_array_elements(m.review -> 'score_gaps') WITH ORDINALITY x(e, o)
                       JOIN insight.exam_record r ON r.id = (e ->> 'exam_record_id')::uuid AND r.student_id = p_student
                                                 AND r.superseded_at IS NULL AND r.raw_score IS NOT NULL
                       JOIN insight.guardian_goal g ON g.id = (e ->> 'goal_id')::uuid AND g.student_id = p_student
                                                   AND g.guardian_account_id = v_me AND g.superseded_at IS NULL
                       CROSS JOIN LATERAL (SELECT (t ->> 'target_score')::numeric AS target FROM jsonb_array_elements(g.target_scores) t
                                            WHERE t ->> 'subject' = e ->> 'subject' AND (t ->> 'full_score')::numeric = r.full_score
                                            LIMIT 1) ts
                      WHERE insight.monthly_live_claim(p_student, e ->> 'claim_id', e ->> 'template_key', (e ->> 'template_version')::integer,
                                                       'guardian'))));
END $$;

DROP FUNCTION insight.monthly_live_node(uuid, jsonb, text[]);
