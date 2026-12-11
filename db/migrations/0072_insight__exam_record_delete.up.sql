-- 0072：考试记录逐条删除（specs/sie-guardian-item-deletion PR 2；第七节第 3、4 条与第八节三处做法，2026-12-11 用户经菜单确认）
--
-- 问题：考试记录（0022 / 0034）只能随整档删除（0035）删除；字典标了家长可删，录入人删不掉自己录错或不想留的一条。
-- 做法：
--   1. 删除函数 insight.delete_exam_record(学生, 记录)，属主 authz，只授 BFF：只有录入人本人（学生本人，或仍有效绑定的家长本人）
--      能删自己录的当前记录；别人录的、别的学生的、不存在的、已被替换的，一律 P0002 NOTHING_TO_DELETE（BFF 统一 404）。
--   2. 物理删除，不留墓碑（考试记录没有字段代号）；同一场考试可以重新录入。
--   3. 删的是考试安排、上面挂着成绩行时：成绩行保留，只把 plan_record_id 置空；预测按外键级联删除，对账卡随预测级联删除。
--      删的是成绩行时：它的对账卡按外键级联删除。
--   4. 守卫放行：本事务设了 starbuddy.report_delete = exam_record:学生:记录（只有删除函数会设，删完清空）。
--      考试记录的删除与断开关联另要当前角色是 authz（删除函数的属主）；预测与对账卡没有任何应用角色有 DELETE 权限，只会经级联走到守卫。
--   5. 被删记录正被“数据有误”异议指着时照样能删：异议守卫把“记录已不存在”也算作事实已更正（洞察服务先撤回判断再结案，PR 3）。
--   6. 以被删记录为依据的判断由洞察服务转为不再成立（PR 3，规则 11），库里不留被删记录的任何副本。

GRANT DELETE ON insight.exam_record TO starbuddy_authz;

-- ---------- 一、放行参数的读取 ----------
-- 只返回“同一学生”的目标记录 ID；参数格式不对或学生不符时为空
CREATE FUNCTION insight.exam_delete_target(p_student uuid) RETURNS uuid LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog
  AS $$
DECLARE v text := coalesce(current_setting('starbuddy.report_delete', true), '');
BEGIN
  IF v ~ '^exam_record:[0-9a-f-]{36}:[0-9a-f-]{36}$' AND split_part(v, ':', 2) = p_student::text THEN
    RETURN split_part(v, ':', 3)::uuid;
  END IF;
  RETURN NULL;
END $$;
-- 不收回 PUBLIC 的执行权限：守卫以触发它的角色执行（整档删除的 eraser、级联时的表属主），它只读本事务的参数
COMMENT ON FUNCTION insight.exam_delete_target(uuid) IS '0072：读删除函数设的放行参数，返回该学生要删的考试记录 ID（只给守卫用）';

-- ---------- 二、建档事实守卫：考试记录的逐条删除与断开关联（其余与 0069 相同） ----------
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
      ELSIF TG_TABLE_NAME = 'exam_record' THEN  -- 0072：考试记录逐条删除
        IF coalesce(current_setting('starbuddy.report_delete', true), '')
           = 'exam_record:' || OLD.student_id::text || ':' || OLD.id::text THEN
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
  -- 0072：删除考试安排时，把挂在它上面的成绩行断开（plan_record_id 置空），其余列不变；只认删除函数（属主 authz）设的放行参数
  IF TG_OP = 'UPDATE' AND TG_TABLE_NAME = 'exam_record' AND current_user = 'starbuddy_authz' THEN
    IF OLD.plan_record_id IS NOT NULL AND NEW.plan_record_id IS NULL
       AND coalesce(current_setting('starbuddy.report_delete', true), '')
           = 'exam_record:' || OLD.student_id::text || ':' || OLD.plan_record_id::text
       AND (to_jsonb(NEW) - 'plan_record_id') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'plan_record_id') THEN
      RETURN NEW;
    END IF;
  END IF;
  IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
     OR (to_jsonb(NEW) - 'superseded_at') IS DISTINCT FROM (to_jsonb(OLD) - 'superseded_at') THEN
    RAISE EXCEPTION '建档事实只能把当前行标为已被替换' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;

