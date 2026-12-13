-- 0077：考试安排的范围节点必须在该学科当前已发布地图里（specs/sie-exam-scope，第七节 2026-12-12 用户经菜单确认，全部按默认）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移）。请以单事务执行（psql -1）。
-- 依赖 0011（kge.map_version、kge.knowledge_node）、0034（insight.submit_exam_plan、insight.valid_node_ids）。
--
-- 问题：0034 的 insight.submit_exam_plan 只用 insight.valid_node_ids 核对格式、个数与不重复，不核对节点在不在地图里；
--   填错的编号照样存下，洞察服务按它取不到掌握行，预测只能回“证据不足”。
-- 做法（第七节第 1、2 条）：
--   1. 新增 insight.exam_scope_on_map(subject, ids)：每个 ID 都是该学科当前已发布地图里 active 的知识点层（level = 'node'）节点；
--      领域、主题、细目层与草稿、撤下版本里的节点都不算；
--   2. insight.submit_exam_plan 在原有核对之后加这一条（其余与 0034 逐字相同）；不合要求同样回 invalid_parameter_value（BFF 422）。
-- 只影响以后新录的考试安排：已存的安排、成绩（submit_exam_score 复制安排的范围）与预测不受影响，地图改版后的旧安排由详情页标“已调整”（第七节第 5 条）。
-- 读地图用函数属主 starbuddy_authz 的权限（0011 已授 kge.map_version、kge.knowledge_node 的 SELECT；authz 为 BYPASSRLS），不新增授权。

CREATE FUNCTION insight.exam_scope_on_map(p_subject platform.subject, p_ids text[]) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$
  SELECT p_subject IS NOT NULL AND p_ids IS NOT NULL AND cardinality(p_ids) >= 1
     AND NOT EXISTS (
       SELECT 1 FROM unnest(p_ids) x
        WHERE NOT EXISTS (
          SELECT 1 FROM kge.map_version v JOIN kge.knowledge_node n ON n.map_version_id = v.id
           WHERE v.subject = p_subject AND v.status = 'published' AND n.id = x AND n.status = 'active' AND n.level = 'node'))
  $$;
ALTER FUNCTION insight.exam_scope_on_map(platform.subject, text[]) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION insight.exam_scope_on_map(platform.subject, text[]) FROM PUBLIC;
COMMENT ON FUNCTION insight.exam_scope_on_map(platform.subject, text[]) IS
  '考试安排的范围节点都在该学科当前已发布地图里、active、知识点层（0077，specs/sie-exam-scope）';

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
  -- 0077：范围节点必须在该学科当前已发布地图里、active、知识点层
  IF NOT insight.exam_scope_on_map(p_subject, p_scope_node_ids) THEN
    RAISE EXCEPTION '考试范围里有知识点不在当前知识地图里' USING ERRCODE = 'invalid_parameter_value';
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
