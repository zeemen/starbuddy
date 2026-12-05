-- 0066 回滚：个人层表清单去掉改判记录；取代检查恢复 0061 的定义；普通结案恢复 0023 的定义（重新接受 regrade_required）；
-- 删除改判结案函数、读改判函数、改判记录表与原因码表，收回补充的授权。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：回滚会删除全部改判记录，请先导出 platform.review_regrade。回滚后取代检查不再核对复核结案与新判分的绑定（回到 #20 之前）；
-- 审核台的改判接口与学习服务的改判写回（review-regrade PR 2、3）回滚后不可用。
DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'review_regrade';

CREATE OR REPLACE FUNCTION platform.check_supersede_target() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE ok boolean;
BEGIN
  IF TG_TABLE_NAME = 'skill_observation' THEN
    SELECT EXISTS (SELECT 1 FROM platform.skill_observation n WHERE n.id = NEW.superseded_by AND n.superseded_by IS NULL
                     AND n.student_id = OLD.student_id AND n.subject = OLD.subject
                     AND n.skill_local_id = OLD.skill_local_id AND n.created_at >= OLD.created_at) INTO ok;
  ELSIF TG_TABLE_NAME = 'error_attribution' THEN
    SELECT EXISTS (SELECT 1 FROM platform.error_attribution n WHERE n.id = NEW.superseded_by AND n.superseded_by IS NULL
                     AND n.student_id = OLD.student_id AND n.subject = OLD.subject
                     AND n.skill_local_id IS NOT DISTINCT FROM OLD.skill_local_id
                     AND n.created_at >= OLD.created_at) INTO ok;
  ELSIF TG_TABLE_NAME = 'mastery_estimate' THEN
    SELECT EXISTS (SELECT 1 FROM platform.mastery_estimate n WHERE n.id = NEW.superseded_by AND n.is_current
                     AND n.student_id = OLD.student_id AND n.subject = OLD.subject
                     AND n.skill_local_id IS NOT DISTINCT FROM OLD.skill_local_id
                     AND n.node_id IS NOT DISTINCT FROM OLD.node_id
                     AND n.cognitive_level IS NOT DISTINCT FROM OLD.cognitive_level
                     AND n.computed_at >= OLD.computed_at) INTO ok;
  ELSIF TG_TABLE_NAME = 'grade_result' THEN
    SELECT EXISTS (SELECT 1 FROM platform.grade_result n WHERE n.id = NEW.superseded_by AND n.superseded_by IS NULL
                     AND n.student_id = OLD.student_id AND n.subject = OLD.subject
                     AND n.attempt_id = OLD.attempt_id AND n.created_at >= OLD.created_at
                     AND (NOT OLD.human_review_required OR n.human_review_required
                          OR EXISTS (SELECT 1 FROM platform.review_task r
                                      JOIN platform.account a ON a.id = r.resolved_by_account AND a.kind = 'staff'
                                      WHERE r.source_kind = 'grade_result' AND r.source_id = OLD.id
                                        AND r.status = 'resolved'))) INTO ok;
  END IF;
  IF NOT coalesce(ok, false) THEN
    RAISE EXCEPTION 'invalid supersede target for %', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', DETAIL = format('%s %s', TG_TABLE_NAME, OLD.id);
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION platform.resolve_review_task(p_task uuid, p_resolution_code text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_staff uuid := platform.review_current_staff(); r platform.review_task;
BEGIN
  SELECT * INTO r FROM platform.review_task WHERE id = p_task FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '复核任务不存在' USING ERRCODE = 'no_data_found';
  ELSIF r.status <> 'in_progress' OR r.assigned_to IS DISTINCT FROM v_staff THEN
    RAISE EXCEPTION '只能给自己领取、尚未结案的复核任务结案' USING ERRCODE = 'check_violation';
  ELSIF NOT EXISTS (SELECT 1 FROM platform.review_resolution_code c
                     WHERE c.code = p_resolution_code AND r.source_kind = ANY (c.applies_to)) THEN
    RAISE EXCEPTION '结案码不在白名单里，或不适用于这类任务' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE platform.review_task
     SET status = 'resolved', resolved_at = now(), resolved_by_account = v_staff, resolution_code = p_resolution_code
   WHERE id = p_task;
END $$;

DROP FUNCTION platform.review_task_regrade(uuid);
DROP FUNCTION platform.resolve_review_task_regrade(uuid, text, numeric, text);
REVOKE SELECT (review_task_id, staff_account) ON platform.review_answer_view FROM starbuddy_authz;
DROP TABLE platform.review_regrade;
DROP TABLE platform.review_regrade_reason;