-- ---------- 三、预测与对账卡守卫：随逐条删除级联（其余与 0034 相同） ----------
CREATE OR REPLACE FUNCTION insight.exam_prediction_guard() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE e insight.exam_record;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION '预测不能清空' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    -- 0072：随所属考试安排的逐条删除级联删除（只有删除函数设放行参数；应用角色都没有这张表的 DELETE 权限）
    IF insight.exam_delete_target(OLD.student_id) = OLD.exam_record_id THEN
      RETURN OLD;
    END IF;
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
    -- 0072：随成绩行或所属预测（考试安排）的逐条删除级联删除。级联到这里时预测可能已先删掉，所以“预测已不存在”也放行
    -- 分层写：条件不会短路，整档删除（eraser 没有预测表的读权限）不能走到读预测的那一层
    IF insight.exam_delete_target(OLD.student_id) IS NOT NULL THEN
      IF insight.exam_delete_target(OLD.student_id) = OLD.exam_record_id
         OR NOT EXISTS (SELECT 1 FROM insight.exam_prediction x WHERE x.id = OLD.prediction_id)
         OR EXISTS (SELECT 1 FROM insight.exam_prediction x WHERE x.id = OLD.prediction_id
                       AND x.exam_record_id = insight.exam_delete_target(OLD.student_id)) THEN
        RETURN OLD;
      END IF;
    END IF;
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

-- ---------- 四、异议守卫：记录已删除也算事实已更正（其余与 0032 相同） ----------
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
                            -- 0072：录入人逐条删除了这条记录，也算事实已更正
                            OR NOT EXISTS (SELECT 1 FROM insight.exam_record e WHERE e.id = NEW.fact_id)
       WHEN 'attempt' THEN EXISTS (SELECT 1 FROM platform.grade_result g WHERE g.attempt_id = NEW.fact_id AND g.superseded_by IS NOT NULL)
       ELSE false END) THEN
    RAISE EXCEPTION '原始事实还没有更正行，不能以事实更正结案' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  NEW.resolved_at := CASE WHEN NEW.status IN ('resolved_supported', 'resolved_unsupported', 'fact_corrected', 'rejected', 'withdrawn')
                          THEN now() END;
  RETURN NEW;
END $$;

-- ---------- 五、删除函数 ----------
CREATE FUNCTION insight.delete_exam_record(p_student uuid, p_record uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  v_role text;
  v_me uuid := platform.current_account_id();
BEGIN
  IF p_student IS NULL OR p_record IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF platform.is_self_student(p_student) THEN
    v_role := 'self';
  ELSIF platform.is_linked_guardian(p_student) THEN
    v_role := 'guardian';
  ELSE
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- 与录入（0022 / 0034）同一把锁：同一录入方的录入与删除排队
  PERFORM pg_advisory_xact_lock(hashtextextended('insight.exam_record:' || p_student::text || ':' || v_role, 0));
  PERFORM 1 FROM insight.exam_record e
   WHERE e.id = p_record AND e.student_id = p_student AND e.entered_by_role = v_role AND e.entered_by_account_id = v_me
     AND e.superseded_at IS NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOTHING_TO_DELETE' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM set_config('starbuddy.report_delete', 'exam_record:' || p_student::text || ':' || p_record::text, true);
  UPDATE insight.exam_record SET plan_record_id = NULL WHERE student_id = p_student AND plan_record_id = p_record;
  DELETE FROM insight.exam_record WHERE id = p_record;
  PERFORM set_config('starbuddy.report_delete', '', true);
END $$;
ALTER FUNCTION insight.delete_exam_record(uuid, uuid) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION insight.delete_exam_record(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION insight.delete_exam_record(uuid, uuid) TO starbuddy_bff;
COMMENT ON FUNCTION insight.delete_exam_record(uuid, uuid) IS
  '录入人删自己录的一条当前考试记录（0072）：物理删除；安排上的成绩行断开关联，预测与对账卡级联删除；否则 P0002 NOTHING_TO_DELETE';
