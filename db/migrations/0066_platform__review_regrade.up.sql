-- 0066 platform · 复核“需改判”：复核人给出新结论与分数（改判记录），取代原判分时库核对与结案绑定
-- （specs/review-regrade/spec.md 第三节第 1–3、5 条，PR 1；第九节十条按默认，用户 2026-12-05 确认）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、RLS 与权限、判分逻辑）。不在任何共享环境执行。
-- 请以单事务执行（psql -1）。
-- 依赖：0005（判分、取代检查）、0006 / 0023（复核任务、结案函数、结案码）、0035（个人层表清单、删除执行身份）、
--       0061（check_supersede_target 现行定义）、0065（查看作答原文的审计）。
-- 依据：spec 第三节；learner-schema-v0.9 待人确认 #20（复核结案没有和新判分绑定）；CLAUDE.md 规则 2、3、6、11、12。
--
-- 问题：以“需改判”结案只记一个码，复核人给不出正确的结论与分数；库只要求“任务已由教研人员结案”就放行
-- 不需复核的判分取代待复核的判分，不核对新判分是不是复核确认的结论（#20）。
-- 做法：
--   1. 改判记录 platform.review_regrade：一条复核任务至多一条（结论、总分、满分快照、原因码、谁、何时）。不收自由文本。
--      RLS 打开并强制；只经改判结案函数写；学习服务按策略只读（PR 2 的 review-replace 用）；审核台不能直接读写。
--   2. 改判原因码白名单 platform.review_regrade_reason（第九节 #6 的默认四个）。
--   3. platform.resolve_review_task_regrade(任务, 结论, 总分, 原因码)（属主 authz，SECURITY DEFINER，只授 starbuddy_review）：
--      本人领取、尚未结案的判分任务；本人看过原文（0065 的查看审计）；原判分仍是当前判分且待复核；不含学生申诉；
--      结论三选一、分数在 [0, 满分] 且与结论一致；原因码在白名单。同一事务写改判记录并以 regrade_required 结案。
--   4. resolve_review_task 不再接受 regrade_required（只能经第 3 条），其余与 0023 相同。
--   5. check_supersede_target 的判分分支：在原有核对之后，对“待复核的判分被不需复核的判分取代”再核对：
--      新判分的 source_request_id 是那条已由教研人员结案的复核任务；满分与置信度与原判分相同；
--      结案码 upheld：结论与总分与原判分相同；regrade_required：结论与总分与改判记录相同；其他结案码一律不放行。
--   6. platform.review_task_regrade(任务)（只读，只授 starbuddy_review）：给审核台显示改判记录（PR 3 用）；
--      不扩展 review_task_detail（审核台的响应模型严格，多一个键会让未升级的审核台详情报错，见 lessons）。
--   7. 删除：改判记录随复核任务级联删除；登记进个人层表清单（delete，范围 evidence，排在复核任务之前；不进导出包）。

-- ---------- 改判原因码白名单 ----------
CREATE TABLE platform.review_regrade_reason (
  code   text PRIMARY KEY CHECK (code ~ '^[a-z0-9_]{1,48}$'),
  label  text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 40)
);
COMMENT ON TABLE platform.review_regrade_reason IS
  '复核改判的原因码白名单（0066，review-regrade 第九节 #6）。增删属于判分口径，须人确认';
INSERT INTO platform.review_regrade_reason (code, label) VALUES
  ('rubric_misapplied',     'Rubric 用错'),
  ('answer_misread',        '作答理解错'),
  ('score_miscalculated',   '分数算错'),
  ('verifier_undecidable',  '验证器判不出');
ALTER TABLE platform.review_regrade_reason ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.review_regrade_reason FORCE ROW LEVEL SECURITY;
REVOKE ALL ON platform.review_regrade_reason FROM PUBLIC;
GRANT SELECT ON platform.review_regrade_reason TO starbuddy_review, starbuddy_authz;
CREATE POLICY regrade_reason_read ON platform.review_regrade_reason FOR SELECT TO starbuddy_review USING (true);

-- ---------- 改判记录 ----------
CREATE TABLE platform.review_regrade (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_task_id  uuid NOT NULL UNIQUE REFERENCES platform.review_task (id) ON DELETE CASCADE,
  staff_account   uuid NOT NULL REFERENCES platform.account (id),
  verdict         text NOT NULL CHECK (verdict IN ('correct', 'partial', 'incorrect')),
  score_total     numeric NOT NULL CHECK (score_total >= 0),
  max_total       numeric NOT NULL CHECK (max_total > 0),
  reason_code     text NOT NULL REFERENCES platform.review_regrade_reason (code),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT review_regrade_consistent CHECK (CASE verdict
    WHEN 'correct' THEN score_total = max_total
    WHEN 'incorrect' THEN score_total = 0
    ELSE score_total > 0 AND score_total < max_total END)
);
COMMENT ON TABLE platform.review_regrade IS
  '复核改判记录（0066，review-regrade）：一条复核任务至多一条。只经 platform.resolve_review_task_regrade 写；不收自由文本、不存学生 ID'
  '（经任务可查）；学习服务据此写改判后的判分，取代时库核对一致（check_supersede_target）；随复核任务级联删除';

