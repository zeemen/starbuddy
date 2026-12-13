-- 0078：读一场考试安排的范围节点（specs/sie-exam-scope PR 3b；第七节第 5 条与 2026-12-13 用户经菜单确认的可见范围）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、画像可见范围）。请以单事务执行（psql -1）。
-- 依赖 0022（insight.onboarding_role）、0034（考试安排：raw_score 为空的 insight.exam_record）。
--
-- 问题：考试详情页要按名称列出这场考试的范围，但 BFF 对 insight.exam_record 没有表权限，
--   建档视图（0073）的 exam_plans 有意不含范围节点，现在没有任何途径读到一场安排的范围。
-- 做法：新增 insight.exam_plan_scope(学生, 安排)，SECURITY DEFINER，属主 authz，只授 BFF：
--   1. 只返回当前的考试安排（raw_score 为空、未被替换），成绩行不返回；
--   2. 可见范围与 0073 的 exam_plans 相同（2026-12-13 用户确认）：学生本人只看自己录的安排，已绑定家长看这个学生的全部安排；
--   3. 返回 {subject, scope_node_ids}，不返回录入人、录入方与时间；无权、不存在、别的学生的、别人录的（学生侧）一律返回 NULL，
--      调用方分不出是哪一种。
-- 节点名称由 BFF 按当前已发布地图取（公共层），地图改版后不在地图里的节点由详情页标“已调整”，库里不存名称。
-- 没有新增表权限，也不改任何已有函数。

CREATE FUNCTION insight.exam_plan_scope(p_student uuid, p_plan uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  v_role text := insight.onboarding_role(p_student);
  v_me uuid := platform.current_account_id();
BEGIN
  IF v_role IS NULL OR p_plan IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN (SELECT jsonb_build_object('subject', e.subject, 'scope_node_ids', to_jsonb(e.scope_node_ids))
            FROM insight.exam_record e
           WHERE e.id = p_plan AND e.student_id = p_student AND e.raw_score IS NULL AND e.superseded_at IS NULL
             AND (v_role = 'guardian' OR e.entered_by_account_id = v_me));
END $$;
ALTER FUNCTION insight.exam_plan_scope(uuid, uuid) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION insight.exam_plan_scope(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION insight.exam_plan_scope(uuid, uuid) TO starbuddy_bff;
COMMENT ON FUNCTION insight.exam_plan_scope(uuid, uuid) IS
  '一场考试安排的学科与范围节点（0078，specs/sie-exam-scope）：学生只见自己录的，家长见全部；无权或不存在返回 NULL';
