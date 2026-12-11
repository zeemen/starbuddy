-- 0072 回退：恢复 0069 的建档事实守卫、0034 的预测与对账卡守卫、0032 的异议守卫，删掉删除函数与放行参数读取函数。
-- 已逐条删除的考试记录回退后也找不回来（物理删除），这是删除的本意。

DROP FUNCTION insight.delete_exam_record(uuid, uuid);

CREATE OR REPLACE FUNCTION insight.guard_fact_update() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'starbuddy_authz' THEN
      IF TG_TABLE_NAME = 'self_report' THEN
        IF coalesce(current_setting('starbuddy.report_delete', true), '')
           = 'self_report:' || OLD.student_id::text || ':' || OLD.field_id THEN
          RETURN OLD;
        END IF;
      ELSIF TG_TABLE_NAME = 'guardian_report' THEN
        IF coalesce(current_setting('starbuddy.report_delete', true), '')
           = 'guardian_report:' || OLD.student_id::text || ':' || OLD.guardian_account_id::text || ':' || OLD.field_id THEN
          RETURN OLD;
        END IF;
      END IF;
    ELSIF platform.erasure_in_progress(OLD.student_id) THEN  -- 分两层：条件里的函数调用不会短路，只在删除时才调用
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

CREATE OR REPLACE FUNCTION insight.exam_prediction_guard() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE e insight.exam_record;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION '预测不能清空' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    -- 冻结后也一样：只有删除请求执行时能删（0035）
    IF platform.erasure_in_progress(OLD.student_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION '预测只随删除请求删除' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.frozen_at IS NOT NULL THEN
    RAISE EXCEPTION '已冻结的预测不能修改' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO e FROM insight.exam_record r WHERE r.id = NEW.exam_record_id;
  IF NOT FOUND OR e.student_id <> NEW.student_id OR e.raw_score IS NOT NULL OR e.superseded_at IS NOT NULL THEN
    RAISE EXCEPTION '预测必须指向该学生当前的考试安排（未出成绩）' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.interval_high > e.full_score THEN
    RAISE EXCEPTION '预测区间超出满分 %', e.full_score USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM insight.claim c WHERE c.id = NEW.claim_id AND c.student_id = NEW.student_id AND c.target_type = 'exam') THEN
    RAISE EXCEPTION '预测必须对应该学生的一条考试类判断' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.frozen_at IS NOT NULL OR now() >= insight.exam_freeze_at(e.exam_date) THEN
      RAISE EXCEPTION '考试当天零点起不能再新建预测' USING ERRCODE = 'check_violation';
    END IF;
    NEW.created_at := now();
    NEW.updated_at := now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.student_id, NEW.exam_record_id, NEW.claim_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.student_id, OLD.exam_record_id, OLD.claim_id, OLD.created_at) THEN
    RAISE EXCEPTION '预测的学生、考试、判断与创建时间不能修改' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.frozen_at IS NOT NULL THEN
    -- 冻结：只写 frozen_at，其余不变，而且只能在考试当天零点之后
    IF (to_jsonb(NEW) - 'frozen_at') IS DISTINCT FROM (to_jsonb(OLD) - 'frozen_at') OR NEW.frozen_at < insight.exam_freeze_at(e.exam_date) THEN
      RAISE EXCEPTION '冻结只写冻结时间，且不早于考试当天零点' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF now() >= insight.exam_freeze_at(e.exam_date) THEN
    RAISE EXCEPTION '考试当天零点起预测不能再修改' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION insight.exam_reconciliation_guard() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE p insight.exam_prediction; e insight.exam_record;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION '对账卡不能清空' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF platform.erasure_in_progress(OLD.student_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION '对账卡只随删除请求删除' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION '对账卡只追加，不能修改' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO p FROM insight.exam_prediction x WHERE x.id = NEW.prediction_id;
  IF NOT FOUND OR p.student_id <> NEW.student_id OR p.frozen_at IS NULL THEN
    RAISE EXCEPTION '对账只能针对该学生已冻结的预测' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO e FROM insight.exam_record x WHERE x.id = NEW.exam_record_id;
  IF NOT FOUND OR e.student_id <> NEW.student_id OR e.raw_score IS NULL OR e.superseded_at IS NOT NULL
     OR e.plan_record_id IS DISTINCT FROM p.exam_record_id THEN
    RAISE EXCEPTION '对账的成绩必须是按这场考试安排录入的当前成绩记录' USING ERRCODE = 'check_violation';
  END IF;
  -- 每句引用的判断：同一学生、成立或假设、未过期、模板已审核，可见范围覆盖这张卡的读者（规则 11）
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.sentences) s
              WHERE NOT EXISTS (SELECT 1 FROM insight.claim c JOIN insight.claim_template t
                                         ON t.template_key = c.template_key AND t.version = c.template_version AND t.status = 'approved'
                                 WHERE c.id = (s ->> 'claim_id')::uuid AND c.student_id = NEW.student_id
                                   AND c.template_key = s ->> 'template_key' AND c.expires_at > now()
                                   AND NEW.audience <@ c.visibility AND c.status IN ('hypothesis', 'established'))) THEN
    RAISE EXCEPTION '对账卡的每句都必须引用该学生对读者可见、成立或假设状态的判断' USING ERRCODE = 'check_violation';
  END IF;
  NEW.in_interval := e.raw_score BETWEEN p.interval_low AND p.interval_high;
  NEW.created_at := now();
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION insight.dispute_guard() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE v_claim insight.claim_status;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF platform.erasure_in_progress(OLD.student_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION '异议只随删除请求删除' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION '异议不能清空' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT insight.dispute_step_allowed(NEW.kind, NULL, NEW.status, NEW.result_note_code) THEN
      RAISE EXCEPTION '异议新建时的状态不对：% %', NEW.kind, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    NEW.created_at := now();
    NEW.updated_at := now();
    NEW.resolved_at := NULL;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('resolved_supported', 'resolved_unsupported', 'fact_corrected', 'rejected', 'withdrawn') THEN
    RAISE EXCEPTION '已结束的异议（%）不能再修改', OLD.status USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.student_id, NEW.claim_id, NEW.raised_by, NEW.raised_by_role, NEW.source_type, NEW.kind, NEW.created_at,
      NEW.review_task_id, NEW.attempt_id, NEW.fact_kind, NEW.fact_id)
     IS DISTINCT FROM (OLD.id, OLD.student_id, OLD.claim_id, OLD.raised_by, OLD.raised_by_role, OLD.source_type, OLD.kind, OLD.created_at,
                       OLD.review_task_id, OLD.attempt_id, OLD.fact_kind, OLD.fact_id) THEN
    RAISE EXCEPTION '异议的学生、判断、提出人、来源、类型、事实引用、复核任务与创建时间不能修改' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = OLD.status THEN
    RAISE EXCEPTION '异议的每次修改都必须是一次流转' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT insight.dispute_step_allowed(NEW.kind, OLD.status, NEW.status, NEW.result_note_code) THEN
    RAISE EXCEPTION '不允许的异议流转：% → %（%，结论码 %）', OLD.status, NEW.status, NEW.kind, NEW.result_note_code
      USING ERRCODE = 'check_violation';
  END IF;
  -- 验证任务引用只在进入验证时写一次
  IF NEW.verification_task_refs IS DISTINCT FROM OLD.verification_task_refs
     AND NOT (OLD.status = 'open' AND NEW.status = 'verifying') THEN
    RAISE EXCEPTION '验证任务引用只能在进入验证时写入' USING ERRCODE = 'check_violation';
  END IF;
  -- 结案时判断必须已经按 0010 的状态机流转到位（判断由洞察服务先改，异议后结案，同一事务）
  SELECT c.status INTO v_claim FROM insight.claim c WHERE c.id = NEW.claim_id;
  IF (NEW.kind = 'i_know' AND NEW.status = 'resolved_supported' AND v_claim IS DISTINCT FROM 'refuted')
     OR (NEW.kind = 'i_know' AND NEW.status = 'resolved_unsupported' AND v_claim IS DISTINCT FROM 'established')
     OR (NEW.kind = 'data_error' AND NEW.status = 'fact_corrected' AND v_claim IS DISTINCT FROM 'withdrawn') THEN
    RAISE EXCEPTION '异议结案与判断状态不一致（判断现在是 %）', v_claim USING ERRCODE = 'check_violation';
  END IF;
  -- 事实更正：原始事实须已有替换或更正行（考试记录被替换、作答的判分被改判）；上传管道未建，暂不能以更正结案
  IF NEW.status = 'fact_corrected' AND NOT (CASE NEW.fact_kind
       WHEN 'exam_record' THEN EXISTS (SELECT 1 FROM insight.exam_record e WHERE e.id = NEW.fact_id AND e.superseded_at IS NOT NULL)
       WHEN 'attempt' THEN EXISTS (SELECT 1 FROM platform.grade_result g WHERE g.attempt_id = NEW.fact_id AND g.superseded_by IS NOT NULL)
       ELSE false END) THEN
    RAISE EXCEPTION '原始事实还没有更正行，不能以事实更正结案' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  NEW.resolved_at := CASE WHEN NEW.status IN ('resolved_supported', 'resolved_unsupported', 'fact_corrected', 'rejected', 'withdrawn')
                          THEN now() END;
  RETURN NEW;
END $$;

DROP FUNCTION insight.exam_delete_target(uuid);
REVOKE DELETE ON insight.exam_record FROM starbuddy_authz;