ALTER TABLE platform.review_regrade ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.review_regrade FORCE ROW LEVEL SECURITY;
REVOKE ALL ON platform.review_regrade FROM PUBLIC;
-- 函数属主（authz，BYPASSRLS）：改判结案时插入；取代检查与只读函数读
GRANT SELECT, INSERT ON platform.review_regrade TO starbuddy_authz;
-- 学习服务（PR 2 的 review-replace）：只读写判分要用的列
GRANT SELECT (review_task_id, verdict, score_total, max_total, reason_code) ON platform.review_regrade TO starbuddy_learning;
CREATE POLICY review_regrade_learning_read ON platform.review_regrade FOR SELECT TO starbuddy_learning USING (true);
-- 删除执行身份（eraser，0035）：清单 delete 表的 DELETE 与谓词用到的列（复核任务的 id 在 0065 已授）
GRANT DELETE ON platform.review_regrade TO starbuddy_eraser;
GRANT SELECT (review_task_id) ON platform.review_regrade TO starbuddy_eraser;

-- 改判结案函数要核对“本人看过原文”：函数属主读查看审计的两列（0065 只授了插入）
GRANT SELECT (review_task_id, staff_account) ON platform.review_answer_view TO starbuddy_authz;

-- ---------- 改判结案 ----------
CREATE FUNCTION platform.resolve_review_task_regrade(p_task uuid, p_verdict text, p_score numeric, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_staff uuid := platform.review_current_staff(); r platform.review_task; g platform.grade_result;
BEGIN
  IF p_task IS NULL OR p_verdict IS NULL OR p_score IS NULL OR p_reason IS NULL THEN
    RAISE EXCEPTION 'task, verdict, score and reason are required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO r FROM platform.review_task WHERE id = p_task FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '复核任务不存在' USING ERRCODE = 'no_data_found';
  ELSIF r.source_kind <> 'grade_result' THEN
    RAISE EXCEPTION '只有判分复核任务能改判' USING ERRCODE = 'check_violation';
  ELSIF r.status <> 'in_progress' OR r.assigned_to IS DISTINCT FROM v_staff THEN
    RAISE EXCEPTION '只能给自己领取、尚未结案的复核任务改判' USING ERRCODE = 'check_violation';
  ELSIF 'student_appeal' = ANY (r.reasons::text[]) THEN
    RAISE EXCEPTION '含学生申诉的复核任务不能改判（申诉另行处理）' USING ERRCODE = 'check_violation';
  ELSIF NOT EXISTS (SELECT 1 FROM platform.review_answer_view v WHERE v.review_task_id = r.id AND v.staff_account = v_staff) THEN
    RAISE EXCEPTION '改判前请先查看这道题的作答原文' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO g FROM platform.grade_result WHERE id = r.source_id AND student_id = r.student_id;
  IF NOT FOUND OR g.superseded_by IS NOT NULL OR NOT g.human_review_required THEN
    RAISE EXCEPTION '原判分已被取代或不需复核，不能改判' USING ERRCODE = 'check_violation';
  ELSIF p_verdict NOT IN ('correct', 'partial', 'incorrect') THEN
    RAISE EXCEPTION '改判结论只能是正确、部分正确或错误' USING ERRCODE = 'invalid_parameter_value';
  -- 三条合起来已含 0 ≤ 分数 ≤ 满分（满分 > 0）
  ELSIF (p_verdict = 'correct' AND p_score <> g.max_total)
        OR (p_verdict = 'incorrect' AND p_score <> 0)
        OR (p_verdict = 'partial' AND (p_score <= 0 OR p_score >= g.max_total)) THEN
    RAISE EXCEPTION '分数与结论不一致：正确须满分，错误须 0 分，部分正确在两者之间' USING ERRCODE = 'invalid_parameter_value';
  ELSIF NOT EXISTS (SELECT 1 FROM platform.review_regrade_reason c WHERE c.code = p_reason) THEN
    RAISE EXCEPTION '改判原因码不在白名单里' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO platform.review_regrade (review_task_id, staff_account, verdict, score_total, max_total, reason_code)
  VALUES (r.id, v_staff, p_verdict, p_score, g.max_total, p_reason);
  UPDATE platform.review_task
     SET status = 'resolved', resolved_at = now(), resolved_by_account = v_staff, resolution_code = 'regrade_required'
   WHERE id = p_task;
END $$;
ALTER FUNCTION platform.resolve_review_task_regrade(uuid, text, numeric, text) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.resolve_review_task_regrade(uuid, text, numeric, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.resolve_review_task_regrade(uuid, text, numeric, text) TO starbuddy_review;
COMMENT ON FUNCTION platform.resolve_review_task_regrade(uuid, text, numeric, text) IS
  '复核改判结案（0066）：本人领取、看过原文、原判分仍待复核、不含申诉的判分任务，写改判记录（结论、总分、原因码）并以 regrade_required 结案。'
  '只授 starbuddy_review';

-- ---------- 普通结案不再接受 regrade_required（其余与 0023 相同） ----------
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
  ELSIF p_resolution_code = 'regrade_required' THEN
    -- 0066：需改判必须带新结论与分数（resolve_review_task_regrade），每条 regrade_required 结案都有改判记录
    RAISE EXCEPTION '需要改判请填写新结论与分数（改判结案）' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE platform.review_task
     SET status = 'resolved', resolved_at = now(), resolved_by_account = v_staff, resolution_code = p_resolution_code
   WHERE id = p_task;
END $$;

-- ---------- 取代检查：复核结案与新判分绑定（现行定义在 0061；其余分支不变，SECURITY DEFINER 与属主 starbuddy_authz 不变） ----------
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
    -- 0066（learner-schema #20）：待复核的判分被不需复核的判分取代时，新判分须与那次复核结案绑定
    IF ok AND OLD.human_review_required THEN
      SELECT n.human_review_required
             OR EXISTS (SELECT 1 FROM platform.review_task r
                          JOIN platform.account a ON a.id = r.resolved_by_account AND a.kind = 'staff'
                         WHERE r.id = n.source_request_id AND r.source_kind = 'grade_result' AND r.source_id = OLD.id
                           AND r.status = 'resolved'
                           AND n.max_total = OLD.max_total AND n.confidence = OLD.confidence
                           AND CASE r.resolution_code
                                 WHEN 'upheld' THEN n.verdict = OLD.verdict AND n.score_total IS NOT DISTINCT FROM OLD.score_total
                                 WHEN 'regrade_required' THEN EXISTS (
                                   SELECT 1 FROM platform.review_regrade x
                                    WHERE x.review_task_id = r.id AND x.verdict = n.verdict AND x.score_total = n.score_total)
                                 ELSE false END)
        INTO ok FROM platform.grade_result n WHERE n.id = NEW.superseded_by;
    END IF;
  END IF;
  IF NOT coalesce(ok, false) THEN
    RAISE EXCEPTION 'invalid supersede target for %', TG_TABLE_NAME
      USING ERRCODE = 'check_violation', DETAIL = format('%s %s', TG_TABLE_NAME, OLD.id);
  END IF;
  RETURN NULL;
END $$;

-- ---------- 审核台读改判记录（PR 3 显示用） ----------
CREATE FUNCTION platform.review_task_regrade(p_task uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_staff uuid := platform.review_current_staff(); r platform.review_task; v_out jsonb;
BEGIN
  IF p_task IS NULL THEN
    RAISE EXCEPTION 'task is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO r FROM platform.review_task WHERE id = p_task;
  IF NOT FOUND THEN
    RAISE EXCEPTION '复核任务不存在' USING ERRCODE = 'no_data_found';
  END IF;
  -- applied：原判分已被一条来自这次改判的判分取代（学习服务的 review-replace 已写出）
  SELECT jsonb_build_object(
           'verdict', x.verdict, 'score_total', x.score_total, 'max_total', x.max_total, 'reason_code', x.reason_code,
           'created_at', x.created_at, 'by_me', x.staff_account = v_staff,
           'applied', EXISTS (SELECT 1 FROM platform.grade_result o JOIN platform.grade_result n ON n.id = o.superseded_by
                               WHERE o.id = r.source_id AND n.source_request_id = r.id))
    INTO v_out FROM platform.review_regrade x WHERE x.review_task_id = r.id;
  RETURN v_out;
END $$;
ALTER FUNCTION platform.review_task_regrade(uuid) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.review_task_regrade(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.review_task_regrade(uuid) TO starbuddy_review;
COMMENT ON FUNCTION platform.review_task_regrade(uuid) IS
  '复核任务的改判记录（0066）：结论、总分、满分、原因码、时间、是否本人、改判后的判分是否已写出；没有改判记录时为 NULL。只授 starbuddy_review';

-- ---------- 个人层表清单（0035）：随删除请求删除（先于复核任务）；不进导出包 ----------
INSERT INTO platform.personal_table_registry (nspname, relname, key_path, student_predicate, strategy, exempt_reason, delete_order,
                                              erase_scope, export_topic, export_columns, export_filter)
VALUES ('platform', 'review_regrade', 'review_task_id → platform.review_task.student_id（随复核任务级联删除）',
        'review_task_id IN (SELECT t.id FROM platform.review_task t WHERE t.student_id = $1)', 'delete', NULL, 39, 'evidence',
        NULL, NULL, NULL);
