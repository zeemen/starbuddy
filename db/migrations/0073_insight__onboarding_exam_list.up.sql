-- 0073：建档视图列出可逐条删除的考试记录（specs/sie-guardian-item-deletion PR 3-1；第九节第 2 条，2026-12-11 用户经菜单确认）
--
-- 问题：0072 加了考试记录逐条删除，但客户端找不到能删哪条——
--   建档视图（0069 版）的 exams 只列有成绩的行，不列考试安排；也不说是不是调用者本人录的（两位家长录的都显示为 guardian）。
-- 做法：只改 insight.onboarding_view，其余照 0069：
--   1. exams 每条加 mine（是否调用者本人录的，只给真假，不给录入人账号）；
--   2. 新增 exam_plans：还没成绩的考试安排，字段为 id、科目、类型、日期、满分、录入方、mine；可见范围与 exams 相同
--      （学生只见自己录的，家长见全部）。不含范围节点，删除入口只需要认出是哪一场。
-- 没有新增权限：视图本来就返回这些记录的 ID 与录入方，mine 只把“家长”细分为“我 / 另一位家长”。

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
                         WHERE r.student_id = p_student AND r.superseded_at IS NULL AND r.value IS NOT NULL)
      ELSE (SELECT coalesce(jsonb_object_agg(r.field_id, r.value), '{}') FROM insight.guardian_report r
             WHERE r.student_id = p_student AND r.guardian_account_id = v_me AND r.superseded_at IS NULL AND r.value IS NOT NULL) END,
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
                'mine', e.entered_by_account_id = v_me,
                'rank_band', CASE WHEN v_role = 'guardian' THEN e.rank_band END,
                'difficulty_note', CASE WHEN v_role = 'guardian' THEN e.difficulty_note END)) ORDER BY e.exam_date DESC, e.created_at DESC), '[]')
               FROM insight.exam_record e
              WHERE e.student_id = p_student AND e.superseded_at IS NULL AND e.raw_score IS NOT NULL
                AND (v_role = 'guardian' OR e.entered_by_account_id = v_me)),
    -- 0073：考试安排（还没成绩的记录）另列一组，可见范围与成绩相同；mine = 是否调用者本人录的（只给真假，不给账号）
    'exam_plans', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'id', e.id, 'subject', e.subject, 'exam_type', e.exam_type, 'exam_date', e.exam_date,
                'full_score', e.full_score, 'entered_by_role', e.entered_by_role, 'mine', e.entered_by_account_id = v_me)
                ORDER BY e.exam_date DESC, e.created_at DESC), '[]')
               FROM insight.exam_record e
              WHERE e.student_id = p_student AND e.superseded_at IS NULL AND e.raw_score IS NULL
                AND (v_role = 'guardian' OR e.entered_by_account_id = v_me)),
    'textbooks', (SELECT coalesce(jsonb_object_agg(t.subject, t.textbook_version), '{}') FROM platform.student_subject_textbook t
                   WHERE t.student_id = p_student AND t.updated_by = v_me),
    'progress', (SELECT coalesce(jsonb_agg(jsonb_build_object('step', p.step, 'status', p.status) ORDER BY p.at, p.id), '[]')
                   FROM insight.onboarding_progress p WHERE p.student_id = p_student AND p.respondent_account_id = v_me));
END $$;
