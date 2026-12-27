#!/usr/bin/env bash
# 数据库变异测试：逐条放宽一条 RLS 策略或约束，断言 run.sh 会失败。
# 证明 RLS 测试和约束测试确实在守这些规则，而不是恰好通过。
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/../../scripts/require-bash43.sh"  # declare -A 与 wait -n 要 bash 4.3+（macOS 自带 3.2）

declare -A M=(
  ["计量v2：分钟类可跨进宵禁"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('AND p_quantity > platform.meter_minutes_until_curfew(p_student, v_now) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND p_quantity > platform.meter_minutes_until_curfew(p_student, v_now) THEN', 'AND false THEN'); END \$\$;"
  ["计量v2：BFF 可读时间设置的设置人"]="GRANT SELECT (updated_by) ON platform.student_time_guard TO starbuddy_bff;"
  ["计量v2：单日用量含已过期预留"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_minutes_today(uuid, timestamptz)'::regprocedure); BEGIN IF position('(r.state = ''reserved'' AND r.expires_at > p_at)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '(r.state = ''reserved'' AND r.expires_at > p_at)', '(r.state = ''reserved'')'); END \$\$;"
  ["计量v2：选修槽不限"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_slot_limit(text, platform.plan_tier, boolean)'::regprocedure); BEGIN IF position('ELSE f.value_code::integer END' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'ELSE f.value_code::integer END', 'ELSE NULL END'); END \$\$;"
  ["计量v2：留存态可用 AI"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('IF platform.meter_state_of(p_student) = ''retained'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF platform.meter_state_of(p_student) = ''retained'' THEN', 'IF false THEN'); END \$\$;"
  ["计量v2：宵禁不拦"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('IF rt.curfew_applies AND platform.meter_in_curfew(p_student, v_now) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF rt.curfew_applies AND platform.meter_in_curfew(p_student, v_now) THEN', 'IF false THEN'); END \$\$;"
  ["计量v2：单日上限不拦"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('IF v_used + p_quantity > v_cap THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_used + p_quantity > v_cap THEN', 'IF false THEN'); END \$\$;"
  ["计量v2：单日用量不含预留中"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_minutes_today(uuid, timestamptz)'::regprocedure); BEGIN IF position('(r.state = ''settled'' OR (r.state = ''reserved'' AND r.expires_at > p_at))' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '(r.state = ''settled'' OR (r.state = ''reserved'' AND r.expires_at > p_at))', '(r.state = ''settled'')'); END \$\$;"
  ["计量v2：单日按 UTC 换日"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_minutes_today(uuid, timestamptz)'::regprocedure); BEGIN IF position('((p_at AT TIME ZONE ''Asia/Shanghai'')::date::timestamp AT TIME ZONE ''Asia/Shanghai'')' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '((p_at AT TIME ZONE ''Asia/Shanghai'')::date::timestamp AT TIME ZONE ''Asia/Shanghai'')', 'date_trunc(''day'', p_at)'); END \$\$;"
  ["计量v2：家长可调高上限"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.set_time_guard(uuid, integer, time, time)'::regprocedure); BEGIN IF position('OR p_daily_cap > v_plan_cap' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR p_daily_cap > v_plan_cap', 'OR false'); END \$\$;"
  ["计量v2：宵禁可放宽"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.set_time_guard(uuid, integer, time, time)'::regprocedure); BEGIN IF position('AND NOT platform.meter_in_window(time ''00:00'' + m * interval ''1 minute'', p_curfew_start, p_curfew_end) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND NOT platform.meter_in_window(time ''00:00'' + m * interval ''1 minute'', p_curfew_start, p_curfew_end) THEN', 'AND false THEN'); END \$\$;"
  ["计量v2：学生可改时间设置"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.set_time_guard(uuid, integer, time, time)'::regprocedure); BEGIN IF position('NOT platform.is_linked_guardian(p_student)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'NOT platform.is_linked_guardian(p_student)', 'NOT platform.can_read_student(p_student)'); END \$\$;"
  ["计量v2：同一家庭可重复领试用"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_open_subscription(uuid, text)'::regprocedure); BEGIN IF position('IF EXISTS (SELECT 1 FROM platform.trial_claim WHERE household_id = v_household)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF EXISTS (SELECT 1 FROM platform.trial_claim WHERE household_id = v_household)', 'IF false'); END \$\$;"
  ["计量v2：同一手机号可重复领试用"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_open_subscription(uuid, text)'::regprocedure); BEGIN IF position('OR EXISTS (SELECT 1 FROM platform.account_contact ac' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR EXISTS (SELECT 1 FROM platform.account_contact ac', 'OR false AND EXISTS (SELECT 1 FROM platform.account_contact ac'); END \$\$;"
  ["计量v2：试用 30 天"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_open_subscription(uuid, text)'::regprocedure); BEGIN IF position('interval ''14 days''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'interval ''14 days''', 'interval ''30 days'''); END \$\$;"
  ["计量v2：留存每天 6 次自练"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_practice(uuid, text)'::regprocedure); BEGIN IF position('IF v_used >= 5 THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_used >= 5 THEN', 'IF v_used >= 6 THEN'); END \$\$;"
  ["计量v2：自练按 UTC 换日"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_practice(uuid, text)'::regprocedure); BEGIN IF position('v_day_start := (v_now AT TIME ZONE ''Asia/Shanghai'')::date::timestamp AT TIME ZONE ''Asia/Shanghai'';' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'v_day_start := (v_now AT TIME ZONE ''Asia/Shanghai'')::date::timestamp AT TIME ZONE ''Asia/Shanghai'';', 'v_day_start := date_trunc(''day'', v_now);'); END \$\$;"
  ["计量v2：上传不按页折算"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_upload(uuid, text, text, text, integer)'::regprocedure); BEGIN IF position('ceil(p_pages / 4.0)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'ceil(p_pages / 4.0)', '1'); END \$\$;"
  ["计量v2：上传可走通用预留"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('IF (p_resource = ''upload'') <> p_via_upload THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF (p_resource = ''upload'') <> p_via_upload THEN', 'IF false THEN'); END \$\$;"
  ["计量v2：存储可带插件方法"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('    IF p_source_method IS NOT NULL THEN
      RAISE EXCEPTION ''% is not tied' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '    IF p_source_method IS NOT NULL THEN
      RAISE EXCEPTION ''% is not tied', '    IF false THEN
      RAISE EXCEPTION ''% is not tied'); END \$\$;"
  ["计量v2：beta 学科对所有订阅开放"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.enroll_subject(uuid, platform.subject)'::regprocedure); BEGIN IF position('IF c.status = ''beta'' AND s.source <> ''pilot_virtual'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF c.status = ''beta'' AND s.source <> ''pilot_virtual'' THEN', 'IF false THEN'); END \$\$;"
  ["计量v2：换科即时生效"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.enroll_subject(uuid, platform.subject)'::regprocedure); BEGIN IF position('IF v_limit IS NOT NULL AND v_active + v_frozen >= v_limit THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_limit IS NOT NULL AND v_active + v_frozen >= v_limit THEN', 'IF false THEN'); END \$\$;"
  ["计量v2：每周期可换下多科"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.pause_subject(uuid, platform.subject)'::regprocedure); BEGIN IF position('AND e.paused_at >= s.period_start) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND e.paused_at >= s.period_start) THEN', 'AND false) THEN'); END \$\$;"
  ["计量v2：任选 1 科不限"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_slot_limit(text, platform.plan_tier, boolean)'::regprocedure); BEGIN IF position('WHEN f.value_code = ''pick_one'' THEN 1' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'WHEN f.value_code = ''pick_one'' THEN 1', 'WHEN f.value_code = ''pick_one'' THEN NULL'); END \$\$;"
  ["计量v2：重复升级再发放"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_upgrade(uuid, platform.plan_tier)'::regprocedure); BEGIN IF position('IF p_tier = s.tier THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_tier = s.tier THEN', 'IF false THEN'); END \$\$;"
  ["计量v2：升级按新档全额发放"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_upgrade(uuid, platform.plan_tier)'::regprocedure); BEGIN IF position('v_topup := greatest(a.quantity - v_old, 0);' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'v_topup := greatest(a.quantity - v_old, 0);', 'v_topup := a.quantity;'); END \$\$;"
  ["计量v2：付费到期不进宽限期"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_renew_due(integer)'::regprocedure); BEGIN IF position('THEN ''grace'' ELSE ''ended'' END' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'THEN ''grace'' ELSE ''ended'' END', 'THEN ''ended'' ELSE ''ended'' END'); END \$\$;"
  ["计量v2：宽限期只有 1 天"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_renew_due(integer)'::regprocedure); BEGIN IF position('period_end + interval ''7 days'' <= v_now' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'period_end + interval ''7 days'' <= v_now', 'period_end + interval ''1 days'' <= v_now'); END \$\$;"
  ["计量v2：试用显示为付费"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_state_of(uuid)'::regprocedure); BEGIN IF position('WHEN s.source = ''trial'' THEN ''trialing''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'WHEN s.source = ''trial'' THEN ''trialing''', 'WHEN false THEN ''trialing'''); END \$\$;"
  ["计量v2：发布不查选科规则"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_plan_config()'::regprocedure); BEGIN IF position('AND f.feature_code IN (''core_subjects'', ''elective_slots'')) = 2))' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND f.feature_code IN (''core_subjects'', ''elective_slots'')) = 2))', 'AND f.feature_code IN (''core_subjects'', ''elective_slots'')) >= 1))'); END \$\$;"
  ["计量v2：四档资源可以不一致"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_plan_config()'::regprocedure); BEGIN IF position('<> 4 * v_resources' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '<> 4 * v_resources', '< 0'); END \$\$;"
  ["计量v2：深度报告受宵禁"]="UPDATE platform.resource_type SET curfew_applies = true WHERE code = 'deep_report';"
  ["计量v2：BFF 可直接写时间设置"]="GRANT INSERT ON platform.student_time_guard TO starbuddy_bff;"
  ["计量v2：BFF 可读试用领取记录"]="GRANT SELECT ON platform.trial_claim TO starbuddy_bff;"
  ["审核台：签字不查 staff"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.current_staff()'::regprocedure); BEGIN IF position('AND a.kind = ''staff'' AND a.status = ''active''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND a.kind = ''staff'' AND a.status = ''active''', ''); END \$\$;"
  ["审核台：发布不查批准记录"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.publish_map_version(uuid)'::regprocedure); BEGIN IF position('IF NOT FOUND OR r.decision <> ''approved'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NOT FOUND OR r.decision <> ''approved'' THEN', 'IF false THEN'); END \$\$;"
  ["审核台：发布不比摘要"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.publish_map_version(uuid)'::regprocedure); BEGIN IF position('IF r.digest IS DISTINCT FROM v_digest THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF r.digest IS DISTINCT FROM v_digest THEN', 'IF false THEN'); END \$\$;"
  ["审核台：发布不查变更单"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.publish_map_version(uuid)'::regprocedure); BEGIN IF position('IF EXISTS (SELECT 1 FROM kge.map_change m WHERE m.target_version = p_version AND m.status NOT IN (''approved'', ''rejected'')) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF EXISTS (SELECT 1 FROM kge.map_change m WHERE m.target_version = p_version AND m.status NOT IN (''approved'', ''rejected'')) THEN', 'IF false THEN'); END \$\$;"
  ["审核台：版本号可不递增"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.publish_map_version(uuid)'::regprocedure); BEGIN IF position('IF v_new <= v_max THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_new <= v_max THEN', 'IF false THEN'); END \$\$;"
  ["审核台：结构性变更只升修订号"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.publish_map_version(uuid)'::regprocedure); BEGIN IF position('IF v_structural AND v_new[1:2] = v_max[1:2] THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_structural AND v_new[1:2] = v_max[1:2] THEN', 'IF false THEN'); END \$\$;"
  ["审核台：变更单一人即批准"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.sign_map_change(uuid, text, text)'::regprocedure); BEGIN IF position('>= kge.map_change_required_signers(c.change_type) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '>= kge.map_change_required_signers(c.change_type) THEN', '>= 1 THEN'); END \$\$;"
  ["审核台：变更单签字不看摘要"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.sign_map_change(uuid, text, text)'::regprocedure); BEGIN IF position('AND s.decision = ''approved'' AND s.digest = v_digest)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND s.decision = ''approved'' AND s.digest = v_digest)', 'AND s.decision = ''approved'')'); END \$\$;"
  ["审核台：撤下不走函数"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_map_version()'::regprocedure); BEGIN IF position('IF NEW.status = ''retired'' AND current_user <> ''starbuddy_authz'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NEW.status = ''retired'' AND current_user <> ''starbuddy_authz'' THEN', 'IF false THEN'); END \$\$;"
  ["审核台：变更单状态可直接改"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_map_change()'::regprocedure); BEGIN IF position('RAISE EXCEPTION ''变更单的状态只能经签字与发布函数修改'' USING ERRCODE = ''insufficient_privilege'';' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'RAISE EXCEPTION ''变更单的状态只能经签字与发布函数修改'' USING ERRCODE = ''insufficient_privilege'';', 'NULL;'); END \$\$;"
  ["审核台：批准后变更单可改"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_map_change()'::regprocedure); BEGIN IF position('IF OLD.status <> ''proposed'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF OLD.status <> ''proposed'' THEN', 'IF false THEN'); END \$\$;"
  ["审核台：已发布原子批准不比摘要"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_atom_approval()'::regprocedure); BEGIN IF position('OR r.digest IS DISTINCT FROM v_digest THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR r.digest IS DISTINCT FROM v_digest THEN', ' THEN'); END \$\$;"
  ["审核台：审核记录可改"]="DROP TRIGGER reject_content_review_change ON kge.content_review;"
  ["审核台：审核记录可清空"]="DROP TRIGGER reject_content_review_truncate ON kge.content_review; DROP TRIGGER reject_signoff_truncate ON platform.content_signoff;"
  ["审核台：知识服务可写结论"]="DROP POLICY content_review_kge_submit ON kge.content_review; CREATE POLICY content_review_kge_submit ON kge.content_review FOR INSERT TO starbuddy_kge WITH CHECK (true);"
  ["审核台：知识服务可发布"]="GRANT EXECUTE ON FUNCTION kge.publish_map_version(uuid) TO starbuddy_kge;"
  ["审核台：已发布原子不查批准"]="DROP TRIGGER guard_atom_approval ON kge.item_tag;"
  ["审核台：签字人可改"]="DROP TRIGGER reject_signoff_change ON platform.content_signoff;"
  ["审核台：变更单签字人可删"]="DROP TRIGGER reject_signoff_change ON platform.map_change_signoff;"
  ["审核台：时政原子不查批准"]="DROP TRIGGER guard_atom_approval ON kge.current_affair;"
  ["审核台：变更单签字可清空"]="DROP TRIGGER reject_signoff_truncate ON platform.map_change_signoff;"
  ["审核台：摘要不含教材投影"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.map_version_digest(uuid)'::regprocedure); BEGIN IF position('FROM kge.textbook_projection x WHERE x.map_version_id = p_version)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'FROM kge.textbook_projection x WHERE x.map_version_id = p_version)', 'FROM kge.textbook_projection x WHERE false)'); END \$\$;"
  ["审核台：结构差异不看节点"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.structural_diff(uuid)'::regprocedure); BEGIN IF position('OR EXISTS ((SELECT * FROM n_new' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR EXISTS ((SELECT * FROM n_new', 'OR false AND EXISTS ((SELECT * FROM n_new'); END \$\$;"
  ["审核台：已批准原子可原地改"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_atom_approval()'::regprocedure); BEGIN IF position('IF v_was_ok AND v_now_ok AND v_digest IS DISTINCT FROM v_old_digest THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_was_ok AND v_now_ok AND v_digest IS DISTINCT FROM v_old_digest THEN', 'IF false THEN'); END \$\$;"
  ["审核台：版本审核可按低风险签"]="ALTER TABLE kge.content_review DROP CONSTRAINT content_review_version_risk;"
  ["审核台：撤下可不写依据"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.retire_map_version(uuid, text)'::regprocedure); BEGIN IF position('IF p_basis_code IS NULL THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_basis_code IS NULL THEN', 'IF false THEN'); END \$\$;"
  ["审核台：结构性发布一人签字即可"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.publish_map_version(uuid)'::regprocedure); BEGIN IF position('IF v_structural AND v_signers < 2 THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_structural AND v_signers < 2 THEN', 'IF v_structural AND v_signers < 1 THEN'); END \$\$;"
  ["审核台：驳回前的批准仍算数"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.publish_map_version(uuid)'::regprocedure); BEGIN IF position('AND x.decided_at > coalesce(v_last_reject, ''-infinity'')' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND x.decided_at > coalesce(v_last_reject, ''-infinity'')', ''); END \$\$;"
  ["审核台：结构性变更单只需一人"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.map_change_required_signers(text)'::regprocedure); BEGIN IF position('THEN 2 ELSE 1' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'THEN 2 ELSE 1', 'THEN 1 ELSE 1'); END \$\$;"
  ["审核台：变更单签字不比看到的摘要"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.sign_map_change(uuid, text, text)'::regprocedure); BEGIN IF position('IF p_expected_digest IS DISTINCT FROM v_digest THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_expected_digest IS DISTINCT FROM v_digest THEN', 'IF false THEN'); END \$\$;"
  ["staff 登录：不锁定"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_login(text, text, text)'::regprocedure); BEGIN IF position('IF c.locked_until IS NOT NULL AND c.locked_until > v_now THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF c.locked_until IS NOT NULL AND c.locked_until > v_now THEN', 'IF false THEN'); END \$\$;"
  ["staff 登录：6 位码可重放"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_login(text, text, text)'::regprocedure); BEGIN IF position('WHERE s > coalesce(c.totp_last_step, -1) AND' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'WHERE s > coalesce(c.totp_last_step, -1) AND', 'WHERE'); END \$\$;"
  ["staff 登录：不查口令"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_login(text, text, text)'::regprocedure); BEGIN IF position('v_ok := platform.staff_crypt(p_password, c.password_hash) = c.password_hash' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'v_ok := platform.staff_crypt(p_password, c.password_hash) = c.password_hash', 'v_ok := true'); END \$\$;"
  ["staff 登录：不查 6 位码"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_login(text, text, text)'::regprocedure); BEGIN IF position('AND v_hit IS NOT NULL' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND v_hit IS NOT NULL', ''); END \$\$;"
  ["staff 登录：不查账号状态"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_login(text, text, text)'::regprocedure); BEGIN IF position('a.id = c.account_id AND a.kind = ''staff'' AND a.status = ''active''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'a.id = c.account_id AND a.kind = ''staff'' AND a.status = ''active''', 'a.id = c.account_id'); END \$\$;"
  ["staff 登录：失败不计次"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_login(text, text, text)'::regprocedure); BEGIN IF position('ELSE 0 END + 1;' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'ELSE 0 END + 1;', 'ELSE 0 END;'); END \$\$;"
  ["staff 登录：格式错也计次"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_login(text, text, text)'::regprocedure); BEGIN IF position('OR p_code IS NULL OR p_code !~ ''^[0-9]{6}$'' THEN
    RETURN NULL;' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR p_code IS NULL OR p_code !~ ''^[0-9]{6}$'' THEN
    RETURN NULL;', 'OR p_code IS NULL THEN
    RETURN NULL;'); END \$\$;"
  ["staff 会话：不查空闲"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_session_resolve(text)'::regprocedure); BEGIN IF position('AND s.last_seen_at > v_now - interval ''30 minutes''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND s.last_seen_at > v_now - interval ''30 minutes''', ''); END \$\$;"
  ["staff 会话：不查绝对时长"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_session_resolve(text)'::regprocedure); BEGIN IF position('AND s.expires_at > v_now' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND s.expires_at > v_now', ''); END \$\$;"
  ["staff 会话：不查撤销"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_session_resolve(text)'::regprocedure); BEGIN IF position('s.revoked_at IS NULL AND' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 's.revoked_at IS NULL AND', ''); END \$\$;"
  ["staff 会话：不查账号状态"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_session_resolve(text)'::regprocedure); BEGIN IF position('a.id = s.account_id AND a.kind = ''staff'' AND a.status = ''active''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'a.id = s.account_id AND a.kind = ''staff'' AND a.status = ''active''', 'a.id = s.account_id'); END \$\$;"
  ["staff 会话：12 小时改 24 小时"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_login(text, text, text)'::regprocedure); BEGIN IF position('v_now + interval ''12 hours''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'v_now + interval ''12 hours''', 'v_now + interval ''24 hours'''); END \$\$;"
  ["staff 会话：退出无效"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_logout(text)'::regprocedure); BEGIN IF position('AND revoked_at IS NULL;' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND revoked_at IS NULL;', 'AND false;'); END \$\$;"
  ["staff 凭据：重置不撤销会话"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_reset(uuid, text, bytea)'::regprocedure); BEGIN IF position('UPDATE platform.staff_session SET revoked_at = platform.staff_now() WHERE account_id = p_account AND revoked_at IS NULL;' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'UPDATE platform.staff_session SET revoked_at = platform.staff_now() WHERE account_id = p_account AND revoked_at IS NULL;', ''); END \$\$;"
  ["staff 凭据：口令可以很短"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_enroll(uuid, text, text, bytea)'::regprocedure); BEGIN IF position('char_length(p_password) < 12' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'char_length(p_password) < 12', 'char_length(p_password) < 1'); END \$\$;"
  ["staff 凭据：可挂非 staff"]="DROP TRIGGER guard_staff_credential ON platform.staff_credential;"
  ["staff 凭据：签字身份可读"]="GRANT SELECT ON platform.staff_credential TO starbuddy_review;"
  ["staff 会话表：签字身份可读"]="GRANT SELECT ON platform.staff_session TO starbuddy_review;"
  ["staff 登录：BFF 可调用"]="GRANT EXECUTE ON FUNCTION platform.staff_login(text, text, text) TO starbuddy_bff;"
  ["staff 凭据：签字身份可建"]="GRANT EXECUTE ON FUNCTION platform.staff_enroll(uuid, text, text, bytea) TO starbuddy_review;"
  ["staff 6 位码：截断算错"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_totp(bytea, bigint)'::regprocedure); BEGIN IF position('% 1000000' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '% 1000000', '% 999999'); END \$\$;"
  ["staff 登录：失败计次不衰减"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_login(text, text, text)'::regprocedure); BEGIN IF position('c.last_failed_at > v_now - interval ''15 minutes'' THEN c.failed_count ELSE 0 END' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'c.last_failed_at > v_now - interval ''15 minutes'' THEN c.failed_count ELSE 0 END', 'true THEN c.failed_count ELSE 0 END'); END \$\$;"
  ["staff 登录：一账号多会话"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_login(text, text, text)'::regprocedure); BEGIN IF position('UPDATE platform.staff_session SET revoked_at = v_now WHERE account_id = c.account_id AND revoked_at IS NULL;' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'UPDATE platform.staff_session SET revoked_at = v_now WHERE account_id = c.account_id AND revoked_at IS NULL;', ''); END \$\$;"
  ["staff 登录：口令不限 72 字节"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.staff_login(text, text, text)'::regprocedure); BEGIN IF position('octet_length(p_password) NOT BETWEEN 1 AND 72' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'octet_length(p_password) NOT BETWEEN 1 AND 72', 'octet_length(p_password) NOT BETWEEN 1 AND 1000'); END \$\$;"
  ["建档：家长能读学生自述"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.onboarding_view(uuid)'::regprocedure); BEGIN IF position('WHEN ''self'' THEN (SELECT coalesce(jsonb_object_agg(r.field_id, r.value), ''{}'') FROM insight.self_report r
                         WHERE r.student_id = p_student AND r.superseded_at IS NULL AND r.value IS NOT NULL)
      ELSE (SELECT coalesce(jsonb_object_agg(r.field_id, r.value), ''{}'') FROM insight.guardian_report r' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'WHEN ''self'' THEN (SELECT coalesce(jsonb_object_agg(r.field_id, r.value), ''{}'') FROM insight.self_report r
                         WHERE r.student_id = p_student AND r.superseded_at IS NULL AND r.value IS NOT NULL)
      ELSE (SELECT coalesce(jsonb_object_agg(r.field_id, r.value), ''{}'') FROM insight.guardian_report r', 'WHEN ''self'' THEN (SELECT coalesce(jsonb_object_agg(r.field_id, r.value), ''{}'') FROM insight.self_report r
                         WHERE r.student_id = p_student AND r.superseded_at IS NULL AND r.value IS NOT NULL)
      ELSE (SELECT coalesce(jsonb_object_agg(r.field_id, r.value), ''{}'') FROM insight.self_report r'); END \$\$;"
  ["建档：学生能看到家长录的成绩"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.onboarding_view(uuid)'::regprocedure); BEGIN IF position('(v_role = ''guardian'' OR e.entered_by_account_id = v_me)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '(v_role = ''guardian'' OR e.entered_by_account_id = v_me)', 'true'); END \$\$;"
  ["建档：家长能看到别的家长写的观察"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.onboarding_view(uuid)'::regprocedure); BEGIN IF position('AND r.guardian_account_id = v_me AND r.superseded_at IS NULL' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND r.guardian_account_id = v_me AND r.superseded_at IS NULL', 'AND r.superseded_at IS NULL'); END \$\$;"
  ["建档：自述不校验学生本人"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.submit_self_report(uuid, text, jsonb, integer)'::regprocedure); BEGIN IF position('OR NOT platform.is_self_student(p_student) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR NOT platform.is_self_student(p_student) THEN', 'THEN'); END \$\$;"
  ["建档：家长观察不校验绑定"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.submit_guardian_report(uuid, text, jsonb, integer)'::regprocedure); BEGIN IF position('OR NOT platform.is_linked_guardian(p_student) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR NOT platform.is_linked_guardian(p_student) THEN', 'THEN'); END \$\$;"
  ["建档：字段不查白名单"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.submit_self_report(uuid, text, jsonb, integer)'::regprocedure); BEGIN IF position('IF NOT EXISTS (SELECT 1 FROM insight.report_field WHERE field_id = p_field AND respondent = ''self'')
     OR' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NOT EXISTS (SELECT 1 FROM insight.report_field WHERE field_id = p_field AND respondent = ''self'')
     OR', 'IF'); END \$\$;"
  ["建档：改答案覆盖旧行"]="DROP TRIGGER guard_fact_update ON insight.self_report;"
  ["建档：自由文本不限长度"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.valid_text(jsonb)'::regprocedure); BEGIN IF position('BETWEEN 1 AND 200' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'BETWEEN 1 AND 200', 'BETWEEN 1 AND 100000'); END \$\$;"
  ["建档：BFF 可直接读自述"]="GRANT SELECT ON insight.self_report TO starbuddy_bff; CREATE POLICY m_sr ON insight.self_report FOR SELECT TO starbuddy_bff USING (true);"
  ["建档：报表身份可读进度明细"]="GRANT SELECT ON insight.onboarding_progress TO starbuddy_report; CREATE POLICY m_op ON insight.onboarding_progress FOR SELECT TO starbuddy_report USING (true);"
  ["建档：别家家长能改教材版本"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.set_subject_textbook(uuid, platform.subject, text)'::regprocedure); BEGIN IF position('ELSIF platform.is_linked_guardian(p_student) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'ELSIF platform.is_linked_guardian(p_student) THEN', 'ELSIF true THEN'); END \$\$;"
  ["建档：学生可录排名区间"]="ALTER TABLE insight.exam_record DROP CONSTRAINT exam_record_rank_guardian;"
  ["建档：解除绑定的家长仍算已绑定"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.is_linked_guardian(uuid)'::regprocedure); BEGIN IF position('l.status = ''active''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'l.status = ''active''', 'true'); END \$\$;"
  ["建档：学生能看到家长填的教材版本"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.onboarding_view(uuid)'::regprocedure); BEGIN IF position('AND t.updated_by = v_me' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND t.updated_by = v_me', ''); END \$\$;"
  ["建档：教材版本两边共用一行"]="ALTER TABLE platform.student_subject_textbook DROP CONSTRAINT student_subject_textbook_pkey; ALTER TABLE platform.student_subject_textbook ADD PRIMARY KEY (student_id, subject); DO \$\$ DECLARE d text := pg_get_functiondef('platform.set_subject_textbook(uuid, platform.subject, text)'::regprocedure); BEGIN IF position('ON CONFLICT (student_id, subject, updated_by) DO UPDATE
     SET textbook_version = EXCLUDED.textbook_version, source_type = EXCLUDED.source_type, updated_at = EXCLUDED.updated_at;' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'ON CONFLICT (student_id, subject, updated_by) DO UPDATE
     SET textbook_version = EXCLUDED.textbook_version, source_type = EXCLUDED.source_type, updated_at = EXCLUDED.updated_at;', 'ON CONFLICT (student_id, subject) DO UPDATE
     SET textbook_version = EXCLUDED.textbook_version, source_type = EXCLUDED.source_type, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;'); END \$\$;"
  ["建档：统计不设人数门槛"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.onboarding_stats(timestamp with time zone, timestamp with time zone)'::regprocedure); BEGIN IF position('CASE WHEN g.n0 >= 5 THEN g.n1 END' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'CASE WHEN g.n0 >= 5 THEN g.n1 END', 'g.n1'); END \$\$;"
  ["建档：统计窗口可任意收窄"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.onboarding_stats(timestamp with time zone, timestamp with time zone)'::regprocedure); BEGIN IF position('p_to - p_from < interval ''1 day''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'p_to - p_from < interval ''1 day''', 'false'); END \$\$;"
  ["建档：考试记录不限量"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.submit_exam_record(uuid, platform.subject, text, date, numeric, numeric, text, text, text)'::regprocedure); BEGIN IF position('>= 50 THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '>= 50 THEN', '>= 5000 THEN'); END \$\$;"
  ["建档：学生可录难度说明"]="ALTER TABLE insight.exam_record DROP CONSTRAINT exam_record_difficulty_guardian;"
  ["建档：步骤名不查白名单"]="ALTER TABLE insight.onboarding_progress DROP CONSTRAINT onboarding_progress_step_check;"
  ["建档：考试来源写死为客观记录"]="ALTER TABLE insight.exam_record DROP CONSTRAINT exam_record_source_is_entrant; ALTER TABLE insight.exam_record ALTER COLUMN source_type SET DEFAULT 'objective'; DO \$\$ DECLARE d text := pg_get_functiondef('insight.submit_exam_record(uuid, platform.subject, text, date, numeric, numeric, text, text, text)'::regprocedure); BEGIN IF position('v_role::insight.source_type)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'v_role::insight.source_type)', '''objective'')'); END \$\$;"
  ["建档：进度可改"]="DROP TRIGGER reject_progress_change ON insight.onboarding_progress;"
  ["审核台：签字身份可读审核记录"]="GRANT SELECT ON kge.content_review TO starbuddy_review; CREATE POLICY cr_rev ON kge.content_review FOR SELECT TO starbuddy_review USING (true);"
  ["证据补列：来源类型不核对"]="ALTER TABLE platform.evidence_event DROP CONSTRAINT evidence_event_source_type;"
  ["证据补列：交互信号可带作答情境"]="ALTER TABLE platform.evidence_event DROP CONSTRAINT evidence_event_kind_applies;"
  ["证据补列：提示后可记独立"]="ALTER TABLE platform.attempt DROP CONSTRAINT attempt_hinted_kind;"
  ["证据补列：地图版本不限学科"]="ALTER TABLE platform.evidence_event DROP CONSTRAINT evidence_event_map_version_fk;"
  ["证据补列：作答可记学生自述"]="ALTER TABLE platform.attempt DROP CONSTRAINT attempt_source_type_check;"
  ["证据补列：证据等级可取 D"]="ALTER TABLE platform.evidence_event DROP CONSTRAINT evidence_event_evidence_level_check;"
  ["证据补列：拍照可记 A"]="ALTER TABLE platform.evidence_event DROP CONSTRAINT evidence_event_photo_level; ALTER TABLE platform.attempt DROP CONSTRAINT attempt_photo_level;"
  ["证据补列：键盘可带识别转写"]="ALTER TABLE platform.evidence_event DROP CONSTRAINT evidence_event_keypad_kind;"
  ["证据补列：作答与证据可不一致"]="DROP TRIGGER check_attempt_attributes ON platform.attempt;"
  ["重放封存：可以改"]="DROP TRIGGER reject_replay_seal_change ON platform.replay_seal; GRANT UPDATE ON platform.replay_seal TO starbuddy_learning;"
  ["重放封存：学习服务可以解封"]="GRANT DELETE ON platform.replay_seal TO starbuddy_learning; CREATE POLICY rs_del ON platform.replay_seal FOR DELETE TO starbuddy_learning USING (true);"
  ["重放封存：可以清空"]="DROP TRIGGER reject_replay_seal_truncate ON platform.replay_seal;"
  ["重放封存：BFF 可读"]="GRANT SELECT ON platform.replay_seal TO starbuddy_bff; CREATE POLICY rs_bff ON platform.replay_seal FOR SELECT TO starbuddy_bff USING (true);"
  ["重放封存：BFF 可直接封存"]="GRANT INSERT ON platform.replay_seal TO starbuddy_bff; CREATE POLICY rs_bff_ins ON platform.replay_seal FOR INSERT TO starbuddy_bff WITH CHECK (true);"
  ["重放封存：不限方法"]="ALTER TABLE platform.replay_seal DROP CONSTRAINT replay_seal_method_check;"
  ["学习服务可以自己结案"]="GRANT UPDATE (status, resolved_at, resolved_by_account, resolution_code) ON platform.review_task TO starbuddy_learning; CREATE POLICY rt_upd ON platform.review_task FOR UPDATE TO starbuddy_learning USING (true) WITH CHECK (true);"
  ["学习服务可以插入已结案任务"]="DROP POLICY review_service_open ON platform.review_task; CREATE POLICY review_service_open ON platform.review_task FOR INSERT TO starbuddy_learning WITH CHECK (true);"
  ["结案不校验教研身份"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.review_current_staff()'::regprocedure); BEGIN IF position('AND a.kind = ''staff''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND a.kind = ''staff''', ''); END \$\$;"
  ["更正放行不看结案人身份"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.check_supersede_target()'::regprocedure); BEGIN IF position('AND a.kind = ''staff''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND a.kind = ''staff''', ''); END \$\$;"
  ["插入时可以是已被取代"]="DROP TRIGGER guard_inference_insert ON platform.grade_result; DROP TRIGGER guard_inference_insert ON platform.mastery_estimate; DROP TRIGGER guard_inference_insert ON platform.error_attribution;"
  ["更正可以成环"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.check_supersede_target()'::regprocedure); BEGIN IF position('WHERE n.id = NEW.superseded_by AND n.superseded_by IS NULL
                     AND n.student_id = OLD.student_id AND n.subject = OLD.subject
                     AND n.attempt_id' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'WHERE n.id = NEW.superseded_by AND n.superseded_by IS NULL
                     AND n.student_id = OLD.student_id AND n.subject = OLD.subject
                     AND n.attempt_id', 'WHERE n.id = NEW.superseded_by
                     AND n.student_id = OLD.student_id AND n.subject = OLD.subject
                     AND n.attempt_id'); END \$\$;"
  ["判断模板审核只靠触发器之外的机制"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.claim_guard()'::regprocedure); BEGIN IF position('IF NOT FOUND OR NOT (v_tpl.status = ''approved'' OR (v_moving_down AND v_tpl.status = ''retired'')) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NOT FOUND OR NOT (v_tpl.status = ''approved'' OR (v_moving_down AND v_tpl.status = ''retired'')) THEN', 'IF NOT FOUND THEN'); END \$\$;"
  ["前端能看到退役模板的判断"]="DROP POLICY template_read ON insight.claim_template; CREATE POLICY template_read ON insight.claim_template FOR SELECT TO starbuddy_learning, starbuddy_bff USING (status IN ('approved', 'retired'));"
  ["判断可见范围不受模板上限"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.claim_guard()'::regprocedure); BEGIN IF position('IF NOT (NEW.visibility <@ v_tpl.max_visibility) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NOT (NEW.visibility <@ v_tpl.max_visibility) THEN', 'IF false THEN'); END \$\$;"
  ["终态判断可以修改"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.claim_guard()'::regprocedure); BEGIN IF position('IF TG_OP = ''UPDATE'' AND OLD.status IN (''refuted'', ''withdrawn'') THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF TG_OP = ''UPDATE'' AND OLD.status IN (''refuted'', ''withdrawn'') THEN', 'IF false THEN'); END \$\$;"
  ["判断状态流转不校验"]="CREATE OR REPLACE FUNCTION insight.change_allowed(p_from insight.claim_status, p_to insight.claim_status, p_reason text) RETURNS boolean LANGUAGE sql IMMUTABLE AS \$\$ SELECT true \$\$;"
  ["改可见范围不需要专门原因"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.claim_guard()'::regprocedure); BEGIN IF position('AND NEW.change_reason <> ''visibility_changed'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND NEW.change_reason <> ''visibility_changed'' THEN', 'AND false THEN'); END \$\$;"
  ["续期不受模板最长有效期"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.claim_guard()'::regprocedure); BEGIN IF position('AND NEW.expires_at > now() + v_tpl.max_ttl THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND NEW.expires_at > now() + v_tpl.max_ttl THEN', 'AND false THEN'); END \$\$;"
  ["创建时间可以伪造"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.claim_guard()'::regprocedure); BEGIN IF position('NEW.created_at := now();' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'NEW.created_at := now();', 'NULL;'); END \$\$;"
  ["判断依据不校验学生"]="CREATE OR REPLACE FUNCTION insight.basis_belongs(p_kind insight.basis_kind, p_id uuid, p_student uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp AS \$\$ SELECT true \$\$;"
  ["节点推断可以不引用依据"]="ALTER TABLE insight.claim DROP CONSTRAINT claim_inferred_has_basis;"
  ["判断 value 不限大小"]="ALTER TABLE insight.claim DROP CONSTRAINT claim_value_small;"
  ["推断判断可以不带证据"]="ALTER TABLE insight.claim DROP CONSTRAINT claim_inferred_has_evidence;"
  ["判断可以不设到期"]="ALTER TABLE insight.claim ALTER COLUMN expires_at DROP NOT NULL; ALTER TABLE insight.claim_history ALTER COLUMN expires_at DROP NOT NULL;"
  ["洞察服务可以自己写历史"]="GRANT INSERT ON insight.claim_history TO starbuddy_insight; CREATE POLICY h ON insight.claim_history FOR INSERT TO starbuddy_insight WITH CHECK (true);"
  ["判断历史可以修改"]="DROP TRIGGER claim_history_guard ON insight.claim_history;"
  ["历史原因不受白名单约束"]="ALTER TABLE insight.claim_history DROP CONSTRAINT history_reason_allowed;"
  ["新建判断不写历史"]="DROP TRIGGER claim_log ON insight.claim; CREATE TRIGGER claim_log AFTER UPDATE ON insight.claim FOR EACH ROW EXECUTE FUNCTION insight.claim_log();"
  ["不改状态的修改不留痕"]="DROP TRIGGER claim_log ON insight.claim; CREATE TRIGGER claim_log_i AFTER INSERT ON insight.claim FOR EACH ROW EXECUTE FUNCTION insight.claim_log(); CREATE TRIGGER claim_log_u AFTER UPDATE ON insight.claim FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION insight.claim_log();"
  ["学科服务可以写判断"]="GRANT INSERT ON insight.claim TO starbuddy_learning; CREATE POLICY l ON insight.claim FOR INSERT TO starbuddy_learning WITH CHECK (true);"
  ["前端能看到推翻与撤回的判断"]="DROP POLICY claim_front_read ON insight.claim; CREATE POLICY claim_front_read ON insight.claim FOR SELECT TO starbuddy_bff USING (expires_at > now() AND EXISTS (SELECT 1 FROM insight.claim_template t WHERE t.template_key = claim.template_key AND t.version = claim.template_version) AND ((platform.is_self_student(student_id) AND 'student' = ANY (visibility)) OR (platform.is_linked_guardian(student_id) AND 'guardian' = ANY (visibility))));"
  ["前端能看到已过期的判断"]="DROP POLICY claim_front_read ON insight.claim; CREATE POLICY claim_front_read ON insight.claim FOR SELECT TO starbuddy_bff USING (status IN ('hypothesis', 'established', 'to_verify') AND EXISTS (SELECT 1 FROM insight.claim_template t WHERE t.template_key = claim.template_key AND t.version = claim.template_version) AND ((platform.is_self_student(student_id) AND 'student' = ANY (visibility)) OR (platform.is_linked_guardian(student_id) AND 'guardian' = ANY (visibility))));"
  ["家长能看到仅学生可见的判断"]="DROP POLICY claim_front_read ON insight.claim; CREATE POLICY claim_front_read ON insight.claim FOR SELECT TO starbuddy_bff USING (status IN ('hypothesis', 'established', 'to_verify') AND expires_at > now() AND platform.can_read_student(student_id));"
  ["删除档案不删判断"]="ALTER TABLE insight.claim DROP CONSTRAINT claim_student_id_fkey;"
  ["学生档案对所有 BFF 请求可读"]="DROP POLICY student_profile_read ON platform.student_profile; CREATE POLICY student_profile_read ON platform.student_profile FOR SELECT TO starbuddy_bff USING (true);"
  ["授权改成按手机号关联"]="CREATE OR REPLACE FUNCTION platform.is_linked_guardian(p_student uuid) RETURNS boolean
     LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp AS \$\$
     SELECT EXISTS (SELECT 1 FROM platform.guardian_student_link l WHERE l.student_id = p_student AND l.status = 'active'
                     AND l.guardian_account_id = platform.current_account_id())
         OR EXISTS (SELECT 1 FROM platform.student_profile s JOIN platform.account_contact c1 ON c1.account_id = s.account_id
                    JOIN platform.account_contact c2 ON c2.phone_e164 = c1.phone_e164
                    WHERE s.id = p_student AND c2.account_id = platform.current_account_id()) \$\$;"
  ["学生可以写掌握度"]="GRANT INSERT, UPDATE ON platform.mastery_estimate TO starbuddy_bff;
     CREATE POLICY mastery_self_write ON platform.mastery_estimate FOR ALL TO starbuddy_bff
       USING (platform.is_self_student(student_id)) WITH CHECK (platform.is_self_student(student_id));"
  ["学生可以读家长自述"]="CREATE POLICY greport_student ON platform.guardian_report FOR SELECT TO starbuddy_bff USING (platform.is_self_student(student_id));"
  ["解除绑定后仍可访问"]="CREATE OR REPLACE FUNCTION platform.is_linked_guardian(p_student uuid) RETURNS boolean
     LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp AS \$\$
     SELECT EXISTS (SELECT 1 FROM platform.guardian_student_link l WHERE l.student_id = p_student
                     AND l.guardian_account_id = platform.current_account_id()) \$\$;"
  ["学习服务可以读联系方式"]="GRANT SELECT ON platform.account_contact TO starbuddy_learning; CREATE POLICY contact_service ON platform.account_contact FOR SELECT TO starbuddy_learning USING (true);"
  ["写入幂等表成功后仍可修改"]="DROP TRIGGER guard_ingest_request ON platform.ingest_request;"
  ["写入幂等表的指纹可以改"]="GRANT UPDATE (request_fingerprint) ON platform.ingest_request TO starbuddy_learning;"
  ["BFF 可以读写入幂等表"]="GRANT SELECT ON platform.ingest_request TO starbuddy_bff; CREATE POLICY ingest_bff ON platform.ingest_request FOR SELECT TO starbuddy_bff USING (true);"
  ["证据登记可以修改"]="GRANT UPDATE ON platform.evidence_registry TO starbuddy_learning;"
  ["证据 ID 不再全局唯一"]="ALTER TABLE platform.evidence_registry DROP CONSTRAINT evidence_registry_pkey;"
  ["证据 payload 不校验"]="ALTER TABLE platform.evidence_event DROP CONSTRAINT evidence_payload_shape;"
  ["总分可以超过满分"]="ALTER TABLE platform.grade_result DROP CONSTRAINT grade_total_le_max;"
  ["主观维度可以高置信"]="ALTER TABLE platform.grade_dimension DROP CONSTRAINT dim_subjective_low_conf;"
  ["主观维度不要求父判分复核"]="DROP TRIGGER grade_dimension_requires_review ON platform.grade_dimension;"
  ["推断可以不带证据"]="ALTER TABLE platform.error_attribution DROP CONSTRAINT error_attribution_evidence_ids_check;"
  ["BFF 可以读全部手机号"]="GRANT SELECT ON platform.account_contact TO starbuddy_bff; CREATE POLICY c ON platform.account_contact FOR SELECT TO starbuddy_bff USING (true);"
  ["BFF 可以直接写联系方式"]="GRANT INSERT ON platform.account_contact TO starbuddy_bff; CREATE POLICY c ON platform.account_contact FOR INSERT TO starbuddy_bff WITH CHECK (true);"
  ["BFF 可以直接建账号"]="GRANT INSERT ON platform.account TO starbuddy_bff; CREATE POLICY a ON platform.account FOR INSERT TO starbuddy_bff WITH CHECK (true);"
  ["任何账号都算家长"]="CREATE OR REPLACE FUNCTION platform.is_active_guardian() RETURNS boolean
     LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp AS \$\$
     SELECT platform.current_account_id() IS NOT NULL \$\$;"
  ["BFF 可以直接建学生档案"]="GRANT INSERT ON platform.student_profile TO starbuddy_bff; CREATE POLICY p ON platform.student_profile FOR INSERT TO starbuddy_bff WITH CHECK (true);"
  ["BFF 可以直接建家庭"]="GRANT INSERT ON platform.household TO starbuddy_bff; CREATE POLICY h ON platform.household FOR INSERT TO starbuddy_bff WITH CHECK (true);"
  ["家长可以直接插入绑定"]="GRANT INSERT ON platform.guardian_student_link TO starbuddy_bff; CREATE POLICY l ON platform.guardian_student_link FOR INSERT TO starbuddy_bff WITH CHECK (guardian_account_id = platform.current_account_id());"
  ["解除绑定不再作废邀请、不再锁定 revoked_at"]="DROP TRIGGER guard_link_update ON platform.guardian_student_link; GRANT UPDATE (revoked_at) ON platform.guardian_student_link TO starbuddy_bff;"
  ["禁用账号仍可读"]="CREATE OR REPLACE FUNCTION platform.is_self_student(p_student uuid) RETURNS boolean
     LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp AS \$\$
     SELECT EXISTS (SELECT 1 FROM platform.student_profile s WHERE s.id = p_student AND s.account_id = platform.current_account_id()) \$\$;"
  ["更正不再单向"]="DROP TRIGGER guard_supersede ON platform.skill_observation; DROP TRIGGER guard_supersede ON platform.mastery_estimate; DROP TRIGGER guard_supersede ON platform.grade_result;"
  ["更正不校验目标"]="DROP TRIGGER check_supersede_target ON platform.skill_observation; DROP TRIGGER check_supersede_target ON platform.grade_result;"
  ["同意记录任意写"]="DROP POLICY consent_write ON platform.consent_record; CREATE POLICY consent_write ON platform.consent_record FOR INSERT TO starbuddy_bff WITH CHECK (true);"
  ["同意记录全表可读"]="DROP POLICY consent_read ON platform.consent_record; CREATE POLICY consent_read ON platform.consent_record FOR SELECT TO starbuddy_bff USING (true);"
  ["选科任意写"]="GRANT INSERT ON platform.subject_enrollment TO starbuddy_bff; CREATE POLICY enrollment_write ON platform.subject_enrollment FOR INSERT TO starbuddy_bff WITH CHECK (true);"
  ["选科全表可读"]="DROP POLICY enrollment_read ON platform.subject_enrollment; CREATE POLICY enrollment_read ON platform.subject_enrollment FOR SELECT TO starbuddy_bff USING (true);"
  ["任意解除绑定"]="DROP POLICY link_revoke ON platform.guardian_student_link; CREATE POLICY link_revoke ON platform.guardian_student_link FOR UPDATE TO starbuddy_bff USING (true) WITH CHECK (true);"
  ["绑定全表可读"]="DROP POLICY link_read ON platform.guardian_student_link; CREATE POLICY link_read ON platform.guardian_student_link FOR SELECT TO starbuddy_bff USING (true);"
  ["账号全表可读"]="DROP POLICY account_self_read ON platform.account; CREATE POLICY account_self_read ON platform.account FOR SELECT TO starbuddy_bff USING (true);"
  ["未发布课程可见"]="DROP POLICY cv_public_read ON platform.curriculum_version; CREATE POLICY cv_public_read ON platform.curriculum_version FOR SELECT TO starbuddy_bff USING (true);"
  ["未准入题目可见"]="DROP POLICY item_read ON platform.item; CREATE POLICY item_read ON platform.item FOR SELECT TO starbuddy_bff USING (true);"
  # B17（0082，specs/b17-guardian-evidence-scope）：BFF 不再读证据与推断判分 6 张表；原来的“改成全表可读”变异在授权收回后不再有意义，
  # 改为“授权 + 放行”。由 20_rls_household 的 42501 断言与“BFF 没有读权限与策略”断言发现。DBMUT_FILTER=证据收回 只跑这一组
  ["证据收回：证据恢复原策略"]="GRANT SELECT ON platform.evidence_event TO starbuddy_bff; CREATE POLICY evidence_read ON platform.evidence_event FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["证据收回：证据列级授权给 BFF"]="GRANT SELECT (evidence_id, student_id, kind) ON platform.evidence_event TO starbuddy_bff; CREATE POLICY evidence_read ON platform.evidence_event FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["证据收回：只加策略不授权"]="CREATE POLICY evidence_read ON platform.evidence_event FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["证据收回：作答全表可读"]="GRANT SELECT ON platform.attempt TO starbuddy_bff; CREATE POLICY attempt_read ON platform.attempt FOR SELECT TO starbuddy_bff USING (true);"
  ["证据收回：观测全表可读"]="GRANT SELECT ON platform.skill_observation TO starbuddy_bff; CREATE POLICY obs_read ON platform.skill_observation FOR SELECT TO starbuddy_bff USING (true);"
  ["证据收回：错因全表可读"]="GRANT SELECT ON platform.error_attribution TO starbuddy_bff; CREATE POLICY attr_read ON platform.error_attribution FOR SELECT TO starbuddy_bff USING (true);"
  ["证据收回：判分全表可读"]="GRANT SELECT ON platform.grade_result TO starbuddy_bff; CREATE POLICY grade_read ON platform.grade_result FOR SELECT TO starbuddy_bff USING (true);"
  ["证据收回：判分维度全表可读"]="GRANT SELECT ON platform.grade_dimension TO starbuddy_bff; CREATE POLICY dim_read ON platform.grade_dimension FOR SELECT TO starbuddy_bff USING (true);"
  ["证据收回：洞察服务失去证据读权限"]="REVOKE SELECT ON platform.evidence_event FROM starbuddy_insight;"
  ["家长自述任意删除"]="DROP POLICY greport_delete ON platform.guardian_report; CREATE POLICY greport_delete ON platform.guardian_report FOR DELETE TO starbuddy_bff USING (true);"
  ["家长自述别的家长可读"]="DROP POLICY greport_own ON platform.guardian_report; CREATE POLICY greport_own ON platform.guardian_report FOR SELECT TO starbuddy_bff USING (platform.is_linked_guardian(student_id));"
  ["学习服务可以改掌握状态"]="GRANT UPDATE (state) ON platform.mastery_estimate TO starbuddy_learning;"
  ["学习服务可以改复核标记"]="GRANT UPDATE (human_review_required, review_reasons) ON platform.grade_result TO starbuddy_learning;"
  ["学习服务可以改证据"]="GRANT UPDATE (payload, admission) ON platform.evidence_event TO starbuddy_learning;"
  ["BFF 可以写观测与错因"]="GRANT INSERT ON platform.skill_observation, platform.error_attribution TO starbuddy_bff; CREATE POLICY x ON platform.skill_observation FOR INSERT TO starbuddy_bff WITH CHECK (true); CREATE POLICY y ON platform.error_attribution FOR INSERT TO starbuddy_bff WITH CHECK (true);"
  ["BFF 可以读复核队列"]="GRANT SELECT ON platform.review_task TO starbuddy_bff; CREATE POLICY r ON platform.review_task FOR SELECT TO starbuddy_bff USING (true);"
  ["兑换不校验过期"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.redeem_guardian_invite(text)'::regprocedure); BEGIN IF position('OR v_invite.expires_at <= now()' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR v_invite.expires_at <= now()', ''); END \$\$;"
  ["兑换不校验签发人是否仍有权限"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.redeem_guardian_invite(text)'::regprocedure); BEGIN IF position('OR NOT (' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR NOT (', 'OR false AND NOT ('); END \$\$;"
  ["签发人可以兑换自己的邀请"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.redeem_guardian_invite(text)'::regprocedure); BEGIN IF position('OR v_invite.created_by_account = v_me' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR v_invite.created_by_account = v_me', ''); END \$\$;"
  ["create_student 不检查家庭创建者"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.create_student(uuid, smallint, text, text, date)'::regprocedure); BEGIN IF position('ELSIF NOT EXISTS' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'ELSIF NOT EXISTS', 'ELSIF false AND NOT EXISTS'); END \$\$;"
  ["邀请有效期不设上限"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.create_guardian_invite(uuid, interval)'::regprocedure); BEGIN IF position('OR p_ttl > interval ''7 days''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR p_ttl > interval ''7 days''', ''); END \$\$;"
  ["needs_review 约束删除"]="ALTER TABLE platform.grade_result DROP CONSTRAINT grade_needs_review;"
  ["验证器原因码约束删除"]="ALTER TABLE platform.grade_result DROP CONSTRAINT grade_verifier_boundary;"
  ["原因码不限取值"]="ALTER TABLE platform.grade_result DROP CONSTRAINT grade_reason_codes_known;"
  ["同一能力点可有多条当前掌握度"]="DROP INDEX platform.mastery_estimate_current_uq;"
  ["证据加 DEFAULT 分区"]="CREATE TABLE platform.evidence_event_default PARTITION OF platform.evidence_event DEFAULT;"
  ["对象存储引用不限格式"]="ALTER TABLE platform.evidence_event DROP CONSTRAINT evidence_event_media_ref_check;"
  ["分区授权给 BFF"]="GRANT SELECT ON platform.evidence_event_202610 TO starbuddy_bff;"
  ["预留不校验学生本人"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('IF p_student IS NULL OR NOT platform.is_self_student(p_student) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_student IS NULL OR NOT platform.is_self_student(p_student) THEN', 'IF false THEN'); END \$\$;"
  ["复看不看时间窗口"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('AND x.finished_at > v_now - rt.dedup_window' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND x.finished_at > v_now - rt.dedup_window', ''); END \$\$;"
  ["去重键不含学生"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('p_student::text || ''|'' || ' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'p_student::text || ''|'' || ', ''); END \$\$;"
  ["重复结算不幂等"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_settle(uuid, numeric)'::regprocedure); BEGIN IF position('IF r.state = ''settled'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF r.state = ''settled'' THEN', 'IF false THEN'); END \$\$;"
  ["额度不足也能预留"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('e.granted + e.fair_use_margin - e.reserved - e.settled >= p_quantity THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'e.granted + e.fair_use_margin - e.reserved - e.settled >= p_quantity THEN', 'true THEN'); END \$\$;"
  ["key 不校验格式"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('IF p_key IS NULL OR p_key !~' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_key IS NULL OR p_key !~', 'IF p_key IS NULL AND p_key !~'); END \$\$;"
  ["续期不应用降级"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_renew_due(integer)'::regprocedure); BEGIN IF position('tier = coalesce(s.next_tier, s.tier)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'tier = coalesce(s.next_tier, s.tier)', 'tier = s.tier'); END \$\$;"
  ["写入后不核对本桶"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_check_entitlement(uuid)'::regprocedure); BEGIN IF position('IF e.granted <> v_granted' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF e.granted <> v_granted', 'IF false AND e.granted <> v_granted'); END \$\$;"
  ["选科不校验上限"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.enroll_subject(uuid, platform.subject)'::regprocedure); BEGIN IF position('IF v_active >= v_max THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_active >= v_max THEN', 'IF false THEN'); END \$\$;"
  ["选科不校验授权"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.enroll_subject(uuid, platform.subject)'::regprocedure); BEGIN IF position('IF p_student IS NULL OR p_subject IS NULL OR NOT platform.can_read_student(p_student) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_student IS NULL OR p_subject IS NULL OR NOT platform.can_read_student(p_student) THEN', 'IF false THEN'); END \$\$;"
  ["暂停选科不校验授权"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.pause_subject(uuid, platform.subject)'::regprocedure); BEGIN IF position('IF p_student IS NULL OR p_subject IS NULL OR NOT platform.can_read_student(p_student) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_student IS NULL OR p_subject IS NULL OR NOT platform.can_read_student(p_student) THEN', 'IF false THEN'); END \$\$;"
  ["BFF 可以调用过期任务"]="GRANT EXECUTE ON FUNCTION platform.meter_expire_due(integer) TO starbuddy_bff;"
  ["学习服务可以预留"]="GRANT EXECUTE ON FUNCTION platform.meter_reserve(uuid, text, text, text, numeric, text, text) TO starbuddy_learning;"
  ["函数属主可以改公平使用余量"]="GRANT UPDATE (fair_use_margin) ON platform.entitlement TO starbuddy_authz;"
  ["计量函数不固定 search_path"]="ALTER FUNCTION platform.meter_settle(uuid, numeric) RESET search_path;"
  ["结算释放不校验学生本人"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_authorize_usage(uuid)'::regprocedure); BEGIN IF position('IF v_student IS NULL OR NOT platform.is_self_student(v_student) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_student IS NULL OR NOT platform.is_self_student(v_student) THEN', 'IF v_student IS NULL THEN'); END \$\$;"
  ["开通不校验家长"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_open_subscription(uuid, text)'::regprocedure); BEGIN IF position('IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN', 'IF false THEN'); END \$\$;"
  ["试点不校验名单"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_open_subscription(uuid, text)'::regprocedure); BEGIN IF position('IF p_source = ''pilot_virtual'' AND NOT EXISTS (' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_source = ''pilot_virtual'' AND NOT EXISTS (', 'IF false AND NOT EXISTS ('); END \$\$;"
  ["试点档位不固定"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_open_subscription(uuid, text)'::regprocedure); BEGIN IF position('CASE WHEN p_source = ''trial'' THEN ''basic'' ELSE ''pro'' END' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'CASE WHEN p_source = ''trial'' THEN ''basic'' ELSE ''pro'' END', '''max'''); END \$\$;"
  ["同 key 不比请求指纹"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_same_key(platform.usage_reservation, uuid, text, text, text, text)'::regprocedure); BEGIN IF position(' OR r.request_fingerprint <> p_fingerprint' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, ' OR r.request_fingerprint <> p_fingerprint', ''); END \$\$;"
  ["同 key 不比学生"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_same_key(platform.usage_reservation, uuid, text, text, text, text)'::regprocedure); BEGIN IF position('r.student_id <> p_student OR ' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'r.student_id <> p_student OR ', ''); END \$\$;"
  ["同 key 不比内容指纹"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_same_key(platform.usage_reservation, uuid, text, text, text, text)'::regprocedure); BEGIN IF position(' OR r.content_fingerprint IS DISTINCT FROM p_content_fingerprint' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, ' OR r.content_fingerprint IS DISTINCT FROM p_content_fingerprint', ''); END \$\$;"
  ["复看不看处理中的首次"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('AND x.expires_at > v_now) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND x.expires_at > v_now) THEN', 'AND false) THEN'); END \$\$;"
  ["资源与方法不校验对应"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'::regprocedure); BEGIN IF position('IF p_source_method IS NULL OR NOT platform.meter_method_allowed(p_resource, p_source_method) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_source_method IS NULL OR NOT platform.meter_method_allowed(p_resource, p_source_method) THEN', 'IF false THEN'); END \$\$;"
  ["过期后仍可结算"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_settle(uuid, numeric)'::regprocedure); BEGIN IF position('IF r.expires_at <= v_now THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF r.expires_at <= v_now THEN', 'IF false THEN'); END \$\$;"
  ["重复释放不幂等"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_release(uuid, text)'::regprocedure); BEGIN IF position('IF r.state = ''released'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF r.state = ''released'' THEN', 'IF false THEN'); END \$\$;"
  ["续期降级不暂停超额科目"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.meter_apply_subject_limits(uuid, text, platform.plan_tier)'::regprocedure); BEGIN IF position('UPDATE platform.subject_enrollment SET status = ''paused''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'UPDATE platform.subject_enrollment SET status = ''paused''', 'UPDATE platform.subject_enrollment SET status = status'); END \$\$;"
  ["选科不校验学科已上线"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.enroll_subject(uuid, platform.subject)'::regprocedure); BEGIN IF position('OR NOT EXISTS (SELECT 1 FROM platform.curriculum_version WHERE subject = p_subject AND status = ''published'') THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR NOT EXISTS (SELECT 1 FROM platform.curriculum_version WHERE subject = p_subject AND status = ''published'') THEN', ' THEN'); END \$\$;"
  ["BFF 可以读流水来源 key"]="GRANT SELECT (source_idempotency_key) ON platform.usage_ledger TO starbuddy_bff;"
  ["BFF 可以读试点名单"]="GRANT SELECT ON platform.pilot_household TO starbuddy_bff; CREATE POLICY pilot_bff ON platform.pilot_household FOR SELECT TO starbuddy_bff USING (true);"
  ["攻击面：新表不开 RLS"]="CREATE TABLE platform.pentest_open (student_id uuid NOT NULL); GRANT SELECT ON platform.pentest_open TO starbuddy_bff; INSERT INTO platform.pentest_open VALUES ('c1000000-0000-4000-8000-0000000000c1'), ('c2000000-0000-4000-8000-0000000000c2');"
  ["攻击面：新表开了 RLS 却没有策略"]="CREATE TABLE platform.pentest_nopolicy (student_id uuid NOT NULL); ALTER TABLE platform.pentest_nopolicy ENABLE ROW LEVEL SECURITY; ALTER TABLE platform.pentest_nopolicy FORCE ROW LEVEL SECURITY; GRANT SELECT ON platform.pentest_nopolicy TO starbuddy_bff; INSERT INTO platform.pentest_nopolicy VALUES ('c1000000-0000-4000-8000-0000000000c1'), ('c2000000-0000-4000-8000-0000000000c2');"
  ["攻击面：新分区授权给 BFF"]="SET TIME ZONE 'UTC'; SELECT platform.ensure_monthly_partitions('platform.evidence_event', DATE '2028-01-01', 1); GRANT SELECT ON platform.evidence_event_202801 TO starbuddy_bff;"
  ["攻击面：SECURITY DEFINER 函数不固定 pg_temp"]="CREATE FUNCTION platform.pentest_definer() RETURNS integer LANGUAGE sql SECURITY DEFINER SET search_path = platform AS \$\$ SELECT 1 \$\$; ALTER FUNCTION platform.pentest_definer() OWNER TO starbuddy_authz; REVOKE EXECUTE ON FUNCTION platform.pentest_definer() FROM PUBLIC;"
  ["攻击面：计量函数对 PUBLIC 开放"]="GRANT EXECUTE ON FUNCTION platform.meter_reserve(uuid, text, text, text, numeric, text, text) TO PUBLIC;"
  ["攻击面：BFF 多了一条 USING (true) 策略"]="CREATE POLICY pentest_open ON platform.mastery_estimate FOR SELECT TO starbuddy_bff USING (true);"
  ["攻击面：BFF 能在 platform 上建对象"]="GRANT CREATE ON SCHEMA platform TO starbuddy_bff;"
  ["攻击面：默认授权给 BFF"]="ALTER DEFAULT PRIVILEGES IN SCHEMA platform GRANT SELECT ON TABLES TO starbuddy_bff;"
  ["攻击面：维度表对 BFF 全开"]="GRANT SELECT ON platform.grade_dimension TO starbuddy_bff; CREATE POLICY dim_read ON platform.grade_dimension FOR SELECT TO starbuddy_bff USING (true);"
  ["攻击面：账号表对登录用户全开"]="CREATE POLICY pentest_account ON platform.account FOR SELECT TO starbuddy_bff USING (platform.current_account_id() IS NOT NULL);"
  ["攻击面：家庭表对登录用户全开"]="CREATE POLICY pentest_household ON platform.household FOR SELECT TO starbuddy_bff USING (platform.current_account_id() IS NOT NULL);"
  ["攻击面：可转授的授权"]="GRANT SELECT ON platform.student_profile TO starbuddy_bff WITH GRANT OPTION;"
  ["攻击面：应用角色带 BYPASSRLS"]="ALTER ROLE starbuddy_review BYPASSRLS;"
  ["攻击面：登录角色同时继承定时任务与 BFF"]="CREATE ROLE pentest_both LOGIN IN ROLE starbuddy_scheduler, starbuddy_bff;"
  ["攻击面：函数经 DETAIL 泄露学生是否存在"]="CREATE FUNCTION platform.peek_exists(p_student uuid) RETURNS jsonb
     LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp AS \$\$
     BEGIN
       IF NOT platform.can_read_student(p_student) THEN
         RAISE EXCEPTION 'not permitted' USING ERRCODE = '42501',
           DETAIL = CASE WHEN EXISTS (SELECT 1 FROM platform.student_profile WHERE id = p_student) THEN 'e' ELSE 'n' END;
       END IF;
       RETURN '{}'::jsonb;
     END \$\$;
     ALTER FUNCTION platform.peek_exists(uuid) OWNER TO starbuddy_authz;
     REVOKE ALL ON FUNCTION platform.peek_exists(uuid) FROM PUBLIC;
     GRANT EXECUTE ON FUNCTION platform.peek_exists(uuid) TO starbuddy_bff;"
  # T17（specs/tech-debt-batch3）：函数越权矩阵扩到 insight 等全部应用 schema，“无权返回 NULL”的视图函数逐个登记
  ["攻击面：insight 新函数对另一户返回数据"]="CREATE FUNCTION insight.peek_grade(p_student uuid) RETURNS smallint
     LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp AS \$\$
     SELECT grade FROM platform.student_profile WHERE id = p_student \$\$;
     ALTER FUNCTION insight.peek_grade(uuid) OWNER TO starbuddy_authz;
     REVOKE ALL ON FUNCTION insight.peek_grade(uuid) FROM PUBLIC;
     GRANT EXECUTE ON FUNCTION insight.peek_grade(uuid) TO starbuddy_bff;"
  ["攻击面：物化视图授权给 BFF"]="CREATE MATERIALIZED VIEW platform.pentest_mv AS SELECT id FROM platform.student_profile; GRANT SELECT ON platform.pentest_mv TO starbuddy_bff;"
  ["攻击面：新函数的学生参数换个名字躲过越权矩阵"]="CREATE FUNCTION platform.peek_student(p_student_id uuid) RETURNS smallint
     LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp AS \$\$
     SELECT grade FROM platform.student_profile WHERE id = p_student_id \$\$;
     ALTER FUNCTION platform.peek_student(uuid) OWNER TO starbuddy_authz;
     REVOKE ALL ON FUNCTION platform.peek_student(uuid) FROM PUBLIC;
     GRANT EXECUTE ON FUNCTION platform.peek_student(uuid) TO starbuddy_bff;"
  ["判分不关联作答"]="ALTER TABLE platform.grade_result DROP CONSTRAINT grade_result_attempt_id_attempt_occurred_at_fkey;"
  ["预留对所有登录用户可读"]="DROP POLICY usage_reservation_read ON platform.usage_reservation; CREATE POLICY usage_reservation_read ON platform.usage_reservation FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id) OR platform.current_account_id() IS NOT NULL);"
  ["流水不按预留核对"]="DROP TRIGGER guard_ledger_insert ON platform.usage_ledger;"
  ["更正方向不校验"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_ledger_insert()'::regprocedure); BEGIN IF position('IF sign(NEW.quantity) = sign(v_target) OR NEW.quantity = 0 THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF sign(NEW.quantity) = sign(v_target) OR NEW.quantity = 0 THEN', 'IF false THEN'); END \$\$;"
  ["更正累计不校验（可重复退款）"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_ledger_insert()'::regprocedure); BEGIN IF position('IF sign(v_target + v_corrected + NEW.quantity) = -sign(v_target) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF sign(v_target + v_corrected + NEW.quantity) = -sign(v_target) THEN', 'IF false THEN'); END \$\$;"
  ["更正目标没有外键"]="ALTER TABLE platform.usage_ledger DROP CONSTRAINT ledger_correction_fk;"
  ["额度桶身份与周期可改"]="DROP TRIGGER guard_entitlement ON platform.entitlement;"
  ["订阅结束后可重新激活"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_subscription()'::regprocedure); BEGIN IF position('IF OLD.status = ''ended'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF OLD.status = ''ended'' THEN', 'IF false THEN'); END \$\$;"
  ["订阅周期可以回退"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_subscription()'::regprocedure); BEGIN IF position('IF NEW.period_start < OLD.period_start OR NEW.period_end < OLD.period_end THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NEW.period_start < OLD.period_start OR NEW.period_end < OLD.period_end THEN', 'IF false THEN'); END \$\$;"
  ["复看可以跨学生引用"]="ALTER TABLE platform.usage_reservation DROP CONSTRAINT reservation_dedup_same_student_fk;"
  ["复看可以指向没扣费的记录"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_usage_reservation()'::regprocedure); BEGIN IF position('AND f.settled_qty > 0' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND f.settled_qty > 0', ''); END \$\$;"
  ["预留数量不受单次上限"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_usage_reservation()'::regprocedure); BEGIN IF position('IF NEW.reserved_qty > rt.max_per_reservation THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NEW.reserved_qty > rt.max_per_reservation THEN', 'IF false THEN'); END \$\$;"
  ["预留过期时间不受配置限制"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_usage_reservation()'::regprocedure); BEGIN IF position('IF NEW.expires_at > NEW.reserved_at + rt.reservation_ttl THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NEW.expires_at > NEW.reserved_at + rt.reservation_ttl THEN', 'IF false THEN'); END \$\$;"
  ["预留可以直接以终态写入"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_usage_reservation()'::regprocedure); BEGIN IF position('IF NEW.state <> ''reserved'' OR NEW.settled_qty IS NOT NULL OR NEW.finished_at IS NOT NULL THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NEW.state <> ''reserved'' OR NEW.settled_qty IS NOT NULL OR NEW.finished_at IS NOT NULL THEN', 'IF false THEN'); END \$\$;"
  ["推进终态时可换额度桶"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_usage_reservation()'::regprocedure); BEGIN IF position('NEW.request_fingerprint, NEW.entitlement_id,' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'NEW.request_fingerprint, NEW.entitlement_id,', 'NEW.request_fingerprint, OLD.entitlement_id,'); END \$\$;"
  ["推进终态时可改过期时间"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_usage_reservation()'::regprocedure); BEGIN IF position('NEW.reserved_at, NEW.expires_at)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'NEW.reserved_at, NEW.expires_at)', 'NEW.reserved_at, OLD.expires_at)'); END \$\$;"
  ["额度行可在配置间挪动"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_plan_rows()'::regprocedure); BEGIN IF position('IF TG_OP = ''UPDATE'' AND NEW.config_version <> OLD.config_version THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF TG_OP = ''UPDATE'' AND NEW.config_version <> OLD.config_version THEN', 'IF false THEN'); END \$\$;"
  ["不完整配置可以发布"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_plan_config()'::regprocedure); BEGIN IF position('IF OLD.status = ''draft'' AND NEW.status <> ''draft'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF OLD.status = ''draft'' AND NEW.status <> ''draft'' THEN', 'IF false THEN'); END \$\$;"
  ["流水不按种类限定操作者"]="ALTER TABLE platform.usage_ledger DROP CONSTRAINT ledger_actor_by_kind;"
  ["流水可以 TRUNCATE"]="DROP TRIGGER reject_ledger_truncate ON platform.usage_ledger;"
  ["BFF 可以读幂等键"]="GRANT SELECT (idempotency_key) ON platform.usage_reservation TO starbuddy_bff;"
  ["预留对账视图授权给 BFF"]="GRANT SELECT ON platform.reservation_ledger_mismatch TO starbuddy_bff;"
  ["预留对账只数条数不核数量"]="CREATE OR REPLACE VIEW platform.reservation_ledger_mismatch WITH (security_invoker = true) AS SELECT r.usage_id, r.state, count(*) FILTER (WHERE l.kind = 'reserve') AS reserve_entries, count(*) FILTER (WHERE l.kind IN ('settle', 'release', 'expire')) AS terminal_entries FROM platform.usage_reservation r LEFT JOIN platform.usage_ledger l ON l.usage_id = r.usage_id GROUP BY r.usage_id, r.state HAVING count(*) FILTER (WHERE l.kind = 'reserve') <> 1 OR count(*) FILTER (WHERE l.kind IN ('settle', 'release', 'expire')) <> CASE WHEN r.state = 'reserved' THEN 0 ELSE 1 END;"
  ["保护触发器改成 SECURITY DEFINER"]="ALTER FUNCTION platform.guard_entitlement() SECURITY DEFINER;"
  ["流水数量可以是小数"]="ALTER TABLE platform.usage_ledger DROP CONSTRAINT usage_ledger_quantity_check;"
  ["计量流水可以修改"]="DROP TRIGGER reject_ledger_change ON platform.usage_ledger;"
  ["预留终态可以再改"]="DROP TRIGGER guard_usage_reservation ON platform.usage_reservation;"
  ["已发布额度可以改"]="DROP TRIGGER guard_plan_allowance ON platform.plan_allowance;"
  ["已发布配置可以改说明"]="DROP TRIGGER guard_plan_config ON platform.plan_config;"
  ["订阅可以引用草稿配置"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_subscription()'::regprocedure); BEGIN IF position('AND c.status = ''published''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND c.status = ''published''', ''); END \$\$;"
  ["订阅不校验学生属于家庭"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_subscription()'::regprocedure); BEGIN IF position('AND s.household_id = NEW.household_id' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND s.household_id = NEW.household_id', ''); END \$\$;"
  ["改订阅可以指向草稿配置"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_subscription()'::regprocedure); BEGIN IF position('OR NEW.config_version IS DISTINCT FROM OLD.config_version' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR NEW.config_version IS DISTINCT FROM OLD.config_version', ''); END \$\$;"
  ["一个学生可有多个有效订阅"]="DROP INDEX platform.subscription_one_active_per_student;"
  ["额度可以透支"]="ALTER TABLE platform.entitlement DROP CONSTRAINT entitlement_not_overdrawn;"
  ["额度桶学生可与订阅不一致"]="ALTER TABLE platform.entitlement DROP CONSTRAINT entitlement_subscription_id_student_id_fkey;"
  ["幂等键可以重复"]="ALTER TABLE platform.usage_reservation DROP CONSTRAINT usage_reservation_idempotency_key_key;"
  ["预留可以扣别的资源或别的学生"]="ALTER TABLE platform.usage_reservation DROP CONSTRAINT usage_reservation_entitlement_id_student_id_resource_type_fkey;"
  ["结算可以超过预留"]="ALTER TABLE platform.usage_reservation DROP CONSTRAINT reservation_settle_within_reserved;"
  ["流水可以不带 usage_id"]="ALTER TABLE platform.usage_ledger DROP CONSTRAINT ledger_usage_required;"
  ["更正可以不指目标"]="ALTER TABLE platform.usage_ledger DROP CONSTRAINT ledger_correction_target;"
  ["流水 usage 可属于别的额度桶"]="ALTER TABLE platform.usage_ledger DROP CONSTRAINT usage_ledger_usage_id_entitlement_id_fkey;"
  ["流水加 DEFAULT 分区"]="CREATE TABLE platform.usage_ledger_default PARTITION OF platform.usage_ledger DEFAULT;"
  ["BFF 可以直接写流水"]="GRANT INSERT ON platform.usage_ledger TO starbuddy_bff; CREATE POLICY ledger_bff_ins ON platform.usage_ledger FOR INSERT TO starbuddy_bff WITH CHECK (true);"
  ["BFF 可以直接改额度"]="GRANT UPDATE ON platform.entitlement TO starbuddy_bff; CREATE POLICY ent_bff_upd ON platform.entitlement FOR UPDATE TO starbuddy_bff USING (true) WITH CHECK (true);"
  ["家长可以看所有流水"]="DROP POLICY usage_ledger_read ON platform.usage_ledger; CREATE POLICY usage_ledger_read ON platform.usage_ledger FOR SELECT TO starbuddy_bff USING (true);"
  ["家长可以看所有额度桶"]="DROP POLICY entitlement_read ON platform.entitlement; CREATE POLICY entitlement_read ON platform.entitlement FOR SELECT TO starbuddy_bff USING (true);"
  ["余额视图以属主身份绕过 RLS"]="ALTER VIEW platform.entitlement_balance SET (security_invoker = false);"
  ["BFF 可以读草稿配置"]="DROP POLICY plan_config_read ON platform.plan_config; CREATE POLICY plan_config_read ON platform.plan_config FOR SELECT TO starbuddy_bff USING (true);"
  ["学习服务可以读流水"]="GRANT SELECT ON platform.usage_ledger TO starbuddy_learning; CREATE POLICY ledger_learning ON platform.usage_ledger FOR SELECT TO starbuddy_learning USING (true);"
  ["流水分区授权给 BFF"]="GRANT SELECT ON platform.usage_ledger_202610 TO starbuddy_bff;"
  ["对账不看预留"]="DO \$\$ DECLARE d text := pg_get_viewdef('platform.entitlement_reconciliation'::regclass); BEGIN IF position('(e.reserved <> COALESCE(r.reserved, (0)::numeric)) OR ' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE 'CREATE OR REPLACE VIEW platform.entitlement_reconciliation WITH (security_invoker = true) AS ' || replace(d, '(e.reserved <> COALESCE(r.reserved, (0)::numeric)) OR ', ''); END \$\$;"
  ["对账不认更正"]="DO \$\$ DECLARE d text := pg_get_viewdef('platform.entitlement_reconciliation'::regclass); BEGIN IF position('COALESCE(usage_ledger.corrects_kind, usage_ledger.kind)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE 'CREATE OR REPLACE VIEW platform.entitlement_reconciliation WITH (security_invoker = true) AS ' || replace(d, 'COALESCE(usage_ledger.corrects_kind, usage_ledger.kind)', 'usage_ledger.kind'); END \$\$;"
  ["知识服务可以删除边"]="GRANT DELETE ON kge.knowledge_edge TO starbuddy_kge;"
  ["学科服务可以写节点"]="GRANT INSERT ON kge.knowledge_node TO starbuddy_learning; CREATE POLICY l ON kge.knowledge_node FOR INSERT TO starbuddy_learning WITH CHECK (true);"
  ["洞察服务能读题目标签"]="GRANT SELECT ON kge.item_tag TO starbuddy_insight; CREATE POLICY i ON kge.item_tag FOR SELECT TO starbuddy_insight USING (true);"
  ["发布函数对学科服务开放"]="GRANT EXECUTE ON FUNCTION kge.publish_map_version(uuid) TO starbuddy_learning;"
  ["BFF 能看到草稿版本"]="DROP POLICY map_version_front_read ON kge.map_version; CREATE POLICY map_version_front_read ON kge.map_version FOR SELECT TO starbuddy_bff USING (true);"
  ["BFF 能看到草稿版本的节点"]="DROP POLICY node_front_read ON kge.knowledge_node; CREATE POLICY node_front_read ON kge.knowledge_node FOR SELECT TO starbuddy_bff USING (status = 'active');"
  ["BFF 能看到已停用节点"]="DROP POLICY node_front_read ON kge.knowledge_node; CREATE POLICY node_front_read ON kge.knowledge_node FOR SELECT TO starbuddy_bff USING (EXISTS (SELECT 1 FROM kge.map_version v WHERE v.id = map_version_id AND v.status = 'published'));"
  ["BFF 能看到指向草稿版本的边"]="DROP POLICY edge_front_read ON kge.knowledge_edge; CREATE POLICY edge_front_read ON kge.knowledge_edge FOR SELECT TO starbuddy_bff USING (status = 'active');"
  ["BFF 能看到草稿版本的投影"]="DROP POLICY textbook_front_read ON kge.textbook_projection; CREATE POLICY textbook_front_read ON kge.textbook_projection FOR SELECT TO starbuddy_bff USING (true);"
  ["BFF 能读采分点"]="GRANT SELECT ON kge.scoring_point TO starbuddy_bff; CREATE POLICY b ON kge.scoring_point FOR SELECT TO starbuddy_bff USING (true);"
  ["BFF 能读投影核对人"]="GRANT SELECT (verified_by) ON kge.textbook_projection TO starbuddy_bff;"
  ["发布不跑校验"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.publish_map_version(uuid)'::regprocedure); BEGIN IF position('IF v_errors > 0 THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_errors > 0 THEN', 'IF false THEN'); END \$\$;"
  ["发布不撤下原已发布版本"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.publish_map_version(uuid)'::regprocedure); BEGIN IF position('UPDATE kge.map_version SET status = ''retired'' WHERE id = v_old;' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'UPDATE kge.map_version SET status = ''retired'' WHERE id = v_old;', 'NULL;'); END \$\$;"
  ["可以不经发布函数直接发布"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_map_version()'::regprocedure); BEGIN IF position('IF NEW.status = ''published'' AND current_user <> ''starbuddy_authz'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NEW.status = ''published'' AND current_user <> ''starbuddy_authz'' THEN', 'IF false THEN'); END \$\$;"
  ["地图版本可以直接以已发布新建"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_map_version()'::regprocedure); BEGIN IF position('IF NEW.status <> ''draft'' OR NEW.published_at IS NOT NULL THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NEW.status <> ''draft'' OR NEW.published_at IS NOT NULL THEN', 'IF false THEN'); END \$\$;"
  ["已撤下版本可以复活"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_map_version()'::regprocedure); BEGIN IF position('OR (OLD.status = ''published'' AND NEW.status = ''retired'')) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR (OLD.status = ''published'' AND NEW.status = ''retired'')) THEN', 'OR true) THEN'); END \$\$;"
  ["已发布版本可以改版本号"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_map_version()'::regprocedure); BEGIN IF position('IF OLD.status <> ''draft'' AND (NEW.version' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF OLD.status <> ''draft'' AND (NEW.version', 'IF false AND (NEW.version'); END \$\$;"
  ["同一学科可以有多个已发布版本"]="DROP INDEX kge.map_version_one_published;"
  ["已发布版本可以改节点"]="DROP TRIGGER guard_frozen ON kge.knowledge_node;"
  ["已发布版本可以改边"]="DROP TRIGGER guard_frozen ON kge.knowledge_edge;"
  ["已发布版本可以改投影"]="DROP TRIGGER guard_frozen ON kge.textbook_projection;"
  ["已发布版本可以改能力视图挂接"]="DROP TRIGGER guard_frozen ON kge.skill_link;"
  ["已发布版本可以加旧编码迁移"]="DROP TRIGGER guard_frozen ON kge.id_migration;"
  ["冻结只看新版本不看原版本"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_frozen()'::regprocedure); BEGIN IF position('CASE WHEN TG_OP = ''UPDATE'' THEN ARRAY[OLD.map_version_id] ELSE ''{}''::uuid[] END' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'CASE WHEN TG_OP = ''UPDATE'' THEN ARRAY[OLD.map_version_id] ELSE ''{}''::uuid[] END', '''{}''::uuid[]'); END \$\$;"
  ["节点学科前缀不校验"]="DROP TRIGGER guard_node ON kge.knowledge_node;"
  ["节点 ID 不查正则"]="ALTER DOMAIN kge.node_id DROP CONSTRAINT node_id_check;"
  ["层级与 ID 段数可以不一致"]="ALTER TABLE kge.knowledge_node DROP CONSTRAINT node_level_depth;"
  ["上一级可以不是 ID 前缀"]="ALTER TABLE kge.knowledge_node DROP CONSTRAINT node_parent_is_prefix;"
  ["领域可以带类型"]="ALTER TABLE kge.knowledge_node DROP CONSTRAINT node_kind_by_level;"
  ["细目可以是任意类型"]="ALTER TABLE kge.knowledge_node DROP CONSTRAINT node_detail_kind;"
  ["易错点可以不写错因"]="ALTER TABLE kge.knowledge_node DROP CONSTRAINT node_pitfall_error_type;"
  ["认知层次可以给任意类型"]="ALTER TABLE kge.knowledge_node DROP CONSTRAINT node_cognitive_levels_kind;"
  ["边可以自环"]="ALTER TABLE kge.knowledge_edge DROP CONSTRAINT edge_no_self_loop;"
  ["前置边可以跨版本"]="ALTER TABLE kge.knowledge_edge DROP CONSTRAINT edge_same_version;"
  ["投影核对可以不写核对人"]="ALTER TABLE kge.textbook_projection DROP CONSTRAINT projection_verified_by;"
  ["原句哈希可以由写入方填写"]="ALTER TABLE kge.textbook_projection ALTER COLUMN quote_hash DROP EXPRESSION;"
  ["采分点可以不带 Rubric 版本"]="ALTER TABLE kge.scoring_point ALTER COLUMN rubric_version DROP NOT NULL;"
  ["时政有效期不校验"]="ALTER TABLE kge.current_affair DROP CONSTRAINT current_affair_validity;"
  ["变更单一人即可批准"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_map_change()'::regprocedure); BEGIN IF position('< kge.map_change_required_signers(NEW.change_type) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '< kge.map_change_required_signers(NEW.change_type) THEN', '< 1 THEN'); END \$\$;"
  ["撤销的旧编码可以有新节点"]="ALTER TABLE kge.id_migration DROP CONSTRAINT id_migration_retire;"
  ["审核结论可以不写摘要"]="ALTER TABLE kge.content_review DROP CONSTRAINT content_review_decided;"
  ["采分点节点不校验"]="DROP TRIGGER guard_node_refs ON kge.scoring_point;"
  ["题目标签节点不校验"]="DROP TRIGGER guard_node_refs ON kge.item_tag;"
  ["题目标签学科不校验"]="DROP TRIGGER guard_subject ON kge.item_tag;"
  ["能力视图挂接学科不校验"]="DROP TRIGGER guard_subject ON kge.skill_link;"
  ["题目标签不关联 platform.item"]="ALTER TABLE kge.item_tag DROP CONSTRAINT item_tag_subject_item_id_fkey;"
  ["校验漏报环"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('FROM r WHERE r.src = r.dst' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'FROM r WHERE r.src = r.dst', 'FROM r WHERE false'); END \$\$;"
  ["校验漏报传递边"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('WHERE EXISTS (SELECT 1 FROM e ab JOIN r' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'WHERE EXISTS (SELECT 1 FROM e ab JOIN r', 'WHERE false AND EXISTS (SELECT 1 FROM e ab JOIN r'); END \$\$;"
  ["孤点不阻断发布"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('SELECT ''orphan'', ''error''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'SELECT ''orphan'', ''error''', 'SELECT ''orphan'', ''warning'''); END \$\$;"
  ["孤点不看教材投影"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('AND NOT EXISTS (SELECT 1 FROM kge.textbook_projection p WHERE p.map_version_id = p_version AND p.node_id = n.id)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND NOT EXISTS (SELECT 1 FROM kge.textbook_projection p WHERE p.map_version_id = p_version AND p.node_id = n.id)', ''); END \$\$;"
  ["缺边界不阻断发布"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('SELECT ''missing_boundary'', ''error''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'SELECT ''missing_boundary'', ''error''', 'SELECT ''missing_boundary'', ''warning'''); END \$\$;"
  ["悬空引用不看停用节点"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('AND n.id = refs.node AND n.status = ''active''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND n.id = refs.node AND n.status = ''active''', 'AND n.id = refs.node'); END \$\$;"
  ["题量不足阻断发布"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('SELECT ''few_items'', ''warning''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'SELECT ''few_items'', ''warning''', 'SELECT ''few_items'', ''error'''); END \$\$;"
  ["内容版本可以引用别科地图"]="ALTER TABLE platform.curriculum_version DROP CONSTRAINT curriculum_version_map_version_fk; ALTER TABLE platform.curriculum_version ADD FOREIGN KEY (map_version_id) REFERENCES kge.map_version (id);"
  ["攻击面：公共知识层加学生键"]="ALTER TABLE kge.item_tag ADD COLUMN student_id uuid;"
  ["攻击面：公共知识层外键指向学生档案"]="ALTER TABLE kge.content_review ADD COLUMN subject_ref uuid REFERENCES platform.student_profile (id);"
  ["冻结检查不加锁（发布竞态）"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_frozen()'::regprocedure); BEGIN IF position('ORDER BY v.id FOR SHARE LOOP' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'ORDER BY v.id FOR SHARE LOOP', 'ORDER BY v.id LOOP'); END \$\$;"
  ["冻结检查看不到版本时放行"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_frozen()'::regprocedure); BEGIN IF position('IF v_seen = 0 THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_seen = 0 THEN', 'IF false THEN'); END \$\$;"
  ["发布后原子可以挂停用节点"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.guard_node_refs()'::regprocedure); BEGIN IF position('AND n.status = ''active'')) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND n.status = ''active'')) THEN', ')) THEN'); END \$\$;"
  ["采分点可以原地修改"]="GRANT UPDATE ON kge.scoring_point TO starbuddy_kge;"
  ["采分点编号可以重复"]="ALTER TABLE kge.scoring_point DROP CONSTRAINT scoring_point_subject_item_id_rubric_version_point_id_key;"
  ["同一 Rubric 版本可跨地图版本"]="DROP TRIGGER guard_scoring_point ON kge.scoring_point;"
  ["题目族可以跨版本引用"]="ALTER TABLE kge.item_tag DROP CONSTRAINT item_tag_map_version_id_family_id_fkey; ALTER TABLE kge.item_tag ADD FOREIGN KEY (family_id) REFERENCES kge.item_family (id);"
  ["公共层 jsonb 可以带个人层的键"]="CREATE OR REPLACE FUNCTION kge.has_personal_key(p jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS \$\$ SELECT false \$\$;"
  ["个人键检查只看顶层"]="CREATE OR REPLACE FUNCTION kge.has_personal_key(p jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS \$\$ SELECT EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(p) = 'object' THEN p ELSE '{}' END) k WHERE k ~* '(student|attempt|evidence_event|account|guardian|household|learner)') \$\$;"
  ["BFF 能看到未核对的投影"]="DROP POLICY textbook_front_read ON kge.textbook_projection; CREATE POLICY textbook_front_read ON kge.textbook_projection FOR SELECT TO starbuddy_bff USING (EXISTS (SELECT 1 FROM kge.map_version v WHERE v.id = map_version_id AND v.status = 'published'));"
  ["BFF 能看到指向草稿的跨版本边"]="DROP POLICY edge_front_read ON kge.knowledge_edge; CREATE POLICY edge_front_read ON kge.knowledge_edge FOR SELECT TO starbuddy_bff USING (status = 'active' AND EXISTS (SELECT 1 FROM kge.map_version v WHERE v.id = map_version_id AND v.status = 'published'));"
  ["校验不查边类型"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('SELECT DISTINCT ''edge_kind_mismatch'', ''error''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'SELECT DISTINCT ''edge_kind_mismatch'', ''error''', 'SELECT DISTINCT ''edge_kind_mismatch'', ''warning'''); END \$\$;"
  ["素材可以进前置依赖图"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('(k.type = ''prerequisite'' AND ''material'' IN (a.kind, b.kind))' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '(k.type = ''prerequisite'' AND ''material'' IN (a.kind, b.kind))', 'false'); END \$\$;"
  ["校验不查标签层次"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('AND NOT (i.cognitive_level = ANY (n.cognitive_levels))' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND NOT (i.cognitive_level = ANY (n.cognitive_levels))', 'AND false'); END \$\$;"
  ["知识节点可以不带认知层次"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('OR cardinality(n.cognitive_levels) = 0))' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR cardinality(n.cognitive_levels) = 0))', '))'); END \$\$;"
  ["易错点可以不写识别特征"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('OR (n.kind = ''pitfall'' AND cardinality(n.includes) = 0))' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR (n.kind = ''pitfall'' AND cardinality(n.includes) = 0))', 'OR false)'); END \$\$;"
  ["过期时政不报警告"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('c.valid_until < current_date' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'c.valid_until < current_date', 'false'); END \$\$;"
  ["跨版本边过期不报"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.validate_map_version(uuid)'::regprocedure); BEGIN IF position('AND v.status <> ''published''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND v.status <> ''published''', 'AND false'); END \$\$;"
  ["攻击面：公共层加无外键的 uuid 列"]="ALTER TABLE kge.map_change ADD COLUMN sample_ref uuid;"
  ["攻击面：公共层文本里写学生 ID"]="INSERT INTO kge.map_change (subject, change_type, payload, evidence_pack) VALUES ('aya', 'other', '{}', '{\"note\": \"c1000000-0000-4000-8000-0000000000c1\"}');"
  ["考情：来源主机名不校验"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_source_document()'::regprocedure); BEGIN IF position('AND NOT coalesce(policy.lock_active_source_host(policy.url_host(NEW.url)), false) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND NOT coalesce(policy.lock_active_source_host(policy.url_host(NEW.url)), false) THEN', 'AND false THEN'); END \$\$;"
  ["考情：已发布来源文件可改内容"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_source_document()'::regprocedure); BEGIN IF position('IF OLD.status = ''published'' AND (NEW.city,' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF OLD.status = ''published'' AND (NEW.city,', 'IF false AND (NEW.city,'); END \$\$;"
  ["考情：来源文件可不经签字发布"]="DROP TRIGGER guard_signoff_publish ON policy.source_document;"
  ["考情：适用届别起止不校验"]="ALTER TABLE policy.source_document DROP CONSTRAINT source_document_cohort_range;"
  ["考情：应用角色可登记来源主机名"]="GRANT INSERT ON policy.source_domain TO starbuddy_kge; CREATE POLICY k ON policy.source_domain FOR INSERT TO starbuddy_kge WITH CHECK (true);"
  ["考情：方案可直接以已发布新建"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_scheme()'::regprocedure); BEGIN IF position('IF NEW.status <> ''draft'' OR NEW.published_at IS NOT NULL THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NEW.status <> ''draft'' OR NEW.published_at IS NOT NULL THEN', 'IF false THEN'); END \$\$; DROP TRIGGER guard_signoff_publish ON policy.exam_scheme;"
  ["考情：方案可不经发布函数发布"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_scheme()'::regprocedure); BEGIN IF position('IF NEW.status = ''published'' AND current_user <> ''starbuddy_authz'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NEW.status = ''published'' AND current_user <> ''starbuddy_authz'' THEN', 'IF false THEN'); END \$\$;"
  ["考情：已发布方案可改版本号"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_scheme()'::regprocedure); BEGIN IF position('IF OLD.status <> ''draft'' AND (NEW.version,' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF OLD.status <> ''draft'' AND (NEW.version,', 'IF false AND (NEW.version,'); END \$\$;"
  ["考情：已撤下方案可复活"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_scheme()'::regprocedure); BEGIN IF position('OR (OLD.status = ''published'' AND NEW.status = ''retired'')) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR (OLD.status = ''published'' AND NEW.status = ''retired'')) THEN', 'OR true) THEN'); END \$\$;"
  ["考情：同城市同届别可有多个已发布方案"]="DROP INDEX policy.exam_scheme_one_published;"
  ["考情：已发布方案的科目配置可改"]="DROP TRIGGER guard_scheme_frozen ON policy.subject_config;"
  ["考情：已发布方案可加招录规则"]="DROP TRIGGER guard_scheme_frozen ON policy.admission_rule;"
  ["考情：已撤下方案的过渡规则可改"]="DROP TRIGGER guard_scheme_frozen ON policy.transition_rule;"
  ["考情：计分科目可不写满分"]="ALTER TABLE policy.subject_config DROP CONSTRAINT subject_config_scored_full_score;"
  ["考情：统招可写控制线（规则）"]="ALTER TABLE policy.admission_rule DROP CONSTRAINT admission_rule_control_line;"
  ["考情：发布不跑校验"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.publish_scheme(uuid)'::regprocedure); BEGIN IF position('IF v_errors > 0 THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_errors > 0 THEN', 'IF false THEN'); END \$\$;"
  ["考情：发布不撤下旧方案"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.publish_scheme(uuid)'::regprocedure); BEGIN IF position('UPDATE policy.exam_scheme SET status = ''retired'' WHERE city = s.city AND cohort = s.cohort AND status = ''published'';' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'UPDATE policy.exam_scheme SET status = ''retired'' WHERE city = s.city AND cohort = s.cohort AND status = ''published'';', 'NULL;'); END \$\$;"
  ["考情：校验不查复核人"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.validate_scheme(uuid)'::regprocedure); BEGIN IF position('WHERE policy.approval_count(''exam_scheme'', p_scheme) < policy.signers_required();' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'WHERE policy.approval_count(''exam_scheme'', p_scheme) < policy.signers_required();', 'WHERE false;'); END \$\$;"
  ["考情：校验不查合场分组"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.validate_scheme(uuid)'::regprocedure); BEGIN IF position('HAVING count(*) < 2;' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'HAVING count(*) < 2;', 'HAVING false;'); END \$\$;"
  ["考情：校验不查过渡规则"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.validate_scheme(uuid)'::regprocedure); BEGIN IF position('AND NOT EXISTS (SELECT 1 FROM policy.transition_rule t WHERE t.scheme_id = p_scheme);' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND NOT EXISTS (SELECT 1 FROM policy.transition_rule t WHERE t.scheme_id = p_scheme);', 'AND false;'); END \$\$;"
  ["招录：分数可超过总分"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_admission_line()'::regprocedure); BEGIN IF position('IF NEW.line_score > v_total THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NEW.line_score > v_total THEN', 'IF false THEN'); END \$\$;"
  ["招录：来源文件不必覆盖该年"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_admission_line()'::regprocedure); BEGIN IF position('AND NEW.year BETWEEN d.applies_from_cohort AND coalesce(d.applies_to_cohort, NEW.year)) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND NEW.year BETWEEN d.applies_from_cohort AND coalesce(d.applies_to_cohort, NEW.year)) THEN', ') THEN'); END \$\$;"
  ["招录：没有方案也能录"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_admission_line()'::regprocedure); BEGIN IF position('IF v_total IS NULL THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_total IS NULL THEN', 'IF false THEN'); END \$\$;"
  ["招录：已发布行可改数值"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_admission_line()'::regprocedure); BEGIN IF position('IF OLD.status = ''published'' AND (NEW.status <> ''retired'' OR' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF OLD.status = ''published'' AND (NEW.status <> ''retired'' OR', 'IF false AND (NEW.status <> ''retired'' OR'); END \$\$;"
  ["招录：招录行可不经签字发布"]="DROP TRIGGER guard_signoff_publish ON policy.admission_line;"
  ["招录：同一行可有两条已发布"]="DROP INDEX policy.admission_line_one_published;"
  ["考情：写入方可以删除"]="GRANT DELETE ON policy.admission_line TO starbuddy_kge;"
  ["考情：BFF 能看草稿方案"]="DROP POLICY exam_scheme_front_read ON policy.exam_scheme; CREATE POLICY exam_scheme_front_read ON policy.exam_scheme FOR SELECT TO starbuddy_bff USING (true);"
  ["考情：BFF 能看草稿方案的科目配置"]="DROP POLICY subject_config_front_read ON policy.subject_config; CREATE POLICY subject_config_front_read ON policy.subject_config FOR SELECT TO starbuddy_bff USING (true);"
  ["考情：BFF 能看复核人"]="GRANT SELECT (reviewers) ON policy.exam_scheme TO starbuddy_bff;"
  ["考情：BFF 能看草稿招录行"]="DROP POLICY admission_line_front_read ON policy.admission_line; CREATE POLICY admission_line_front_read ON policy.admission_line FOR SELECT TO starbuddy_bff USING (true);"
  ["考情：发布函数对学科服务开放"]="GRANT EXECUTE ON FUNCTION policy.publish_scheme(uuid) TO starbuddy_learning;"
  ["学生届别：与年级不符也能写"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.guard_student_cohort()'::regprocedure); BEGIN IF position('ELSIF abs(NEW.exam_cohort - v_expected) > 1' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'ELSIF abs(NEW.exam_cohort - v_expected) > 1', 'ELSIF false'); END \$\$;"
  ["学生届别：推算不按 9 月切换"]="CREATE OR REPLACE FUNCTION platform.expected_cohort(p_grade smallint, p_at timestamptz) RETURNS smallint LANGUAGE sql STABLE SET search_path = pg_catalog, platform, pg_temp AS \$\$ SELECT (extract(year FROM p_at)::int + 1 + (9 - p_grade))::smallint \$\$;"
  ["攻击面：考情库加学生键"]="ALTER TABLE policy.school ADD COLUMN student_id uuid;"
  ["考情：主机名下线后来源文件改不动"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_source_document()'::regprocedure); BEGIN IF position('IF (TG_OP = ''INSERT'' OR NEW.url IS DISTINCT FROM OLD.url)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF (TG_OP = ''INSERT'' OR NEW.url IS DISTINCT FROM OLD.url)', 'IF true'); END \$\$;"
  ["招录：批次类别不对照招录规则"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_admission_line()'::regprocedure); BEGIN IF position('AND r.batch_code = NEW.batch_code AND r.track = NEW.track) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND r.batch_code = NEW.batch_code AND r.track = NEW.track) THEN', 'AND false) THEN'); END \$\$;"
  ["招录：学校未复核也能录"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_admission_line()'::regprocedure); BEGIN IF position('SELECT s.city INTO v_city FROM policy.school s WHERE s.id = NEW.school_id AND s.review_status = ''published'';' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'SELECT s.city INTO v_city FROM policy.school s WHERE s.id = NEW.school_id AND s.review_status = ''published'';', 'SELECT s.city INTO v_city FROM policy.school s WHERE s.id = NEW.school_id;'); END \$\$;"
  ["招录：学校可不经签字发布"]="DROP TRIGGER guard_signoff_publish ON policy.school;"
  ["招录：已发布学校可改名"]="DO \$\$ DECLARE d text := pg_get_functiondef('policy.guard_school()'::regprocedure); BEGIN IF position('IF TG_OP = ''UPDATE'' AND OLD.review_status = ''published''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF TG_OP = ''UPDATE'' AND OLD.review_status = ''published''', 'IF false'); END \$\$;"
  ["招录：BFF 能看未复核学校"]="DROP POLICY school_front_read ON policy.school; CREATE POLICY school_front_read ON policy.school FOR SELECT TO starbuddy_bff USING (true);"
  ["复核队列：结案不核对领取人"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.resolve_review_task(uuid, text)'::regprocedure); BEGIN IF position('OR r.assigned_to IS DISTINCT FROM v_staff THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR r.assigned_to IS DISTINCT FROM v_staff THEN', 'THEN'); END \$\$;"
  ["复核队列：结案码不查白名单"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.resolve_review_task(uuid, text)'::regprocedure); BEGIN IF position('ELSIF NOT EXISTS (SELECT 1 FROM platform.review_resolution_code c' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'ELSIF NOT EXISTS (SELECT 1 FROM platform.review_resolution_code c', 'ELSIF false AND EXISTS (SELECT 1 FROM platform.review_resolution_code c'); END \$\$;"
  ["复核队列：结案码不看适用范围"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.resolve_review_task(uuid, text)'::regprocedure); BEGIN IF position('AND r.source_kind = ANY (c.applies_to)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND r.source_kind = ANY (c.applies_to)', ''); END \$\$;"
  ["复核队列：别人领取的也能领"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.take_review_task(uuid)'::regprocedure); BEGIN IF position('ELSIF r.status = ''in_progress'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'ELSIF r.status = ''in_progress'' THEN', 'ELSIF false THEN'); END \$\$;"
  ["复核队列：领取不加行锁"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.take_review_task(uuid)'::regprocedure); BEGIN IF position('WHERE id = p_task FOR UPDATE;' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'WHERE id = p_task FOR UPDATE;', 'WHERE id = p_task;'); END \$\$;"
  ["复核队列：放回不核对领取人"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.release_review_task(uuid)'::regprocedure); BEGIN IF position('AND assigned_to = v_staff;' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND assigned_to = v_staff;', ';'); END \$\$;"
  ["复核队列：停用的 staff 可操作"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.review_current_staff()'::regprocedure); BEGIN IF position('AND a.status = ''active''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND a.status = ''active''', ''); END \$\$;"
  ["复核队列：学习服务进队不核对判分"]="DROP POLICY review_service_open ON platform.review_task; CREATE POLICY review_service_open ON platform.review_task FOR INSERT TO starbuddy_learning WITH CHECK (status = 'open' AND resolved_at IS NULL AND resolved_by_account IS NULL AND assigned_to IS NULL AND assigned_at IS NULL AND NOT ('profile_dispute' = ANY (reasons::text[])) AND source_kind = 'grade_result');"
  ["复核队列：进队原因不核对判分声明"]="DROP POLICY review_service_open ON platform.review_task; CREATE POLICY review_service_open ON platform.review_task FOR INSERT TO starbuddy_learning WITH CHECK (status = 'open' AND resolved_at IS NULL AND resolved_by_account IS NULL AND assigned_to IS NULL AND assigned_at IS NULL AND NOT ('profile_dispute' = ANY (reasons::text[])) AND (source_kind = 'grade_result' AND EXISTS (SELECT 1 FROM platform.grade_result g WHERE g.id = source_id AND g.student_id = review_task.student_id AND g.subject = review_task.subject)));"
  ["复核队列：学习服务可为观测进队"]="DROP POLICY review_service_open ON platform.review_task; CREATE POLICY review_service_open ON platform.review_task FOR INSERT TO starbuddy_learning WITH CHECK (status = 'open' AND resolved_at IS NULL AND resolved_by_account IS NULL AND assigned_to IS NULL AND assigned_at IS NULL AND NOT ('profile_dispute' = ANY (reasons::text[])) AND ((source_kind = 'grade_result' AND EXISTS (SELECT 1 FROM platform.grade_result g WHERE g.id = source_id AND g.student_id = review_task.student_id AND g.subject = review_task.subject AND review_task.reasons::text[] <@ g.review_reasons::text[])) OR source_kind IN ('skill_observation', 'error_attribution')));"
  ["复核队列：学习服务可指定创建时间"]="GRANT INSERT (created_at) ON platform.review_task TO starbuddy_learning;"
  ["复核队列：已结案的也能领"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.take_review_task(uuid)'::regprocedure); BEGIN IF position('ELSIF r.status = ''resolved'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'ELSIF r.status = ''resolved'' THEN', 'ELSIF false THEN'); END \$\$;"
  ["复核队列：读函数授给 BFF"]="GRANT EXECUTE ON FUNCTION platform.review_queue(platform.subject, text, text, integer, timestamptz, uuid) TO starbuddy_bff;"
  ["复核队列：详情带回 student_id"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.review_task_detail(uuid)'::regprocedure); BEGIN IF position('''student_ref'', platform.review_student_ref(r.student_id)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '''student_ref'', platform.review_student_ref(r.student_id)', '''student_ref'', r.student_id::text'); END \$\$;"
  ["复核队列：翻页游标不含 id"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.review_queue(platform.subject, text, text, integer, timestamptz, uuid)'::regprocedure); BEGIN IF position('(t.created_at, t.id) < (p_before, coalesce(p_before_id, ''ffffffff-ffff-ffff-ffff-ffffffffffff''::uuid))' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '(t.created_at, t.id) < (p_before, coalesce(p_before_id, ''ffffffff-ffff-ffff-ffff-ffffffffffff''::uuid))', 't.created_at < p_before'); END \$\$;"
  ["打标：知识服务可改候选结论"]="GRANT UPDATE (status, decided_at) ON kge.tag_candidate TO starbuddy_kge; CREATE POLICY m ON kge.tag_candidate FOR UPDATE TO starbuddy_kge USING (true) WITH CHECK (true);"
  ["打标：知识服务可写已处理的候选"]="DROP POLICY tag_candidate_kge_submit ON kge.tag_candidate; CREATE POLICY tag_candidate_kge_submit ON kge.tag_candidate FOR INSERT TO starbuddy_kge WITH CHECK (true);"
  ["打标：处理候选不核对 staff"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.decide_tag_candidate(uuid, text)'::regprocedure); BEGIN IF position('v_staff uuid := platform.review_current_staff();' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'v_staff uuid := platform.review_current_staff();', 'v_staff uuid := platform.current_account_id();'); END \$\$;"
  ["打标：已处理的候选可再处理"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.decide_tag_candidate(uuid, text)'::regprocedure); BEGIN IF position('ELSIF c.status <> ''open'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'ELSIF c.status <> ''open'' THEN', 'ELSIF false THEN'); END \$\$;"
  ["打标：模型层候选可不带模型版本"]="ALTER TABLE kge.tag_candidate DROP CONSTRAINT tag_candidate_model_version;"
  ["打标：来源与版本可不成对"]="ALTER TABLE kge.item_tag DROP CONSTRAINT item_tag_source_complete;"
  ["打标：学科服务可读候选"]="GRANT SELECT ON kge.tag_candidate TO starbuddy_learning; CREATE POLICY m ON kge.tag_candidate FOR SELECT TO starbuddy_learning USING (true);"
  ["行为事件：不核对学生本人"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.record_behavior_event(uuid, text, jsonb, timestamptz, uuid)'::regprocedure); BEGIN IF position('IF p_student IS NULL OR NOT platform.is_self_student(p_student) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_student IS NULL OR NOT platform.is_self_student(p_student) THEN', 'IF p_student IS NULL OR NOT platform.can_read_student(p_student) THEN'); END \$\$;"
  ["行为事件：学生端可写派生事件"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.record_behavior_event(uuid, text, jsonb, timestamptz, uuid)'::regprocedure); BEGIN IF position('p_kind NOT IN (''session_start'', ''session_end'', ''plan_done'', ''plan_skip'')' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'p_kind NOT IN (''session_start'', ''session_end'', ''plan_done'', ''plan_skip'')', 'p_kind NOT IN (''session_start'', ''session_end'', ''plan_done'', ''plan_skip'', ''exit_after_errors'', ''appeal'')'); END \$\$;"
  ["行为事件：payload 不限键"]="ALTER TABLE insight.behavior_event DROP CONSTRAINT behavior_event_payload; DO \$\$ DECLARE d text := pg_get_functiondef('insight.record_behavior_event(uuid, text, jsonb, timestamptz, uuid)'::regprocedure); BEGIN IF position('OR p_payload IS NULL OR NOT coalesce(insight.valid_behavior_payload(p_kind, p_payload), false)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR p_payload IS NULL OR NOT coalesce(insight.valid_behavior_payload(p_kind, p_payload), false)', 'OR p_payload IS NULL'); END \$\$;"
  ["行为事件：会话时长不设上限"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.valid_behavior_payload(text, jsonb)'::regprocedure); BEGIN IF position('AND (p->>''duration_sec'') ~ ''^[0-9]{1,5}$'' AND (p->>''duration_sec'')::integer BETWEEN 0 AND 86400' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND (p->>''duration_sec'') ~ ''^[0-9]{1,5}$'' AND (p->>''duration_sec'')::integer BETWEEN 0 AND 86400', 'AND (p->>''duration_sec'')::numeric >= 0'); END \$\$;"
  ["行为事件：时间不设窗口"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.record_behavior_event(uuid, text, jsonb, timestamptz, uuid)'::regprocedure); BEGIN IF position('OR p_occurred_at IS NULL OR p_occurred_at < now() - interval ''1 day'' OR p_occurred_at > now() + interval ''5 minutes''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR p_occurred_at IS NULL OR p_occurred_at < now() - interval ''1 day'' OR p_occurred_at > now() + interval ''5 minutes''', 'OR p_occurred_at IS NULL'); END \$\$;"
  ["行为事件：来源可不是客观记录"]="ALTER TABLE insight.behavior_event DROP CONSTRAINT behavior_event_source_by_kind;"
  ["探针：不核对学生本人"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.record_confidence_probe(uuid, platform.subject, text, text, timestamptz, uuid)'::regprocedure); BEGIN IF position('IF p_student IS NULL OR NOT platform.is_self_student(p_student) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_student IS NULL OR NOT platform.is_self_student(p_student) THEN', 'IF p_student IS NULL OR NOT platform.can_read_student(p_student) THEN'); END \$\$;"
  ["探针：关联别人的作答"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.link_probe_attempt(uuid, uuid, uuid)'::regprocedure); BEGIN IF position('WHERE a.attempt_id = p_attempt AND a.student_id = p_student' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'WHERE a.attempt_id = p_attempt AND a.student_id = p_student', 'WHERE a.attempt_id = p_attempt'); END \$\$;"
  ["探针：关联不同题的作答"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.link_probe_attempt(uuid, uuid, uuid)'::regprocedure); BEGIN IF position('AND a.subject = p.subject AND a.item_id = p.item_id' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND a.subject = p.subject AND a.item_id = p.item_id', ''); END \$\$;"
  ["探针：已关联可改"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.link_probe_attempt(uuid, uuid, uuid)'::regprocedure); BEGIN IF position('IF p.attempt_id = p_attempt THEN RETURN; END IF;
    RAISE EXCEPTION ''探针已关联别的作答'' USING ERRCODE = ''unique_violation'';' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p.attempt_id = p_attempt THEN RETURN; END IF;
    RAISE EXCEPTION ''探针已关联别的作答'' USING ERRCODE = ''unique_violation'';', 'NULL;'); END \$\$;"
  ["行为事件：家长可读"]="GRANT SELECT ON insight.behavior_event TO starbuddy_bff; CREATE POLICY m ON insight.behavior_event FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["行为事件：不随学生档案删除"]="ALTER TABLE insight.behavior_event DROP CONSTRAINT behavior_event_student_id_fkey; ALTER TABLE insight.behavior_event ADD CONSTRAINT behavior_event_student_id_fkey FOREIGN KEY (student_id) REFERENCES platform.student_profile (id);"
  ["打标：已发布版本也写回"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.decide_tag_candidate(uuid, text)'::regprocedure); BEGIN IF position('OR v_status <> ''draft'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR v_status <> ''draft'' THEN', 'OR false THEN'); END \$\$;"
  ["打标：已有打标时主考点被覆盖"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.decide_tag_candidate(uuid, text)'::regprocedure); BEGIN IF position('    IF v_found THEN
      RAISE EXCEPTION ''该题已有主考点' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '    IF v_found THEN
      RAISE EXCEPTION ''该题已有主考点', '    IF false THEN
      RAISE EXCEPTION ''该题已有主考点'); END \$\$;"
  ["打标：次要节点不设上限"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.decide_tag_candidate(uuid, text)'::regprocedure); BEGIN IF position(' OR cardinality(t.node_ids) >= 3 THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, ' OR cardinality(t.node_ids) >= 3 THEN', ' THEN'); END \$\$;"
  ["打标：不记处理人"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.decide_tag_candidate(uuid, text)'::regprocedure); BEGIN IF position('INSERT INTO platform.tag_candidate_signoff (tag_candidate_id, account_id, decision) VALUES (p_candidate, v_staff, ''accepted'');' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'INSERT INTO platform.tag_candidate_signoff (tag_candidate_id, account_id, decision) VALUES (p_candidate, v_staff, ''accepted'');', ''); END \$\$;"
  ["打标：知识服务可写人工来源"]="DROP TRIGGER guard_human_tag ON kge.item_tag;"
  ["打标：接受主考点不驳回同题其他候选"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.decide_tag_candidate(uuid, text)'::regprocedure); BEGIN IF position('AND status = ''open'' AND id <> p_candidate' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND status = ''open'' AND id <> p_candidate', 'AND false'); END \$\$;"
  ["打标：主题可作主考点"]="DO \$\$ DECLARE d text := pg_get_functiondef('kge.decide_tag_candidate(uuid, text)'::regprocedure); BEGIN IF position('IF v_level IS DISTINCT FROM ''node'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_level IS DISTINCT FROM ''node'' THEN', 'IF false THEN'); END \$\$;"
  ["打标：签字表可删"]="DROP TRIGGER reject_signoff_change ON platform.tag_candidate_signoff;"
  ["打标：签字表可清空"]="DROP TRIGGER reject_signoff_truncate ON platform.tag_candidate_signoff;"
  ["行为事件：幂等键内容不同不报冲突"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.record_behavior_event(uuid, text, jsonb, timestamptz, uuid)'::regprocedure); BEGIN IF position('IF e.kind IS DISTINCT FROM p_kind OR e.payload IS DISTINCT FROM p_payload OR e.occurred_at IS DISTINCT FROM p_occurred_at THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF e.kind IS DISTINCT FROM p_kind OR e.payload IS DISTINCT FROM p_payload OR e.occurred_at IS DISTINCT FROM p_occurred_at THEN', 'IF false THEN'); END \$\$;"
  ["行为事件：不设写入上限"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.record_behavior_event(uuid, text, jsonb, timestamptz, uuid)'::regprocedure); BEGIN IF position('>= 2000 THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '>= 2000 THEN', '>= 2000000 THEN'); END \$\$;"
  ["探针：不设写入上限"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.record_confidence_probe(uuid, platform.subject, text, text, timestamptz, uuid)'::regprocedure); BEGIN IF position('>= 500 THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '>= 500 THEN', '>= 500000 THEN'); END \$\$;"
  ["诊断：家长可读会话"]="DROP POLICY diagnosis_session_self ON platform.diagnosis_session; CREATE POLICY diagnosis_session_self ON platform.diagnosis_session FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["诊断：家长可读步骤"]="DROP POLICY diagnosis_step_self ON platform.diagnosis_step; CREATE POLICY diagnosis_step_self ON platform.diagnosis_step FOR SELECT TO starbuddy_bff USING (EXISTS (SELECT 1 FROM platform.diagnosis_session s WHERE s.id = session_id AND platform.can_read_student(s.student_id)));"
  ["诊断：学生可读选题理由"]="GRANT SELECT (reason_code) ON platform.diagnosis_step TO starbuddy_bff;"
  ["诊断：BFF 可写会话"]="GRANT INSERT ON platform.diagnosis_session TO starbuddy_bff; CREATE POLICY m ON platform.diagnosis_session FOR INSERT TO starbuddy_bff WITH CHECK (true);"
  ["诊断：可同时开多个会话"]="DROP INDEX platform.diagnosis_session_open_uq;"
  ["诊断：用时可倒退"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.diagnosis_session_guard()'::regprocedure); BEGIN IF position('IF NEW.elapsed_sec < OLD.elapsed_sec OR NEW.item_count < OLD.item_count OR' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF NEW.elapsed_sec < OLD.elapsed_sec OR NEW.item_count < OLD.item_count OR', 'IF'); END \$\$;"
  ["诊断：结束的会话可重开"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.diagnosis_session_guard()'::regprocedure); BEGIN IF position('IF OLD.status IN (''finished'', ''abandoned'') AND NEW IS DISTINCT FROM OLD THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF OLD.status IN (''finished'', ''abandoned'') AND NEW IS DISTINCT FROM OLD THEN', 'IF false THEN'); END \$\$;"
  ["诊断：步骤可挂别人的判分"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.diagnosis_step_guard()'::regprocedure); BEGIN IF position('WHERE g.id = NEW.grade_result_id AND g.student_id = s.student_id AND g.subject = s.subject' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'WHERE g.id = NEW.grade_result_id AND g.student_id = s.student_id AND g.subject = s.subject', 'WHERE g.id = NEW.grade_result_id'); END \$\$;"
  ["诊断：结束的步骤可再改"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.diagnosis_step_guard()'::regprocedure); BEGIN IF position('IF TG_OP = ''UPDATE'' AND OLD.status IN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF TG_OP = ''UPDATE'' AND OLD.status IN', 'IF false AND OLD.status IN'); END \$\$;"
  ["诊断：结束的会话可加步骤"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.diagnosis_step_guard()'::regprocedure); BEGIN IF position('IF TG_OP = ''INSERT'' AND s.status <> ''active'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF TG_OP = ''INSERT'' AND s.status <> ''active'' THEN', 'IF false THEN'); END \$\$;"
  ["诊断：未作答的过程题可进队"]="DROP POLICY review_service_open ON platform.review_task; CREATE POLICY review_service_open ON platform.review_task FOR INSERT TO starbuddy_learning WITH CHECK (status = 'open' AND ((source_kind = 'grade_result' AND EXISTS (SELECT 1 FROM platform.grade_result g WHERE g.id = source_id AND g.student_id = review_task.student_id AND g.subject = review_task.subject AND review_task.reasons::text[] <@ g.review_reasons::text[])) OR (source_kind = 'diagnosis_step' AND EXISTS (SELECT 1 FROM platform.diagnosis_step st JOIN platform.diagnosis_session s ON s.id = st.session_id WHERE st.id = source_id AND s.student_id = review_task.student_id))));"
  ["诊断：过程观察可挂判分"]="ALTER TABLE platform.review_task DROP CONSTRAINT review_task_diagnosis_step;"
  ["诊断：审核台详情给选题理由"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.review_task_detail(uuid)'::regprocedure); BEGIN IF position('''kind'', st.kind, ''node_id''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '''kind'', st.kind, ''node_id''', '''kind'', st.kind, ''reason_code'', st.reason_code, ''node_id'''); END \$\$;"
  ["诊断：判分可以不是本题的"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.diagnosis_step_guard()'::regprocedure); BEGIN IF position(' AND a.item_id = NEW.item_id) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, ' AND a.item_id = NEW.item_id) THEN', ') THEN'); END \$\$;"
  ["诊断：结束会话的步骤可改"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.diagnosis_step_guard()'::regprocedure); BEGIN IF position('IF TG_OP = ''UPDATE'' AND s.status NOT IN (''active'', ''paused'') THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF TG_OP = ''UPDATE'' AND s.status NOT IN (''active'', ''paused'') THEN', 'IF false THEN'); END \$\$;"
  ["诊断：过程原文可挂别人的"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.diagnosis_step_guard()'::regprocedure); BEGIN IF position('WHERE e.evidence_id = NEW.work_evidence_id AND e.student_id = s.student_id' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'WHERE e.evidence_id = NEW.work_evidence_id AND e.student_id = s.student_id', 'WHERE e.evidence_id = NEW.work_evidence_id'); END \$\$;"
  ["诊断：自适应题可挂过程原文"]="ALTER TABLE platform.diagnosis_step DROP CONSTRAINT diagnosis_step_work;"
  ["诊断：续做时间可倒退"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.diagnosis_session_guard()'::regprocedure); BEGIN IF position(' OR NEW.resumed_at < OLD.resumed_at THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, ' OR NEW.resumed_at < OLD.resumed_at THEN', ' THEN'); END \$\$;"
  ["诊断：审核台详情不给过程原文"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.review_task_detail(uuid)'::regprocedure); BEGIN IF position('''work_evidence_id'', st.work_evidence_id,' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '''work_evidence_id'', st.work_evidence_id,', ''); END \$\$;"
  ["洞察读权限：可读证据原文"]="GRANT SELECT (payload) ON platform.evidence_event TO starbuddy_insight;"
  ["洞察读权限：可读判分维度"]="GRANT SELECT ON platform.grade_dimension TO starbuddy_insight; CREATE POLICY m ON platform.grade_dimension FOR SELECT TO starbuddy_insight USING (true);"
  ["洞察读权限：可改掌握估计"]="GRANT UPDATE (confidence) ON platform.mastery_estimate TO starbuddy_insight; CREATE POLICY m ON platform.mastery_estimate FOR UPDATE TO starbuddy_insight USING (true) WITH CHECK (true);"
  ["洞察读权限：可读家庭绑定"]="GRANT SELECT ON platform.guardian_student_link TO starbuddy_insight; CREATE POLICY m ON platform.guardian_student_link FOR SELECT TO starbuddy_insight USING (true);"
  ["只读角色：可读草稿与退役版本"]="DROP POLICY map_version_reader ON kge.map_version; CREATE POLICY map_version_reader ON kge.map_version FOR SELECT TO starbuddy_kge_read USING (true);"
  ["只读角色：可读停用节点"]="DROP POLICY node_reader ON kge.knowledge_node; CREATE POLICY node_reader ON kge.knowledge_node FOR SELECT TO starbuddy_kge_read USING (kge.reader_version_published(map_version_id));"
  ["只读角色：可读未核对投影"]="DROP POLICY textbook_reader ON kge.textbook_projection; CREATE POLICY textbook_reader ON kge.textbook_projection FOR SELECT TO starbuddy_kge_read USING (kge.reader_version_published(map_version_id));"
  ["只读角色：可读待审标签"]="DROP POLICY item_tag_reader ON kge.item_tag; CREATE POLICY item_tag_reader ON kge.item_tag FOR SELECT TO starbuddy_kge_read USING (kge.reader_version_published(map_version_id));"
  ["只读角色：可读过期时政"]="DROP POLICY current_affair_reader ON kge.current_affair; CREATE POLICY current_affair_reader ON kge.current_affair FOR SELECT TO starbuddy_kge_read USING (review_status = 'published' AND kge.reader_version_published(map_version_id));"
  ["只读角色：跨版本边不核对对端"]="DROP POLICY edge_reader ON kge.knowledge_edge; CREATE POLICY edge_reader ON kge.knowledge_edge FOR SELECT TO starbuddy_kge_read USING (status = 'active' AND kge.reader_version_published(map_version_id));"
  ["只读角色：版本判定改为定义者权限"]="ALTER FUNCTION kge.reader_version_published(uuid) SECURITY DEFINER;"
  ["只读角色：可读审核记录"]="GRANT SELECT ON kge.content_review TO starbuddy_kge_read; CREATE POLICY m ON kge.content_review FOR SELECT TO starbuddy_kge_read USING (true);"
  ["只读角色：可读核对人"]="GRANT SELECT (verified_by) ON kge.textbook_projection TO starbuddy_kge_read;"
  ["只读角色：可写标签"]="GRANT UPDATE (tag_review_status) ON kge.item_tag TO starbuddy_kge_read; CREATE POLICY m ON kge.item_tag FOR UPDATE TO starbuddy_kge_read USING (true) WITH CHECK (true);"
  ["只读角色：可读题目登记"]="GRANT SELECT ON platform.item TO starbuddy_kge_read; CREATE POLICY m ON platform.item FOR SELECT TO starbuddy_kge_read USING (true);"
  ["只读角色：可调发布函数"]="GRANT EXECUTE ON FUNCTION kge.publish_map_version(uuid) TO starbuddy_kge_read;"
  ["探针：关联不设时间上限"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.link_probe_attempt(uuid, uuid, uuid)'::regprocedure); BEGIN IF position(' AND a.occurred_at <= p.created_at + interval ''2 hours''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, ' AND a.occurred_at <= p.created_at + interval ''2 hours''', ''); END \$\$;"
  ["探针：关联用客户端提问时间"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.link_probe_attempt(uuid, uuid, uuid)'::regprocedure); BEGIN IF position('a.occurred_at >= p.created_at - interval ''5 minutes''' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'a.occurred_at >= p.created_at - interval ''5 minutes''', 'a.occurred_at >= p.asked_at - interval ''5 minutes'''); END \$\$;"
  ["探针：关联不核对学生本人"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.link_probe_attempt(uuid, uuid, uuid)'::regprocedure); BEGIN IF position('IF p_student IS NULL OR NOT platform.is_self_student(p_student) THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF p_student IS NULL OR NOT platform.is_self_student(p_student) THEN', 'IF p_student IS NULL OR NOT platform.can_read_student(p_student) THEN'); END \$\$;"
  ["行为事件：写入方不设约束"]="ALTER TABLE insight.behavior_event DROP CONSTRAINT behavior_event_writer;"
  ["行为事件：重放不标记"]="DO \$\$ DECLARE d text := pg_get_functiondef('insight.record_behavior_event(uuid, text, jsonb, timestamptz, uuid)'::regprocedure); BEGIN IF position('RETURN QUERY SELECT e.id, true;' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'RETURN QUERY SELECT e.id, true;', 'RETURN QUERY SELECT e.id, false;'); END \$\$;"
  ["复核队列：审核台可直接读队列表"]="GRANT SELECT ON platform.review_task TO starbuddy_review; CREATE POLICY rq ON platform.review_task FOR SELECT TO starbuddy_review USING (true);"
  ["复核队列：学生指针就是 student_id"]="CREATE OR REPLACE FUNCTION platform.review_student_ref(p_student uuid) RETURNS text LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS \$f\$ SELECT p_student::text \$f\$;"
  ["复核队列：审核台可抽检"]="GRANT EXECUTE ON FUNCTION platform.review_sample_spot_checks(platform.subject, timestamptz, numeric) TO starbuddy_review;"
  ["复核队列：抽检比例不设上限"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.review_sample_spot_checks(platform.subject, timestamptz, numeric)'::regprocedure); BEGIN IF position('OR p_ratio > 0.5' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR p_ratio > 0.5', ''); END \$\$;"
  ["复核队列：抽检不限往前天数"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.review_sample_spot_checks(platform.subject, timestamptz, numeric)'::regprocedure); BEGIN IF position('p_since < now() - interval ''31 days'' OR ' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'p_since < now() - interval ''31 days'' OR ', ''); END \$\$;"
  ["复核队列：抽检不按哈希"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.review_sample_spot_checks(platform.subject, timestamptz, numeric)'::regprocedure); BEGIN IF position('AND (''x'' || substr(md5(g.id::text), 1, 8))::bit(32)::bigint < floor(p_ratio * 4294967296)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'AND (''x'' || substr(md5(g.id::text), 1, 8))::bit(32)::bigint < floor(p_ratio * 4294967296)', ''); END \$\$;"
  ["复核队列：画像异议不查终态"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.enqueue_claim_dispute(uuid)'::regprocedure); BEGIN IF position('OR c.status::text IN (''refuted'', ''withdrawn'')' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'OR c.status::text IN (''refuted'', ''withdrawn'')', ''); END \$\$;"
  ["复核队列：已复核的判断可再入队"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.enqueue_claim_dispute(uuid)'::regprocedure); BEGIN IF position('IF v_status = ''resolved'' THEN' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, 'IF v_status = ''resolved'' THEN', 'IF false THEN'); END \$\$;"
  ["复核队列：学习服务可调用异议入队"]="GRANT EXECUTE ON FUNCTION platform.enqueue_claim_dispute(uuid) TO starbuddy_learning;"
  ["复核队列：指向判断的任务不限原因"]="ALTER TABLE platform.review_task DROP CONSTRAINT review_task_claim_is_dispute;"
  ["复核队列：处理中可无领取人"]="ALTER TABLE platform.review_task DROP CONSTRAINT review_task_assignment;"
  ["复核队列：详情带判断 value"]="DO \$\$ DECLARE d text := pg_get_functiondef('platform.review_task_detail(uuid)'::regprocedure); BEGIN IF position('''evidence_ids'', c.evidence_ids, ''created_at'', c.created_at)' IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, '''evidence_ids'', c.evidence_ids, ''created_at'', c.created_at)', '''evidence_ids'', c.evidence_ids, ''created_at'', c.created_at, ''value'', c.value)'); END \$\$;"
  ["复核队列：BFF 可读结案码"]="GRANT SELECT ON platform.review_resolution_code TO starbuddy_bff; CREATE POLICY rc ON platform.review_resolution_code FOR SELECT TO starbuddy_bff USING (true);"
)

# 家庭登录与会话（0029，specs/unified-shell-sprint4 H1）：由 79k_auth_session 发现
afr() {  # 函数定义里的文本替换（与 services/bff/tests/mutations.sh 的 fr 相同）；找不到模式时让变异本身失败
  printf "DO \$\$ DECLARE d text := pg_get_functiondef('%s'::regprocedure); BEGIN IF position(%s IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, %s, %s); END \$\$;" "$1" "$2" "$2" "$3"
}
# T17：登记为“无权返回 NULL”的视图函数被改成对另一户返回数据（80 号函数越权矩阵发现）
M+=(
  ["攻击面：返回 NULL 的视图函数对另一户返回数据"]="$(afr 'insight.guardian_goal_view(uuid)' "'IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN'" "'IF p_student IS NULL OR NOT EXISTS (SELECT 1 FROM platform.student_profile x WHERE x.id = p_student) THEN'")"
)
AI='platform.auth_otp_issue(text, bytea, integer, integer)'
AL='platform.auth_otp_login(text, bytea, integer, integer, text)'
AR='platform.auth_session_resolve(text)'
AS='platform.auth_issue_student_session(uuid, text, integer, integer)'
M+=(
  ["认证：验证码不检查过期"]="$(afr "$AL" "'IF NOT FOUND OR c.expires_at <= v_now THEN'" "'IF NOT FOUND THEN'")"
  ["认证：错码不计次"]="$(afr "$AL" "'SET failed_attempts = c.failed_attempts + 1,'" "'SET failed_attempts = c.failed_attempts,'")"
  ["认证：错满不作废"]="$(afr "$AL" "'>= c.max_attempts'" "'>= c.max_attempts + 100'")"
  ["认证：验证码可重用"]="$(afr "$AL" "'UPDATE platform.auth_otp_challenge SET closed_at = v_now, closed_reason = ''used'' WHERE id = c.id;'" "''")"
  ["认证：同号多家长账号不拒绝"]="$(afr "$AL" "'IF v_n > 1 THEN'" "'IF false THEN'")"
  ["认证：手机号也匹配学生账号"]="$(afr "$AL" "'WHERE ct.phone_e164 = p_phone AND a.kind = ''guardian'';'" "'WHERE ct.phone_e164 = p_phone;'")"
  ["认证：停用家长可登录"]="$(afr "$AL" "'ELSIF v_status <> ''active'' THEN'" "'ELSIF false THEN'")"
  ["认证：登录不废本设备旧令牌"]="$(afr "$AL" "'WHERE token_hash = platform.auth_token_hash(p_prev_token) AND revoked_at IS NULL;'" "'WHERE false;'")"
  ["认证：新申请不作废旧码"]="$(afr "$AI" "'SET closed_at = v_now, closed_reason = ''superseded'''" "'SET closed_at = closed_at, closed_reason = closed_reason'")"
  ["认证：同号可有两个未关闭挑战"]="DROP INDEX platform.auth_otp_open_uq;"
  ["认证：会话不查空闲"]="$(afr "$AR" "' AND s.last_seen_at + s.idle_timeout > v_now'" "''")"
  ["认证：会话不查绝对期限"]="$(afr "$AR" "' AND s.expires_at > v_now AND s.last_seen_at'" "' AND s.last_seen_at'")"
  ["认证：会话不查账号状态"]="$(afr "$AR" "'WHERE a.id = s.account_id AND a.status = ''active'''" "'WHERE a.id = s.account_id'")"
  ["认证：会话不核对来源与账号类型"]="$(afr "$AR" "'AND ((s.origin = ''otp'' AND a.kind = ''guardian'') OR (s.origin = ''guardian_handoff'' AND a.kind = ''student'')))'" "')'")"
  ["认证：登出不废会话"]="$(afr 'platform.auth_session_revoke(text)' "'WHERE token_hash = platform.auth_token_hash(p_token) AND revoked_at IS NULL;'" "'WHERE false;'")"
  ["认证：退出所有设备只废本会话"]="$(afr 'platform.auth_session_revoke_all(text)' "'WHERE account_id = v_acct AND revoked_at IS NULL;'" "'WHERE token_hash = platform.auth_token_hash(p_token) AND revoked_at IS NULL;'")"
  ["认证：学生模式不核对是哪位家长的绑定"]="$(afr "$AS" "'AND l.guardian_account_id = s.account_id AND l.status'" "'AND l.status'")"
  ["认证：学生模式认已解除的绑定"]="$(afr "$AS" "'AND l.status = ''active'') THEN'" "') THEN'")"
  ["认证：学生模式不核对当前账号"]="$(afr "$AS" "'OR platform.current_account_id() IS DISTINCT FROM s.account_id'" "''")"
  ["认证：学生模式不查隐私政策同意"]="$(afr "$AS" "'IF coalesce((SELECT cr.decision'" "'IF false AND coalesce((SELECT cr.decision'")"
  ["认证：不满 14 不要求监护人同意"]="$(afr "$AS" "'(v_birth IS NULL OR (v_birth + interval ''1 month'' - interval ''1 day'' + interval ''14 years'')::date > v_today)'" "'false'")"
  ["认证：出生年月为空按已满 14"]="$(afr "$AS" "'v_birth IS NULL OR '" "''")"
  ["认证：按出生月第一天算年龄"]="$(afr "$AS" "'v_birth + interval ''1 month'' - interval ''1 day'' + interval ''14 years'''" "'v_birth + interval ''14 years'''")"
  ["认证：学生模式不废家长会话"]="$(afr "$AS" "'UPDATE platform.auth_session SET revoked_at = v_now, revoked_reason = ''student_mode'' WHERE id = s.id;'" "''")"
  ["认证：限流不设上限"]="$(afr 'platform.auth_rate_hit(text, bytea, integer, integer)' "'RETURN v_hits <= p_limit;'" "'RETURN true;'")"
  ["认证：限流不清旧窗口"]="$(afr 'platform.auth_rate_hit(text, bytea, integer, integer)' "'DELETE FROM platform.auth_rate_counter WHERE bucket = p_bucket AND key_digest = p_key AND window_start < v_start;'" "''")"
  ["认证：BFF 可直接读会话表"]="GRANT SELECT ON platform.auth_session TO starbuddy_bff; CREATE POLICY m ON platform.auth_session FOR SELECT TO starbuddy_bff USING (true);"
  ["认证：学习服务可解析会话"]="GRANT EXECUTE ON FUNCTION platform.auth_session_resolve(text) TO starbuddy_learning;"
  ["认证：BFF 可直接建会话"]="GRANT EXECUTE ON FUNCTION platform.auth_new_session(uuid, text, uuid, timestamptz, integer, integer) TO starbuddy_bff;"
)

# 近期登录（0079，specs/b22-in-process-state PR 1）：由 79zx_auth_recent_login 发现。DBMUT_FILTER=近期登录 只跑这一组
RL='platform.auth_session_recent_login(text, interval)'
M+=(
  ["近期登录：不看签发时间"]="$(afr "$RL" "'AND s.created_at > v_now - p_window AND s.created_at <= v_now'" "''")"
  ["近期登录：窗口左闭"]="$(afr "$RL" "'s.created_at > v_now - p_window'" "'s.created_at >= v_now - p_window'")"
  ["近期登录：签发时间可晚于当前时钟"]="$(afr "$RL" "' AND s.created_at <= v_now'" "''")"
  ["近期登录：认学生模式会话"]="$(afr "$RL" "'AND s.origin = ''otp'' AND a.kind = ''guardian'''" "''")"
  ["近期登录：不查撤销"]="$(afr "$RL" "'s.revoked_at IS NULL AND '" "''")"
  ["近期登录：不查绝对期限"]="$(afr "$RL" "'s.expires_at > v_now AND '" "''")"
  ["近期登录：不查空闲"]="$(afr "$RL" "' AND s.last_seen_at + s.idle_timeout > v_now'" "''")"
  ["近期登录：不查账号状态"]="$(afr "$RL" "'a.status = ''active'' AND '" "''")"
  ["近期登录：窗口不卡上限"]="$(afr "$RL" "' OR p_window > interval ''1 hour'''" "''")"
  ["近期登录：窗口不卡下限"]="$(afr "$RL" "' OR p_window < interval ''1 minute'''" "''")"
  ["近期登录：时钟用系统时间"]="$(afr "$RL" "'v_now timestamptz := platform.auth_now();'" "'v_now timestamptz := now();'")"
  ["近期登录：查询时刷新最近活动"]="$(afr "$RL" "' STABLE '" "' VOLATILE '") $(afr "$RL" "'  RETURN EXISTS ('" "'  UPDATE platform.auth_session SET last_seen_at = v_now WHERE token_hash = v_hash; RETURN EXISTS ('")"
  ["近期登录：学习服务可调用"]="GRANT EXECUTE ON FUNCTION $RL TO starbuddy_learning;"
)

# 提醒计时（0080，specs/b22-in-process-state PR 2）：由 79zy_auth_rest 发现。DBMUT_FILTER=提醒计时 只跑这一组
RT='platform.auth_session_rest_touch(text, interval)'
RA='platform.auth_session_rest_ack(text)'
M+=(
  ["提醒计时：停够也不从头计"]="$(afr "$RT" "' OR v_now - s.rest_last >= p_break'" "''")"
  ["提醒计时：停的时长按大于算"]="$(afr "$RT" "'v_now - s.rest_last >= p_break'" "'v_now - s.rest_last > p_break'")"
  ["提醒计时：时钟倒退不从头计"]="$(afr "$RT" "' OR v_now < s.rest_since'" "''")"
  ["提醒计时：每次都从头计"]="$(afr "$RT" "'THEN v_now ELSE s.rest_since END'" "'THEN v_now ELSE v_now END'")"
  ["提醒计时：不记最近一次请求"]="$(afr "$RT" "'         rest_last = v_now'" "'         rest_last = coalesce(s.rest_last, v_now)'")"
  ["提醒计时：家长会话也计"]="$(afr "$RT" "'AND s.origin = ''guardian_handoff'''" "''")"
  ["提醒计时：不查撤销"]="$(afr "$RT" "'s.revoked_at IS NULL AND '" "''")"
  ["提醒计时：不查空闲"]="$(afr "$RT" "' AND s.last_seen_at + s.idle_timeout > v_now'" "''")"
  ["提醒计时：不查绝对期限"]="$(afr "$RT" "'s.expires_at > v_now AND '" "''")"
  ["提醒计时：不查账号状态"]="$(afr "$RT" "'a.status = ''active'' AND '" "''")"
  ["提醒计时：不核对账号是学生"]="$(afr "$RT" "' AND a.kind = ''student'''" "''")"
  ["提醒计时：休息时长不卡上限"]="$(afr "$RT" "' OR p_break > interval ''240 minutes'''" "''")"
  ["提醒计时：休息时长不卡下限"]="$(afr "$RT" "' OR p_break < interval ''1 minute'''" "''")"
  ["提醒计时：时钟用系统时间"]="$(afr "$RT" "'v_now timestamptz := platform.auth_now();'" "'v_now timestamptz := now();'")"
  ["提醒计时：确认不重置"]="$(afr "$RA" "'SET rest_since = v_now, rest_last = v_now'" "'SET rest_since = coalesce(s.rest_since, v_now), rest_last = v_now'")"
  ["提醒计时：确认认家长会话"]="$(afr "$RA" "'AND s.origin = ''guardian_handoff'''" "''")"
  ["提醒计时：确认不查撤销"]="$(afr "$RA" "'s.revoked_at IS NULL AND '" "''")"
  ["提醒计时：确认不查账号状态"]="$(afr "$RA" "'a.status = ''active'' AND '" "''")"
  ["提醒计时：两列可一空一非空"]="ALTER TABLE platform.auth_session DROP CONSTRAINT auth_session_rest_pair;"
  ["提醒计时：最近一次可早于开始"]="ALTER TABLE platform.auth_session DROP CONSTRAINT auth_session_rest_order;"
  ["提醒计时：学习服务可调用"]="GRANT EXECUTE ON FUNCTION $RT TO starbuddy_learning;"
  ["提醒计时：BFF 可直接改两列"]="GRANT UPDATE (rest_since, rest_last) ON platform.auth_session TO starbuddy_bff;"
)

# 导出包暂存（0081，specs/b22-in-process-state PR 3）：由 79zz_export_package 发现（删除覆盖由 79q）。DBMUT_FILTER=导出暂存 只跑这一组
EP='platform.export_package_put(text, uuid, uuid, bytea)'
EC='platform.export_package_claim(text, uuid, uuid)'
EF='platform.export_package_finish(text, integer, boolean)'
M+=(
  ["导出暂存：收别的账号发起的任务"]="$(afr "$EP" "' AND j.requested_by = platform.current_account_id()'" "''")"
  ["导出暂存：收凭据对不上的任务"]="$(afr "$EP" "' AND j.download_ref_digest = v_digest'" "''")"
  ["导出暂存：收学生对不上的任务"]="$(afr "$EP" "' AND j.student_id = p_student'" "''")"
  ["导出暂存：不限 1 小时"]="$(afr "$EP" "'least(v_job_expires, now() + interval ''1 hour'')'" "'v_job_expires'") ALTER TABLE platform.export_package DROP CONSTRAINT export_package_hold;"
  ["导出暂存：单包不设上限"]="$(afr "$EP" "'IF v_size > 8388608 THEN'" "'IF false THEN'") ALTER TABLE platform.export_package DROP CONSTRAINT export_package_body_check;"
  ["导出暂存：总量不设上限"]="$(afr "$EP" "' + v_size > 67108864'" "' + v_size < 0'")"
  ["导出暂存：条数不设上限"]="$(afr "$EP" "'WHERE e.expires_at > now()) >= 200'" "'WHERE e.expires_at > now()) >= 200000'")"
  ["导出暂存：过期的也算总量"]="$(afr "$EP" "'(SELECT coalesce(sum(octet_length(e.body)), 0) FROM platform.export_package e WHERE e.expires_at > now())'" "'(SELECT coalesce(sum(octet_length(e.body)), 0) FROM platform.export_package e)'")"
  ["导出暂存：占用不核对账号"]="$(afr "$EC" "' OR e.account_id IS DISTINCT FROM platform.current_account_id()'" "''")"
  ["导出暂存：占用不核对任务"]="$(afr "$EC" "'NOT FOUND OR e.export_job_id <> p_job OR '" "'NOT FOUND OR '")"
  ["导出暂存：占用不核对学生"]="$(afr "$EC" "' OR e.student_id <> p_student'" "''")"
  ["导出暂存：占用不再核绑定"]="$(afr "$EC" "'IF NOT (platform.is_linked_guardian(p_student) OR coalesce(platform.student_self_rights_eligible(p_student), false))'" "'IF false'")"
  ["导出暂存：占用不查删除请求"]="$(afr "$EC" "'(r.status = ''executed'' OR (r.status = ''pending'' AND r.confirmed_at IS NOT NULL))'" "'r.status = ''executed'''")"
  ["导出暂存：过期仍可占用"]="$(afr "$EC" "'IF e.expires_at <= now() THEN'" "'IF false THEN'")"
  ["导出暂存：占用不排他"]="$(afr "$EC" "'IF e.claim_until IS NOT NULL AND e.claim_until > now() THEN'" "'IF false THEN'")"
  ["导出暂存：占用不设次数上限"]="$(afr "$EC" "'IF e.attempts >= 3 THEN'" "'IF false THEN'") ALTER TABLE platform.export_package DROP CONSTRAINT export_package_attempts_check;"
  ["导出暂存：占用超时 1 小时"]="$(afr "$EC" "'claim_until = now() + interval ''2 minutes'''" "'claim_until = now() + interval ''1 hour'''")"
  ["导出暂存：占用不记序号"]="$(afr "$EC" "'claim_seq = x.claim_seq + 1'" "'claim_seq = greatest(x.claim_seq, 1)'")"
  ["导出暂存：写完不作废"]="$(afr "$EF" "'      PERFORM platform.export_package_drop(e.download_ref_digest);  -- 送达即作废'" "'      NULL;  -- 送达即作废'")"
  ["导出暂存：释放即作废"]="$(afr "$EF" "'  UPDATE platform.export_package x SET claim_until = NULL WHERE x.download_ref_digest = e.download_ref_digest;'" "'  PERFORM platform.export_package_drop(e.download_ref_digest);'")"
  ["导出暂存：次数用完释放不作废"]="$(afr "$EF" "'    RETURN ''released_final'';'" "'    UPDATE platform.export_package x SET claim_until = NULL WHERE x.download_ref_digest = e.download_ref_digest; RETURN ''released_final'';'") $(afr "$EF" "'  IF e.attempts >= 3 THEN
    PERFORM platform.export_package_drop(e.download_ref_digest);'" "'  IF e.attempts >= 3 THEN'")"
  ["导出暂存：旧占用的释放解除新占用"]="$(afr "$EF" "' OR e.claim_seq <> p_seq'" "''")"
  ["导出暂存：别的账号可结算"]="$(afr "$EF" "'  IF FOUND AND e.account_id IS DISTINCT FROM platform.current_account_id() THEN'" "'  IF false THEN'")"
  ["导出暂存：解除绑定不清暂存"]="DROP TRIGGER export_package_on_unlink ON platform.guardian_student_link;"
  ["导出暂存：解除绑定清掉全部家长的"]="$(afr 'platform.export_package_on_unlink()' "'NEW.student_id, NEW.guardian_account_id'" "'NEW.student_id, NULL'")"
  ["导出暂存：删除确认不清暂存"]="DROP TRIGGER export_package_on_erasure_confirm ON platform.erasure_request;"
  ["导出暂存：删除发起即清暂存"]="DROP TRIGGER export_package_on_erasure_confirm ON platform.erasure_request; CREATE TRIGGER export_package_on_erasure_confirm AFTER INSERT ON platform.erasure_request FOR EACH ROW EXECUTE FUNCTION platform.export_package_on_erasure_confirm();"
  ["导出暂存：清理不分账号"]="$(afr 'platform.export_package_purge(uuid, uuid)' "' AND (p_account IS NULL OR account_id = p_account)'" "''")"
  ["导出暂存：保留期清理删未过期的"]="$(afr 'platform.retention_purge_export_package(timestamptz, integer)' "'WHERE x.expires_at <= p_now'" "'WHERE true'")"
  ["导出暂存：保留期清理不分批"]="$(afr 'platform.retention_purge_export_package(timestamptz, integer)' "' LIMIT p_batch'" "''")"
  ["导出暂存：不随删除执行删除"]="UPDATE platform.personal_table_registry SET strategy = 'exempt', exempt_reason = 'x', delete_order = NULL, erase_scope = NULL WHERE relname = 'export_package'; REVOKE DELETE ON platform.export_package FROM starbuddy_eraser;"
  ["导出暂存：不挂删除封口"]="DROP TRIGGER erasure_fence ON platform.export_package;"
  ["导出暂存：BFF 可直接读表"]="GRANT SELECT ON platform.export_package TO starbuddy_bff; CREATE POLICY m ON platform.export_package FOR SELECT TO starbuddy_bff USING (true);"
  ["导出暂存：BFF 可按学生清掉"]="GRANT EXECUTE ON FUNCTION platform.export_package_purge(uuid, uuid) TO starbuddy_bff;"
  ["导出暂存：学习服务可占用"]="GRANT EXECUTE ON FUNCTION $EC TO starbuddy_learning;"
)

# 计量只读函数（0030，specs/unified-shell-sprint4 H3）：由 79l_meter_guard 发现（去掉授权检查也被 80 的函数越权矩阵发现）
MG='platform.meter_guard_status(uuid)'
M+=(
  ["计量只读：去掉授权检查"]="$(afr "$MG" "'IF p_student IS NULL OR NOT platform.can_read_student(p_student) THEN'" "'IF p_student IS NULL THEN'")"
  ["计量只读：只认学生本人"]="$(afr "$MG" "'NOT platform.can_read_student(p_student)'" "'NOT platform.is_self_student(p_student)'")"
  ["计量只读：只认家长"]="$(afr "$MG" "'NOT platform.can_read_student(p_student)'" "'NOT platform.is_linked_guardian(p_student)'")"
  ["计量只读：用档位上限代替生效上限"]="$(afr "$MG" "'v_cap := platform.meter_daily_cap(p_student);'" "'v_cap := platform.meter_plan_daily_cap(p_student);'")"
  ["计量只读：剩余分钟可为负"]="$(afr "$MG" "'greatest(v_cap - v_used, 0)'" "'v_cap - v_used'")"
  ["计量只读：时钟用系统时间"]="$(afr "$MG" "'v_now timestamptz := platform.meter_now();'" "'v_now timestamptz := now();'")"
  ["计量只读：宵禁起止不取家长设置"]="$(afr "$MG" "'coalesce(g.curfew_start, time ''22:00''), coalesce(g.curfew_end, time ''06:00'')'" "'time ''22:00'', time ''06:00'''")"
  ["计量只读：自练按 UTC 换日"]="$(afr "$MG" "'v_day_start := (v_now AT TIME ZONE ''Asia/Shanghai'')::date::timestamp AT TIME ZONE ''Asia/Shanghai'';'" "'v_day_start := date_trunc(''day'', v_now);'")"
  ["计量只读：留存每天 6 次自练"]="$(afr "$MG" "'greatest(5 - v_practice, 0)'" "'greatest(6 - v_practice, 0)'")"
  ["计量只读：非留存态也给自练次数"]="$(afr "$MG" "'CASE WHEN v_state = ''retained'' THEN greatest(5 - v_practice, 0) END'" "'greatest(5 - coalesce(v_practice, 0), 0)'")"
  ["计量只读：试用结束时间取开始时间"]="$(afr "$MG" "'SELECT x.period_end INTO v_trial_end'" "'SELECT x.period_start INTO v_trial_end'")"
  ["计量只读：返回设置人"]="$(afr "$MG" "'''as_of'', v_now);'" "'''as_of'', v_now, ''updated_by'', (SELECT g.updated_by FROM platform.student_time_guard g WHERE g.student_id = p_student));'")"
  ["计量只读：学习服务可调用"]="GRANT EXECUTE ON FUNCTION $MG TO starbuddy_learning;"
  ["计量只读：对 PUBLIC 开放"]="GRANT EXECUTE ON FUNCTION $MG TO PUBLIC;"
)

# 收回 0002 旧登录入口对 BFF 的授权（0031，specs/unified-shell-sprint4 H2）：由 20_rls_household 与授权快照发现
M+=(
  ["旧入口：BFF 可调旧注册"]="GRANT EXECUTE ON FUNCTION platform.signup_guardian(text) TO starbuddy_bff;"
  ["旧入口：BFF 可按号码查账号"]="GRANT EXECUTE ON FUNCTION platform.lookup_accounts_by_phone(text) TO starbuddy_bff;"
)

# SIE-03（0032–0035，specs/sie-03-dispute-reconcile PR①）：由 79m–79p 与 80 发现。DBMUT_FILTER=SIE-03 只跑这一组
RD='insight.raise_dispute(uuid, text, uuid, uuid, text, uuid)'
DG='insight.dispute_guard()'
IG='insight.intervention_guard()'
IC='insight.intervention_claims_ok(uuid, uuid[])'
PG='insight.exam_prediction_guard()'
RG='insight.exam_reconciliation_guard()'
FD='insight.freeze_due_predictions(timestamptz)'
EP='insight.submit_exam_plan(uuid, platform.subject, text, date, numeric, text[])'
ES='insight.submit_exam_score(uuid, uuid, numeric)'
EX='platform.execute_due_erasures(timestamptz)'
EC='platform.confirm_erasure(uuid)'
EK='platform.cancel_erasure(uuid)'
ER='platform.request_erasure(uuid)'
EE='platform.export_student_data(uuid)'
EI='platform.erasure_in_progress(uuid)'
M+=(
  ["SIE-03 异议：认已解除的绑定"]="$(afr "$RD" "'WHERE l.student_id = c.student_id AND l.status = ''active'' AND a.id = p_raised_by'" "'WHERE l.student_id = c.student_id AND a.id = p_raised_by'")"
  ["SIE-03 异议：不核对可见范围"]="$(afr "$RD" "'OR NOT (CASE v_role WHEN ''student'' THEN ''student'' ELSE ''guardian'' END = ANY (c.visibility))'" "''")"
  ["SIE-03 异议：终态判断可提异议"]="$(afr "$RD" "'IF c.status NOT IN (''hypothesis'', ''established'', ''to_verify'') OR c.expires_at <= now()'" "'IF c.expires_at <= now()'")"
  ["SIE-03 异议：我其实会提交时不核对判断已转待验证"]="DROP TRIGGER dispute_i_know_moved ON insight.dispute;"
  ["SIE-03 异议：家长可提那次只是失误"]="$(afr "$RD" "'IF p_kind = ''one_off_slip'' AND v_role <> ''student'' THEN'" "'IF false THEN'")"
  ["SIE-03 异议：失误不核对作答属于该学生"]="$(afr "$RD" "'OR NOT EXISTS (SELECT 1 FROM platform.attempt a WHERE a.attempt_id = p_attempt AND a.student_id = c.student_id)'" "''")"
  ["SIE-03 异议：数据有误不核对事实属于该学生"]="$(afr "$RD" "'WHEN ''attempt'' THEN EXISTS (SELECT 1 FROM platform.attempt a WHERE a.attempt_id = p_fact_id AND a.student_id = c.student_id)'" "'WHEN ''attempt'' THEN true'")"
  ["SIE-03 异议：数据有误不进复核队列"]="$(afr "$RD" "'v_task := platform.enqueue_claim_dispute(p_claim);'" "'v_task := NULL;'")"
  ["SIE-03 异议：学生与家长合并限额"]="$(afr "$RD" "' AND d.raised_by_role = v_role'" "''")"
  ["SIE-03 异议：结案不核对判断状态"]="$(afr "$DG" "'IF (NEW.kind = ''i_know'' AND NEW.status = ''resolved_supported'' AND v_claim IS DISTINCT FROM ''refuted'')'" "'IF (false)'")"
  ["SIE-03 异议：事实更正不查更正行"]="$(afr "$DG" "'IF NEW.status = ''fact_corrected'' AND NOT (CASE NEW.fact_kind'" "'IF false AND NOT (CASE NEW.fact_kind'")"
  ["SIE-03 异议：验证题不限数量"]="ALTER TABLE insight.dispute DROP CONSTRAINT dispute_refs_count;"
  ["SIE-03 异议：可单独删除"]="$(afr "$DG" "'RAISE EXCEPTION ''异议只随删除请求删除'' USING ERRCODE = ''insufficient_privilege'';'" "'RETURN OLD;'")"
  ["SIE-03 异议：BFF 可读别人提的"]="DROP POLICY dispute_raiser_read ON insight.dispute; CREATE POLICY dispute_raiser_read ON insight.dispute FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["SIE-03 异议：BFF 可读验证任务引用"]="GRANT SELECT (verification_task_refs) ON insight.dispute TO starbuddy_bff;"
  ["SIE-03 动作：可引用待验证或过期的判断"]="$(afr "$IC" "' AND c.status IN (''hypothesis'', ''established'') AND c.expires_at > now())'" "')'")"
  ["SIE-03 动作：下发不再核判断"]="$(afr "$IG" "'RAISE EXCEPTION ''引用的判断已终结、过期或转为待验证，不能下发'' USING ERRCODE = ''check_violation'';'" "'NULL;'")"
  ["SIE-03 动作：未签字可下发"]="$(afr "$IG" "'IF NOT EXISTS (SELECT 1 FROM insight.intervention_rule_signoff s WHERE s.rule_key = NEW.rule_key AND s.params_version = NEW.params_version) THEN'" "'IF false THEN'")"
  ["SIE-03 动作：签字不核参数版本"]="$(afr "$IG" "' AND s.params_version = NEW.params_version'" "''")"
  ["SIE-03 动作：新建可直接下发"]="$(afr "$IG" "'IF NEW.status <> ''suggested'' OR NEW.dispatched_at IS NOT NULL THEN'" "'IF false THEN'")"
  ["SIE-03 动作：学生家长可读"]="GRANT SELECT ON insight.intervention_log TO starbuddy_bff; CREATE POLICY m ON insight.intervention_log FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["SIE-03 预测：冻结后可改"]="$(afr "$PG" "'IF TG_OP = ''UPDATE'' AND OLD.frozen_at IS NOT NULL THEN'" "'IF false THEN'")"
  ["SIE-03 预测：零点后可改"]="$(afr "$PG" "'RAISE EXCEPTION ''考试当天零点起预测不能再修改'' USING ERRCODE = ''check_violation'';'" "'NULL;'")"
  ["SIE-03 预测：冻结后可删"]="$(afr "$PG" "'RAISE EXCEPTION ''预测只随删除请求删除'' USING ERRCODE = ''insufficient_privilege'';'" "'RETURN OLD;'")"
  ["SIE-03 预测：不核对对应判断"]="$(afr "$PG" "'IF NOT EXISTS (SELECT 1 FROM insight.claim c WHERE c.id = NEW.claim_id AND c.student_id = NEW.student_id AND c.target_type = ''exam'') THEN'" "'IF false THEN'")"
  ["SIE-03 预测：区间级别可改"]="ALTER TABLE insight.exam_prediction DROP CONSTRAINT exam_prediction_level_check;"
  ["SIE-03 预测：按 UTC 零点冻结"]="$(afr 'insight.exam_freeze_at(date)' "'AT TIME ZONE ''Asia/Shanghai'''" "'AT TIME ZONE ''UTC'''")"
  ["SIE-03 预测：可提前冻结"]="$(afr "$FD" "'p_now > now() OR '" "''")"
  ["SIE-03 预测：冻结不看考试日期"]="$(afr "$FD" "' AND insight.exam_freeze_at(e.exam_date) <= p_now'" "''")"
  ["SIE-03 考试安排：不核对录入人"]="$(afr "$EP" "'IF v_role IS NULL THEN'" "'IF false THEN'")"
  ["SIE-03 考试安排：满分不限"]="$(afr "$EP" "'OR p_full_score IS NULL OR p_full_score NOT BETWEEN 1 AND 300 OR p_full_score % 1 <> 0'" "'OR p_full_score IS NULL'")"
  ["SIE-03 考试安排：同一场考试不复用"]="$(afr "$EP" "'AND e.raw_score IS NULL AND e.superseded_at IS NULL;'" "'AND false;'")"
  ["SIE-03 成绩：不核对安排属于该学生"]="$(afr "$ES" "'WHERE e.id = p_plan AND e.student_id = p_student AND e.raw_score IS NULL'" "'WHERE e.id = p_plan AND e.raw_score IS NULL'")"
  ["SIE-03 对账：偏差方向不限四值"]="ALTER TABLE insight.exam_reconciliation DROP CONSTRAINT exam_reconciliation_deviation_directions_check;"
  ["SIE-03 对账：不按安排匹配成绩"]="$(afr "$RG" "' OR e.plan_record_id IS DISTINCT FROM p.exam_record_id THEN'" "' THEN'")"
  ["SIE-03 对账：句子不核对读者可见"]="$(afr "$RG" "' AND NEW.audience <@ c.visibility'" "''")"
  ["SIE-03 对账：句子不核对模板审核"]="$(afr "$RG" "' AND t.status = ''approved'''" "''")"
  ["SIE-03 对账：句子不查过期"]="$(afr "$RG" "' AND c.expires_at > now()'" "''")"
  ["SIE-03 对账：区间内外信调用方"]="$(afr "$RG" "'NEW.in_interval := e.raw_score BETWEEN p.interval_low AND p.interval_high;'" "'NULL;'")"
  ["SIE-03 删除：清单漏登记一张表"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'insight' AND relname = 'behavior_event';"
  ["SIE-03 删除：某表谓词失效"]="UPDATE platform.personal_table_registry SET student_predicate = 'student_id = \$1 AND false' WHERE nspname = 'insight' AND relname = 'behavior_event';"
  # W13 技术债 T20：原先只由 79q 的前置断言发现，79p 补了探针数据与直接核对后由 79p 第三节发现
  ["SIE-03 删除：探针谓词失效"]="UPDATE platform.personal_table_registry SET student_predicate = 'student_id = \$1 AND false' WHERE nspname = 'insight' AND relname = 'confidence_probe';"
  ["SIE-03 删除：探针谓词指向别的学生"]="UPDATE platform.personal_table_registry SET student_predicate = 'student_id <> \$1' WHERE nspname = 'insight' AND relname = 'confidence_probe';"
  ["SIE-03 删除：冷静期可提前"]="$(afr "$EX" "' AND x.cooling_off_until <= p_now'" "''")"
  ["SIE-03 删除：可传将来时间"]="$(afr "$EX" "'p_now > now() OR '" "''")"
  ["SIE-03 删除：不核对发起人绑定"]="$(afr "$EX" "'IF r.requested_by_kind = ''guardian'' AND NOT EXISTS ('" "'IF false AND NOT EXISTS ('")"
  ["SIE-03 删除：不停用学生账号"]="$(afr "$EX" "'UPDATE platform.account SET status = ''disabled'' WHERE id = v_account;'" "''")"
  ["SIE-03 删除：函数属主 authz 可删个人层表"]="GRANT DELETE ON insight.claim TO starbuddy_authz;"
  ["SIE-03 删除：守卫不核对角色"]="$(afr "$EI" "'current_user = ''starbuddy_eraser'' AND '" "''")"
  # 0069 起 guard_fact_update 对 authz 不再调用判定函数，79p 第四节原有断言碰不到它，这条曾存活（2026-12-18 核对）；
  # 现由 79p 第四节在保存点里误授 authz 判定函数执行权与建档进度 DELETE 后的两条断言发现
  ["SIE-03 删除：守卫认函数属主 authz"]="$(afr "$EI" "'current_user = ''starbuddy_eraser'''" "'current_user IN (''starbuddy_eraser'', ''starbuddy_authz'')'")"
  ["SIE-03 删除：守卫不核对学生"]="$(afr "$EI" "' AND coalesce(current_setting(''starbuddy.erasure_student'', true), '''') = p_student::text'" "''")"
  ["SIE-03 删除：建档事实守卫不放行"]="$(afr 'insight.guard_fact_update()' "'IF platform.erasure_in_progress(OLD.student_id) THEN'" "'IF false THEN'")"
  ["SIE-03 删除：确认不限发起人"]="$(afr "$EC" "' OR r.requested_by IS DISTINCT FROM platform.current_account_id()'" "''")"
  ["SIE-03 删除：确认不限时"]="$(afr "$EC" "'IF r.requested_at < now() - interval ''24 hours'' THEN'" "'IF false THEN'")"
  ["SIE-03 删除：冷静期 1 天"]="$(afr "$EC" "'cooling_off_until = now() + interval ''7 days'''" "'cooling_off_until = now() + interval ''1 days'''")"
  ["SIE-03 删除：已执行可撤回"]="$(afr "$EK" "'IF r.status = ''executed'' THEN'" "'IF false THEN'")"
  ["SIE-03 删除：撤回不限绑定"]="$(afr "$EK" "'IF NOT FOUND OR r.requested_by_kind <> ''guardian'' OR NOT platform.is_linked_guardian(r.student_id) THEN'" "'IF NOT FOUND OR r.requested_by_kind <> ''guardian'' THEN'")"
  ["SIE-03 删除：学生本人可发起"]="$(afr "$ER" "'NOT platform.is_linked_guardian(p_student)'" "'NOT platform.can_read_student(p_student)'")"
  ["SIE-03 删除：已删除的档案可再发起"]="$(afr "$ER" "'IF EXISTS (SELECT 1 FROM platform.student_profile s WHERE s.id = p_student AND s.erased_at IS NOT NULL) THEN'" "'IF false THEN'")"
  ["SIE-03 删除：学生可读删除请求"]="DROP POLICY erasure_request_guardian_read ON platform.erasure_request; CREATE POLICY erasure_request_guardian_read ON platform.erasure_request FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["SIE-03 导出：学生自述可导出"]="UPDATE platform.personal_table_registry SET export_topic = 'self_reports', export_columns = ARRAY['field_id', 'value'] WHERE nspname = 'insight' AND relname = 'self_report';"
  ["SIE-03 导出：异议不按提出人过滤"]="UPDATE platform.personal_table_registry SET export_filter = NULL WHERE nspname = 'insight' AND relname = 'dispute';"
  ["SIE-03 导出：导出字典外的推断参数"]="UPDATE platform.personal_table_registry SET export_columns = export_columns || ARRAY['p_mastery'] WHERE nspname = 'platform' AND relname = 'mastery_estimate';"
  ["SIE-03 导出：导出预测区间"]="UPDATE platform.personal_table_registry SET export_topic = 'predictions', export_columns = ARRAY['interval_low', 'interval_high'] WHERE nspname = 'insight' AND relname = 'exam_prediction';"
  ["SIE-03 导出：学生本人可导出"]="$(afr "$EE" "'NOT platform.is_linked_guardian(p_student)'" "'NOT platform.can_read_student(p_student)'")"
  ["SIE-03 导出：下载凭据原文入库"]="$(afr 'platform.export_build(uuid, text)' "'sha256(convert_to(v_ref, ''UTF8''))'" "'sha256(convert_to(''fixed'', ''UTF8''))'")"
  ["攻击面：新函数删除个人层表"]="CREATE FUNCTION platform.t_evil_purge(p uuid) RETURNS void LANGUAGE sql SET search_path = pg_catalog AS \$f\$ DELETE FROM insight.claim WHERE student_id = p \$f\$; REVOKE EXECUTE ON FUNCTION platform.t_evil_purge(uuid) FROM PUBLIC;"
  ["攻击面：删除执行身份有成员"]="CREATE ROLE t_eraser_member IN ROLE starbuddy_eraser;"
)
# 自述、异议、整档删除的两会话并发（specs/sie-deletion-generation 第 1 步）：由 run.sh 末尾 source 的 db/tests/race_sie.sh 发现。
# DBMUT_FILTER=SIE 并发 只跑这一组
M+=(
  ["SIE 并发：删除不锁档案行"]="$(afr "$EX" "'WHERE s.id = r.student_id FOR UPDATE;'" "'WHERE s.id = r.student_id;'")"
  ["SIE 并发：提异议不加咨询锁"]="$(afr "$RD" "'PERFORM pg_advisory_xact_lock(hashtextextended(''insight.dispute:'' || c.student_id::text, 0));'" "''")"
  ["SIE 并发：异议终态可改"]="$(afr "$DG" "'IF OLD.status IN (''resolved_supported'', ''resolved_unsupported'', ''fact_corrected'', ''rejected'', ''withdrawn'') THEN'" "'IF false THEN'")"
)
# 删除封口（0067，specs/sie-deletion-generation PR 2a）：由 79zn 与 race_sie.sh 的场景 S5–S7 发现。DBMUT_FILTER=删除封口 只跑这一组
FZ='platform.erasure_fence()'
M+=(
  ["删除封口：守卫不锁档案行"]="$(afr "$FZ" "' FOR KEY SHARE;'" "';'")"
  ["删除封口：守卫不查已删除"]="$(afr "$FZ" "'IF NOT FOUND OR v_erased IS NOT NULL THEN'" "'IF NOT FOUND THEN'")"
  ["删除封口：守卫不查档案存在"]="$(afr "$FZ" "'IF NOT FOUND OR v_erased IS NOT NULL THEN'" "'IF v_erased IS NOT NULL THEN'")"
  ["删除封口：漏挂家长观察"]="DROP TRIGGER erasure_fence ON insight.guardian_report;"
  ["删除封口：漏挂周报"]="DROP TRIGGER erasure_fence ON insight.weekly_report;"
  ["删除封口：守卫授给 BFF"]="GRANT EXECUTE ON FUNCTION platform.erasure_fence() TO starbuddy_bff;"
  ["攻击面：删除封口守卫不固定 pg_temp"]="ALTER FUNCTION platform.erasure_fence() SET search_path = pg_catalog, platform;"
)
# 代号与过期版本拒绝（0068，specs/sie-deletion-generation PR 2b）：由 79zo 与 race_sie.sh 的场景 S8 发现。DBMUT_FILTER=代号 只跑这一组
GS='insight.submit_self_report(uuid, text, jsonb, integer)'
GG='insight.submit_guardian_report(uuid, text, jsonb, integer)'
M+=(
  ["代号：自述不核对代号"]="$(afr "$GS" "'IF v_gen <> p_expected_generation THEN'" "'IF false THEN'")"
  ["代号：家长观察不核对代号"]="$(afr "$GG" "'IF v_gen <> p_expected_generation THEN'" "'IF false THEN'")"
  ["代号：自述可不带代号"]="$(afr "$GS" "' OR p_expected_generation IS NULL OR p_expected_generation < 0 THEN'" "' THEN'")"
  ["代号：自述不加字段锁"]="$(afr "$GS" "'PERFORM pg_advisory_xact_lock('" "'PERFORM abs('")"
  ["代号：家长代号不分家长"]="$(afr "$GG" "' AND r.guardian_account_id = v_me AND r.field_id = p_field;'" "' AND r.field_id = p_field;'")"
  ["代号：视图里家长代号不分家长"]="$(afr 'insight.onboarding_view(uuid)' "'WHERE r.student_id = p_student AND r.guardian_account_id = v_me GROUP BY r.field_id'" "'WHERE r.student_id = p_student GROUP BY r.field_id'")"
  ["代号：同一键下可重号"]="DROP INDEX insight.self_report_generation_key;"
  ["攻击面：自述写入不固定 pg_temp"]="ALTER FUNCTION $GS SET search_path = pg_catalog, insight, platform;"
)

# 建档答案逐条删除（0069，specs/sie-deletion-generation 3a）：由 79zp 与 race_sie.sh 的场景 S9 发现。DBMUT_FILTER=删除： 只跑这一组
DS='insight.delete_self_report(uuid, text, integer)'
DG='insight.delete_guardian_report(uuid, text, integer)'
M+=(
  ["删除：自述删除不核对代号"]="$(afr "$DS" "'IF v_gen <> p_expected_generation THEN'" "'IF false THEN'")"
  ["删除：家长删除不核对代号"]="$(afr "$DG" "'IF v_gen <> p_expected_generation THEN'" "'IF false THEN'")"
  ["删除：自述删除可不带代号"]="$(afr "$DS" "' OR p_expected_generation IS NULL OR p_expected_generation < 0 THEN'" "' THEN'")"
  ["删除：自述删除不加字段锁"]="$(afr "$DS" "'PERFORM pg_advisory_xact_lock('" "'PERFORM abs('")"
  ["删除：墓碑代号不加一"]="$(afr "$DS" "'VALUES (p_student, p_field, NULL, platform.current_account_id(), v_gen + 1);'" "'VALUES (p_student, p_field, NULL, platform.current_account_id(), v_gen);'")"
  ["删除：自述历史不物理删除"]="$(afr "$DS" "'DELETE FROM insight.self_report WHERE student_id = p_student AND field_id = p_field;'" "'UPDATE insight.self_report SET superseded_at = now() WHERE student_id = p_student AND field_id = p_field AND superseded_at IS NULL;'")"
  ["删除：已删过还能再删"]="$(afr "$DS" "'IF NOT EXISTS (SELECT 1 FROM insight.self_report r WHERE'" "'IF false AND NOT EXISTS (SELECT 1 FROM insight.self_report r WHERE'")"
  ["删除：放行参数用完不清空"]="$(afr "$DS" "'PERFORM set_config(''starbuddy.report_delete'', '''', true);'" "''")"
  ["删除：家长删除不限本人"]="$(afr "$DG" "'DELETE FROM insight.guardian_report WHERE student_id = p_student AND guardian_account_id = v_me AND field_id = p_field;'" "'DELETE FROM insight.guardian_report WHERE student_id = p_student AND field_id = p_field;'")"
  ["删除：守卫不核对放行参数里的字段"]="$(afr 'insight.guard_fact_update()' "'= ''self_report:'' || OLD.student_id::text || '':'' || OLD.field_id THEN'" "'LIKE ''self_report:%'' THEN'")"
  ["删除：视图列出墓碑"]="$(afr 'insight.onboarding_view(uuid)' "'WHERE r.student_id = p_student AND r.superseded_at IS NULL AND r.value IS NOT NULL)'" "'WHERE r.student_id = p_student AND r.superseded_at IS NULL)'")"
  ["攻击面：自述删除不固定 pg_temp"]="ALTER FUNCTION $DS SET search_path = pg_catalog, insight, platform;"
)

# 建档视图列出可删的考试记录（0073，specs/sie-guardian-item-deletion PR 3-1）：由 79zs 发现。DBMUT_FILTER=建档视图： 只跑这一组
OV='insight.onboarding_view(uuid)'
M+=(
  ["建档视图：成绩的 mine 恒为真"]="$(afr "$OV" "'''mine'', e.entered_by_account_id = v_me,'" "'''mine'', true,'")"
  ["建档视图：安排的 mine 按录入方算"]="$(afr "$OV" "'''mine'', e.entered_by_account_id = v_me)'" "'''mine'', e.entered_by_role = v_role)'")"
  ["建档视图：安排不按身份裁剪"]="$(afr "$OV" "'WHERE e.student_id = p_student AND e.superseded_at IS NULL AND e.raw_score IS NULL
                AND (v_role = ''guardian'' OR e.entered_by_account_id = v_me)'" "'WHERE e.student_id = p_student AND e.superseded_at IS NULL AND e.raw_score IS NULL'")"
  ["建档视图：安排列表混进成绩"]="$(afr "$OV" "' AND e.raw_score IS NULL'" "''")"
  ["建档视图：安排带出范围节点"]="$(afr "$OV" "'''full_score'', e.full_score, ''entered_by_role'', e.entered_by_role, ''mine'''" "'''full_score'', e.full_score, ''scope_node_ids'', e.scope_node_ids, ''entered_by_role'', e.entered_by_role, ''mine'''")"
)

# 家长读、导出、逐条删孩子的 5 项自述（0074；生效时间 0075，specs/sie-guardian-item-deletion 第十节）：由 79zt 发现。DBMUT_FILTER=家长读自述： 只跑这一组
CR='insight.child_self_reports(uuid)'
GV='insight.self_report_guardian_visible(text, timestamp with time zone)'
M+=(
  ["家长读自述：不看生效时间"]="$(afr "$GV" "'v.visible_since IS NOT NULL AND p_created_at >= v.visible_since'" "'true'")"
  ["家长读自述：生效前填的也算"]="$(afr "$GV" "'p_created_at >= v.visible_since'" "'p_created_at >= v.visible_since - interval ''1 hour'''")"
  ["家长读自述：学生本人也能调"]="$(afr "$CR" "'NOT platform.is_linked_guardian(p_student)'" "'NOT platform.can_read_student(p_student)'")"
  ["家长读自述：不过可见判断"]="$(afr "$CR" "'AND insight.self_report_guardian_visible(r.field_id, r.created_at)'" "''")"
  ["家长读自述：列出墓碑"]="$(afr "$CR" "'r.superseded_at IS NULL AND r.value IS NOT NULL'" "'r.superseded_at IS NULL'")"
  ["家长读自述：带出填写人"]="$(afr "$CR" "'''answered_at'', r.created_at'" "'''answered_at'', r.created_at, ''respondent_account_id'', r.respondent_account_id'")"
  ["家长读自述：家长删不看名单"]="$(afr "$DS" "'AND EXISTS (SELECT 1 FROM insight.guardian_visible_self_field WHERE field_id = p_field)'" "''")"
  ["家长读自述：家长删不看可见"]="$(afr "$DS" "'IF v_guardian AND NOT EXISTS'" "'IF false AND NOT EXISTS'")"
  ["家长读自述：导出不过可见判断"]="UPDATE platform.personal_table_registry SET export_filter = 'superseded_at IS NULL AND value IS NOT NULL' WHERE nspname = 'insight' AND relname = 'self_report';"
  ["家长读自述：导出含历史"]="UPDATE platform.personal_table_registry SET export_filter = 'value IS NOT NULL AND insight.self_report_guardian_visible(field_id, created_at)' WHERE nspname = 'insight' AND relname = 'self_report';"
  ["家长读自述：名单含只给学生看的字段"]="INSERT INTO insight.guardian_visible_self_field (field_id) VALUES ('middle.g6.stated_interests');"
  ["家长读自述：生效迁移没设生效时间"]="UPDATE insight.guardian_visible_self_field SET visible_since = NULL;"
  ["家长读自述：生效时间设在将来"]="UPDATE insight.guardian_visible_self_field SET visible_since = now() + interval '1 day';"
)

# 家长观察 outer.g8 五项改落 insight.guardian_report（0076，specs/sie-guardian-observation）：由 79zu 发现。DBMUT_FILTER=家长观察： 只跑这一组
VR='insight.valid_report_value(text, jsonb)'
M+=(
  ["家长观察：白名单漏一项"]="DELETE FROM insight.report_field WHERE field_id = 'outer.g8.expectation';"
  ["家长观察：学生一侧也收"]="INSERT INTO insight.report_field (field_id, respondent) VALUES ('outer.g8.sleep_schedule', 'self');"
  ["家长观察：原文不校验形状"]="$(afr "$VR" "'WHEN ''outer.g8.expectation'' THEN'" "'WHEN ''outer.g8.expectation'' THEN true OR'")"
  ["家长观察：原有字段收原文"]="$(afr "$VR" "'WHEN ''outer.g8.cooperation_capacity'' THEN'" "'WHEN ''outer.g8.cooperation_capacity'' THEN p ? ''text'' OR'")"
  ["家长观察：建档步骤收家校沟通"]="ALTER TABLE insight.onboarding_progress DROP CONSTRAINT onboarding_progress_step_check; ALTER TABLE insight.onboarding_progress ADD CONSTRAINT onboarding_progress_step_check CHECK (step IN ('onboarding', 'focus_subject', 'goal', 'time', 'mode', 'pain_points', 'textbooks', 'exam', 'devices', 'tutoring', 'cooperation', 'routine', 'sleep', 'accompany', 'expectation', 'school_communication'));"
  ["家长观察：旧表仍可写"]="GRANT INSERT ON platform.guardian_report TO starbuddy_bff; CREATE POLICY greport_write ON platform.guardian_report FOR INSERT TO starbuddy_bff WITH CHECK (guardian_account_id = platform.current_account_id() AND platform.is_linked_guardian(student_id));"
)

# 考试范围节点必须在当前已发布地图里（0077，specs/sie-exam-scope）：由 79zv 发现。DBMUT_FILTER=考试范围： 只跑这一组
SM='insight.exam_scope_on_map(platform.subject, text[])'
M+=(
  ["考试范围：安排不调用地图核对"]="$(afr "$EP" "'IF NOT insight.exam_scope_on_map(p_subject, p_scope_node_ids) THEN'" "'IF false THEN'")"
  ["考试范围：主题、领域层也算"]="$(afr "$SM" "' AND n.level = ''node'''" "''")"
  ["考试范围：撤下的节点也算"]="$(afr "$SM" "' AND n.status = ''active'''" "''")"
  ["考试范围：草稿与撤下版本也算"]="$(afr "$SM" "' AND v.status = ''published'''" "''")"
  ["考试范围：不核对学科"]="$(afr "$SM" "'v.subject = p_subject AND '" "''")"
  ["考试范围：只核对第一个节点"]="$(afr "$SM" "'SELECT 1 FROM unnest(p_ids) x'" "'SELECT 1 FROM unnest(p_ids[1:1]) x'")"
  ["考试范围：核对函数授予 BFF"]="GRANT EXECUTE ON FUNCTION $SM TO starbuddy_bff;"
)

# 读一场考试安排的范围（0078，specs/sie-exam-scope PR 3b）：由 79zw 与 80 发现。DBMUT_FILTER=考试范围读： 只跑这一组
PS='insight.exam_plan_scope(uuid, uuid)'
M+=(
  ["考试范围读：学生也见家长录的"]="$(afr "$PS" "'AND (v_role = ''guardian'' OR e.entered_by_account_id = v_me)'" "''")"
  ["考试范围读：不核对授权"]="$(afr "$PS" "'IF v_role IS NULL OR p_plan IS NULL THEN'" "'IF p_plan IS NULL THEN'")"
  ["考试范围读：不核对学生"]="$(afr "$PS" "' AND e.student_id = p_student'" "''")"
  ["考试范围读：返回成绩行"]="$(afr "$PS" "' AND e.raw_score IS NULL'" "''")"
  ["考试范围读：返回已替换的"]="$(afr "$PS" "' AND e.superseded_at IS NULL'" "''")"
  ["考试范围读：带出录入人"]="$(afr "$PS" "'to_jsonb(e.scope_node_ids))'" "'to_jsonb(e.scope_node_ids), ''entered_by_account_id'', e.entered_by_account_id)'")"
  ["考试范围读：授予洞察服务"]="GRANT EXECUTE ON FUNCTION $PS TO starbuddy_insight;"
  ["攻击面：考试范围读不固定 pg_temp"]="ALTER FUNCTION $PS SET search_path = pg_catalog, insight, platform;"
)

# 考试记录逐条删除（0072，specs/sie-guardian-item-deletion PR 2）：由 79zr 与 80 发现。DBMUT_FILTER=考试删除： 只跑这一组
DE='insight.delete_exam_record(uuid, uuid)'
M+=(
  ["考试删除：不限录入人本人"]="$(afr "$DE" "' AND e.entered_by_account_id = v_me'" "''")"
  ["考试删除：不断开挂在安排上的成绩"]="$(afr "$DE" "'UPDATE insight.exam_record SET plan_record_id = NULL WHERE student_id = p_student AND plan_record_id = p_record;'" "''")"
  ["考试删除：守卫不核对记录 ID"]="$(afr 'insight.guard_fact_update()' "'= ''exam_record:'' || OLD.student_id::text || '':'' || OLD.id::text THEN'" "'LIKE ''exam_record:%'' THEN'")"
  ["考试删除：断开关联不核对安排"]="$(afr 'insight.guard_fact_update()' "'= ''exam_record:'' || OLD.student_id::text || '':'' || OLD.plan_record_id::text'" "'LIKE ''exam_record:%'''")"
  ["考试删除：断开关联可顺带改别的列"]="$(afr 'insight.guard_fact_update()' "'AND (to_jsonb(NEW) - ''plan_record_id'') IS NOT DISTINCT FROM (to_jsonb(OLD) - ''plan_record_id'') THEN'" "'THEN'")"
  ["考试删除：放行参数不核对学生"]="$(afr 'insight.exam_delete_target(uuid)' "' AND split_part(v, '':'', 2) = p_student::text'" "''")"
  ["考试删除：对账卡守卫不放行级联"]="$(afr 'insight.exam_reconciliation_guard()' "'IF insight.exam_delete_target(OLD.student_id) IS NOT NULL THEN'" "'IF false THEN'")"
  ["考试删除：异议不认已删除的记录"]="$(afr 'insight.dispute_guard()' "'OR NOT EXISTS (SELECT 1 FROM insight.exam_record e WHERE e.id = NEW.fact_id)'" "''")"
  ["攻击面：考试删除不固定 pg_temp"]="ALTER FUNCTION $DE SET search_path = pg_catalog, insight, platform;"
)

# 洞察服务写入工具的持久幂等（0070，specs/sie-deletion-generation 3b；0071 撤回工具，3c）：由 79zq、79zn、79p 与 80 发现。DBMUT_FILTER=幂等： 只跑这一组
TI='insight.tool_idempotency_guard()'
RTI='insight.retention_purge_tool_idempotency(timestamp with time zone, integer)'
M+=(
  ["幂等：守卫不核对结果属于该学生"]="$(afr "$TI" "' AND d.student_id = NEW.student_id'" "''")"
  ["幂等：有效期可由洞察服务指定"]="ALTER TABLE insight.tool_idempotency DROP CONSTRAINT tool_idempotency_ttl; $(afr "$TI" "'NEW.expires_at := now() + interval ''24 hours'';'" "'NULL;'")"
  ["幂等：可改写未过期的记录"]="$(afr "$TI" "'IF OLD.expires_at > now() THEN'" "'IF false THEN'")"
  ["幂等：过期后键可改"]="$(afr "$TI" "'IF (NEW.caller, NEW.tool'" "'IF false AND (NEW.caller, NEW.tool'")"
  ["幂等：清理不看过期"]="$(afr "$RTI" "'WHERE x.expires_at <= p_now'" "'WHERE true'")"
  ["幂等：清理不核对时钟与批量"]="$(afr "$RTI" "'PERFORM platform.retention_args_ok(p_now, p_batch);'" "''")"
  ["幂等：洞察服务可以删除"]="GRANT DELETE ON insight.tool_idempotency TO starbuddy_insight;"
  ["幂等：清理授给洞察服务"]="GRANT EXECUTE ON FUNCTION $RTI TO starbuddy_insight;"
  ["幂等：不登记进个人层表清单"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'insight' AND relname = 'tool_idempotency';"
  ["幂等：不挂删除封口"]="DROP TRIGGER erasure_fence ON insight.tool_idempotency;"
  ["攻击面：幂等清理不固定 pg_temp"]="ALTER FUNCTION $RTI SET search_path = pg_catalog, insight;"
  # 0071（3c）：撤回工具的（工具, 结果类型）
  ["幂等：撤回工具可记预测"]="ALTER TABLE insight.tool_idempotency DROP CONSTRAINT tool_idempotency_kind; ALTER TABLE insight.tool_idempotency ADD CONSTRAINT tool_idempotency_kind CHECK ((tool, result_kind) IN (('insight.dispute', 'dispute'), ('insight.dispute_withdraw', 'dispute'), ('insight.dispute_withdraw', 'prediction'), ('insight.predict', 'prediction')));"
  ["幂等：撤回工具记不了异议"]="ALTER TABLE insight.tool_idempotency DROP CONSTRAINT tool_idempotency_kind; ALTER TABLE insight.tool_idempotency ADD CONSTRAINT tool_idempotency_kind CHECK ((tool, result_kind) IN (('insight.dispute', 'dispute'), ('insight.predict', 'prediction')));"
)

# 冲刺 5-H 跨科周报 v0（0036，specs/trust-ui-sprint5）：由 79r 与 79p / 79e 发现。DBMUT_FILTER=周报 只跑这一组
WG='insight.weekly_report_guard()'
WS='insight.valid_weekly_sentences(jsonb, text)'
WO='insight.valid_weekly_objective(jsonb)'
WR='platform.review_sample_weekly_reports(date, numeric, integer)'
M+=(
  ["周报：学生可读家长版"]="DROP POLICY weekly_report_front_read ON insight.weekly_report; CREATE POLICY weekly_report_front_read ON insight.weekly_report FOR SELECT TO starbuddy_bff USING (status = 'generated' AND platform.can_read_student(student_id));"
  ["周报：不出的周报可见"]="DROP POLICY weekly_report_front_read ON insight.weekly_report; CREATE POLICY weekly_report_front_read ON insight.weekly_report FOR SELECT TO starbuddy_bff USING ((audience = 'student' AND platform.is_self_student(student_id)) OR (audience = 'guardian' AND platform.is_linked_guardian(student_id)));"
  ["周报：BFF 可读阻断编码"]="GRANT SELECT (withheld_reasons) ON insight.weekly_report TO starbuddy_bff;"
  ["周报：句子不核对读者可见"]="$(afr "$WG" "' AND NEW.audience = ANY (c.visibility)'" "''")"
  ["周报：句子不核对判断状态"]="$(afr "$WG" "' AND c.status IN (''hypothesis'', ''established'')'" "''")"
  ["周报：句子不查过期"]="$(afr "$WG" "' AND c.expires_at > now()'" "''")"
  ["周报：句子不核对模板审核"]="$(afr "$WG" "' AND t.status = ''approved'''" "''")"
  ["周报：句子不核对学生"]="$(afr "$WG" "' AND c.student_id = NEW.student_id'" "''")"
  ["周报：学生版收家长观察"]="$(afr "$WG" "'AND (NEW.audience <> ''student'' OR c.source_type <> ''guardian'')'" "'AND true'")"
  ["周报：内容写入后可改"]="$(afr "$WG" "'OR (to_jsonb(NEW) - ''spot_check_task_id'') IS DISTINCT FROM (to_jsonb(OLD) - ''spot_check_task_id'')'" "''")"
  ["周报：可单独删除"]="$(afr "$WG" "'RAISE EXCEPTION ''周报只随删除请求删除'' USING ERRCODE = ''insufficient_privilege'';'" "'RETURN OLD;'")"
  ["周报：学生版可带置信度"]="$(afr "$WS" "'OR (p_audience = ''student'' AND s ? ''confidence_band'')'" "''")"
  ["周报：句子可带别的键"]="$(afr "$WS" "'WHERE k NOT IN (''claim_id'''" "'WHERE false AND k NOT IN (''claim_id'''")"
  ["周报：客观栏来源不限"]="$(afr "$WO" "'AND p -> ''source_type'' = ''\"objective\"''::jsonb'" "''")"
  ["周报：客观栏含英语"]="$(afr "$WO" "'NOT IN (''aya'', ''zhixing'', ''wenli'')'" "'NOT IN (''aya'', ''zhixing'', ''wenli'', ''echo'')'")"
  ["周报：清单漏登记"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'insight' AND relname = 'weekly_report';"
  ["周报：抽检不设最少份数"]="$(afr "$WR" "'greatest(ceil(v_total * p_ratio)::integer, p_min, 5)'" "'ceil(v_total * p_ratio)::integer'")"
  ["周报：最少份数不在库里兜底 5 份"]="$(afr "$WR" "'p_min, 5)) - v_done'" "'p_min)) - v_done'")"
  ["周报：取不到学科时静默跳过"]="$(afr "$WR" "'IF w.subject IS NULL THEN'" "'IF w.subject IS NULL AND false THEN'")"
  ["周报：审核台详情给客观栏"]="$(afr 'platform.review_task_detail(uuid)' "'''sentences'', w.sentences, ''algorithm_version'''" "'''sentences'', w.sentences, ''objective'', w.objective, ''algorithm_version'''")"
  ["周报：标注不核对判断状态"]="$(afr "$WG" "'AND (s ? ''label'') = (c.status = ''hypothesis'')'" "'AND true'")"
  ["周报：修订标记不核对"]="$(afr "$WG" "'AND (NOT s ? ''claim_revision'' OR c.updated_at = (s ->> ''claim_revision'')::timestamptz)'" "'AND true'")"
  ["周报：不盖修订标记"]="$(afr "$WG" "'x.s || jsonb_build_object(''claim_revision'', c.updated_at)'" "'x.s'")"
  ["周报：收没结束的周"]="$(afr "$WG" "'IF NEW.week_start + 7 > '" "'IF false AND NEW.week_start + 7 > '")"
  ["周报：已抽的不计入份数"]="$(afr "$WR" "' - v_done;'" "';'")"
  ["周报：抽样不限比例"]="$(afr "$WR" "'OR p_ratio > 0.5 '" "''")"
  ["周报：BFF 可调抽样"]="GRANT EXECUTE ON FUNCTION platform.review_sample_weekly_reports(date, numeric, integer) TO starbuddy_bff;"
  ["周报：可用任意原因进队"]="ALTER TABLE platform.review_task DROP CONSTRAINT review_task_weekly_report;"
  ["周报：抽检可用判分结案码"]="UPDATE platform.review_resolution_code SET applies_to = applies_to || ARRAY['weekly_report'] WHERE code = 'upheld';"
)

# KGE-04 第二步 PR 1：掌握节点键、复测任务、学情档案页与阻断记录（0037，specs/kge-04-mastery-step2）：由 79s 与 79p / 79q / 80 发现。
# DBMUT_FILTER=掌握第二步 只跑这一组
KS='platform.check_supersede_target()'
KT='platform.retest_task_guard()'
KP='platform.profile_page_guard()'
KV='platform.valid_profile_sections(jsonb, text)'
KC='platform.valid_profile_violations(jsonb)'
kview() {  # 改写档案页陈述视图：$1 展开哪些项，$2 判断状态条件，$3 可见范围条件，$4 模板状态条件（缺省与 0037 相同：已审核）
  printf "CREATE OR REPLACE VIEW platform.profile_page_statement_v WITH (security_barrier = true) AS SELECT p.id AS profile_page_id, p.student_id, p.subject, s.sec ->> 'key' AS section, s.ord AS section_ord, i.ord AS item_ord, c.id AS claim_id, c.template_key, c.template_version, c.status::text AS claim_status FROM platform.profile_page p CROSS JOIN LATERAL jsonb_array_elements(p.sections) WITH ORDINALITY s(sec, ord) CROSS JOIN LATERAL %s WITH ORDINALITY i(item, ord) JOIN insight.claim c ON c.id = (i.item ->> 'claim_id')::uuid AND c.student_id = p.student_id AND c.template_key = i.item ->> 'template_key' AND c.template_version = (i.item ->> 'template_version')::integer WHERE platform.can_read_student(p.student_id) AND %s AND c.expires_at > now() AND EXISTS (SELECT 1 FROM insight.claim_template t WHERE t.template_key = c.template_key AND t.version = c.template_version AND %s) AND %s;" "$1" "$2" "${4:-t.status = 'approved'}" "$3"
}
M+=(
  ["掌握第二步：复测任务不强制 RLS"]="ALTER TABLE platform.retest_task NO FORCE ROW LEVEL SECURITY;"
  ["掌握第二步：档案页不强制 RLS"]="ALTER TABLE platform.profile_page NO FORCE ROW LEVEL SECURITY;"
  ["掌握第二步：阻断记录不强制 RLS"]="ALTER TABLE platform.profile_page_check NO FORCE ROW LEVEL SECURITY;"
  ["掌握第二步：两种键可同时给"]="ALTER TABLE platform.mastery_estimate DROP CONSTRAINT mastery_estimate_one_key;"
  ["掌握第二步：节点键三列可不齐"]="ALTER TABLE platform.mastery_estimate DROP CONSTRAINT mastery_estimate_node_key_complete;"
  ["掌握第二步：节点键不限格式"]="ALTER TABLE platform.mastery_estimate DROP CONSTRAINT mastery_estimate_node_id_format;"
  ["掌握第二步：同一单元可有两条当前记录"]="DROP INDEX platform.mastery_estimate_node_current_uq;"
  ["掌握第二步：更正链不比节点"]="$(afr "$KS" "'AND n.node_id IS NOT DISTINCT FROM OLD.node_id'" "''")"
  ["掌握第二步：更正链不比认知层次"]="$(afr "$KS" "'AND n.cognitive_level IS NOT DISTINCT FROM OLD.cognitive_level'" "''")"
  ["掌握第二步：更正链不比能力点键"]="$(afr "$KS" "'AND n.skill_local_id IS NOT DISTINCT FROM OLD.skill_local_id
                     AND n.node_id'" "'AND n.node_id'")"
  ["掌握第二步：同一单元同一原因可有两条开着的任务"]="DROP INDEX platform.retest_task_open_uq;"
  ["掌握第二步：复测轮可不带轮次"]="ALTER TABLE platform.retest_task DROP CONSTRAINT retest_task_rung_reason;"
  ["掌握第二步：通过可不记作答"]="ALTER TABLE platform.retest_task DROP CONSTRAINT retest_task_closing_attempt;"
  ["掌握第二步：复测任务可引用别人的掌握记录"]="ALTER TABLE platform.retest_task DROP CONSTRAINT retest_task_estimate_fk; ALTER TABLE platform.retest_task ADD CONSTRAINT retest_task_estimate_fk FOREIGN KEY (scheduled_by_estimate_id) REFERENCES platform.mastery_estimate (id);"
  ["掌握第二步：新任务可直接关闭"]="$(afr "$KT" "'IF NEW.status <> ''open'' OR NEW.closed_at IS NOT NULL OR NEW.closing_attempt_id IS NOT NULL THEN'" "'IF false THEN'")"
  ["掌握第二步：关闭的任务可再改"]="$(afr "$KT" "'IF OLD.status <> ''open'' THEN'" "'IF false THEN'")"
  ["掌握第二步：档案页陈述可引用待验证判断"]="$(afr "$KP" "'THEN c.status IN (''hypothesis'', ''established'')'" "'THEN true'")"
  ["掌握第二步：档案页不核对判断属于该学生"]="$(afr "$KP" "' AND c.student_id = NEW.student_id'" "''")"
  ["掌握第二步：档案页项可带文字"]="$(afr "$KV" "'k NOT IN (''claim_id'', ''template_key'', ''template_version'')'" "'k NOT IN (''claim_id'', ''template_key'', ''template_version'', ''text'')'")"
  ["掌握第二步：档案页可有任意节"]="$(afr "$KV" "'OR (s ->> ''key'') NOT IN (''current_stage'''" "'OR false AND (s ->> ''key'') NOT IN (''current_stage'''")"
  ["掌握第二步：衔接语可含数字"]="$(afr "$KV" "'OR (s ->> ''connective'') ~ ''[0-9０-９]'''" "''")"
  ["掌握第二步：降级页可有衔接语"]="$(afr "$KV" "'OR (p_check_status = ''blocked_fallback'' AND (s ->> ''connective'') <> '''')'" "''")"
  ["掌握第二步：禁用推断命中可存片段"]="$(afr "$KC" "'OR ((v ->> ''code'') = ''forbidden_inference'' AND (v ->> ''fragment'') <> '''')'" "''")"
  ["掌握第二步：阻断记录可挂别人的页"]="ALTER TABLE platform.profile_page_check DROP CONSTRAINT profile_page_check_page_fk; ALTER TABLE platform.profile_page_check ADD CONSTRAINT profile_page_check_page_fk FOREIGN KEY (profile_page_id) REFERENCES platform.profile_page (id) ON DELETE CASCADE;"
  ["掌握第二步：档案页不随档案级联删除"]="ALTER TABLE platform.profile_page DROP CONSTRAINT profile_page_student_id_fkey; ALTER TABLE platform.profile_page ADD CONSTRAINT profile_page_student_id_fkey FOREIGN KEY (student_id) REFERENCES platform.student_profile (id);"
  ["掌握第二步：复测任务不随档案级联删除"]="ALTER TABLE platform.retest_task DROP CONSTRAINT retest_task_student_id_fkey; ALTER TABLE platform.retest_task ADD CONSTRAINT retest_task_student_id_fkey FOREIGN KEY (student_id) REFERENCES platform.student_profile (id);"
  ["掌握第二步：BFF 可写复测任务"]="GRANT INSERT, UPDATE ON platform.retest_task TO starbuddy_bff; CREATE POLICY t_bff_write ON platform.retest_task FOR ALL TO starbuddy_bff USING (platform.can_read_student(student_id)) WITH CHECK (platform.can_read_student(student_id));"
  ["掌握第二步：BFF 可删档案页"]="GRANT DELETE ON platform.profile_page TO starbuddy_bff; CREATE POLICY t_bff_delete ON platform.profile_page FOR DELETE TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["掌握第二步：BFF 读全部复测任务"]="DROP POLICY retest_task_read ON platform.retest_task; CREATE POLICY retest_task_read ON platform.retest_task FOR SELECT TO starbuddy_bff USING (true);"
  ["掌握第二步：撤销绑定的家长仍能读档案页"]="DROP POLICY profile_page_read ON platform.profile_page; CREATE POLICY profile_page_read ON platform.profile_page FOR SELECT TO starbuddy_bff USING (platform.is_self_student(student_id) OR EXISTS (SELECT 1 FROM platform.guardian_student_link l WHERE l.student_id = profile_page.student_id AND l.guardian_account_id = platform.current_account_id()));"
  ["掌握第二步：BFF 可读阻断记录"]="GRANT SELECT ON platform.profile_page_check TO starbuddy_bff; CREATE POLICY profile_page_check_read ON platform.profile_page_check FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["掌握第二步：BFF 可读档案页 sections"]="GRANT SELECT (sections) ON platform.profile_page TO starbuddy_bff;"
  ["掌握第二步：陈述视图含待办与待验证"]="$(kview "jsonb_array_elements((s.sec -> 'statements') || (s.sec -> 'todo'))" "c.status IN ('hypothesis', 'established', 'to_verify')" "((platform.is_self_student(c.student_id) AND 'student' = ANY (c.visibility)) OR (platform.is_linked_guardian(c.student_id) AND 'guardian' = ANY (c.visibility)))")"
  ["掌握第二步：陈述视图不看判断可见范围"]="$(kview "jsonb_array_elements(s.sec -> 'statements')" "c.status IN ('hypothesis', 'established')" "true")"
  ["掌握第二步：陈述视图不看模板是否仍已审核（退役模板的陈述仍返回）"]="$(kview "jsonb_array_elements(s.sec -> 'statements')" "c.status IN ('hypothesis', 'established')" "((platform.is_self_student(c.student_id) AND 'student' = ANY (c.visibility)) OR (platform.is_linked_guardian(c.student_id) AND 'guardian' = ANY (c.visibility)))" "true")"
  ["掌握第二步：复测轮到期时间不核对"]="$(afr "$KT" "'IF m.next_retest_at IS DISTINCT FROM NEW.due_at THEN'" "'IF false THEN'")"
  ["掌握第二步：复测轮轮次不核对门槛"]="$(afr "$KT" "'IF NEW.rung IS NOT NULL AND NEW.rung IS DISTINCT FROM'" "'IF false AND NEW.rung IS DISTINCT FROM'")"
  ["掌握第二步：档案页不核对学科"]="$(afr "$KP" "'AND (c.subject = NEW.subject OR c.subject IS NULL)'" "'AND true'")"
  ["掌握第二步：阻断记录不核对判断属于该学生"]="$(afr 'platform.profile_page_check_guard()' "'ELSE NOT EXISTS ('" "'ELSE false AND NOT EXISTS ('")"
  ["掌握第二步：阻断记录读不到的判断可冒充"]="$(afr 'platform.profile_page_check_guard()' "'THEN EXISTS (SELECT 1 FROM insight.claim c WHERE c.id = x.claim_id::uuid AND c.student_id <> NEW.student_id)'" "'THEN false'")"
  ["掌握第二步：阻断片段可含数字"]="$(afr "$KC" "'OR (v ->> ''fragment'') ~ ''[0-9０-９]'''" "''")"
  ["掌握第二步：学习服务可删档案页"]="GRANT DELETE ON platform.profile_page TO starbuddy_learning;"
  ["掌握第二步：学习服务可改到期时间"]="GRANT UPDATE (due_at) ON platform.retest_task TO starbuddy_learning;"
  ["掌握第二步：洞察服务可读档案页"]="GRANT SELECT ON platform.profile_page TO starbuddy_insight; CREATE POLICY t_insight_read ON platform.profile_page FOR SELECT TO starbuddy_insight USING (true);"
  ["掌握第二步：清单漏登记档案页"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'profile_page';"
  ["掌握第二步：删除执行身份删不了复测任务"]="REVOKE DELETE ON platform.retest_task FROM starbuddy_eraser;"
  ["掌握第二步：导出档案页引用"]="GRANT SELECT (sections) ON platform.profile_page TO starbuddy_authz; UPDATE platform.personal_table_registry SET export_columns = export_columns || ARRAY['sections'] WHERE nspname = 'platform' AND relname = 'profile_page';"
)

# G 流第二部分 PR A：编译页面审核记录（0038，specs/release-gate-sprint4 冲刺 3 段）：由 79t 发现。DBMUT_FILTER=页面审核 只跑这一组
PS='kge.sign_page_review(text, text, text, text, text)'
PR='kge.page_review_record(platform.subject)'
M+=(
  ["页面审核：提交号不限格式"]="ALTER TABLE kge.content_review DROP CONSTRAINT content_review_page_commit; ALTER TABLE kge.content_review ADD CONSTRAINT content_review_page_commit CHECK (CASE WHEN object_type = 'page' THEN page_commit IS NOT NULL AND page_signer_no IS NOT NULL AND page_signer_no BETWEEN 1 AND 16 AND decision <> 'pending' AND action = 'review' AND object_id ~ '^[A-Z][A-Z0-9]{1,9}(\.[A-Z0-9][A-Z0-9_]{0,31}){1,4}\$' ELSE page_commit IS NULL AND page_signer_no IS NULL END);"
  ["页面审核：页面记录可缺提交号"]="ALTER TABLE kge.content_review DROP CONSTRAINT content_review_page_commit; ALTER TABLE kge.content_review ADD CONSTRAINT content_review_page_commit CHECK (CASE WHEN object_type = 'page' THEN (page_commit IS NULL OR page_commit ~ '^[0-9a-f]{40}\$') AND page_signer_no IS NOT NULL AND page_signer_no BETWEEN 1 AND 16 AND decision <> 'pending' AND action = 'review' AND object_id ~ '^[A-Z][A-Z0-9]{1,9}(\.[A-Z0-9][A-Z0-9_]{0,31}){1,4}\$' ELSE page_commit IS NULL AND page_signer_no IS NULL END);"
  ["页面审核：页面记录可待审"]="ALTER TABLE kge.content_review DROP CONSTRAINT content_review_page_commit; ALTER TABLE kge.content_review ADD CONSTRAINT content_review_page_commit CHECK (CASE WHEN object_type = 'page' THEN page_commit IS NOT NULL AND page_commit ~ '^[0-9a-f]{40}\$' AND page_signer_no IS NOT NULL AND page_signer_no BETWEEN 1 AND 16 AND action = 'review' AND object_id ~ '^[A-Z][A-Z0-9]{1,9}(\.[A-Z0-9][A-Z0-9_]{0,31}){1,4}\$' ELSE page_commit IS NULL AND page_signer_no IS NULL END);"
  ["页面审核：非页面记录可带提交号"]="ALTER TABLE kge.content_review DROP CONSTRAINT content_review_page_commit; ALTER TABLE kge.content_review ADD CONSTRAINT content_review_page_commit CHECK (CASE WHEN object_type = 'page' THEN page_commit IS NOT NULL AND page_commit ~ '^[0-9a-f]{40}\$' AND page_signer_no IS NOT NULL AND page_signer_no BETWEEN 1 AND 16 AND decision <> 'pending' AND action = 'review' AND object_id ~ '^[A-Z][A-Z0-9]{1,9}(\.[A-Z0-9][A-Z0-9_]{0,31}){1,4}\$' ELSE true END);"
  ["页面审核：同一提交同一签字位可记两次"]="DROP INDEX kge.content_review_page_uq;"
  ["页面审核：同一账号可签两次"]="$(afr "$PS" "' AND s.account_id = v_staff) THEN'" "' AND false) THEN'")"
  ["页面审核：签字不核对 staff"]="$(afr "$PS" "'v_staff uuid := kge.current_staff();'" "'v_staff uuid := platform.current_account_id();'")"
  ["页面审核：签字函数不核对提交号"]="$(afr "$PS" "'IF p_page_commit IS NULL OR p_page_commit !~ ''^[0-9a-f]{40}\$'' THEN'" "'IF false THEN'")"
  ["页面审核：签字函数不核对页面 ID"]="$(afr "$PS" "'IF p_page_id IS NULL OR p_page_id !~'" "'IF false AND p_page_id !~'")"
  ["页面审核：签字序号不递增"]="$(afr "$PS" "'SELECT coalesce(max(r.page_signer_no), 0) + 1 INTO v_no'" "'SELECT 1 INTO v_no'")"
  ["页面审核：知识服务可签页面"]="GRANT EXECUTE ON FUNCTION $PS TO starbuddy_kge;"
  ["页面审核：学习服务可读页面记录"]="GRANT EXECUTE ON FUNCTION $PR TO starbuddy_learning;"
  ["页面审核：导出混入非页面记录"]="$(afr "$PR" "'WHERE r.object_type = ''page'''" "'WHERE true'")"
  ["页面审核：导出不按学科过滤"]="$(afr "$PR" "'AND (p_subject IS NULL OR '" "'AND (true OR '")"
  ["页面审核：后续签字风险可与第一条不同"]="$(afr "$PS" "'IF v_first_risk IS NOT NULL AND v_first_risk <> p_risk_level THEN'" "'IF false THEN'")"
  ["页面审核：签字不加咨询锁"]="$(afr "$PS" "'PERFORM pg_advisory_xact_lock(hashtext(''kge.sign_page_review''), hashtext(p_page_id || ''@'' || p_page_commit));'" "''")"
)

# G 流第二部分 PR B：内容版本与题目准入（0039，specs/release-gate-sprint4 第 7 节、冲刺 4 段）：由 79u 发现（授权类的同时由 80 的快照发现）。
# DBMUT_FILTER=内容发布 与 DBMUT_FILTER=准入 只跑这两组
GCV='platform.guard_curriculum_version()'
GCR='platform.guard_content_registration()'
PCV='platform.publish_content_version(uuid)'
SCV='platform.sign_content_version(uuid, text, text, text)'
RCV='platform.retire_content_version(uuid, text)'
DCV='platform.content_version_digest(uuid)'
ATO='platform.admission_transition_ok(platform.admission, platform.admission)'
CAT='platform.check_admission_target(platform.subject, platform.admission, text, text, text, text)'
SAD='platform.sign_admission(platform.subject, text, platform.admission, text, text, text, text, text, text, text)'
CAD='platform.change_admission(uuid[])'
M+=(
  ["内容发布：可直接以已发布登记"]="$(afr "$GCV" "'IF NEW.status <> ''draft'' OR NEW.published_at IS NOT NULL OR NEW.retired_at IS NOT NULL THEN'" "'IF false THEN'")"
  ["内容发布：状态可不经函数改"]="$(afr "$GCV" "'IF current_user <> ''starbuddy_authz'' THEN'" "'IF false THEN'")"
  ["内容发布：已发布可改其他字段"]="$(afr "$GCV" "'IF OLD.status = ''published'' AND (to_jsonb(NEW)'" "'IF false AND (to_jsonb(NEW)'")"
  ["内容发布：已撤下可改"]="$(afr "$GCV" "'IF OLD.status = ''retired'' THEN'" "'IF false THEN'")"
  ["内容发布：已发布可删"]="$(afr "$GCV" "'IF OLD.status <> ''draft'' THEN'" "'IF false THEN'")"
  ["内容发布：已发布版本可追加登记"]="$(afr "$GCR" "'ELSIF v_status IS DISTINCT FROM ''draft'' THEN'" "'ELSIF false THEN'")"
  ["内容发布：登记可挪版本"]="$(afr "$GCR" "'IF TG_OP = ''UPDATE'' AND NEW.curriculum_version_id IS DISTINCT FROM OLD.curriculum_version_id THEN'" "'IF false THEN'")"
  ["内容发布：题目可以 admitted 登记"]="$(afr "$GCR" "'IF TG_OP = ''INSERT'' AND NEW.admission = ''admitted'' THEN'" "'IF false THEN'")"
  ["内容发布：准入可不经函数改"]="$(afr "$GCR" "'IF current_user <> ''starbuddy_authz'' THEN'" "'IF false THEN'")"
  ["内容发布：骨架学科可不填地图"]="$(afr "$PCV" "'IF platform.content_requires_map(c.subject) THEN'" "'IF false THEN'")"
  ["内容发布：地图版本可不是已发布"]="$(afr "$PCV" "'IF v_map_status IS DISTINCT FROM ''published'' THEN'" "'IF false THEN'")"
  ["内容发布：版本号可不递增"]="$(afr "$PCV" "'IF v_max IS NOT NULL AND string_to_array'" "'IF false AND string_to_array'")"
  ["内容发布：版本号只比已发布中的"]="$(afr "$PCV" "'AND o.subject = c.subject AND o.id <> c.id AND o.published_at IS NOT NULL;'" "'AND o.subject = c.subject AND o.id <> c.id AND o.status = ''published'';'")"
  ["内容发布：发布不查批准记录"]="$(afr "$PCV" "'IF NOT FOUND OR r.decision <> ''approved'' THEN'" "'IF NOT FOUND THEN'")"
  ["内容发布：发布不比摘要"]="$(afr "$PCV" "'IF r.digest IS DISTINCT FROM v_digest THEN'" "'IF false THEN'")"
  ["内容发布：摘要不含题目登记"]="$(afr "$DCV" "'FROM platform.item i WHERE i.curriculum_version_id = v.id)'" "'FROM platform.item i WHERE false)'")"
  ["内容发布：摘要不含地图版本"]="$(afr "$DCV" "'''map_version_id'', v.map_version_id'" "'''map_version_id'', NULL'")"
  ["内容发布：签字不核对 staff"]="$(afr "$SCV" "'v_staff uuid := platform.review_current_staff();'" "'v_staff uuid := platform.current_account_id();'")"
  ["内容发布：签字不比看到的摘要"]="$(afr "$SCV" "'IF p_expected_digest IS DISTINCT FROM v_digest THEN'" "'IF false THEN'")"
  ["内容发布：撤下可不写依据"]="$(afr "$RCV" "'IF p_basis_code IS NULL THEN'" "'IF false THEN'")"
  ["内容发布：BFF 可看草稿能力视图"]="DROP POLICY skill_node_read ON platform.skill_node; CREATE POLICY skill_node_read ON platform.skill_node FOR SELECT TO starbuddy_bff USING (true);"
  ["内容发布：BFF 可看草稿版本下已准入题"]="DROP POLICY item_read ON platform.item; CREATE POLICY item_read ON platform.item FOR SELECT TO starbuddy_bff USING (admission = 'admitted');"
  ["内容发布：BFF 可读审核记录"]="GRANT SELECT ON platform.release_record TO starbuddy_bff; CREATE POLICY t_rr ON platform.release_record FOR SELECT TO starbuddy_bff USING (true);"
  ["内容发布：学习服务可改状态"]="GRANT UPDATE (status, published_at) ON platform.curriculum_version TO starbuddy_learning;"
  ["内容发布：学习服务可改准入"]="GRANT UPDATE (admission, admitted_at) ON platform.item TO starbuddy_learning;"
  ["内容发布：学习服务可发布"]="GRANT EXECUTE ON FUNCTION $PCV TO starbuddy_learning;"
  ["内容发布：记录可改"]="DROP TRIGGER reject_release_record_change ON platform.release_record;"
  ["内容发布：记录可清空"]="DROP TRIGGER reject_release_record_truncate ON platform.release_record;"
  ["准入：方向不限"]="$(afr "$ATO" "'SELECT (p_from = ''source_unverified'' AND p_to = ''pending_review'')'" "'SELECT true OR (p_from = ''source_unverified'' AND p_to = ''pending_review'')'")"
  ["准入：rejected 可再准入"]="$(afr "$ATO" "'OR (p_from = ''pending_review'' AND p_to = ''admitted'')'" "'OR (p_from IN (''pending_review'', ''rejected'') AND p_to = ''admitted'')'")"
  ["准入：admitted 可回退"]="$(afr "$ATO" "'SELECT (p_from = ''source_unverified'' AND p_to = ''pending_review'')'" "'SELECT (p_to IN (''pending_review'', ''source_unverified''))'")"
  ["准入：可跳级到 admitted"]="$(afr "$ATO" "'OR (p_from = ''pending_review'' AND p_to = ''admitted'')'" "'OR (p_from IN (''pending_review'', ''source_unverified'') AND p_to = ''admitted'')'")"
  ["准入：admitted 不查审核等级"]="$(afr "$CAT" "'AND (p_review_level IS NULL OR'" "'AND false AND (p_review_level IS NULL OR'")"
  ["准入：审核等级门槛 Q1"]="$(afr "platform.admission_min_review_rank(platform.subject)" "' SELECT 2 '" "' SELECT 1 '")"
  ["准入：升级不查来源"]="$(afr "$CAT" "'AND NOT (p_source_ref IS NOT NULL'" "'AND false AND NOT (p_source_ref IS NOT NULL'")"
  ["准入：登记可自报授权"]="$(afr "$GCR" "'NEW.license_status := ''unverified'';'" "'NULL;'")"
  ["准入：升 admitted 沿用题目上的授权"]="$(afr "$SAD" "'IF p_decision = ''approved'' AND p_to = ''admitted'' AND p_license_status IS NULL THEN'" "'IF false THEN'")"
  ["准入：已撤下版本不能降为 rejected"]="$(afr "$GCR" "'AND NEW.admission IS DISTINCT FROM ''rejected'' THEN'" "' THEN'")"
  ["准入：变化记录带回签字人"]="DROP FUNCTION platform.admission_change_log(timestamptz); CREATE FUNCTION platform.admission_change_log(p_since timestamptz) RETURNS TABLE (applied_at timestamptz, subject platform.subject, item_id text, from_admission platform.admission, to_admission platform.admission, affected_rubric_versions text[], signer uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp AS \$f\$ SELECT x.decided_at, x.subject, x.item_id::text, x.from_admission, x.to_admission, x.affected_rubric_versions, x.signer FROM platform.release_record x WHERE x.line = 'admission' AND x.action = 'apply' \$f\$; ALTER FUNCTION platform.admission_change_log(timestamptz) OWNER TO starbuddy_authz; REVOKE EXECUTE ON FUNCTION platform.admission_change_log(timestamptz) FROM PUBLIC; GRANT EXECUTE ON FUNCTION platform.admission_change_log(timestamptz) TO starbuddy_learning;"
  ["内容发布：记录学科可与版本不一致"]="ALTER TABLE platform.release_record DROP CONSTRAINT release_record_cv_subject;"
  ["内容发布：发布不加咨询锁"]="$(afr "$PCV" "'PERFORM pg_advisory_xact_lock(hashtext(''platform.publish_content_version''),'" "'PERFORM pg_advisory_xact_lock_shared(hashtext(''platform.publish_content_version''),'")"  ["准入：签字不比看到的摘要"]="$(afr "$SAD" "'IF p_expected_digest IS DISTINCT FROM v_digest THEN'" "'IF false THEN'")"
  ["准入：已撤下版本题目可变"]="$(afr "$SAD" "'IF v_cv_status = ''retired'' AND p_to <> ''rejected'' THEN'" "'IF false THEN'")"
  ["准入：执行不查结论"]="$(afr "$CAD" "'IF r.decision <> ''approved'' THEN'" "'IF false THEN'")"
  ["准入：执行不认最近一条"]="$(afr "$CAD" "'AND (x.decided_at, x.id) > (r.decided_at, r.id)) THEN'" "'AND false) THEN'")"
  ["准入：同一审核可执行两次"]="$(afr "$CAD" "'WHERE x.applies_review_id = r.id) THEN'" "'WHERE false) THEN'")"
  ["准入：执行不比摘要"]="$(afr "$CAD" "'IF platform.item_admission_digest(r.subject, r.item_id) IS DISTINCT FROM r.digest THEN'" "'IF false THEN'")"
  ["准入：降级不留清单"]="$(afr "$CAD" "'IF i.admission = ''admitted'' THEN'" "'IF false THEN'")"
  ["准入：来源不按审核记录写"]="$(afr "$CAD" "'source_ref = r.source_ref, source_type = r.source_type, license_status = r.license_status'" "'source_ref = source_ref'")"
  ["准入：已准入可缺来源"]="ALTER TABLE platform.item DROP CONSTRAINT item_admitted_source;"
)

# G 流第二部分 PR C：考情政策线签字收口（0040–0041，specs/release-gate-sprint4 第 8 节、冲刺 4“考情”）：由 77、79v 与 run.sh 的并发测试发现
# （授权类的同时由 80 的快照发现）。DBMUT_FILTER=考情签字 只跑这一组；相关的旧组用 DBMUT_FILTER=考情 / DBMUT_FILTER=招录
QSS='policy.sign_scheme(uuid, text, text)'
QSR='policy.sign_record(text, uuid, text, text)'
QPS='policy.publish_scheme(uuid)'
QAC='policy.approval_count(text, uuid)'
QGS='policy.guard_signoff_publish()'
QOD='policy.object_digest(text, uuid)'
M+=(
  ["考情签字：方案签字不查 staff"]="$(afr "$QSS" "'v_staff uuid := platform.review_current_staff();'" "'v_staff uuid := platform.current_account_id();'")"
  ["考情签字：记录签字不查 staff"]="$(afr "$QSR" "'v_staff uuid := platform.review_current_staff();'" "'v_staff uuid := platform.current_account_id();'")"
  ["考情签字：发布不查 staff"]="$(afr "$QPS" "'v_staff uuid := platform.review_current_staff();'" "'v_staff uuid := platform.current_account_id();'")"
  ["考情签字：方案签字不比看到的摘要"]="$(afr "$QSS" "'IF p_expected_digest IS DISTINCT FROM v_digest THEN'" "'IF false THEN'")"
  ["考情签字：记录签字不比看到的摘要"]="$(afr "$QSR" "'IF p_expected_digest IS DISTINCT FROM v_digest THEN'" "'IF false THEN'")"
  ["考情签字：一人即可发布"]="$(afr "policy.signers_required()" "' SELECT 2 '" "' SELECT 1 '")"
  ["考情签字：驳回不清零"]="$(afr "$QAC" "'AND s.decision = ''rejected'' AND s.digest = v_digest) THEN'" "'AND false) THEN'")"
  ["考情签字：旧内容的签字也计数"]="$(afr "$QAC" "'AND s.decision = ''approved'' AND s.digest = v_digest);'" "'AND s.decision = ''approved'');'")"
  ["考情签字：方案摘要不含科目配置"]="$(afr "$QOD" "'FROM policy.subject_config c WHERE c.scheme_id = s.id)'" "'FROM policy.subject_config c WHERE false)'")"
  ["考情签字：同一账号可签两次"]="ALTER TABLE platform.policy_signoff DROP CONSTRAINT policy_signoff_once;"
  ["考情签字：计数不按账号去重"]="ALTER TABLE platform.policy_signoff DROP CONSTRAINT policy_signoff_once; $(afr "$QAC" "'count(DISTINCT s.account_id)'" "'count(s.account_id)'")"
  ["考情签字：可直接以已发布新建"]="$(afr "$QGS" "'IF v_new <> ''draft'' OR NEW.reviewed_at IS NOT NULL THEN'" "'IF false THEN'")"
  ["考情签字：新建可自带复核时间"]="$(afr "$QGS" "' OR NEW.reviewed_at IS NOT NULL THEN'" "' THEN'")"
  ["考情签字：写入方可直接改为已发布"]="$(afr "$QGS" "'(to_jsonb(OLD) ->> v_col) IS DISTINCT FROM ''published'' AND current_user <> ''starbuddy_authz'' THEN'" "'false THEN'")"
  ["考情签字：复核时间可不经函数写"]="$(afr "$QGS" "'IF NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at AND current_user <> ''starbuddy_authz'' THEN'" "'IF false THEN'")"
  ["考情签字：方案可自带复核时间新建"]="DROP TRIGGER guard_signoff_publish ON policy.exam_scheme;"
  ["考情签字：写入方可写复核时间"]="GRANT UPDATE (reviewed_at) ON policy.exam_scheme TO starbuddy_kge;"
  ["考情签字：写入方可改自报复核人"]="GRANT UPDATE (reviewers) ON policy.exam_scheme TO starbuddy_kge;"
  ["考情签字：写入方可调发布"]="GRANT EXECUTE ON FUNCTION $QPS TO starbuddy_kge;"
  ["考情签字：写入方可签字"]="GRANT EXECUTE ON FUNCTION $QSR TO starbuddy_kge;"
  ["考情签字：已发布的记录还能签"]="$(afr "$QSR" "'IF v_status <> ''draft'' THEN'" "'IF false THEN'")"
  ["考情签字：已发布的方案还能签"]="$(afr "$QSS" "'IF v_status <> ''draft'' THEN'" "'IF false THEN'")"
  ["考情签字：签字不锁对象"]="$(afr "$QSR" "'FROM policy.school h WHERE h.id = p_id FOR UPDATE;'" "'FROM policy.school h WHERE h.id = p_id;'")"
  ["考情签字：签字记录可改"]="DROP TRIGGER reject_policy_signoff_change ON platform.policy_signoff;"
  ["考情签字：签字记录可清空"]="DROP TRIGGER reject_policy_signoff_truncate ON platform.policy_signoff;"
  ["考情签字：BFF 可读签字人"]="GRANT SELECT ON platform.policy_signoff TO starbuddy_bff; CREATE POLICY t_ps ON platform.policy_signoff FOR SELECT TO starbuddy_bff USING (true);"
  ["考情签字：学习服务可读签字导出"]="GRANT EXECUTE ON FUNCTION platform.policy_signoff_record() TO starbuddy_learning;"
  ["考情签字：导出函数对 PUBLIC 开放"]="GRANT EXECUTE ON FUNCTION platform.policy_signoff_record() TO PUBLIC;"
  ["考情签字：写入方可签字（kge 签方案）"]="GRANT EXECUTE ON FUNCTION $QSS TO starbuddy_kge;"
)
# 考情方案发布路径的并发锁（specs/policy-schema-v0.9 lessons 后续项）：由 run.sh 的并发场景 6–10 发现；地图校验第 11 项的草稿路径由 77 发现
M+=(
  ["考情并发：发布不加同城同届咨询锁"]="$(afr "$QPS" "'PERFORM pg_advisory_xact_lock(hashtext(''policy.publish_scheme:'' || s.city || '':'' || s.cohort));'" "''")"
  ["考情并发：发布不锁方案行"]="$(afr "$QPS" "'SELECT * INTO s FROM policy.exam_scheme WHERE id = p_scheme FOR UPDATE;'" "'SELECT * INTO s FROM policy.exam_scheme WHERE id = p_scheme;'")"
  ["考情并发：发布不锁来源文件"]="$(afr "$QPS" "'PERFORM 1 FROM policy.source_document WHERE id = s.source_document_id FOR SHARE;'" "''")"
  ["考情并发：子表写入不锁方案行"]="$(afr 'policy.guard_scheme_frozen()' "'ORDER BY s.id FOR SHARE LOOP'" "'ORDER BY s.id LOOP'")"
  ["考情并发：方案签字不锁方案行"]="$(afr "$QSS" "'WHERE s.id = p_scheme FOR UPDATE;'" "'WHERE s.id = p_scheme;'")"
  ["考情：地图校验把草稿方案也算作已有方案"]="$(afr 'kge.validate_map_version(uuid)' "'AND e.status = ''''published'''')'" "')'")"
)

# 考情待定事项落地 PR1（0045–0048，specs/policy-decisions-v0.9.1）：由 77、79q、79y 与 run.sh 的并发场景 11–13 发现（授权类的同时由 80 的快照发现）。
# DBMUT_FILTER=届别 / 往年 / 控制线 / 来源清单 / staff 权限 分组跑
CE='platform.correct_exam_cohort(uuid, smallint)'
CG='platform.current_grade(smallint, timestamp with time zone)'
GCL='policy.guard_control_line()'
ASD='policy.add_source_domain(text, text)'
RSD='policy.retire_source_domain(text)'
NSH='policy.normalize_source_host(text)'
M+=(
  ["届别：年级推算不按 9 月切换"]="$(afr "$CG" "' - interval ''8 months'''" "''")"
  ["届别：年级越界不返回 NULL"]="$(afr "$CG" "'WHERE g BETWEEN 7 AND 9'" "'WHERE true'")"
  ["届别：建档标 derived 可与推算值不同"]="$(afr 'platform.guard_student_cohort()' "'IF NEW.exam_cohort_source = ''derived'' AND NEW.exam_cohort <> v_expected THEN'" "'IF false THEN'")"
  ["届别：之后改届别仍拿建档年级比对"]="DROP TRIGGER guard_student_cohort ON platform.student_profile; CREATE TRIGGER guard_student_cohort BEFORE INSERT OR UPDATE OF grade, exam_cohort ON platform.student_profile FOR EACH ROW EXECUTE FUNCTION platform.guard_student_cohort();"
  ["届别：更正按账号类型分渠道"]="$(afr "$CE" "'IF v_via_bff AND NOT v_via_review THEN'" "'IF platform.is_active_guardian() THEN'") $(afr "$CE" "'ELSIF v_via_review AND NOT v_via_bff THEN'" "'ELSIF true THEN'")"
  ["届别：超级用户也能更正"]="$(afr "$CE" "'ELSIF v_via_review AND NOT v_via_bff THEN'" "'ELSIF v_via_review THEN'")"
  ["届别：更正不核对绑定"]="$(afr "$CE" "'IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN'" "'IF p_student IS NULL OR NOT platform.is_active_guardian() THEN'")"
  ["届别：学生本人可更正"]="$(afr "$CE" "'NOT platform.is_linked_guardian(p_student) THEN'" "'NOT platform.can_read_student(p_student) THEN'")"
  ["届别：客服更正不查 staff"]="$(afr "$CE" "'a.kind = ''staff'' AND a.status = ''active'' AND '" "''")"
  ["届别：更正不限 ±1"]="$(afr "$CE" "'IF abs(p_new_cohort - v_old) <> 1 THEN'" "'IF p_new_cohort = v_old THEN'")"
  ["届别：更正后年级可越界"]="$(afr "$CE" "'IF platform.current_grade(p_new_cohort, v_at) IS NULL THEN'" "'IF false THEN'")"
  ["届别：更正不锁档案行"]="$(afr "$CE" "'WHERE s.id = p_student FOR UPDATE;'" "'WHERE s.id = p_student;'")"
  ["届别：更正不写来源"]="$(afr "$CE" "'SET exam_cohort = p_new_cohort, exam_cohort_source = v_source WHERE'" "'SET exam_cohort = p_new_cohort WHERE'")"
  ["届别：更正不留记录"]="$(afr "$CE" "'VALUES (p_student, v_old, p_new_cohort, v_source, v_actor, v_at);'" "'SELECT p_student, v_old, p_new_cohort, v_source, v_actor, v_at WHERE false;'")"
  ["届别：已删除档案可更正"]="$(afr "$CE" "'IF v_old IS NULL OR v_erased IS NOT NULL THEN'" "'IF v_old IS NULL THEN'")"
  ["届别：更正记录对 BFF 可读"]="GRANT SELECT ON platform.exam_cohort_change TO starbuddy_bff; CREATE POLICY t_ecc ON platform.exam_cohort_change FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["届别：更正记录不随删除请求删除"]="UPDATE platform.personal_table_registry SET strategy = 'exempt', exempt_reason = 'x', delete_order = NULL, erase_scope = NULL WHERE nspname = 'platform' AND relname = 'exam_cohort_change';"
  ["往年：BFF 看不到已撤下方案"]="DROP POLICY exam_scheme_front_read ON policy.exam_scheme; CREATE POLICY exam_scheme_front_read ON policy.exam_scheme FOR SELECT TO starbuddy_bff USING (status = 'published');"
  ["往年：BFF 看不到已撤下来源文件"]="DROP POLICY source_document_front_read ON policy.source_document; CREATE POLICY source_document_front_read ON policy.source_document FOR SELECT TO starbuddy_bff USING (status = 'published');"
  ["往年：BFF 能看草稿来源文件"]="DROP POLICY source_document_front_read ON policy.source_document; CREATE POLICY source_document_front_read ON policy.source_document FOR SELECT TO starbuddy_bff USING (true);"
  ["往年：BFF 能看草稿方案的招录规则"]="DROP POLICY admission_rule_front_read ON policy.admission_rule; CREATE POLICY admission_rule_front_read ON policy.admission_rule FOR SELECT TO starbuddy_bff USING (true);"
  ["往年：BFF 能看草稿方案的过渡规则"]="DROP POLICY transition_rule_front_read ON policy.transition_rule; CREATE POLICY transition_rule_front_read ON policy.transition_rule FOR SELECT TO starbuddy_bff USING (true);"
  ["往年：BFF 看不到已撤下方案的科目配置"]="DROP POLICY subject_config_front_read ON policy.subject_config; CREATE POLICY subject_config_front_read ON policy.subject_config FOR SELECT TO starbuddy_bff USING (EXISTS (SELECT 1 FROM policy.exam_scheme s WHERE s.id = scheme_id AND s.status = 'published'));"
  ["控制线：同一键可有多个已发布"]="DROP INDEX policy.control_line_one_published;"
  ["控制线：不核对控制线依据"]="$(afr "$GCL" "' AND r.control_line_basis <> ''none'') THEN'" "') THEN'")"
  ["控制线：没有方案也能录"]="$(afr "$GCL" "'IF v_total IS NULL THEN'" "'IF false THEN'")"
  ["控制线：分数可超过总分"]="$(afr "$GCL" "'IF NEW.score > v_total THEN'" "'IF false THEN'")"
  ["控制线：来源文件不核对"]="$(afr "$GCL" "'WHERE d.id = NEW.source_document_id AND d.status = ''published'' AND d.city = NEW.city'" "'WHERE d.id = NEW.source_document_id'")"
  ["控制线：来源文件不必覆盖该年"]="$(afr "$GCL" "'AND NEW.year BETWEEN d.applies_from_cohort AND coalesce(d.applies_to_cohort, NEW.year)) THEN'" "') THEN'")"
  ["控制线：已发布可改分数"]="$(afr "$GCL" "'IF OLD.status = ''published'' AND (NEW.status <> ''retired'' OR'" "'IF false AND (NEW.status <> ''retired'' OR'")"
  ["控制线：已撤下可复活"]="$(afr "$GCL" "'IF OLD.status = ''retired'' THEN'" "'IF false THEN'")"
  ["控制线：可不经签字发布"]="DROP TRIGGER guard_signoff_publish ON policy.control_line;"
  ["控制线：摘要不含分数"]="$(afr "$QOD" "'SELECT to_jsonb(k) - ''status'''" "'SELECT to_jsonb(k) - ''score'' - ''status'''")"
  ["控制线：导出不带城市"]="$(afr 'platform.policy_signoff_record()' "'coalesce(d.city, e.city, lh.city, h.city, k.city)'" "'coalesce(d.city, e.city, lh.city, h.city)'")"
  ["控制线：BFF 能看草稿"]="DROP POLICY control_line_front_read ON policy.control_line; CREATE POLICY control_line_front_read ON policy.control_line FOR SELECT TO starbuddy_bff USING (true);"
  ["控制线：BFF 能看复核时间"]="GRANT SELECT (reviewed_at) ON policy.control_line TO starbuddy_bff;"
  ["控制线：草稿可直接撤下"]="$(afr "$GCL" "'IF OLD.status = ''draft'' AND NEW.status = ''retired'' THEN'" "'IF false THEN'")"
  ["控制线：复核时间 CHECK 删掉"]="ALTER TABLE policy.control_line DROP CONSTRAINT control_line_reviewed;"
  ["往年：草稿方案可直接撤下"]="$(afr 'policy.guard_scheme()' "'IF OLD.status = ''draft'' AND NEW.status = ''retired'' THEN'" "'IF false THEN'") $(afr 'policy.guard_scheme()' "'(OLD.status = ''draft'' AND NEW.status = ''published'')'" "'(OLD.status = ''draft'' AND NEW.status IN (''published'', ''retired''))'")"
  ["往年：草稿来源文件可直接撤下"]="$(afr 'policy.guard_source_document()' "'IF OLD.status = ''draft'' AND NEW.status = ''retired'' THEN'" "'IF false THEN'")"
  ["往年：方案复核时间 CHECK 删掉"]="ALTER TABLE policy.exam_scheme DROP CONSTRAINT exam_scheme_reviewed;"
  ["往年：来源文件复核时间 CHECK 删掉"]="ALTER TABLE policy.source_document DROP CONSTRAINT source_document_reviewed;"
  ["届别：更正记录不限 ±1（表约束）"]="ALTER TABLE platform.exam_cohort_change DROP CONSTRAINT exam_cohort_change_step;"
  ["届别：调用角色取常量而不是登录角色"]="$(afr "$CE" "'session_user::text'" "'''postgres'''")"
  ["届别：建档来源可是客服更正"]="$(afr 'platform.guard_student_cohort()' "'IF NEW.exam_cohort_source NOT IN (''derived'', ''guardian_report'') THEN'" "'IF false THEN'")"
  ["届别：改届别可不改来源"]="DROP TRIGGER guard_student_cohort_update ON platform.student_profile;"
  ["届别：更正函数内也要求改来源"]="$(afr 'platform.guard_student_cohort_update()' "' AND current_user <> ''starbuddy_authz'''" "''")"
  ["来源清单：收公共后缀"]="$(afr "$NSH" "'''gov.cn'', ''com.cn'', ''edu.cn'', '" "''")"
  ["攻击面：控制线归档表对 BFF 可读"]="GRANT SELECT ON policy.admission_line_control_line_archive TO starbuddy_bff;"
  ["控制线：写入方可以删除"]="GRANT DELETE ON policy.control_line TO starbuddy_kge;"
  ["来源清单：新增不查权限"]="$(afr "$ASD" "'IF NOT EXISTS (SELECT 1 FROM platform.staff_permission p WHERE p.staff_id = v_staff AND p.permission = ''policy_source_admin'') THEN'" "'IF false THEN'")"
  ["来源清单：下线不查权限"]="$(afr "$RSD" "'IF NOT EXISTS (SELECT 1 FROM platform.staff_permission p WHERE p.staff_id = v_staff AND p.permission = ''policy_source_admin'') THEN'" "'IF false THEN'")"
  ["来源清单：权限不看是谁"]="$(afr "$ASD" "'p.staff_id = v_staff AND '" "''")"
  ["来源清单：新增不查 staff"]="$(afr "$ASD" "'v_staff uuid := platform.review_current_staff();'" "'v_staff uuid := platform.current_account_id();'")"
  ["来源清单：主机名不转小写"]="$(afr "$NSH" "'lower(btrim(p_host))'" "'btrim(p_host)'")"
  ["来源清单：不去结尾的点"]="$(afr "$NSH" "' AS h) x'" "' AS h0) y, LATERAL (SELECT lower(btrim(p_host)) AS h) x'")"
  ["来源清单：收 IP"]="$(afr "$NSH" "')+[a-z]('" "')+[a-z0-9]('")"
  ["来源清单：下线删行"]="GRANT DELETE ON policy.source_domain TO starbuddy_authz; $(afr "$RSD" "'UPDATE policy.source_domain SET status = ''retired'' WHERE host = v_host;'" "'DELETE FROM policy.source_domain WHERE host = v_host;'")"
  ["来源清单：新增不记操作"]="$(afr "$ASD" "'VALUES (v_host, v_action, v_note, v_staff, clock_timestamp());'" "'SELECT v_host, v_action, v_note, v_staff, clock_timestamp() WHERE false;'")"
  ["来源清单：下线不记操作"]="$(afr "$RSD" "'VALUES (v_host, ''retire'', NULL, v_staff, clock_timestamp());'" "'SELECT v_host, ''retire'', NULL, v_staff, clock_timestamp() WHERE false;'")"
  ["来源清单：已在清单也能新增"]="$(afr "$ASD" "'IF v_status = ''active'' THEN'" "'IF false THEN'")"
  ["来源清单：登记人写账号"]="$(afr "$ASD" "'''review-console'''" "'v_staff::text'")"
  ["来源清单：操作记录可改"]="DROP TRIGGER reject_source_domain_change_change ON platform.policy_source_domain_change;"
  ["来源清单：操作记录可清空"]="DROP TRIGGER reject_source_domain_change_truncate ON platform.policy_source_domain_change;"
  ["staff 权限：学生账号也能有"]="DROP TRIGGER guard_staff_permission ON platform.staff_permission;"
  ["staff 权限：签字身份读得到别人的"]="DROP POLICY staff_permission_self_read ON platform.staff_permission; CREATE POLICY staff_permission_self_read ON platform.staff_permission FOR SELECT TO starbuddy_review USING (true);"
  ["staff 权限：签字身份可授予"]="GRANT INSERT ON platform.staff_permission TO starbuddy_review; CREATE POLICY t_sp ON platform.staff_permission FOR INSERT TO starbuddy_review WITH CHECK (true);"
  ["攻击面：届别更正记录对 BFF 可读"]="GRANT SELECT ON platform.exam_cohort_change TO starbuddy_bff;"
  ["攻击面：来源清单函数授给知识服务"]="GRANT EXECUTE ON FUNCTION $ASD TO starbuddy_kge;"
  ["攻击面：届别更正授给学习服务"]="GRANT EXECUTE ON FUNCTION $CE TO starbuddy_learning;"
)

# 考情待人确认事项按默认处理 PR3（0049 platform、0050 policy，specs/policy-decisions-v0.9.1“PR3”）：由 79y、79z、80 与 run.sh 的并发场景 14 发现
# （授权类的同时由 80 的快照发现）。DBMUT_FILTER=届别 / 导出届别 / 来源清单 / 来源说明 / 考情 / 诊断会话 / 退回额度 分组跑
ILO='policy.idn_label_ok(text)'
RGC='platform.meter_refund_grade_changed(uuid)'
LSH='policy.lock_active_source_host(text)'
M+=(
  ["届别：客服更正认别的权限"]="$(afr "$CE" "'p.permission = ''cohort_correction'')'" "'true)'")"
  ["届别：客服更正不查权限表"]="$(afr "$CE" "'JOIN platform.staff_permission p ON p.staff_id = a.id'" "'LEFT JOIN platform.staff_permission p ON true'") $(afr "$CE" "'p.permission = ''cohort_correction'')'" "'true)'")"
  ["届别：客服更正不查学生是否存在"]="$(afr "$CE" "'OR NOT EXISTS (SELECT 1 FROM platform.student_profile s WHERE s.id = p_student AND s.erased_at IS NULL) THEN'" "'THEN'")"
  ["届别：客服更正对已删除档案报不同的错"]="$(afr "$CE" "' AND s.erased_at IS NULL) THEN'" "') THEN'")"
  ["导出届别：profile 不带届别与来源"]="UPDATE platform.personal_table_registry SET export_columns = ARRAY['grade', 'region', 'birth_year_month', 'created_at'] WHERE nspname = 'platform' AND relname = 'student_profile';"
  ["导出届别：更正记录不导出"]="UPDATE platform.personal_table_registry SET export_topic = NULL, export_columns = NULL WHERE nspname = 'platform' AND relname = 'exam_cohort_change';"
  ["导出届别：更正记录带操作者账号"]="UPDATE platform.personal_table_registry SET export_columns = ARRAY['old_cohort', 'new_cohort', 'source', 'changed_at', 'changed_by'] WHERE nspname = 'platform' AND relname = 'exam_cohort_change';"
  ["导出届别：更正记录只导本人做的"]="UPDATE platform.personal_table_registry SET export_filter = 'changed_by = platform.current_account_id()' WHERE nspname = 'platform' AND relname = 'exam_cohort_change';"
  ["来源清单：不核对 xn-- 标签"]="$(afr "$NSH" "' AND NOT EXISTS (SELECT 1 FROM unnest(string_to_array(h, ''.'')) l WHERE NOT policy.idn_label_ok(l))'" "''")"
  ["来源清单：xn-- 不做往返核对"]="$(afr "$ILO" "'RETURN v_enc = v_in;'" "'RETURN true;'")"
  ["来源清单：xn-- 解码溢出不拒"]="$(afr "$ILO" "'IF v_i > 2147483647 THEN RETURN false; END IF;'" "''") $(afr "$ILO" "'IF v_w > 2147483647 THEN RETURN false; END IF;'" "''") $(afr "$ILO" "'IF v_n > 0x10FFFF OR v_n BETWEEN 0xD800 AND 0xDFFF THEN RETURN false; END IF;'" "''")"
  ["来源清单：xn-- 解码出零宽字符不拒"]="$(afr "$ILO" "'WHERE policy.is_hidden_codepoint(c)'" "'WHERE false'")"
  ["来源清单：xn-- 解码出句号变体不拒"]="$(afr "$ILO" "'OR c IN (0x3002, 0xFE52, 0xFF0E, 0xFF61)'" "''")"
  ["来源清单：xn-- 标签不限 63 个字符"]="$(afr "$ILO" "'IF char_length(p_label) > 63 THEN'" "'IF false THEN'")"
  ["来源清单：xn-- 前缀区分大小写"]="$(afr "$ILO" "'IF lower(left(p_label, 4)) <> ''xn--'' THEN'" "'IF left(p_label, 4) <> ''xn--'' THEN'")"
  ["来源说明：函数不拒格式字符"]="$(afr "$ASD" "'IF policy.has_hidden_chars(v_note) THEN'" "'IF false THEN'")"
  ["来源说明：码位表漏了零宽字符"]="$(afr 'policy.is_hidden_codepoint(integer)' "'OR p BETWEEN 0x200B AND 0x200F'" "'OR p BETWEEN 0x200C AND 0x200F'")"
  ["来源说明：码位表漏了行段分隔符"]="$(afr 'policy.is_hidden_codepoint(integer)' "'OR p BETWEEN 0x2028 AND 0x2029'" "''")"
  ["来源说明：码位表多收了普通空格"]="$(afr 'policy.is_hidden_codepoint(integer)' "'SELECT p BETWEEN 0x1 AND 0x1F'" "'SELECT p BETWEEN 0x1 AND 0x20'")"
  ["来源说明：码位表漏了补充平面的格式字符"]="$(afr 'policy.is_hidden_codepoint(integer)' "'OR p BETWEEN 0x13430 AND 0x1343F'" "'OR p BETWEEN 0x13430 AND 0x13438'")"  ["来源说明：清单行 CHECK 删掉"]="ALTER TABLE policy.source_domain DROP CONSTRAINT source_domain_issuer_visible;"
  ["来源说明：操作记录 CHECK 删掉"]="ALTER TABLE platform.policy_source_domain_change DROP CONSTRAINT policy_source_domain_change_note_visible;"
  ["考情：url_host 收显式端口"]="CREATE OR REPLACE FUNCTION policy.url_host(p text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS \$\$ SELECT lower(substring(p FROM '^https://([^/:?#]+)')) \$\$;"
  ["考情：来源主机名核对不加共享锁"]="$(afr "$LSH" "' FOR SHARE;'" "';'")"
  ["考情：共享锁函数不看状态"]="$(afr "$LSH" "' AND d.status = ''active'' FOR SHARE;'" "' FOR SHARE;'")"
  ["考情：共享锁函数授给 BFF"]="GRANT EXECUTE ON FUNCTION $LSH TO starbuddy_bff;"
  ["诊断会话：学习服务可改建立年级"]="GRANT UPDATE (start_grade) ON platform.diagnosis_session TO starbuddy_learning;"
  ["诊断会话：建立年级不限 7–9"]="ALTER TABLE platform.diagnosis_session DROP CONSTRAINT diagnosis_session_start_grade_check;"
  ["诊断会话：进行中也能带放弃原因"]="ALTER TABLE platform.diagnosis_session DROP CONSTRAINT diagnosis_session_abandon_reason_status;"
  ["诊断会话：BFF 可写放弃原因"]="GRANT UPDATE (abandon_reason) ON platform.diagnosis_session TO starbuddy_bff;"
  ["退回额度：不看放弃原因"]="$(afr "$RGC" "' AND s.abandon_reason = ''grade_changed'''" "''")"
  ["退回额度：不看额度桶"]="$(afr "$RGC" "'AND e.resource_type = ''diagnosis_full'')'" "')'")"
  ["退回额度：不核对幂等键"]="$(afr "$RGC" "' AND s.idempotency_key::text = r.idempotency_key'" "''")"
  ["退回额度：不核对会话属于同一学生"]="$(afr "$RGC" "' AND s.student_id = r.student_id AND s.idempotency_key'" "' AND s.idempotency_key'")"
  ["退回额度：退回时不再核届别"]="$(afr "$RGC" "'AND platform.diagnosis_grade_changed(s.student_id, s.created_at, s.start_grade)) THEN'" "'AND true) THEN'")"
  ["退回额度：余量为 0 也退"]="$(afr "$RGC" "'IF v_left IS NULL OR v_left <= 0 THEN'" "'IF v_left IS NULL THEN'")"
  ["退回额度：余量不扣已有更正"]="$(afr "$RGC" "'WHERE c.corrects_entry_id = v_settle.entry_id AND c.corrects_occurred_at = v_settle.occurred_at), 0)'" "'WHERE false), 0)'")"
  ["退回额度：不限次数"]="$(afr "$RGC" "'AND l.student_id = r.student_id AND l.kind = ''adjust'''" "'AND false AND l.kind = ''adjust'''")"
  ["诊断会话：可直接以已放弃新建"]="$(afr 'platform.diagnosis_session_write_guard()' "'IF TG_OP = ''INSERT'' AND (NEW.status <> ''active'' OR'" "'IF false AND (NEW.status <> ''active'' OR'")"
  ["诊断会话：库里不核实届别"]="$(afr 'platform.diagnosis_session_write_guard()' "'AND NOT platform.diagnosis_grade_changed(NEW.student_id, NEW.created_at, NEW.start_grade) THEN'" "'AND false THEN'")"
  ["诊断会话：旧会话也能标届别变化"]="$(afr 'platform.diagnosis_grade_changed(uuid, timestamp with time zone, smallint)' "'SELECT p_start_grade IS NOT NULL'" "'SELECT true'")"
  ["退回额度：不核对本人"]="$(afr "$RGC" "'PERFORM platform.meter_authorize_usage(p_usage);'" "''")"
  ["退回额度：可重复退"]="$(afr "$RGC" "'AND l.source_method = r.source_method AND l.source_idempotency_key = r.idempotency_key)'" "'AND false)'")"
  ["退回额度：不加回 granted"]="$(afr "$RGC" "'UPDATE platform.entitlement SET granted = granted + v_left WHERE id = r.entitlement_id;'" "''")"
  ["退回额度：未结算的不释放"]="$(afr "$RGC" "'RETURN platform.meter_release(p_usage, ''grade_changed'');'" "'RETURN jsonb_build_object(''outcome'', ''conflict'', ''state'', r.state);'")"
  ["退回额度：授给学习服务"]="GRANT EXECUTE ON FUNCTION $RGC TO starbuddy_learning;"
  ["攻击面：客服更正不查 cohort_correction"]="$(afr "$CE" "'JOIN platform.staff_permission p ON p.staff_id = a.id'" "'LEFT JOIN platform.staff_permission p ON true'") $(afr "$CE" "'p.permission = ''cohort_correction'')'" "'true)'")"
)

# 考情 PR4（0051 platform、0052 policy，specs/policy-decisions-v0.9.1“PR4”）：由 79za、80 与 run.sh 的并发场景 16、16b、17 发现
# （攻击面类只由 80 发现）。DBMUT_FILTER=选科年级 / 锁等待 分组跑
ENR='platform.enroll_subject(uuid, platform.subject)'
PAU='platform.pause_subject(uuid, platform.subject)'
M+=(
  ["选科年级：库里不核对年级"]="$(afr "$ENR" "'IF platform.current_grade(v_cohort, platform.meter_now()) IS NULL THEN'" "'IF false THEN'")"
  ["选科年级：按墙钟推算"]="$(afr "$ENR" "'platform.current_grade(v_cohort, platform.meter_now())'" "'platform.current_grade(v_cohort, now())'")"
  ["选科年级：读建档年级"]="$(afr "$ENR" "'IF platform.current_grade(v_cohort, platform.meter_now()) IS NULL THEN'" "'IF (SELECT sp.grade FROM platform.student_profile sp WHERE sp.id = p_student) NOT BETWEEN 7 AND 9 THEN'")"
  ["选科年级：拒绝报成别的错误码"]="$(afr "$ENR" "'RAISE EXCEPTION ''GRADE_OUT_OF_RANGE'' USING ERRCODE = ''object_not_in_prerequisite_state'';'" "'RAISE EXCEPTION ''GRADE_OUT_OF_RANGE'' USING ERRCODE = ''check_violation'';'")"
  ["选科年级：年级核对先于授权"]="$(afr "$ENR" "'IF p_student IS NULL OR p_subject IS NULL OR NOT platform.can_read_student(p_student) THEN'" "'IF p_student IS NOT NULL AND platform.current_grade((SELECT sp.exam_cohort FROM platform.student_profile sp WHERE sp.id = p_student), platform.meter_now()) IS NULL THEN RAISE EXCEPTION ''GRADE_OUT_OF_RANGE'' USING ERRCODE = ''object_not_in_prerequisite_state''; END IF; IF p_student IS NULL OR p_subject IS NULL OR NOT platform.can_read_student(p_student) THEN'")"
  ["选科年级：不看档案删除"]="$(afr "$ENR" "'IF v_erased IS NOT NULL THEN'" "'IF false THEN'")"
  ["选科年级：删除状态报成年级错误"]="$(afr "$ENR" "'IF v_erased IS NOT NULL THEN
    RAISE EXCEPTION ''not permitted'' USING ERRCODE = ''insufficient_privilege'';'" "'IF v_erased IS NOT NULL THEN
    RAISE EXCEPTION ''GRADE_OUT_OF_RANGE'' USING ERRCODE = ''object_not_in_prerequisite_state'';'")"
  ["选科年级：不锁档案行"]="$(afr "$ENR" "' WHERE sp.id = p_student FOR SHARE;'" "' WHERE sp.id = p_student;'")"
  ["选科年级：暂停也核对年级"]="$(afr "$PAU" "'s := platform.meter_main_subscription(p_student);'" "'IF platform.current_grade((SELECT sp.exam_cohort FROM platform.student_profile sp WHERE sp.id = p_student), platform.meter_now()) IS NULL THEN RAISE EXCEPTION ''GRADE_OUT_OF_RANGE'' USING ERRCODE = ''object_not_in_prerequisite_state''; END IF; s := platform.meter_main_subscription(p_student);'")"
  ["锁等待：下线不设上限"]="ALTER FUNCTION $RSD RESET lock_timeout;"
  ["锁等待：新增不设上限"]="ALTER FUNCTION $ASD RESET lock_timeout;"
  ["锁等待：下线上限放宽到 30 秒"]="ALTER FUNCTION $RSD SET lock_timeout = '30s';"
  ["锁等待：下线超时报成规则错误"]="$(afr "$RSD" "'USING ERRCODE = ''lock_not_available'';'" "'USING ERRCODE = ''check_violation'';'")"
  ["锁等待：新增超时不给说明"]="$(afr "$ASD" "'官方来源清单的这一行正被占用，请稍后重试'" "'锁等待超时'")"
  ["锁等待：取锁不设空闲上限"]="$(afr "$LSH" "'PERFORM set_config(''idle_in_transaction_session_timeout'', ''60s'', true);'" "'NULL;'")"
  ["锁等待：取锁放宽调用方更短的空闲上限"]="$(afr "$LSH" "'IF v_idle = 0 OR v_idle > 60000 THEN'" "'IF true THEN'")"
  ["锁等待：空闲上限留到会话结束"]="$(afr "$LSH" "'''60s'', true)'" "'''60s'', false)'")"
  ["攻击面：来源清单下线不设锁等待上限"]="ALTER FUNCTION $RSD RESET lock_timeout;"
  ["攻击面：清单取锁函数授给学习服务"]="GRANT EXECUTE ON FUNCTION $LSH TO starbuddy_learning;"
)

# PLT-14 第 1 步 家长诉求（0053，specs/family-goals-monthly-plan）：由 79zb 发现（授权类的同时由 80 的快照、清单类由 79p 发现）。
# DBMUT_FILTER=家长诉求 只跑这一组
GGS='insight.submit_guardian_goal(uuid, platform.subject[], jsonb, uuid, text)'
GGV='insight.guardian_goal_view(uuid)'
M+=(
  ["家长诉求：写入认学生本人"]="$(afr "$GGS" "'IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN'" "'IF p_student IS NULL OR NOT platform.can_read_student(p_student) THEN'")"
  ["家长诉求：学生读得到"]="$(afr "$GGV" "'IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN'" "'IF p_student IS NULL OR NOT platform.can_read_student(p_student) THEN'")"
  ["家长诉求：取值核对先于授权"]="$(afr "$GGS" "'-- 授权先于一切取值核对'" "'IF NOT insight.valid_goal_note(p_note) THEN RAISE EXCEPTION ''x'' USING ERRCODE = ''invalid_parameter_value''; END IF; -- 授权先于一切取值核对'")"
  ["家长诉求：更正覆盖另一位家长"]="$(afr "$GGS" "'WHERE student_id = p_student AND guardian_account_id = v_me AND superseded_at IS NULL;'" "'WHERE student_id = p_student AND superseded_at IS NULL;'")"
  ["家长诉求：历史可改写"]="DROP TRIGGER guard_fact_update ON insight.guardian_goal;"
  ["家长诉求：暂停的学科也算在读"]="$(afr "$GGS" "'n.subject::text = x.s AND n.status = ''active'')) THEN'" "'n.subject::text = x.s)) THEN'")"
  ["家长诉求：初二可设学校"]="$(afr "$GGS" "'IF v_grade <> 9 THEN'" "'IF false THEN'")"
  ["家长诉求：学校不看发布与在办"]="$(afr "$GGS" "'WHERE h.id = p_school AND h.review_status = ''published'' AND h.status = ''active'''" "'WHERE h.id = p_school'")"
  ["家长诉求：学校不看地区"]="$(afr "$GGS" "'AND d.status = ''published'' AND h.city::text = v_region) THEN'" "'AND d.status = ''published'') THEN'")"
  ["家长诉求：可选学校不分年级"]="$(afr "$GGV" "'CASE WHEN v_grade = 9 THEN'" "'CASE WHEN true THEN'")"
  ["家长诉求：说明不拒隐形字符"]="CREATE OR REPLACE FUNCTION insight.valid_goal_note(p text) RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, pg_temp AS \$f\$ BEGIN RETURN p IS NULL OR char_length(p) BETWEEN 1 AND 200; END \$f\$;"
  ["家长诉求：不限写入量"]="$(afr "$GGS" "'>= 20 THEN'" "'>= 2000 THEN'")"
  ["家长诉求：已毕业照样写"]="$(afr "$GGS" "'IF v_grade IS NULL THEN'" "'IF false THEN'")"
  ["家长诉求：来源不限家长"]="ALTER TABLE insight.guardian_goal DROP CONSTRAINT guardian_goal_source_type_check;"
  ["家长诉求：学习服务可读表"]="GRANT SELECT ON insight.guardian_goal TO starbuddy_learning;"
  ["家长诉求：洞察服务可调读函数"]="GRANT EXECUTE ON FUNCTION $GGV TO starbuddy_insight;"
  ["家长诉求：导出不按作者过滤"]="UPDATE platform.personal_table_registry SET export_filter = NULL WHERE nspname = 'insight' AND relname = 'guardian_goal';"
  ["家长诉求：目标分校验依赖短路"]="CREATE OR REPLACE FUNCTION insight.valid_goal_targets(p jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS \$f\$ SELECT jsonb_typeof(p) = 'array' AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p) e WHERE NOT ((e ->> 'full_score')::numeric > 0 AND (e ->> 'full_score')::numeric <= 300 AND (e ->> 'target_score')::numeric BETWEEN 0 AND (e ->> 'full_score')::numeric) OR jsonb_typeof(e) <> 'object' OR NOT (e ->> 'subject') = ANY (enum_range(NULL::platform.subject)::text[])) \$f\$;"
  ["家长诉求：学校名称不看在办"]="$(afr "$GGV" "'WHERE h.id = g.school_id AND h.review_status = ''published'' AND h.status = ''active'''" "'WHERE h.id = g.school_id AND h.review_status = ''published'''")"
  ["家长诉求：不登记个人层表清单"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'insight' AND relname = 'guardian_goal';"
)

# PLT-14 第 2 步 月度计划快照（0054，specs/family-goals-monthly-plan/step2-spec.md）：由 79zc 发现（授权类的同时由 80 的快照、清单类由 79p 发现；
# 攻击面类只由 80 发现）。DBMUT_FILTER=月度计划 只跑这一组
MPS='insight.save_monthly_plan(uuid, date, jsonb)'
MPF='insight.monthly_plan_facts(uuid, date)'
MPG='insight.monthly_plan_guardian_view(uuid, date)'
MPV='insight.monthly_plan_student_view(uuid, date)'
MPD='insight.monthly_plan_guard()'
MPL='insight.monthly_live_claim(uuid, text, text, integer, text)'
MPE='insight.monthly_plan_entitled(uuid)'
MPR='insight.monthly_plan_replay_inputs(uuid, date)'
M+=(
  ["月度计划：写入不查权益"]="$(afr "$MPS" "'IF NOT insight.monthly_plan_entitled(p_student) THEN'" "'IF false THEN'")"
  ["月度计划：写入先查权益再返回已有快照"]="$(afr "$MPS" "'PERFORM pg_advisory_xact_lock('" "'IF NOT insight.monthly_plan_entitled(p_student) THEN RAISE EXCEPTION ''PLAN_NOT_ENTITLED'' USING ERRCODE = ''object_not_in_prerequisite_state''; END IF; PERFORM pg_advisory_xact_lock('")"
  ["月度计划：已有快照仍写新行"]="$(afr "$MPS" "'IF FOUND THEN'" "'IF false THEN'")"
  ["月度计划：写入不查档案"]="$(afr "$MPS" "'IF NOT EXISTS (SELECT 1 FROM platform.student_profile s WHERE s.id = p_student AND s.erased_at IS NULL) THEN'" "'IF false THEN'")"
  ["月度计划：权益不看周报取值"]="$(afr "$MPE" "'position(''monthly'' IN f.value_code) > 0'" "'true'")"
  ["月度计划：权益看错权益代码"]="$(afr "$MPE" "'WHERE f.feature_code = ''weekly_report'''" "'WHERE f.feature_code = ''lesson_mode'''")"
  ["月度计划：输入读已解绑家长的诉求"]="$(afr "$MPF" "' AND l.status = ''active'''" "''")"
  ["月度计划：输入读旧版诉求"]="$(afr "$MPF" "'WHERE g.student_id = p_student AND g.superseded_at IS NULL'" "'WHERE g.student_id = p_student'")"
  ["月度计划：输入带补充说明"]="$(afr "$MPF" "'''target_scores'', g.target_scores)'" "'''target_scores'', g.target_scores, ''note'', g.note)'")"
  ["月度计划：输入不分月份复测"]="$(afr "$MPF" "' AND r.due_at < v_end'" "''")"
  ["月度计划：守卫收家长观察来源"]="$(afr "$MPD" "' AND c.source_type <> ''guardian'''" "''")"
  ["月度计划：学习计划不要求家长可见"]="$(afr "$MPD" "' AND ''guardian'' = ANY (c.visibility) AND c.source_type'" "' AND c.source_type'")"
  ["月度计划：学习计划不要求学生可见"]="$(afr "$MPD" "'''student'' = ANY (c.visibility) AND '" "''")"
  ["月度计划：守卫不查所引判断在输入引用里"]="$(afr "$MPD" "'WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.input_refs -> ''claims'') r WHERE r ->> 0 = x.cid)) THEN'" "'WHERE false) THEN'")"
  ["月度计划：守卫收已点亮的判断"]="$(afr "$MPD" "'IN (''unseen'', ''understand'', ''execute'', ''stable'')'" "'IS NOT NULL'")"
  ["月度计划：守卫不查层次"]="$(afr "$MPD" "'AND c.value ->> ''level'' = e ->> ''cognitive_level'''" "'AND true'")"
  ["月度计划：守卫不查判断属于该学生"]="$(afr "$MPD" "'c.student_id = NEW.student_id AND c.target_type = ''node'''" "'c.student_id IS NOT NULL AND c.target_type = ''node'''")"
  ["月度计划：守卫收待验证的判断"]="$(afr "$MPD" "'c.status IN (''hypothesis'', ''established'') AND '" "''")"
  ["月度计划：守卫收已过期的判断"]="$(afr "$MPD" "' AND c.expires_at > now()'" "''")"
  ["月度计划：守卫不查月份"]="$(afr "$MPD" "'IF NEW.month IS DISTINCT FROM date_trunc'" "'IF false AND NEW.month IS DISTINCT FROM date_trunc'")"
  ["月度计划：守卫不查日期在本月"]="$(afr "$MPD" "'WHERE insight.monthly_date(d) < NEW.month OR insight.monthly_date(d) >= v_end)'" "'WHERE false)'")"
  ["月度计划：分差不查诉求作者仍绑定"]="$(afr "$MPD" "' AND l.status = ''active'''" "''")"
  ["月度计划：分差不查诉求当前版"]="$(afr "$MPD" "' AND g.superseded_at IS NULL'" "''")"
  ["月度计划：分差不查成绩当前版"]="$(afr "$MPD" "' AND r.superseded_at IS NULL'" "''")"
  ["月度计划：分差不查考试判断家长可见"]="$(afr "$MPD" "'''guardian'' = ANY (c.visibility))'" "'true)'")"
  ["月度计划：上月点亮不查迁移门槛"]="$(afr "$MPD" "'AND c.value ->> ''gate'' IN (''transfer'', ''retain'')'" "''") $(afr "$MPD" "'AND h.value ->> ''gate'' IN (''transfer'', ''retain''))'" "')'")"
  ["月度计划：上月点亮不限上个月进入迁移"]="$(afr "$MPD" "') < v_start)) THEN'" "') IS NOT NULL)) THEN'")"
  ["月度计划：上月点亮不查在上月计划里"]="$(afr "$MPD" "'n ->> ''subject'' = e ->> ''subject'' AND n ->> ''node_id'' = e ->> ''node_id'''" "'true'")"
  ["月度计划：上月回顾不核对上月快照"]="$(afr "$MPD" "'IF v_prev_nodes IS NULL OR '" "'IF false AND '")"
  ["月度计划：快照可修改"]="$(afr "$MPD" "'RAISE EXCEPTION ''月度计划只追加，不能修改'''" "'RETURN NEW; RAISE EXCEPTION ''x'''")"
  ["月度计划：删除不限删除请求"]="DROP TRIGGER monthly_plan_guard ON insight.monthly_plan;"
  ["月度计划：快照可清空"]="DROP TRIGGER monthly_plan_truncate ON insight.monthly_plan;"
  ["月度计划：分差可存值"]="$(afr 'insight.valid_monthly_review(jsonb)' "'''goal_id'', ''subject'', ''template_key'', ''template_version'']) THEN'" "'''goal_id'', ''subject'', ''template_key'', ''template_version'']) AND false THEN'")"
  ["月度计划：上月回顾收不引用判断的计数"]="$(afr 'insight.valid_monthly_review(jsonb)' "'ARRAY[''copy_key'', ''lit'', ''month'', ''planned_nodes'']) THEN'" "'ARRAY[''copy_key'', ''lit'', ''month'', ''planned_nodes'']) AND false THEN'")"
  ["月度计划：注意事项变量收文字"]="$(afr 'insight.valid_monthly_notes(jsonb)' "'jsonb_typeof(v.value) = ''boolean'''" "'jsonb_typeof(v.value) IN (''boolean'', ''string'')'")"
  ["月度计划：学生段收多余字段"]="$(afr 'insight.valid_monthly_student_plan(jsonb)' "'ARRAY[''claim_id'', ''cognitive_level'', ''copy_key'', ''node_id'', ''position'', ''subject'', ''template_key'', ''template_version'']) THEN'" "'ARRAY[''claim_id'', ''cognitive_level'', ''copy_key'', ''node_id'', ''position'', ''subject'', ''template_key'', ''template_version'']) AND false THEN'")"
  ["月度计划：家长视图认学生本人"]="$(afr "$MPG" "'NOT platform.is_linked_guardian(p_student)'" "'NOT platform.can_read_student(p_student)'")"
  ["月度计划：学生视图认家长"]="$(afr "$MPV" "'NOT platform.is_self_student(p_student)'" "'NOT platform.can_read_student(p_student)'")"
  ["月度计划：家长视图分差不按作者"]="$(afr "$MPG" "' AND g.guardian_account_id = v_me'" "''")"
  ["月度计划：家长视图给诉求 ID"]="$(afr "$MPG" "'''subject'', e ->> ''subject'', ''exam_type'''" "'''goal_id'', e ->> ''goal_id'', ''subject'', e ->> ''subject'', ''exam_type'''")"
  ["月度计划：家长视图给精确分差"]="$(afr "$MPG" "'insight.monthly_gap_band(ts.target - r.raw_score)'" "'to_jsonb(ts.target - r.raw_score)'")"
  ["月度计划：家长视图泄露排序依据"]="$(afr "$MPG" "'''guardian_notes'', m.guardian_notes,'" "'''guardian_notes'', m.guardian_notes, ''plan_basis'', m.plan_basis,'")"
  ["月度计划：家长视图分差不核成绩当前版"]="$(afr "$MPG" "' AND r.superseded_at IS NULL'" "''")"
  ["月度计划：家长视图分差不核诉求当前版"]="$(afr "$MPG" "' AND g.superseded_at IS NULL'" "''")"
  ["月度计划：学生视图带回顾"]="$(afr "$MPV" "'''student_plan'', insight.monthly_live_student_plan(m.student_plan, p_student, ''student''))'" "'''student_plan'', insight.monthly_live_student_plan(m.student_plan, p_student, ''student''), ''review'', m.review)'")"
  ["月度计划：视图不再核判断"]="$(afr "$MPL" "'AND c.status IN (''hypothesis'', ''established'') AND c.expires_at > now() AND p_audience = ANY (c.visibility)'" "'AND true'")"
  ["月度计划：学生视图不滤家长观察来源"]="$(afr "$MPL" "' AND (p_audience <> ''student'' OR c.source_type <> ''guardian'')'" "''")"
  ["月度计划：重放取回未登记的诉求"]="$(afr "$MPR" "'AND g.id::text IN (SELECT jsonb_array_elements_text(m.input_refs -> ''goals''))'" "'AND true'")"
  ["月度计划：重放取回未登记的复测"]="$(afr "$MPR" "'AND r.id::text IN (SELECT jsonb_array_elements_text(m.input_refs -> ''retest_tasks''))'" "'AND true'")"
  ["月度计划：学习服务可调重放函数"]="GRANT EXECUTE ON FUNCTION $MPR TO starbuddy_learning;"
  ["月度计划：BFF 可调写入函数"]="GRANT EXECUTE ON FUNCTION $MPS TO starbuddy_bff;"
  ["月度计划：学习服务可调输入函数"]="GRANT EXECUTE ON FUNCTION $MPF TO starbuddy_learning;"
  ["月度计划：洞察服务可直读快照表"]="GRANT SELECT ON insight.monthly_plan TO starbuddy_insight; CREATE POLICY t_mp ON insight.monthly_plan FOR SELECT TO starbuddy_insight USING (true);"
  ["月度计划：洞察服务可调权益判断"]="GRANT EXECUTE ON FUNCTION $MPE TO starbuddy_insight;"
  ["月度计划：不登记个人层表清单"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'insight' AND relname = 'monthly_plan';"
  ["攻击面：月度计划视图对 PUBLIC 开放"]="GRANT EXECUTE ON FUNCTION $MPG TO PUBLIC;"
  ["攻击面：月度计划写入函数不固定 pg_temp"]="ALTER FUNCTION $MPS SET search_path = pg_catalog, insight, platform;"
)

# PLT-15 PR1 今日计划快照（0055）与计划事件核对任务 ID（0056），specs/today-plan-snapshot-plt15：由 79zd 发现（授权类的同时由 80 的快照、
# 清单类由 79p、删除覆盖由 79q 发现；攻击面类只由 80 发现）。DBMUT_FILTER=今日计划 只跑这一组
TPE='platform.execute_due_erasures(timestamp with time zone)'
TPB='insight.record_behavior_event(uuid, text, jsonb, timestamp with time zone, uuid)'
M+=(
  ["今日计划快照：BFF 读不限当天"]="DROP POLICY today_plan_item_read ON platform.today_plan_item; CREATE POLICY today_plan_item_read ON platform.today_plan_item FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["今日计划快照：BFF 读不限本人与绑定家长"]="DROP POLICY today_plan_item_read ON platform.today_plan_item; CREATE POLICY today_plan_item_read ON platform.today_plan_item FOR SELECT TO starbuddy_bff USING (plan_date = (now() AT TIME ZONE 'Asia/Shanghai')::date);"
  ["今日计划快照：家长读不到（只给学生本人）"]="DROP POLICY today_plan_item_read ON platform.today_plan_item; CREATE POLICY today_plan_item_read ON platform.today_plan_item FOR SELECT TO starbuddy_bff USING (platform.is_self_student(student_id) AND plan_date = (now() AT TIME ZONE 'Asia/Shanghai')::date);"
  ["今日计划快照：可补写别的日子"]="DROP TRIGGER today_plan_item_guard ON platform.today_plan_item;"
  ["今日计划快照：学习服务可改"]="GRANT UPDATE ON platform.today_plan_item TO starbuddy_learning;"
  ["今日计划快照：学习服务可删"]="GRANT DELETE ON platform.today_plan_item TO starbuddy_learning; CREATE POLICY t_tp_del ON platform.today_plan_item FOR DELETE TO starbuddy_learning USING (true);"
  ["今日计划快照：BFF 可写"]="GRANT INSERT ON platform.today_plan_item TO starbuddy_bff; CREATE POLICY t_tp_bff ON platform.today_plan_item FOR INSERT TO starbuddy_bff WITH CHECK (true);"
  ["今日计划快照：洞察服务可读"]="GRANT SELECT ON platform.today_plan_item TO starbuddy_insight; CREATE POLICY t_tp_ins ON platform.today_plan_item FOR SELECT TO starbuddy_insight USING (true);"
  ["今日计划快照：authz 可读节点列"]="GRANT SELECT (node_id) ON platform.today_plan_item TO starbuddy_authz;"
  ["今日计划快照：同一条目可重复"]="DROP INDEX platform.today_plan_item_entry_uq;"
  ["今日计划快照：序号可重复"]="ALTER TABLE platform.today_plan_item DROP CONSTRAINT today_plan_item_seq;"
  ["今日计划快照：来源与类别不核对"]="ALTER TABLE platform.today_plan_item DROP CONSTRAINT today_plan_item_kind_source;"
  ["今日计划快照：计划任务可带条目引用"]="ALTER TABLE platform.today_plan_item DROP CONSTRAINT today_plan_item_entry_ref;"
  ["今日计划快照：复测条目可不带节点"]="ALTER TABLE platform.today_plan_item DROP CONSTRAINT today_plan_item_entry_node;"
  ["今日计划快照：复测条目可带推荐理由"]="ALTER TABLE platform.today_plan_item DROP CONSTRAINT today_plan_item_rationale;"
  ["今日计划快照：推荐理由收任意编码与文本"]="ALTER TABLE platform.today_plan_item DROP CONSTRAINT today_plan_item_rationale_code;"
  ["今日计划快照：推荐理由收未登记的编码"]="ALTER TABLE platform.today_plan_item DROP CONSTRAINT today_plan_item_rationale_code; ALTER TABLE platform.today_plan_item ADD CONSTRAINT today_plan_item_rationale_code CHECK (rationale_code ~ '^[a-z0-9_]{1,48}\$');"
  ["今日计划快照：守卫不查已删除"]="$(afr 'platform.today_plan_item_guard()' "'IF NOT FOUND OR v_erased IS NOT NULL THEN'" "'IF false THEN'")"
  ["今日计划快照：守卫不查档案存在"]="$(afr 'platform.today_plan_item_guard()' "'IF NOT FOUND OR v_erased IS NOT NULL THEN'" "'IF v_erased IS NOT NULL THEN'")"
  ["今日计划快照：守卫不锁档案行"]="$(afr 'platform.today_plan_item_guard()' "' FOR KEY SHARE;'" "';'")"
  ["今日计划快照：BFF 可读节点与理由"]="GRANT SELECT (node_id, rationale_code) ON platform.today_plan_item TO starbuddy_bff;"
  ["今日计划快照：保留期清理不隔离"]="$(afr "$TPE" "'  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING ''today_plan_item 保留期清理失败（%），本次跳过'', SQLSTATE;
'" "''")"
  ["攻击面：今日计划守卫不固定 pg_temp"]="ALTER FUNCTION platform.today_plan_item_guard() SET search_path = pg_catalog, platform;"
  ["今日计划快照：删档案不级联"]="ALTER TABLE platform.today_plan_item DROP CONSTRAINT today_plan_item_student_id_fkey; ALTER TABLE platform.today_plan_item ADD FOREIGN KEY (student_id) REFERENCES platform.student_profile (id);"
  ["今日计划快照：不登记个人层表清单"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'today_plan_item';"
  ["今日计划快照：清单登记为豁免"]="UPDATE platform.personal_table_registry SET strategy = 'exempt', exempt_reason = 'x', delete_order = NULL, erase_scope = NULL WHERE nspname = 'platform' AND relname = 'today_plan_item';"
  ["今日计划快照：删除作业不清保留期"]="$(afr "$TPE" "'    DELETE FROM platform.today_plan_item
     WHERE plan_date <= (p_now AT TIME ZONE ''Asia/Shanghai'')::date - platform.today_plan_retention_days();'" "''")"
  ["今日计划快照：保留期边界差一天"]="$(afr "$TPE" "'WHERE plan_date <= (p_now'" "'WHERE plan_date < (p_now'")"
  ["今日计划快照：保留期清理不分日期"]="$(afr "$TPE" "'WHERE plan_date <= (p_now AT TIME ZONE ''Asia/Shanghai'')::date - platform.today_plan_retention_days();'" "'WHERE plan_date <= (p_now AT TIME ZONE ''Asia/Shanghai'')::date;'")"
  ["今日计划快照：保留期改成 30 天"]="CREATE OR REPLACE FUNCTION platform.today_plan_retention_days() RETURNS integer LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS \$f\$ SELECT 30 \$f\$;"
  ["今日计划快照：保留期配置授给学习服务"]="GRANT EXECUTE ON FUNCTION platform.today_plan_retention_days() TO starbuddy_learning;"
  ["计划事件：不核对任务 ID"]="$(afr "$TPB" "'IF p_kind IN (''plan_done'', ''plan_skip'') THEN'" "'IF false THEN'")"
  ["计划事件：不核对任务属于该生"]="$(afr "$TPB" "' AND i.student_id = p_student'" "''")"
  ["计划事件：不核对计划日"]="$(afr "$TPB" "'
                      AND i.plan_date BETWEEN v_day - 1 AND v_day'" "''")"
  ["计划事件：计划日放宽到 ±2 天"]="$(afr "$TPB" "'BETWEEN v_day - 1 AND v_day)'" "'BETWEEN v_day - 2 AND v_day + 2)'")"
  ["计划事件：计划日又收后一天"]="$(afr "$TPB" "'BETWEEN v_day - 1 AND v_day)'" "'BETWEEN v_day - 1 AND v_day + 1)'")"
  ["计划事件：计划日只认当天"]="$(afr "$TPB" "'BETWEEN v_day - 1 AND v_day)'" "'BETWEEN v_day AND v_day)'")"
  ["计划事件：事件日按 UTC 算"]="$(afr "$TPB" "'v_day := (p_occurred_at AT TIME ZONE ''Asia/Shanghai'')::date;'" "'v_day := (p_occurred_at AT TIME ZONE ''UTC'')::date;'")"
  ["计划事件：任务核对先于重放"]="$(afr "$TPB" "'  SELECT * INTO e FROM insight.behavior_event b WHERE b.student_id = p_student AND b.idempotency_key = p_key;'" "'  IF p_kind IN (''plan_done'', ''plan_skip'') AND NOT EXISTS (SELECT 1 FROM platform.today_plan_item i WHERE i.id = (p_payload ->> ''plan_task_id'')::uuid) THEN RAISE EXCEPTION ''PLAN_TASK_NOT_FOUND'' USING ERRCODE = ''invalid_parameter_value''; END IF;
  SELECT * INTO e FROM insight.behavior_event b WHERE b.student_id = p_student AND b.idempotency_key = p_key;'")"
  ["计划事件：别人的任务报不同的错（泄露存在性）"]="$(afr "$TPB" "'    IF NOT EXISTS (SELECT 1 FROM platform.today_plan_item i'" "'    IF EXISTS (SELECT 1 FROM platform.today_plan_item i WHERE i.id = (p_payload ->> ''plan_task_id'')::uuid AND i.student_id <> p_student) THEN RAISE EXCEPTION ''not allowed'' USING ERRCODE = ''insufficient_privilege''; END IF;
    IF NOT EXISTS (SELECT 1 FROM platform.today_plan_item i'")"
  ["攻击面：今日计划快照对 BFF 全开"]="DROP POLICY today_plan_item_read ON platform.today_plan_item; CREATE POLICY today_plan_item_read ON platform.today_plan_item FOR SELECT TO starbuddy_bff USING (true);"
)

# PLT-15 PR3 计划完成 / 跳过事件的来源改为学生自述（0057）：由 79ze 发现（写入函数类的同时由 79zd 的计划事件写入发现）。
# DBMUT_FILTER=计划来源 只跑这一组（约束整条删掉的情形是上面的“行为事件：来源可不是客观记录”，由 79g 发现）
M+=(
  ["计划来源：计划事件可标客观记录"]="ALTER TABLE insight.behavior_event DROP CONSTRAINT behavior_event_source_by_kind; ALTER TABLE insight.behavior_event ADD CONSTRAINT behavior_event_source_by_kind CHECK (CASE WHEN kind IN ('plan_done', 'plan_skip') THEN source_type IN ('self', 'objective') ELSE source_type = 'objective' END);"
  ["计划来源：会话事件可标学生自述"]="ALTER TABLE insight.behavior_event DROP CONSTRAINT behavior_event_source_by_kind; ALTER TABLE insight.behavior_event ADD CONSTRAINT behavior_event_source_by_kind CHECK (CASE WHEN kind IN ('plan_done', 'plan_skip') THEN source_type = 'self' ELSE source_type IN ('objective', 'self') END);"
  ["计划来源：写入函数仍写客观记录"]="$(afr "$TPB" "'THEN ''self''::insight.source_type ELSE'" "'THEN ''objective''::insight.source_type ELSE'")"
  ["计划来源：自己标记栏来源不限"]="$(afr "$WO" "'AND p -> ''self_marked'' -> ''source_type'' = ''\"self\"''::jsonb'" "''")"
  ["计划来源：自己标记栏可带别的键"]="$(afr "$WO" "'= ARRAY[''plan_done'', ''plan_skipped'', ''source_type'']'" "'IS NOT NULL'")"
  ["计划来源：新形状顶层可再放计划计数"]="$(afr "$WO" "'= ARRAY[''self_marked'', ''source_type'', ''subjects'', ''usage_minutes'']'" "'@> ARRAY[''self_marked'', ''source_type'', ''subjects'', ''usage_minutes'']'")"
  ["计划来源：自己标记计数不设上限"]="$(afr "$WO" "'(p -> ''self_marked'' ->> ''plan_done'') ~ ''^[0-9]{1,4}\$'''" "'(p -> ''self_marked'' ->> ''plan_done'') ~ ''^[0-9]+\$'''")"
  ["计划来源：新版本可写旧形状"]="ALTER TABLE insight.weekly_report DROP CONSTRAINT weekly_report_objective_plan_source;"
  ["计划来源：客观栏核对可返回 NULL"]="$(afr "$WO" "'''subjects'')), false)'" "'''subjects'')), NULL)'")"
)

# G 流第二部分 PR D：审核台读内容版本与发布记录（0042）、时政过期下架（0043）：由 79w 发现（授权类的同时由 80 的快照发现）。
# DBMUT_FILTER=审核台读 与 DBMUT_FILTER=时政下架 只跑这两组
RCL='platform.content_version_list(platform.subject)'
RCS='platform.content_version_snapshot(uuid)'
RRE='platform.release_record_export(platform.subject)'
CEX='kge.expire_current_affairs(date)'
M+=(
  ["审核台读：学习服务可读发布记录导出"]="GRANT EXECUTE ON FUNCTION $RRE TO starbuddy_learning;"
  ["审核台读：BFF 可读内容版本快照"]="GRANT EXECUTE ON FUNCTION $RCS TO starbuddy_bff;"
  ["审核台读：BFF 可列内容版本"]="GRANT EXECUTE ON FUNCTION $RCL TO starbuddy_bff;"
  ["审核台读：导出函数对 PUBLIC 开放"]="GRANT EXECUTE ON FUNCTION $RRE TO PUBLIC;"
  ["审核台读：签字身份可读发布记录导出"]="GRANT EXECUTE ON FUNCTION $RRE TO starbuddy_review;"
  ["审核台读：签字身份可列内容版本"]="GRANT EXECUTE ON FUNCTION $RCL TO starbuddy_review;"
  ["审核台读：签字身份可读内容版本快照"]="GRANT EXECUTE ON FUNCTION $RCS TO starbuddy_review;"
  ["审核台读：列表不按学科过滤"]="$(afr "$RCL" "' WHERE v.subject = p_subject'" "' WHERE true'")"
  ["审核台读：导出不按学科过滤"]="$(afr "$RRE" "' WHERE r.subject = p_subject'" "' WHERE true'")"
  ["审核台读：快照摘要不是签字摘要"]="$(afr "$RCS" "'''digest'', platform.content_version_digest(v.id)'" "'''digest'', md5(v.id::text)'")"
  ["审核台读：知识服务可直接读内容版本表"]="GRANT SELECT ON platform.curriculum_version TO starbuddy_kge; CREATE POLICY t_cv_kge ON platform.curriculum_version FOR SELECT TO starbuddy_kge USING (true);"
  ["时政下架：签字身份可调下架"]="GRANT EXECUTE ON FUNCTION $CEX TO starbuddy_review;"
  ["时政下架：学习服务可调下架"]="GRANT EXECUTE ON FUNCTION $CEX TO starbuddy_learning;"
  ["时政下架：可提前下架"]="$(afr "$CEX" "'IF p_today > (now() AT TIME ZONE ''Asia/Shanghai'')::date THEN'" "'IF false THEN'")"
  ["时政下架：当天到期也下架"]="$(afr "$CEX" "'AND x.valid_until < p_today'" "'AND x.valid_until <= p_today'")"
  ["时政下架：待审的也下架"]="$(afr "$CEX" "'WHERE x.review_status = ''published'' AND'" "'WHERE x.review_status <> ''retired'' AND'")"
  ["时政下架：不写审核记录"]="$(afr "$CEX" "'    INSERT INTO kge.content_review (object_type, object_id, risk_level, decision, decided_at, digest, basis_code, action)
    VALUES (''current_affair'', c.id::text, ''low'', ''approved'', clock_timestamp(), kge.row_digest(to_jsonb(c) - ''review_status''),
            ''expired_auto'', ''retire'');'" "''")"
  ["时政下架：依据不是 expired_auto"]="$(afr "$CEX" "'''expired_auto'', ''retire'');'" "'''content_error'', ''retire'');'")"
  ["时政下架：已下架可改回上线"]="DROP TRIGGER guard_affair_retired ON kge.current_affair;"
  ["时政下架：已下架可退回待审"]="$(afr 'kge.guard_affair_retired()' "'AND NEW.review_status IS DISTINCT FROM ''retired'' THEN'" "'AND NEW.review_status = ''published'' THEN'")"
  ["时政下架：下架守卫也放过已发布版本"]="$(afr 'kge.guard_affair_retired()' "'IF v_status IS DISTINCT FROM ''draft'' THEN'" "'IF v_status NOT IN (''draft'', ''published'') THEN'")"
  ["时政下架：知识服务可直接写下架记录"]="DROP POLICY content_review_kge_submit ON kge.content_review; CREATE POLICY content_review_kge_submit ON kge.content_review FOR INSERT TO starbuddy_kge WITH CHECK (decision = 'pending' OR basis_code = 'expired_auto');"
)

# SIE-02b 第二步 PR 1：洞察服务的授权再核对（0044 insight.verify_actor，specs/sie-02b-claims-first-report“第二步补充”第 1 条）：
# 由 79x 发现（授权类的同时由 80 的快照发现）。DBMUT_FILTER=授权再核对 只跑这一组
VA='insight.verify_actor(uuid, text, uuid)'
M+=(
  ["授权再核对：认已撤销的绑定"]="$(afr "$VA" "'l.status = ''active'' AND l.revoked_at IS NULL AND '" "''")"
  ["授权再核对：家长不核对学生"]="$(afr "$VA" "'WHERE l.student_id = p_student AND '" "'WHERE '")"
  ["授权再核对：学生不核对档案"]="$(afr "$VA" "'WHERE s.id = p_student AND '" "'WHERE '")"
  ["授权再核对：停用的学生账号仍通过"]="$(afr "$VA" "'a.kind = ''student'' AND a.status = ''active'''" "'a.kind = ''student'''")"
  ["授权再核对：停用的家长账号仍通过"]="$(afr "$VA" "'a.kind = ''guardian'' AND a.status = ''active'''" "'a.kind = ''guardian'''")"
  ["授权再核对：家长分支不查账号类型"]="$(afr "$VA" "'a.kind = ''guardian'' AND '" "''")"
  ["授权再核对：学生分支不查账号类型"]="$(afr "$VA" "'a.kind = ''student'' AND '" "''")"
  ["授权再核对：不查档案已删除"]="$(afr "$VA" "'s.erased_at IS NULL'" "'true'")"
  ["授权再核对：家长不查档案已删除"]="$(afr "$VA" "'g.erased_at IS NULL'" "'true'")"
  ["授权再核对：家长分支要求学生账号有效（与 BFF 不一致）"]="$(afr "$VA" "'g.erased_at IS NULL'" "'g.erased_at IS NULL AND EXISTS (SELECT 1 FROM platform.account sa WHERE sa.id = g.account_id AND sa.status = ''active'')'")"
  ["授权再核对：不分受众"]="$(afr "$VA" "'WHEN p_audience = ''guardian'' THEN'" "'WHEN true THEN'")"
  ["授权再核对：未知受众返回 NULL"]="$(afr "$VA" "'ELSE false END'" "'END'")"
  ["授权再核对：空参数返回 NULL"]="$(afr "$VA" "'WHEN p_actor IS NULL OR p_student IS NULL THEN false'" "'WHEN p_actor IS NULL OR p_student IS NULL THEN NULL'")"
  ["授权再核对：改为调用者权限"]="ALTER FUNCTION $VA SECURITY INVOKER;"
  ["授权再核对：BFF 可调用"]="GRANT EXECUTE ON FUNCTION $VA TO starbuddy_bff;"
  ["授权再核对：学习服务可调用"]="GRANT EXECUTE ON FUNCTION $VA TO starbuddy_learning;"
  ["授权再核对：调度器可调用"]="GRANT EXECUTE ON FUNCTION $VA TO starbuddy_scheduler;"
  ["授权再核对：对 PUBLIC 开放"]="GRANT EXECUTE ON FUNCTION $VA TO PUBLIC;"
)

# LT-04 学习服务写证据前的计量核对（0058 platform.learning_meter_check，specs/launch-lt04-learning-internal-v1 决定记录（续）第 1 条）：
# 由 79zf 发现（授权类的同时由 80 的快照发现）。DBMUT_FILTER=计量核对 只跑这一组
LMC='platform.learning_meter_check(uuid, text, uuid, text)'
M+=(
  ["计量核对：授给 BFF"]="GRANT EXECUTE ON FUNCTION $LMC TO starbuddy_bff;"
  ["计量核对：授给洞察服务"]="GRANT EXECUTE ON FUNCTION $LMC TO starbuddy_insight;"
  ["计量核对：对 PUBLIC 开放"]="GRANT EXECUTE ON FUNCTION $LMC TO PUBLIC;"
  ["计量核对：改为调用者权限"]="ALTER FUNCTION $LMC SECURITY INVOKER;"
  ["计量核对：不固定 search_path"]="ALTER FUNCTION $LMC RESET search_path;"
  ["计量核对：学习服务可直接读预留表"]="GRANT SELECT ON platform.usage_reservation TO starbuddy_learning; CREATE POLICY t_lmc_read ON platform.usage_reservation FOR SELECT TO starbuddy_learning USING (true);"
  ["计量核对：不核对幂等键"]="$(afr "$LMC" "'usage_id = p_usage AND idempotency_key = p_key AND student_id = p_student'" "'usage_id = p_usage AND student_id = p_student'")"
  ["计量核对：不核对 usage_id"]="$(afr "$LMC" "'WHERE usage_id = p_usage AND idempotency_key = p_key'" "'WHERE idempotency_key = p_key'")"
  ["计量核对：不核对学生"]="$(afr "$LMC" "'AND student_id = p_student AND source_method = p_method;'" "'AND source_method = p_method;'")"
  ["计量核对：不核对方法"]="$(afr "$LMC" "' AND source_method = p_method;'" "';'")"
  ["计量核对：方法不限 grade / diagnose"]="$(afr "$LMC" "' OR p_method NOT IN (''grade'', ''diagnose'')'" "''")"
  ["计量核对：过期未处理仍算预留中"]="$(afr "$LMC" "'IF r.state = ''reserved'' AND r.expires_at > platform.meter_now() THEN'" "'IF r.state = ''reserved'' THEN'")"
  ["计量核对：会话放行不比时间"]="$(afr "$LMC" "' AND s.created_at <= r.expires_at'" "''")"
  ["计量核对：会话放行用严格早于（比较方向写反）"]="$(afr "$LMC" "'s.created_at <= r.expires_at'" "'s.created_at > r.expires_at'")"
  ["计量核对：会话放行不核对学生"]="$(afr "$LMC" "' AND s.student_id = p_student'" "''")"
  ["计量核对：会话放行不核对幂等键"]="$(afr "$LMC" "' AND s.idempotency_key::text = p_key'" "''")"
  ["计量核对：已释放也按会话放行"]="$(afr "$LMC" "'r.state IN (''reserved'', ''expired'')'" "'r.state IN (''reserved'', ''expired'', ''released'')'")"
  ["计量核对：grade 也按会话放行"]="$(afr "$LMC" "'IF p_method = ''diagnose'' AND r.state IN'" "'IF r.state IN'")"
  ["计量核对：返回预留数量"]="$(afr "$LMC" "'RETURN r.state::text;'" "'RETURN r.state::text || '':'' || r.reserved_qty::text;'")"
  ["计量核对：诊断也认自练计次"]="$(afr "$LMC" "'IF p_method = ''grade'' AND EXISTS'" "'IF EXISTS'")"
  ["计量核对：自练计次不核对学生"]="$(afr "$LMC" "' AND l.student_id = p_student) THEN'" "') THEN'")"
  ["计量核对：自练计次不核对幂等键"]="$(afr "$LMC" "' AND l.idempotency_key = p_key'" "''")"
  ["计量核对：自练计次不核对 usage_id"]="$(afr "$LMC" "'WHERE l.usage_id = p_usage AND '" "'WHERE '")"
  ["计量核对：空参数不拦"]="$(afr "$LMC" "'  IF p_usage IS NULL OR p_key IS NULL OR p_student IS NULL OR p_method IS NULL OR p_method NOT IN (''grade'', ''diagnose'') THEN
    RETURN ''none'';
  END IF;'" "''")"
  ["计量核对：核对时顺手把过期预留标为 expired"]="$(afr "$LMC" "'IF r.state = ''reserved'' AND r.expires_at > platform.meter_now() THEN'" "'IF r.state = ''reserved'' AND r.expires_at <= platform.meter_now() THEN UPDATE platform.usage_reservation SET state = ''expired'', finished_at = platform.meter_now() WHERE usage_id = r.usage_id; END IF;
    IF r.state = ''reserved'' AND r.expires_at > platform.meter_now() THEN'") ALTER FUNCTION $LMC VOLATILE;"
)

# B06① 模型路由接口的计量核对（0086 platform.route_meter_check，specs/b06-route-meter-check 第三节第 1 条）：
# 由 79zzc 发现（授权类的同时由 80 的快照发现）。DBMUT_FILTER=路由计量 只跑这一组
RMC='platform.route_meter_check(uuid)'
M+=(
  ["路由计量：授给 BFF"]="GRANT EXECUTE ON FUNCTION $RMC TO starbuddy_bff;"
  ["路由计量：对 PUBLIC 开放"]="GRANT EXECUTE ON FUNCTION $RMC TO PUBLIC;"
  ["路由计量：改为调用者权限"]="ALTER FUNCTION $RMC SECURITY INVOKER;"
  ["路由计量：不固定 search_path"]="ALTER FUNCTION $RMC RESET search_path;"
  ["路由计量：学习服务可直接读预留表"]="GRANT SELECT ON platform.usage_reservation TO starbuddy_learning; CREATE POLICY t_rmc_read ON platform.usage_reservation FOR SELECT TO starbuddy_learning USING (true);"
  ["路由计量：已释放也放行"]="$(afr "$RMC" "'IF v_state = ''released'' THEN'" "'IF false THEN'")"
  ["路由计量：窗口放宽到 24 小时"]="$(afr "$RMC" "'interval ''60 minutes'''" "'interval ''24 hours'''")"
  ["路由计量：窗口含左端点"]="$(afr "$RMC" "'v_at > v_since'" "'v_at >= v_since'")"
  ["路由计量：预留不看时间"]="$(afr "$RMC" "'SELECT r.state, r.reserved_at INTO'" "'SELECT r.state, platform.meter_now() INTO'")"
  ["路由计量：自练计次不看时间"]="$(afr "$RMC" "'SELECT l.occurred_at INTO'" "'SELECT platform.meter_now() INTO'")"
  ["路由计量：按数据库时间而不是计量时钟"]="$(afr "$RMC" "'platform.meter_now() - interval'" "'now() - interval'")"
  ["路由计量：不查自练计次"]="$(afr "$RMC" "'WHERE l.usage_id = p_usage'" "'WHERE false'")"
  ["路由计量：返回预留时间"]="$(afr "$RMC" "'RETURN CASE WHEN v_at > v_since THEN ''live'' ELSE ''stale'' END;'" "'RETURN CASE WHEN v_at > v_since THEN ''live'' ELSE ''stale:'' || v_at::text END;'")"
)

# B18 能力观测与错因带证据等级（0087，specs/b18-observation-evidence-level 第三节第 1 条）：
# 由 79zzd 发现（授权类的同时由 80 的快照发现）。DBMUT_FILTER=推断等级 只跑这一组
M+=(
  ["推断等级：观测允许 C 级"]="ALTER TABLE platform.skill_observation DROP CONSTRAINT skill_observation_evidence_level, ADD CONSTRAINT skill_observation_evidence_level CHECK (evidence_level IN ('A', 'B', 'C'));"
  ["推断等级：错因不设约束"]="ALTER TABLE platform.error_attribution DROP CONSTRAINT error_attribution_evidence_level;"
  ["推断等级：观测不分大小写"]="ALTER TABLE platform.skill_observation DROP CONSTRAINT skill_observation_evidence_level, ADD CONSTRAINT skill_observation_evidence_level CHECK (upper(evidence_level) IN ('A', 'B'));"
  ["推断等级：错因允许空串"]="ALTER TABLE platform.error_attribution DROP CONSTRAINT error_attribution_evidence_level, ADD CONSTRAINT error_attribution_evidence_level CHECK (evidence_level IN ('A', 'B', ''));"
  ["推断等级：观测列不可空"]="UPDATE platform.skill_observation SET evidence_level = 'B' WHERE evidence_level IS NULL; ALTER TABLE platform.skill_observation ALTER COLUMN evidence_level SET NOT NULL;"
  ["推断等级：学习服务可改观测等级"]="GRANT UPDATE (evidence_level) ON platform.skill_observation TO starbuddy_learning; CREATE POLICY t_iel_upd ON platform.skill_observation FOR UPDATE TO starbuddy_learning USING (true) WITH CHECK (true);"
  ["推断等级：学习服务可改错因等级"]="GRANT UPDATE (evidence_level) ON platform.error_attribution TO starbuddy_learning;"
  ["推断等级：洞察服务读不到观测等级"]="REVOKE SELECT (evidence_level) ON platform.skill_observation FROM starbuddy_insight;"
  ["推断等级：洞察服务读不到错因等级"]="REVOKE SELECT (evidence_level) ON platform.error_attribution FROM starbuddy_insight;"
  ["推断等级：洞察服务可改等级"]="GRANT UPDATE (evidence_level) ON platform.skill_observation TO starbuddy_insight;"
  ["推断等级：BFF 可读观测等级"]="GRANT SELECT (evidence_level) ON platform.skill_observation TO starbuddy_bff;"
  ["推断等级：复核角色可读错因等级"]="GRANT SELECT (evidence_level) ON platform.error_attribution TO starbuddy_review;"
)

# B16 14 周岁以上学生本人的导出与删除（0088，specs/b16-student-self-data-rights 第三节第 1 条）：
# 由 79zze 发现（授权类的同时由 80 的快照发现）。DBMUT_FILTER=本人权利 只跑这一组
SRE='platform.student_self_rights_eligible(uuid)'
SRH='platform.auth_session_recent_handoff(text, interval)'
SXB='platform.export_build(uuid, text)'
SXO='platform.export_own_data()'
SXG='platform.export_student_data(uuid)'
SRQ='platform.request_own_erasure()'
SCF='platform.confirm_own_erasure(uuid)'
SCN='platform.cancel_own_erasure(uuid)'
GRQ='platform.request_erasure(uuid)'
GCN='platform.cancel_erasure(uuid)'
EXE='platform.execute_due_erasures(timestamp with time zone)'
ERG='platform.erasure_request_guard()'
EPC='platform.export_package_claim(text, uuid, uuid)'
M+=(
  ["本人权利：满 13 周岁就算"]="$(afr "$SRE" "'+ interval ''14 years'''" "'+ interval ''13 years'''")"
  ["本人权利：出生月按 1 日算"]="$(afr "$SRE" "'+ interval ''1 month'' - interval ''1 day'' '" "' '")"
  ["本人权利：按 UTC 日期算年龄"]="$(afr "$SRE" "'AT TIME ZONE ''Asia/Shanghai'''" "'AT TIME ZONE ''UTC'''")"
  ["本人权利：不核对本人"]="$(afr "$SRE" "'p_student IS NOT NULL AND platform.is_self_student(p_student)'" "'p_student IS NOT NULL'")"
  ["本人权利：资格函数改为调用者权限"]="ALTER FUNCTION $SRE SECURITY INVOKER;"
  ["本人权利：导出构建授给 BFF"]="GRANT EXECUTE ON FUNCTION $SXB TO starbuddy_bff;"
  ["本人权利：本人导出对 PUBLIC 开放"]="GRANT EXECUTE ON FUNCTION $SXO TO PUBLIC;"
  ["本人权利：近期学生模式认验证码会话"]="$(afr "$SRH" "'AND s.origin = ''guardian_handoff'' AND a.kind = ''student'''" "'AND a.kind = ''student'''")"
  ["本人权利：近期学生模式不看窗口"]="$(afr "$SRH" "'AND s.created_at > v_now - p_window'" "'AND true'")"
  ["本人权利：近期学生模式不看作废"]="$(afr "$SRH" "'s.revoked_at IS NULL AND '" "''")"
  ["本人权利：近期学生模式窗口上限放宽"]="$(afr "$SRH" "'p_window > interval ''1 hour'''" "'p_window > interval ''1 day'''")"
  ["本人权利：受众列默认 both"]="ALTER TABLE platform.personal_table_registry ALTER COLUMN export_audience SET DEFAULT 'both';"
  ["本人权利：家长目标给学生导出"]="UPDATE platform.personal_table_registry SET export_audience = 'both' WHERE nspname = 'insight' AND relname = 'guardian_goal';"
  ["本人权利：家长留言给学生导出"]="UPDATE platform.personal_table_registry SET export_audience = 'both' WHERE nspname = 'platform' AND relname = 'guardian_report';"
  ["本人权利：学生自述对本人也只导家长可见"]="UPDATE platform.personal_table_registry SET export_filter = replace(export_filter, '= ''student''', '= ''nobody''') WHERE nspname = 'insight' AND relname = 'self_report';"
  ["本人权利：判断不分受众（按家长）"]="UPDATE platform.personal_table_registry SET export_filter = replace(export_filter, 'current_setting(''starbuddy.export_audience'', true) = ANY (visibility)', '''guardian'' = ANY (visibility)') WHERE nspname = 'insight' AND relname = 'claim';"
  ["本人权利：导出后不清受众变量"]="$(afr "$SXB" "'PERFORM set_config(''starbuddy.export_audience'', '''', true);'" "'NULL;'")"
  ["本人权利：本人导出按家长受众"]="$(afr "$SXO" "'platform.export_build(v_student, ''student'')'" "'platform.export_build(v_student, ''guardian'')'")"
  ["本人权利：家长导出按学生受众"]="$(afr "$SXG" "'platform.export_build(p_student, ''guardian'')'" "'platform.export_build(p_student, ''student'')'")"
  ["本人权利：本人导出不看年龄"]="$(afr "$SXO" "'IF NOT coalesce(platform.student_self_rights_eligible(v_student), false) THEN'" "'IF v_student IS NULL THEN'")"
  ["本人权利：家长借用本人的请求"]="$(afr "$GRQ" "'IF r.requested_by_kind = ''student'' THEN'" "'IF false THEN'")"
  ["本人权利：家长能撤回本人的请求"]="$(afr "$GCN" "'OR r.requested_by_kind <> ''guardian'' '" "''")"
  ["本人权利：本人借用家长的请求"]="$(afr "$SRQ" "'IF r.requested_by_kind = ''student'' AND r.requested_by = platform.current_account_id() THEN'" "'IF true THEN'")"
  ["本人权利：本人发起不看年龄"]="$(afr "$SRQ" "'IF NOT coalesce(platform.student_self_rights_eligible(v_student), false) THEN'" "'IF v_student IS NULL THEN'")"
  ["本人权利：本人发起不限次数"]="$(afr "$SRQ" "'>= 5 THEN'" "'>= 50 THEN'")"
  ["本人权利：本人发起只数本人的次数"]="$(afr "$SRQ" "'WHERE x.student_id = v_student AND x.requested_at'" "'WHERE x.student_id = v_student AND x.requested_by_kind = ''student'' AND x.requested_at'")"
  ["本人权利：确认不核对发起人与类型"]="$(afr "$SCF" "'OR r.requested_by_kind <> ''student'' OR r.requested_by IS DISTINCT FROM platform.current_account_id()'" "'OR false'")"
  ["本人权利：确认不看年龄"]="$(afr "$SCF" "'OR NOT coalesce(platform.student_self_rights_eligible(r.student_id), false)'" "'OR NOT platform.is_self_student(r.student_id)'")"
  ["本人权利：确认不看超时"]="$(afr "$SCF" "'IF r.requested_at < now() - interval ''24 hours'' THEN'" "'IF false THEN'")"
  ["本人权利：冷静期缩到 1 天"]="$(afr "$SCF" "'now() + interval ''7 days'''" "'now() + interval ''1 day'''")"
  ["本人权利：撤回不核对发起人与类型"]="$(afr "$SCN" "'OR r.requested_by_kind <> ''student'' OR r.requested_by IS DISTINCT FROM platform.current_account_id()'" "'OR false'")"
  ["本人权利：撤回要求满 14 周岁"]="$(afr "$SCN" "'OR NOT platform.is_self_student(r.student_id)'" "'OR NOT coalesce(platform.student_self_rights_eligible(r.student_id), false)'")"
  ["本人权利：执行时本人请求也核对家长绑定"]="$(afr "$EXE" "'IF r.requested_by_kind = ''guardian'' AND NOT EXISTS ('" "'IF NOT EXISTS ('")"
  ["本人权利：执行不看学生账号"]="$(afr "$EXE" "'IF r.requested_by_kind = ''student'' AND NOT EXISTS ('" "'IF false AND NOT EXISTS ('")"
  ["本人权利：发起人类型可改"]="$(afr "$ERG" "'NEW.requested_at, NEW.requested_by_kind)'" "'NEW.requested_at, OLD.requested_by_kind)'")"
  ["本人权利：守卫不核对学生发起人"]="$(afr "$ERG" "'AND sp.account_id = NEW.requested_by'" "''")"
  ["本人权利：守卫不核对家长发起人"]="$(afr "$ERG" "'AND a.kind = ''guardian'''" "''")"
  ["本人权利：本人撤回的撤回人不必是发起人"]="ALTER TABLE platform.erasure_request DROP CONSTRAINT erasure_cancelled; ALTER TABLE platform.erasure_request ADD CONSTRAINT erasure_cancelled CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL) AND ((cancelled_by IS NOT NULL) = (cancel_reason IS NOT NULL AND cancel_reason IN ('guardian', 'self'))) AND (cancel_reason IS NULL OR cancel_reason NOT IN ('guardian', 'link_revoked') OR requested_by_kind = 'guardian') AND (cancel_reason IS NULL OR cancel_reason NOT IN ('self', 'account_inactive') OR requested_by_kind = 'student'));"
  ["本人权利：本人请求可按解绑作废"]="ALTER TABLE platform.erasure_request DROP CONSTRAINT erasure_cancelled; ALTER TABLE platform.erasure_request ADD CONSTRAINT erasure_cancelled CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL) AND ((cancelled_by IS NOT NULL) = (cancel_reason IS NOT NULL AND cancel_reason IN ('guardian', 'self'))) AND (cancel_reason IS NULL OR cancel_reason NOT IN ('self', 'account_inactive') OR requested_by_kind = 'student') AND (cancel_reason IS DISTINCT FROM 'self' OR cancelled_by = requested_by));"
  ["本人权利：家长请求可按本人撤回作废"]="ALTER TABLE platform.erasure_request DROP CONSTRAINT erasure_cancelled; ALTER TABLE platform.erasure_request ADD CONSTRAINT erasure_cancelled CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL) AND ((cancelled_by IS NOT NULL) = (cancel_reason IS NOT NULL AND cancel_reason IN ('guardian', 'self'))) AND (cancel_reason IS NULL OR cancel_reason NOT IN ('guardian', 'link_revoked') OR requested_by_kind = 'guardian'));"
  ["本人权利：学生读到家长发起的请求"]="DROP POLICY erasure_request_self_read ON platform.erasure_request; CREATE POLICY erasure_request_self_read ON platform.erasure_request FOR SELECT TO starbuddy_bff USING (platform.is_self_student(student_id));"
  ["本人权利：本人读策略不看本人"]="DROP POLICY erasure_request_self_read ON platform.erasure_request; CREATE POLICY erasure_request_self_read ON platform.erasure_request FOR SELECT TO starbuddy_bff USING (requested_by_kind = 'student');"
  ["本人权利：BFF 读不到发起人类型"]="REVOKE SELECT (requested_by_kind) ON platform.erasure_request FROM starbuddy_bff;"
  ["本人权利：导出包只认家长"]="$(afr "$EPC" "'IF NOT (platform.is_linked_guardian(p_student) OR coalesce(platform.student_self_rights_eligible(p_student), false))'" "'IF NOT platform.is_linked_guardian(p_student)'")"
)

# B16 导出包加入原始作答（0089，specs/b16-export-raw-answers 第三节第 3 条）：由 79zzf 发现（授权类的同时由 80 的快照、79p 的
# authz 证据列断言发现）。DBMUT_FILTER=导出作答 只跑这一组
M+=(
  ["导出作答：行过滤不限 kind"]="UPDATE platform.personal_table_registry SET export_filter = NULL WHERE nspname = 'platform' AND relname = 'evidence_event';"
  ["导出作答：行过滤带上验证器轨迹"]="UPDATE platform.personal_table_registry SET export_filter = replace(export_filter, '''asr_transcription''', '''asr_transcription'', ''verifier_trace''') WHERE nspname = 'platform' AND relname = 'evidence_event';"
  ["导出作答：原文带幂等键"]="GRANT SELECT (request_idempotency_key) ON platform.evidence_event TO starbuddy_authz; UPDATE platform.personal_table_registry SET export_columns = export_columns || ARRAY['request_idempotency_key'] WHERE nspname = 'platform' AND relname = 'evidence_event';"
  ["导出作答：作答记录带幂等键"]="UPDATE platform.personal_table_registry SET export_columns = export_columns || ARRAY['request_idempotency_key'] WHERE nspname = 'platform' AND relname = 'attempt';"
  ["导出作答：原文带准入状态"]="GRANT SELECT (admission) ON platform.evidence_event TO starbuddy_authz; UPDATE platform.personal_table_registry SET export_columns = export_columns || ARRAY['admission'] WHERE nspname = 'platform' AND relname = 'evidence_event';"
  ["导出作答：作答记录不导出自评"]="UPDATE platform.personal_table_registry SET export_columns = array_remove(export_columns, 'self_report') WHERE nspname = 'platform' AND relname = 'attempt';"
  ["导出作答：作答原文只给家长"]="UPDATE platform.personal_table_registry SET export_audience = 'guardian' WHERE nspname = 'platform' AND relname = 'evidence_event';"
  ["导出作答：作答记录只给家长"]="UPDATE platform.personal_table_registry SET export_audience = 'guardian' WHERE nspname = 'platform' AND relname = 'attempt';"
  ["导出作答：作答原文不导出"]="UPDATE platform.personal_table_registry SET export_topic = NULL, export_columns = NULL, export_filter = NULL WHERE nspname = 'platform' AND relname = 'evidence_event';"
  ["导出作答：authz 读不到证据学科"]="REVOKE SELECT (subject) ON platform.evidence_event FROM starbuddy_authz;"
  ["导出作答：authz 多读证据准入状态"]="GRANT SELECT (admission) ON platform.evidence_event TO starbuddy_authz;"
)

# LT-06 内部成员测试运营（0059 问题反馈与退出测试，specs/launch-lt06-internal-test-ops）：由 79zg 发现（授权类的同时由 80 的快照发现，
# 清单类的同时由 79p 发现）。DBMUT_FILTER=内测 只跑这一组
FB_CHECK="submitter_account_id = platform.current_account_id() AND status = 'new' AND status_changed_at IS NULL AND status_changed_by IS NULL"
FB_STUDENT="(source = 'student_self_report' AND platform.is_self_student(student_id))"
FB_GUARDIAN="(source = 'guardian_observation' AND platform.is_linked_guardian(student_id))"
fb_policy() {  # $1 = 新的 WITH CHECK 条件
  printf "DROP POLICY feedback_submit ON platform.feedback; CREATE POLICY feedback_submit ON platform.feedback FOR INSERT TO starbuddy_bff WITH CHECK (%s);" "$1"
}
ITX='platform.exit_internal_test(uuid)'
ITE='platform.internal_test_exited(uuid)'
RFL='platform.review_feedback_list(text, integer, timestamp with time zone, uuid)'
RFS='platform.review_feedback_set_status(uuid, text)'
RIE='platform.review_internal_test_exits(integer)'
SPA='platform.student_processing_allowed(uuid)'
SPOT='platform.review_sample_spot_checks(platform.subject, timestamp with time zone, numeric)'
M+=(
  ["内测：反馈不核对提交者"]="$(fb_policy "status = 'new' AND ($FB_STUDENT OR $FB_GUARDIAN) AND NOT platform.internal_test_exited(student_id)")"
  ["内测：学生自述不核对本人"]="$(fb_policy "$FB_CHECK AND ((source = 'student_self_report' AND student_id IS NOT NULL) OR $FB_GUARDIAN) AND NOT platform.internal_test_exited(student_id)")"
  ["内测：家长观察不核对绑定"]="$(fb_policy "$FB_CHECK AND ($FB_STUDENT OR (source = 'guardian_observation' AND student_id IS NOT NULL)) AND NOT platform.internal_test_exited(student_id)")"
  ["内测：家长观察只看能读（学生也能写家长观察）"]="$(fb_policy "$FB_CHECK AND ($FB_STUDENT OR (source = 'guardian_observation' AND platform.can_read_student(student_id))) AND NOT platform.internal_test_exited(student_id)")"
  ["内测：员工来源经 BFF 能写"]="$(fb_policy "$FB_CHECK AND ($FB_STUDENT OR $FB_GUARDIAN OR source = 'staff') AND NOT coalesce(platform.internal_test_exited(student_id), false)")"
  ["内测：退出后仍能写反馈"]="$(fb_policy "$FB_CHECK AND ($FB_STUDENT OR $FB_GUARDIAN)")"
  ["内测：BFF 能设反馈状态"]="GRANT INSERT (status) ON platform.feedback TO starbuddy_bff; $(fb_policy "submitter_account_id = platform.current_account_id() AND ($FB_STUDENT OR $FB_GUARDIAN) AND NOT platform.internal_test_exited(student_id)")"
  ["内测：BFF 能读反馈"]="GRANT SELECT ON platform.feedback TO starbuddy_bff;"
  ["内测：反馈文本不限长度"]="ALTER TABLE platform.feedback DROP CONSTRAINT feedback_body_check; ALTER TABLE platform.feedback ADD CONSTRAINT feedback_body_check CHECK (btrim(body, E' \\t\\n\\r') <> '');"
  ["内测：路由模板收任意文本"]="ALTER TABLE platform.feedback DROP CONSTRAINT feedback_route_template_check;"
  ["内测：分类收任意文本"]="ALTER TABLE platform.feedback DROP CONSTRAINT feedback_category_check;"
  ["内测：审核台列表不核对 staff"]="$(afr "$RFL" "'DECLARE v_staff uuid := platform.review_current_staff();'" "'DECLARE v_staff uuid;'")"
  ["内测：审核台列表给出 student_id"]="$(afr "$RFL" "'ELSE platform.internal_test_ref(f.student_id) END'" "'ELSE f.student_id::text END'")"
  ["内测：审核台列表用复核队列的指针（两边互通）"]="$(afr "$RFL" "'ELSE platform.internal_test_ref(f.student_id) END'" "'ELSE platform.review_student_ref(f.student_id) END'")"
  ["内测：审核台列表不按状态筛"]="$(afr "$RFL" "'WHERE (p_status IS NULL OR f.status = p_status)'" "'WHERE (p_status IS NOT NULL OR true)'")"
  ["内测：改状态不核对 staff"]="$(afr "$RFS" "'DECLARE v_staff uuid := platform.review_current_staff(); v_cur text;'" "'DECLARE v_staff uuid := platform.current_account_id(); v_cur text;'")"
  ["内测：改状态收任意状态"]="$(afr "$RFS" "'IF p_status IS NULL OR p_status NOT IN (''new'', ''triaged'', ''closed'') THEN'" "'IF p_status IS NULL THEN'")"
  ["内测：退出状态不核对 staff"]="$(afr "$RIE" "'DECLARE v_staff uuid := platform.review_current_staff();'" "'DECLARE v_staff uuid;'")"
  ["内测：退出只要能读档案（学生本人也能退出）"]="$(afr "$ITX" "'IF NOT coalesce(platform.is_linked_guardian(p_student), false) THEN'" "'IF NOT coalesce(platform.can_read_student(p_student), false) THEN'")"
  ["内测：退出不撤回同意"]="$(afr "$ITX" "'FROM latest l WHERE l.d = ''granted'''" "'FROM latest l WHERE false'")"
  ["内测：退出把已撤回的同意再撤回一次"]="$(afr "$ITX" "'FROM latest l WHERE l.d = ''granted'''" "'FROM latest l'")"
  ["内测：退出不作废学生会话"]="$(afr "$ITX" "'WHERE account_id = v_account AND revoked_at IS NULL;'" "'WHERE false;'")"
  ["内测：重复退出不幂等"]="$(afr "$ITX" "'  IF NOT FOUND THEN'" "'  IF true THEN'")"
  ["内测：退出作废名单含已解除绑定的家长"]="$(afr "$ITX" "'   WHERE l.student_id = p_student AND l.status = ''active'''" "'   WHERE l.student_id = p_student'")"
  ["内测：退出作废名单不管还有别的在测孩子"]="$(afr "$ITX" "'WHERE o.guardian_account_id = l.guardian_account_id AND'" "'WHERE false AND o.guardian_account_id = l.guardian_account_id AND'")"
  ["内测：退出作废名单把已退出的兄妹算作在测"]="$(afr "$ITX" "'AND NOT EXISTS (SELECT 1 FROM platform.internal_test_exit ox WHERE ox.student_id = o.student_id)'" "''")"
  ["内测：处理判据不看退出"]="$(afr "$SPA" "'AND NOT EXISTS (SELECT 1 FROM platform.internal_test_exit x WHERE x.student_id = sp.id)'" "''")"
  ["内测：处理判据不看删除"]="$(afr "$SPA" "'WHERE sp.id = p_student AND sp.erased_at IS NULL'" "'WHERE sp.id = p_student'")"
  ["内测：处理判据不看隐私政策撤回"]="$(afr "$SPA" "'WHERE cr.student_id = sp.id AND cr.consent_type = ''privacy_policy'''" "'WHERE cr.student_id = sp.id AND cr.consent_type = ''privacy_policy'' AND cr.decision = ''granted'''")"
  ["内测：处理判据不看监护人同意"]="$(afr "$SPA" "'cr.consent_type = ''guardian_consent_under14'''" "'cr.consent_type IN (''guardian_consent_under14'', ''privacy_policy'')'")"
  ["内测：处理判据授给 BFF"]="GRANT EXECUTE ON FUNCTION $SPA TO starbuddy_bff;"
  ["内测：判分抽检不过滤处理判据"]="$(afr "$SPOT" "'AND platform.student_processing_allowed(g.student_id)'" "'AND true'")"
  ["内测：已退出仍能再签同意"]="DROP TRIGGER consent_record_exited_guard ON platform.consent_record;"
  ["内测：再签同意守卫连撤回也拦"]="$(afr 'platform.guard_exited_consent()' "'IF NEW.decision = ''granted'' AND EXISTS'" "'IF EXISTS'")"
  ["内测：已退出仍能签发学生会话"]="DROP TRIGGER auth_session_exited_guard ON platform.auth_session;"
  ["内测：函数属主能改同意记录"]="GRANT UPDATE ON platform.consent_record TO starbuddy_authz;"
  ["内测：学习身份能读反馈"]="GRANT SELECT ON platform.feedback TO starbuddy_learning;"
  ["内测：退出判据不看授权"]="$(afr "$ITE" "'SELECT coalesce(platform.can_read_student(p_student), false)'" "'SELECT true'")"
  ["内测：反馈不进删除清单"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'feedback';"
  ["内测：删除身份能读反馈文本"]="GRANT SELECT (body) ON platform.feedback TO starbuddy_eraser;"
)

# PLT 模型调用记录落库（0060 platform.model_call_log，specs/plt-model-call-log 决定记录第 1、2 条）：由 79zh 发现（授权类的同时由 80 的快照发现；
# 攻击面类只由 80 的定时任务函数矩阵发现，登记在下面的攻击面组）。DBMUT_FILTER=调用记录 只跑这一组
MCS='platform.model_call_stats(date, date)'
MCP='platform.model_call_log_purge(timestamp with time zone, integer)'
mcl_policy() {  # $1 = 新的 WITH CHECK 条件
  printf "DROP POLICY model_call_log_learning_insert ON platform.model_call_log; CREATE POLICY model_call_log_learning_insert ON platform.model_call_log FOR INSERT TO starbuddy_learning WITH CHECK (%s);" "$1"
}
M+=(
  ["调用记录：学习服务能读"]="GRANT SELECT ON platform.model_call_log TO starbuddy_learning; CREATE POLICY t_mcl_read ON platform.model_call_log FOR SELECT TO starbuddy_learning USING (true);"
  ["调用记录：学习服务能改"]="GRANT UPDATE (input_tokens) ON platform.model_call_log TO starbuddy_learning; CREATE POLICY t_mcl_upd ON platform.model_call_log FOR UPDATE TO starbuddy_learning USING (true) WITH CHECK (true);"
  ["调用记录：学习服务能删"]="GRANT DELETE ON platform.model_call_log TO starbuddy_learning; CREATE POLICY t_mcl_del ON platform.model_call_log FOR DELETE TO starbuddy_learning USING (true);"
  ["调用记录：学习服务能自填 recorded_at"]="GRANT INSERT (recorded_at) ON platform.model_call_log TO starbuddy_learning;"
  ["调用记录：表级 INSERT"]="GRANT INSERT ON platform.model_call_log TO starbuddy_learning;"
  ["调用记录：不限补写时间"]="$(mcl_policy "true")"
  ["调用记录：可补写一周前的记录"]="$(mcl_policy "occurred_at >= now() - interval '7 days' AND occurred_at <= now() + interval '5 minutes'")"
  ["调用记录：可写未来时刻"]="$(mcl_policy "occurred_at >= now() - interval '1 day'")"
  ["调用记录：不 FORCE RLS"]="ALTER TABLE platform.model_call_log NO FORCE ROW LEVEL SECURITY;"
  ["调用记录：usage_ref 收原值"]="ALTER TABLE platform.model_call_log DROP CONSTRAINT model_call_log_usage_ref_check;"
  ["调用记录：尝试状态收任意文本"]="ALTER TABLE platform.model_call_log DROP CONSTRAINT model_call_log_check; ALTER TABLE platform.model_call_log ADD CONSTRAINT model_call_log_check CHECK (cardinality(attempt_statuses) = attempt_count AND array_position(attempt_statuses, NULL) IS NULL);"
  ["调用记录：尝试状态数可与尝试次数不一致"]="ALTER TABLE platform.model_call_log DROP CONSTRAINT model_call_log_check; ALTER TABLE platform.model_call_log ADD CONSTRAINT model_call_log_check CHECK (attempt_statuses <@ ARRAY['ok', 'timeout', 'rate_limited', 'server', 'auth', 'client', 'bad_response', 'skipped_breaker_open']::text[]);"
  ["调用记录：供应商收任意文本"]="ALTER TABLE platform.model_call_log DROP CONSTRAINT model_call_log_vendor_check;"
  ["调用记录：结果收任意编码"]="ALTER TABLE platform.model_call_log DROP CONSTRAINT model_call_log_outcome_check;"
  ["调用记录：成功可不带 model_version"]="ALTER TABLE platform.model_call_log DROP CONSTRAINT model_call_log_ok_has_model;"
  ["调用记录：模板可与 source_version 不一致"]="ALTER TABLE platform.model_call_log DROP CONSTRAINT model_call_log_prompt_pair;"
  ["调用记录：加学生 ID 列"]="ALTER TABLE platform.model_call_log ADD COLUMN student_id uuid;"
  ["调用记录：加自由文本列"]="ALTER TABLE platform.model_call_log ADD COLUMN note text;"
  ["调用记录：报表身份能直接读"]="GRANT SELECT ON platform.model_call_log TO starbuddy_report; CREATE POLICY t_mcl_report ON platform.model_call_log FOR SELECT TO starbuddy_report USING (true);"
  ["调用记录：属主能改表"]="GRANT UPDATE ON platform.model_call_log TO starbuddy_authz;"
  ["调用记录：分区授权给学习服务"]="GRANT SELECT ON platform.model_call_log_202610 TO starbuddy_learning;"
  ["调用记录：聚合授给 BFF"]="GRANT EXECUTE ON FUNCTION $MCS TO starbuddy_bff;"
  ["调用记录：聚合对 PUBLIC 开放"]="GRANT EXECUTE ON FUNCTION $MCS TO PUBLIC;"
  ["调用记录：聚合改为调用者权限"]="ALTER FUNCTION $MCS SECURITY INVOKER;"
  ["调用记录：聚合不限跨度"]="$(afr "$MCS" "' OR p_to - p_from > 186'" "''")"
  ["调用记录：聚合按 UTC 切日"]="$(afr "$MCS" "'SELECT (l.occurred_at AT TIME ZONE ''Asia/Shanghai'')::date AS d'" "'SELECT (l.occurred_at AT TIME ZONE ''UTC'')::date AS d'")"
  ["调用记录：聚合不数切备"]="$(afr "$MCS" "'count(*) FILTER (WHERE l.fallback)::bigint'" "'0::bigint'")"
  ["调用记录：聚合不数无单价"]="$(afr "$MCS" "'count(*) FILTER (WHERE l.estimated_cost_cny IS NULL)::bigint'" "'0::bigint'")"
  ["调用记录：留存删除授给学习服务"]="GRANT EXECUTE ON FUNCTION $MCP TO starbuddy_learning;"
  ["调用记录：留存删除授给报表身份"]="GRANT EXECUTE ON FUNCTION $MCP TO starbuddy_report;"
  ["调用记录：留存删除不固定 search_path"]="ALTER FUNCTION $MCP RESET search_path;"
  ["调用记录：留存删除按 179 天"]="$(afr "$MCP" "'x.occurred_at < p_now - interval ''180 days'''" "'x.occurred_at < p_now - interval ''179 days'''")"
  ["调用记录：留存删除不限批量"]="$(afr "$MCP" "'ORDER BY x.occurred_at LIMIT p_batch'" "'ORDER BY x.occurred_at'")"
  ["调用记录：留存删除先删最新的"]="$(afr "$MCP" "'ORDER BY x.occurred_at LIMIT p_batch'" "'ORDER BY x.occurred_at DESC LIMIT p_batch'")"
  ["调用记录：留存删除时钟不限往前"]="$(afr "$MCP" "' OR p_now < now() - interval ''1 day'''" "''")"
  ["调用记录：留存删除批量不设上限"]="$(afr "$MCP" "' OR p_batch > 10000'" "''")"
  # 决定记录（续）第 4–6 条：个人层表清单、报表身份在 platform 下的函数集合、小样本门槛（由 79zh、79p、79q 发现）
  ["调用记录：不在个人层表清单"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'model_call_log';"
  ["调用记录：清单谓词失效"]="UPDATE platform.personal_table_registry SET student_predicate = student_predicate || ' AND false' WHERE nspname = 'platform' AND relname = 'model_call_log';"
  ["调用记录：清单谓词漏自练计次"]="UPDATE platform.personal_table_registry SET student_predicate = 'usage_ref IN (SELECT left(encode(sha256(convert_to(r.usage_id::text, ''UTF8'')), ''hex''), 16) FROM platform.usage_reservation r WHERE r.student_id = \$1)' WHERE nspname = 'platform' AND relname = 'model_call_log';"
  ["调用记录：清单谓词摘要截断口径不一致"]="UPDATE platform.personal_table_registry SET student_predicate = replace(student_predicate, '''hex''), 16)', '''hex''), 32)') WHERE nspname = 'platform' AND relname = 'model_call_log';"
  ["调用记录：删除身份删不了调用记录"]="REVOKE DELETE ON platform.model_call_log FROM starbuddy_eraser;"
  ["调用记录：删除身份能读计量预留全部列"]="GRANT SELECT ON platform.usage_reservation TO starbuddy_eraser;"
  ["调用记录：platform 新函数对 PUBLIC 开放"]="CREATE FUNCTION platform.t_mcl_public_probe() RETURNS integer LANGUAGE sql STABLE AS \$f\$ SELECT 1 \$f\$;"
  ["调用记录：platform 函数授给报表身份"]="GRANT EXECUTE ON FUNCTION platform.can_read_student(uuid) TO starbuddy_report;"
  ["调用记录：聚合不设小样本门槛"]="$(afr "$MCS" "'g.n >= 5'" "'g.n >= 1'")"
  ["调用记录：聚合门槛降到 4 次"]="$(afr "$MCS" "'g.n >= 5'" "'g.n >= 4'")"
  ["调用记录：聚合小样本格子仍给 token"]="$(afr "$MCS" "'CASE WHEN g.n >= 5 THEN g.s_in END'" "'g.s_in'")"
)

# PLT 报错主消息不带个人行标识（0061，specs/plt-db-raise-redaction 范围第 2 条）：由 79zi 发现（逐函数触发的断言与静态扫描）。
# 前三条与“额度桶核对”把主消息改回带标识（逐函数断言与静态扫描都应发现；60 的子串断言照旧通过，证明不是它们发现的；
# 额度桶那条的标识是函数参数 p_entitlement、周报那条是记录变量 w.id，证明放宽后的规则抓得到 p_* 与记录变量）；
# “订阅 DETAIL”只删掉 DETAIL 里的标识；“新触发器”新建一个主消息带学生 ID 的函数（只有静态扫描能发现）。DBMUT_FILTER=报错脱敏 只跑这一组
M+=(
  ["报错脱敏：终态流水主消息带回 usage_id"]="$(afr 'platform.guard_ledger_insert()' "'RAISE EXCEPTION ''reservation already has a terminal entry'''" "'RAISE EXCEPTION ''reservation % already has a terminal entry'', NEW.usage_id'")"
  ["报错脱敏：写入幂等主消息带回幂等键"]="$(afr 'platform.guard_ingest_request()' "'RAISE EXCEPTION ''ingest request already succeeded'''" "'RAISE EXCEPTION ''ingest request %/% already succeeded'', OLD.method, OLD.idempotency_key'")"
  ["报错脱敏：更正目标主消息带回行 ID"]="$(afr 'platform.check_supersede_target()' "'RAISE EXCEPTION ''invalid supersede target for %'', TG_TABLE_NAME'" "'RAISE EXCEPTION ''invalid supersede target for % %'', TG_TABLE_NAME, OLD.id'")"
  ["报错脱敏：订阅 DETAIL 不带 ID"]="$(afr 'platform.guard_subscription()' "'DETAIL = format(''subscription %s'', OLD.id)'" "'DETAIL = ''subscription'''")"
  ["报错脱敏：额度桶核对主消息带回函数参数"]="$(afr 'platform.meter_check_entitlement(uuid)' "'RAISE EXCEPTION ''entitlement counters do not match the ledger'''" "'RAISE EXCEPTION ''entitlement % counters do not match the ledger'', p_entitlement'")"
  ["报错脱敏：周报抽样主消息带回记录变量 w.id"]="$(afr 'platform.review_sample_weekly_reports(date, numeric, integer)' "'RAISE EXCEPTION ''周报取不到复核任务的学科（所引判断没有学科或已不存在）'''" "'RAISE EXCEPTION ''周报 % 取不到复核任务的学科（所引判断没有学科或已不存在）'', w.id'")"
  ["报错脱敏：新触发器主消息带学生 ID"]="CREATE FUNCTION insight.t_raise_probe() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS \$f\$ BEGIN RAISE EXCEPTION 'probe for student %', NEW.student_id USING ERRCODE = 'check_violation'; RETURN NEW; END \$f\$; REVOKE EXECUTE ON FUNCTION insight.t_raise_probe() FROM PUBLIC;"
)

# 攻击面矩阵补测（specs/household-pentest-sprint3 待人确认 #13 里不需要人决定的几项）：按行的可见性、写矩阵、
# 复核角色与定时任务角色的函数矩阵。都由 80 本身发现（预期断言登记在下面的 EXPECT）。DBMUT_FILTER=攻击面 一起跑
# PLT-23 数据维护（0062 分区续建、0063 保留期清理，specs/plt23-data-maintenance）：由 79zj 发现（授权类的同时由 80 的快照、50 号测试发现；
# 时钟类的同时由 80 的定时任务函数矩阵发现，登记在下面的攻击面组）。DBMUT_FILTER=数据维护 只跑这一组
EPA='platform.ensure_partitions_ahead(timestamp with time zone)'
RBE='insight.retention_purge_behavior_event(timestamp with time zone, integer)'
RSE='platform.retention_purge_auth_session(timestamp with time zone, integer)'
RIR='platform.retention_purge_ingest_request(timestamp with time zone, integer)'
M+=(
  ["数据维护：续建授给学习服务"]="GRANT EXECUTE ON FUNCTION $EPA TO starbuddy_learning;"
  ["数据维护：续建只建当月"]="$(afr "$EPA" "', v_from, 7)'" "', v_from, 1)'")"
  ["数据维护：清理授给学习服务"]="GRANT EXECUTE ON FUNCTION $RSE TO starbuddy_learning;"
  ["数据维护：行为事件保留期缩短一天"]="$(afr "$RBE" "'''180 days'''" "'''179 days'''")"
  ["数据维护：会话清理不看空闲超时"]="$(afr "$RSE" "'x.last_seen_at + x.idle_timeout, '" "''")"
  ["数据维护：写入幂等清理删掉进行中的请求"]="$(afr "$RIR" "'AND (x.status <> ''pending'' OR x.lease_until < p_now - interval ''30 days'')'" "''")"
  ["数据维护：清理不限批量"]="$(afr 'platform.retention_args_ok(timestamp with time zone, integer)' "'p_batch > 10000'" "'false'")"
  ["数据维护：函数属主能读写入幂等的学生列"]="GRANT SELECT (student_id) ON platform.ingest_request TO starbuddy_authz;"
  # 合并前安全审查（specs/launch-test-2026/pr28-review-notes.md S1、S2）：续建的锁等待上限、函数体钉死
  ["数据维护：续建不设锁等待上限"]="ALTER FUNCTION $EPA RESET lock_timeout;"
  ["数据维护：续建函数体被改（调用记录多建一个月）"]="$(afr "$EPA" "'''platform.model_call_log''::regclass, v_from, 7)'" "'''platform.model_call_log''::regclass, v_from, 8)'")"
)

# 讲评课会话（0064 platform.lesson_session 与课内提问放行 platform.lesson_session_ask，specs/stage-lesson-session ③b-3）：由 79zk 发现
# （授权类的同时由 80 的快照、清单类由 79p、删除覆盖由 79q 发现）。DBMUT_FILTER=讲评课会话 只跑这一组
LSG='platform.lesson_session_guard()'
LSA='platform.lesson_session_ask(uuid, uuid, uuid)'
M+=(
  ["讲评课会话：新建接受已结算的预留"]="$(afr "$LSG" "'AND r.state = ''reserved'' AND r.expires_at > v_now;'" "'AND r.expires_at > v_now;'")"
  ["讲评课会话：新建接受已过期的预留"]="$(afr "$LSG" "' AND r.expires_at > v_now;'" "';'")"
  ["讲评课会话：新建不核对幂等键"]="$(afr "$LSG" "'r.idempotency_key = NEW.idempotency_key::text AND '" "''")"
  ["讲评课会话：新建不核对学生"]="$(afr "$LSG" "' AND r.student_id = NEW.student_id'" "''")"
  ["讲评课会话：新建不核对资源"]="$(afr "$LSG" "' AND r.resource_type = ''lesson_whiteboard'''" "''")"
  ["讲评课会话：新建不核对来源方法"]="$(afr "$LSG" "'r.source_method = ''teach'' AND '" "''")"
  ["讲评课会话：新建可带创建时间"]="$(afr "$LSG" "'NEW.created_at := v_now;'" "'NULL;'")"
  ["讲评课会话：新建可带过期时间"]="$(afr "$LSG" "'NEW.expires_at := v_expires;'" "'NULL;'")"
  ["讲评课会话：可以 open 新建"]="$(afr "$LSG" "'IF NEW.status <> ''opening'' OR '" "'IF '")"
  ["讲评课会话：已删除的学生可建"]="$(afr "$LSG" "' OR v_erased IS NOT NULL'" "''")"
  ["讲评课会话：状态可以再变"]="$(afr "$LSG" "'IF OLD.status <> ''opening'' THEN'" "'IF false THEN'")"
  ["讲评课会话：过期后仍可下发"]="$(afr "$LSG" "'IF NEW.status = ''open'' AND v_now >= OLD.expires_at THEN'" "'IF false THEN'")"
  ["讲评课会话：有效期可改"]="$(afr "$LSG" "'NEW.created_at, NEW.expires_at)'" "'NEW.created_at, OLD.expires_at)'")"
  ["讲评课会话：次数一次可加 2"]="$(afr "$LSG" "'NEW.question_count <> OLD.question_count + 1 OR '" "'NEW.question_count < OLD.question_count OR '")"
  ["讲评课会话：加次数不必换键"]="$(afr "$LSG" "' OR NEW.last_ask_key IS NOT DISTINCT FROM OLD.last_ask_key'" "''")"
  ["讲评课会话：过期后仍可加次数"]="$(afr "$LSG" "' OR NEW.status <> ''open'' OR v_now >= OLD.expires_at'" "' OR NEW.status <> ''open'''")"
  ["讲评课会话：放行不核对学生"]="$(afr "$LSA" "' AND student_id = p_student FOR UPDATE'" "' FOR UPDATE'")"
  ["讲评课会话：放行不看状态"]="$(afr "$LSA" "'IF s.status <> ''open'' THEN'" "'IF false THEN'")"
  ["讲评课会话：放行不看有效期"]="$(afr "$LSA" "'IF v_now >= s.expires_at THEN'" "'IF false THEN'")"
  ["讲评课会话：放行不核对预留"]="$(afr "$LSA" "'IF NOT EXISTS (SELECT 1 FROM platform.usage_reservation r'" "'IF false AND NOT EXISTS (SELECT 1 FROM platform.usage_reservation r'")"
  ["讲评课会话：放行接受已过期的预留"]="$(afr "$LSA" "'(r.state = ''settled'' OR '" "'(r.state IN (''settled'', ''expired'') OR '")"
  ["讲评课会话：放行接受已释放的预留"]="$(afr "$LSA" "'(r.state = ''settled'' OR '" "'(r.state IN (''settled'', ''released'') OR '")"
  ["讲评课会话：不认重放"]="$(afr "$LSA" "'IF s.last_ask_key = p_ask_key THEN'" "'IF false THEN'")"
  ["讲评课会话：不限次"]="$(afr "$LSA" "'IF s.question_count >= s.question_limit THEN'" "'IF false THEN'")"
  ["讲评课会话：放行返回过期时间"]="$(afr "$LSA" "'''question_seq'', s.question_count + 1);'" "'''question_seq'', s.question_count + 1, ''expires_at'', s.expires_at);'")"
  ["讲评课会话：空参数不拦"]="$(afr "$LSA" "'p_session IS NULL OR p_student IS NULL OR p_ask_key IS NULL'" "'false'")"
  ["讲评课会话：放行授给 BFF"]="GRANT EXECUTE ON FUNCTION $LSA TO starbuddy_bff;"
  ["讲评课会话：放行改为调用者权限"]="ALTER FUNCTION $LSA SECURITY INVOKER;"
  ["讲评课会话：放行不固定 search_path"]="ALTER FUNCTION $LSA RESET search_path;"
  ["讲评课会话：学习服务能直接改次数"]="GRANT UPDATE (question_count, last_ask_key) ON platform.lesson_session TO starbuddy_learning;"
  ["讲评课会话：学习服务能改有效期"]="GRANT UPDATE (expires_at) ON platform.lesson_session TO starbuddy_learning;"
  ["讲评课会话：学习服务能删"]="GRANT DELETE ON platform.lesson_session TO starbuddy_learning;"
  ["讲评课会话：BFF 能读本人与绑定家长"]="GRANT SELECT ON platform.lesson_session TO starbuddy_bff; CREATE POLICY t_ls_bff ON platform.lesson_session FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));"
  ["讲评课会话：洞察服务能读"]="GRANT SELECT ON platform.lesson_session TO starbuddy_insight; CREATE POLICY t_ls_insight ON platform.lesson_session FOR SELECT TO starbuddy_insight USING (true);"
  ["讲评课会话：不强制 RLS"]="ALTER TABLE platform.lesson_session NO FORCE ROW LEVEL SECURITY;"
  ["讲评课会话：删除执行身份能读讲评课引用"]="GRANT SELECT (lesson_id) ON platform.lesson_session TO starbuddy_eraser;"
  ["讲评课会话：不登记个人层清单"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'lesson_session';"
  ["讲评课会话：导出带计量键"]="UPDATE platform.personal_table_registry SET export_columns = export_columns || ARRAY['usage_id'] WHERE relname = 'lesson_session';"
  ["讲评课会话：提问上限不封顶"]="ALTER TABLE platform.lesson_session DROP CONSTRAINT lesson_session_question_limit_check;"
  ["讲评课会话：讲评课引用不限格式"]="ALTER TABLE platform.lesson_session DROP CONSTRAINT lesson_session_lesson_id_check;"
)

# 复核人查看作答原文（0065 platform.review_task_answer 与审计 platform.review_answer_view，specs/review-answer-view PR 1）：由 79zl 发现
# （授权类的同时由 80 的快照、authz 读证据的列由 79p、清单类由 79p / 79q 发现）。DBMUT_FILTER=查看原文 只跑这一组
RTA='platform.review_task_answer(uuid)'
M+=(
  ["查看原文：不核对领取人"]="$(afr "$RTA" "' OR r.assigned_to IS DISTINCT FROM v_staff THEN'" "' THEN'")"
  ["查看原文：不核对状态（结案后仍可看）"]="$(afr "$RTA" "'r.status <> ''in_progress'' OR '" "''")"
  ["查看原文：来源不限判分"]="$(afr "$RTA" "'ELSIF r.source_kind <> ''grade_result'' THEN'" "'ELSIF false THEN'")"
  ["查看原文：不写审计"]="$(afr "$RTA" "'INSERT INTO platform.review_answer_view (review_task_id, staff_account) VALUES (r.id, v_staff);'" "'NULL;'")"
  ["查看原文：没有原文也写审计"]="$(afr "$RTA" "'IF v_out IS NULL THEN'" "'IF false THEN'")"
  ["查看原文：返回学生 ID"]="$(afr "$RTA" "'''task_id'', r.id,'" "'''task_id'', r.id, ''student_id'', r.student_id,'")"
  ["查看原文：选择题也给原文字段"]="$(afr "$RTA" "'CASE WHEN e.kind IN (''response_text'', ''ocr_transcription'', ''asr_transcription'') THEN e.payload -> ''text'' END'" "'coalesce(e.payload -> ''text'', e.payload -> ''choice'')'")"
  ["查看原文：授给学习服务"]="GRANT EXECUTE ON FUNCTION $RTA TO starbuddy_learning;"
  ["查看原文：授给 BFF"]="GRANT EXECUTE ON FUNCTION $RTA TO starbuddy_bff;"
  ["查看原文：改为调用者权限"]="ALTER FUNCTION $RTA SECURITY INVOKER;"
  ["查看原文：不固定 search_path"]="ALTER FUNCTION $RTA RESET search_path;"
  ["查看原文：审核台身份能读审计"]="GRANT SELECT ON platform.review_answer_view TO starbuddy_review; CREATE POLICY t_rav_review ON platform.review_answer_view FOR SELECT TO starbuddy_review USING (true);"
  ["查看原文：审核台身份能直接写审计"]="GRANT INSERT ON platform.review_answer_view TO starbuddy_review; CREATE POLICY t_rav_review_w ON platform.review_answer_view FOR INSERT TO starbuddy_review WITH CHECK (true);"
  ["查看原文：函数属主能改审计"]="GRANT UPDATE ON platform.review_answer_view TO starbuddy_authz;"
  ["查看原文：审计表不强制 RLS"]="ALTER TABLE platform.review_answer_view NO FORCE ROW LEVEL SECURITY;"
  ["查看原文：审计表多存原文"]="ALTER TABLE platform.review_answer_view ADD COLUMN answer_text text;"
  ["查看原文：审计不随复核任务删除"]="ALTER TABLE platform.review_answer_view DROP CONSTRAINT review_answer_view_review_task_id_fkey; ALTER TABLE platform.review_answer_view ADD FOREIGN KEY (review_task_id) REFERENCES platform.review_task (id);"
  ["查看原文：不登记个人层清单"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'review_answer_view';"
  ["查看原文：清单排在复核任务之后"]="UPDATE platform.personal_table_registry SET delete_order = 50 WHERE relname = 'review_answer_view';"
  ["查看原文：authz 多读证据列"]="GRANT SELECT (request_id) ON platform.evidence_event TO starbuddy_authz;"
)

# 复核“需改判”（0066 改判结案 platform.resolve_review_task_regrade、改判记录 platform.review_regrade、取代检查的结案绑定，
# specs/review-regrade PR 1）：由 79zm 发现（普通结案拒绝需要改判也由 79e、取代绑定也由 40、授权类也由 80 的快照、清单类也由 79p / 79q）。
# DBMUT_FILTER=改判 只跑这一组
RRG='platform.resolve_review_task_regrade(uuid, text, numeric, text)'
RTG='platform.review_task_regrade(uuid)'
M+=(
  ["改判：不核对领取人"]="$(afr "$RRG" "' OR r.assigned_to IS DISTINCT FROM v_staff THEN'" "' THEN'")"
  ["改判：不核对状态（结案后仍可改判）"]="$(afr "$RRG" "'ELSIF r.status <> ''in_progress'' OR '" "'ELSIF '")"
  ["改判：来源不限判分"]="$(afr "$RRG" "'ELSIF r.source_kind <> ''grade_result'' THEN'" "'ELSIF false THEN'")"
  ["改判：含申诉也能改判"]="$(afr "$RRG" "'ELSIF ''student_appeal'' = ANY (r.reasons::text[]) THEN'" "'ELSIF false THEN'")"
  ["改判：不要求看过原文"]="$(afr "$RRG" "'ELSIF NOT EXISTS (SELECT 1 FROM platform.review_answer_view v'" "'ELSIF false AND NOT EXISTS (SELECT 1 FROM platform.review_answer_view v'")"
  ["改判：别人看过原文也算"]="$(afr "$RRG" "' AND v.staff_account = v_staff'" "''")"
  ["改判：原判分已被取代也能改判"]="$(afr "$RRG" "'g.superseded_by IS NOT NULL OR '" "''")"
  ["改判：不需复核的判分也能改判"]="$(afr "$RRG" "' OR NOT g.human_review_required'" "''")"
  ["改判：结论不查三选一"]="$(afr "$RRG" "'ELSIF p_verdict NOT IN (''correct'', ''partial'', ''incorrect'') THEN'" "'ELSIF false THEN'")"
  ["改判：正确不要求满分"]="$(afr "$RRG" "'ELSIF (p_verdict = ''correct'' AND p_score <> g.max_total)'" "'ELSIF false'")"
  ["改判：错误不要求 0 分"]="$(afr "$RRG" "'OR (p_verdict = ''incorrect'' AND p_score <> 0)'" "'OR false'")"
  ["改判：部分正确不限在两者之间"]="$(afr "$RRG" "'OR (p_verdict = ''partial'' AND (p_score <= 0 OR p_score >= g.max_total))'" "'OR false'")"
  ["改判：原因码不查白名单"]="$(afr "$RRG" "'ELSIF NOT EXISTS (SELECT 1 FROM platform.review_regrade_reason c WHERE c.code = p_reason) THEN'" "'ELSIF false THEN'")"
  ["改判：不写改判记录"]="$(afr "$RRG" "'VALUES (r.id, v_staff, p_verdict, p_score, g.max_total, p_reason);'" "'SELECT r.id, v_staff, p_verdict, p_score, g.max_total, p_reason WHERE false;'")"
  ["改判：以维持原判结案"]="$(afr "$RRG" "'resolution_code = ''regrade_required'''" "'resolution_code = ''upheld'''")"
  ["改判：授给学习服务"]="GRANT EXECUTE ON FUNCTION $RRG TO starbuddy_learning;"
  ["改判：改为调用者权限"]="ALTER FUNCTION $RRG SECURITY INVOKER;"
  ["改判：不固定 search_path"]="ALTER FUNCTION $RRG RESET search_path;"
  ["改判：普通结案接受需要改判"]="$(afr 'platform.resolve_review_task(uuid, text)' "'ELSIF p_resolution_code = ''regrade_required'' THEN'" "'ELSIF false THEN'")"
  ["改判：取代不绑定结案"]="$(afr "$KS" "'IF ok AND OLD.human_review_required THEN'" "'IF false THEN'")"
  ["改判：取代不核对来源是这次结案"]="$(afr "$KS" "'WHERE r.id = n.source_request_id AND '" "'WHERE '")"
  ["改判：取代可改满分"]="$(afr "$KS" "'AND n.max_total = OLD.max_total '" "''")"
  ["改判：取代可提升置信度"]="$(afr "$KS" "'AND n.confidence = OLD.confidence'" "''")"
  ["改判：维持原判可改结论与分数"]="$(afr "$KS" "'WHEN ''upheld'' THEN n.verdict = OLD.verdict AND n.score_total IS NOT DISTINCT FROM OLD.score_total'" "'WHEN ''upheld'' THEN true'")"
  ["改判：需要改判不核对改判记录"]="$(afr "$KS" "'WHEN ''regrade_required'' THEN EXISTS ('" "'WHEN ''regrade_required'' THEN true OR EXISTS ('")"
  ["改判：其他结案码也放行"]="$(afr "$KS" "'ELSE false END)'" "'ELSE true END)'")"
  ["改判：读改判给改判人 ID"]="$(afr "$RTG" "'''by_me'', x.staff_account = v_staff,'" "'''by_me'', x.staff_account = v_staff, ''staff_account'', x.staff_account,'")"
  ["改判：读改判不核对是否写出"]="$(afr "$RTG" "'WHERE o.id = r.source_id AND n.source_request_id = r.id'" "'WHERE o.id = r.source_id'")"
  ["改判：读改判授给学习服务"]="GRANT EXECUTE ON FUNCTION $RTG TO starbuddy_learning;"
  ["改判：审核台身份能读改判记录"]="GRANT SELECT ON platform.review_regrade TO starbuddy_review; CREATE POLICY t_rr_review ON platform.review_regrade FOR SELECT TO starbuddy_review USING (true);"
  ["改判：审核台身份能直接写改判记录"]="GRANT INSERT ON platform.review_regrade TO starbuddy_review; CREATE POLICY t_rr_review_w ON platform.review_regrade FOR INSERT TO starbuddy_review WITH CHECK (true);"
  ["改判：学习服务能改改判记录"]="GRANT UPDATE ON platform.review_regrade TO starbuddy_learning; CREATE POLICY t_rr_learning_w ON platform.review_regrade FOR UPDATE TO starbuddy_learning USING (true);"
  ["改判：学习服务读得到改判人"]="GRANT SELECT (staff_account) ON platform.review_regrade TO starbuddy_learning;"
  ["改判：函数属主能删改判记录"]="GRANT DELETE ON platform.review_regrade TO starbuddy_authz;"
  ["改判：改判记录不强制 RLS"]="ALTER TABLE platform.review_regrade NO FORCE ROW LEVEL SECURITY;"
  ["改判：改判记录多存自由文本"]="ALTER TABLE platform.review_regrade ADD COLUMN note text;"
  ["改判：表约束不核对分数与结论"]="ALTER TABLE platform.review_regrade DROP CONSTRAINT review_regrade_consistent;"
  ["改判：改判记录不随复核任务删除"]="ALTER TABLE platform.review_regrade DROP CONSTRAINT review_regrade_review_task_id_fkey; ALTER TABLE platform.review_regrade ADD FOREIGN KEY (review_task_id) REFERENCES platform.review_task (id);"
  ["改判：不登记个人层清单"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'review_regrade';"
  ["改判：清单排在复核任务之后"]="UPDATE platform.personal_table_registry SET delete_order = 50 WHERE relname = 'review_regrade';"
  ["改判：原因码多一个"]="INSERT INTO platform.review_regrade_reason (code, label) VALUES ('teacher_said_so', '老师说的');"
)

M+=(
  ["攻击面：周报不分受众"]="DROP POLICY weekly_report_front_read ON insight.weekly_report; CREATE POLICY weekly_report_front_read ON insight.weekly_report FOR SELECT TO starbuddy_bff USING (status = 'generated' AND platform.can_read_student(student_id));"
  ["攻击面：家长看得到同一学生其他家长的绑定"]="DROP POLICY link_read ON platform.guardian_student_link; CREATE POLICY link_read ON platform.guardian_student_link FOR SELECT TO starbuddy_bff USING ((guardian_account_id = platform.current_account_id() AND platform.is_active_guardian()) OR platform.is_self_student(student_id) OR platform.is_linked_guardian(student_id));"
  ["攻击面：家长自述删除不看作者"]="DROP POLICY greport_delete ON platform.guardian_report; CREATE POLICY greport_delete ON platform.guardian_report FOR DELETE TO starbuddy_bff USING (true);"
  ["攻击面：解除绑定不限本人"]="DROP POLICY link_revoke ON platform.guardian_student_link; CREATE POLICY link_revoke ON platform.guardian_student_link FOR UPDATE TO starbuddy_bff USING (status = 'active') WITH CHECK (status = 'revoked');"
  ["攻击面：复核队列认任何有效账号"]="$(afr 'platform.review_current_staff()' "'a.kind = ''staff'' AND '" "''")"
  ["攻击面：签字发布认任何有效账号"]="$(afr 'kge.current_staff()' "'a.kind = ''staff'' AND '" "''")"
  ["攻击面：删除执行接受未来时钟"]="$(afr 'platform.execute_due_erasures(timestamp with time zone)' "'p_now > now() OR '" "''")"
  ["攻击面：抽检接受未来起点"]="$(afr 'platform.review_sample_spot_checks(platform.subject, timestamp with time zone, numeric)' "' OR p_since > now()'" "''")"
  ["攻击面：调用记录留存删除接受未来时钟"]="$(afr 'platform.model_call_log_purge(timestamp with time zone, integer)' "' OR p_now > now() OR '" "' OR '")"
  ["攻击面：分区续建接受未来时钟"]="$(afr 'platform.ensure_partitions_ahead(timestamp with time zone)' "' OR p_now > now() OR '" "' OR '")"
  ["攻击面：保留期清理接受未来时钟"]="$(afr 'platform.retention_args_ok(timestamp with time zone, integer)' "' OR p_now > now() OR '" "' OR '")"
  ["攻击面：分区续建属主换成别的角色"]="ALTER FUNCTION platform.ensure_partitions_ahead(timestamp with time zone) OWNER TO starbuddy_kge;"
)

# 两人审核（0085，specs/b12-review-two-person）：提交审核、提交人不能签、批准人只数非提交人。
# 由 79zza_review_two_person 发现（守卫与表权限另由 79q）。DBMUT_FILTER=两人审核 只跑这一组
SRV='kge.sign_review(text, text, text, text, text)'
PMV='kge.publish_map_version(uuid)'
CDS='platform.check_draft_signer(text, uuid, text, uuid)'
SMV='kge.submit_map_version(uuid, text)'
SCN='platform.submit_content_version(uuid, text)'
M+=(
  ["两人审核：地图签字不查提交"]="$(afr "$SRV" "'PERFORM platform.check_draft_signer(''map_version'', p_object_id::uuid, v_digest, v_staff);'" "''")"
  ["两人审核：内容签字不查提交"]="$(afr 'platform.sign_content_version(uuid, text, text, text)' "'PERFORM platform.check_draft_signer(''content_version'', p_cv, v_digest, v_staff);'" "''")"
  ["两人审核：提交人可以签"]="$(afr "$CDS" "'AND d.digest = p_digest AND d.account_id = p_staff) THEN'" "'AND d.digest = p_digest AND d.account_id = p_staff AND false) THEN'")"
  ["两人审核：未提交可以签"]="$(afr "$CDS" "'IF NOT EXISTS (SELECT 1 FROM platform.draft_submission d WHERE'" "'IF false AND NOT EXISTS (SELECT 1 FROM platform.draft_submission d WHERE'")"
  ["两人审核：旧摘要的提交也算"]="$(afr "$CDS" "'d.object_id = p_object AND d.digest = p_digest) THEN'" "'d.object_id = p_object) THEN'")"
  ["两人审核：地图发布不查提交"]="$(afr "$PMV" "'IF NOT EXISTS (SELECT 1 FROM platform.draft_submission d WHERE d.line = ''map_version'''" "'IF false AND NOT EXISTS (SELECT 1 FROM platform.draft_submission d WHERE d.line = ''map_version'''")"
  ["两人审核：地图批准人算上提交人"]="$(afr "$PMV" "'AND NOT EXISTS (SELECT 1 FROM platform.draft_submission d'" "'AND true OR NOT EXISTS (SELECT 1 FROM platform.draft_submission d'")"
  ["两人审核：非结构性零名批准人也能发布"]="$(afr "$PMV" "'IF v_signers < 1 THEN'" "'IF false THEN'")"
  ["两人审核：内容发布不查提交"]="$(afr "$PCV" "'IF NOT EXISTS (SELECT 1 FROM platform.draft_submission d WHERE d.line = ''content_version'''" "'IF false AND NOT EXISTS (SELECT 1 FROM platform.draft_submission d WHERE d.line = ''content_version'''")"
  ["两人审核：内容批准人算上提交人"]="$(afr "$PCV" "'AND NOT EXISTS (SELECT 1 FROM platform.draft_submission d'" "'AND true OR NOT EXISTS (SELECT 1 FROM platform.draft_submission d'")"
  ["两人审核：内容零名批准人也能发布"]="$(afr "$PCV" "'IF v_signers < 1 THEN'" "'IF false THEN'")"
  ["两人审核：地图提交不比摘要"]="$(afr "$SMV" "'IF p_expected_digest IS DISTINCT FROM v_digest THEN'" "'IF false THEN'")"
  ["两人审核：内容提交不比摘要"]="$(afr "$SCN" "'IF p_expected_digest IS DISTINCT FROM v_digest THEN'" "'IF false THEN'")"
  ["两人审核：已发布的也能提交"]="$(afr "$SMV" "'AND v.status = ''draft'' FOR SHARE;'" "' FOR SHARE;'")"
  ["两人审核：地图提交认任何有效账号"]="$(afr "$SMV" "'v_staff uuid := kge.current_staff();'" "'v_staff uuid := platform.current_account_id();'")"
  ["两人审核：内容提交认任何有效账号"]="$(afr "$SCN" "'v_staff uuid := platform.review_current_staff();'" "'v_staff uuid := platform.current_account_id();'")"
  ["两人审核：提交人列表不限当前摘要"]="$(afr 'platform.draft_submitters(text, uuid)' "' AND d.digest = platform.draft_digest(p_line, p_object)'" "''")"
  ["两人审核：提交人列表不查 staff"]="$(afr 'platform.draft_submitters(text, uuid)' "'v_staff uuid := platform.review_current_staff();'" "'v_staff uuid := NULL;'")"
  ["两人审核：提交记录可改"]="DROP TRIGGER reject_signoff_change ON platform.draft_submission;"
  ["两人审核：提交记录可清空"]="DROP TRIGGER reject_signoff_truncate ON platform.draft_submission;"
  ["两人审核：提交记录不守卫"]="DROP TRIGGER guard_staff_account ON platform.draft_submission;"
  ["两人审核：审核台可直接写提交记录"]="GRANT INSERT ON platform.draft_submission TO starbuddy_review;"
  ["两人审核：知识服务可提交"]="GRANT EXECUTE ON FUNCTION $SMV TO starbuddy_kge;"
  ["两人审核：知识服务可读提交人"]="GRANT EXECUTE ON FUNCTION platform.draft_submitters(text, uuid) TO starbuddy_kge;"
  ["两人审核：审核台可直接调签字人检查"]="GRANT EXECUTE ON FUNCTION $CDS TO starbuddy_review;"
  ["两人审核：提交记录不在清单"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'draft_submission';"
)

# 删除覆盖（0083，specs/b16-erasure-coverage-gaps）：staff 七表守卫、删除执行置空试用领取、验证码进清单。
# 由 79q_erasure_coverage 发现（staff 七表各一条 23514；试用领取置空；清单表两名学生都有行；全库内容标记零处）。DBMUT_FILTER=删除覆盖 只跑这一组
M+=(
  ["删除覆盖：会话表不守卫"]="DROP TRIGGER guard_staff_account ON platform.staff_session;"
  ["删除覆盖：内容签字不守卫"]="DROP TRIGGER guard_staff_account ON platform.content_signoff;"
  ["删除覆盖：地图变更签字不守卫"]="DROP TRIGGER guard_staff_account ON platform.map_change_signoff;"
  ["删除覆盖：标签候选签字不守卫"]="DROP TRIGGER guard_staff_account ON platform.tag_candidate_signoff;"
  ["删除覆盖：发布记录不守卫"]="DROP TRIGGER guard_staff_account ON platform.release_record;"
  ["删除覆盖：考情签字不守卫"]="DROP TRIGGER guard_staff_account ON platform.policy_signoff;"
  ["删除覆盖：来源清单操作记录不守卫"]="DROP TRIGGER guard_staff_account ON platform.policy_source_domain_change;"
  ["删除覆盖：守卫放行任何账号"]="$(afr 'platform.guard_staff_account()' "' AND a.kind = ''staff'''" "''")"
  ["删除覆盖：删除执行不置空试用领取"]="$(afr 'platform.execute_due_erasures(timestamp with time zone)' "'UPDATE platform.trial_claim SET student_id = NULL WHERE student_id = r.student_id;'" "''")"
  ["删除覆盖：删除执行删掉试用领取"]="$(afr 'platform.execute_due_erasures(timestamp with time zone)' "'UPDATE platform.trial_claim SET student_id = NULL WHERE student_id = r.student_id;'" "'DELETE FROM platform.trial_claim WHERE student_id = r.student_id;'") GRANT DELETE ON platform.trial_claim TO starbuddy_eraser;"
  ["删除覆盖：验证码谓词改坏"]="UPDATE platform.personal_table_registry SET student_predicate = student_predicate || ' AND false' WHERE nspname = 'platform' AND relname = 'auth_otp_challenge';"
  ["删除覆盖：验证码排在联系方式之后"]="UPDATE platform.personal_table_registry SET delete_order = 72 WHERE nspname = 'platform' AND relname = 'auth_otp_challenge';"
  ["删除覆盖：验证码不在清单"]="DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'auth_otp_challenge';"
)

# 阻断记录守卫关 JIT（0084，specs/kge-profile-check-jit）：由 79zzb 发现。DBMUT_FILTER=阻断守卫 只跑这一组
M+=(
  ["阻断守卫：重新允许 JIT"]="ALTER FUNCTION platform.profile_page_check_guard() RESET jit;"
)

# 复测任务加原因 slip_followup（0090，specs/t28-dispute-followups PR 1）：由 79zzg 发现。DBMUT_FILTER=失误练习 只跑这一组
M+=(
  ["失误练习：原因枚举没有 slip_followup"]="ALTER TABLE platform.retest_task DROP CONSTRAINT retest_task_reason_check; ALTER TABLE platform.retest_task ADD CONSTRAINT retest_task_reason_check CHECK (reason IN ('scheduled', 'early', 'decay', 'hint_followup', 'verify_in_platform', 'verify_self_report'));"
  ["失误练习：原因枚举多放一个值"]="ALTER TABLE platform.retest_task DROP CONSTRAINT retest_task_reason_check; ALTER TABLE platform.retest_task ADD CONSTRAINT retest_task_reason_check CHECK (reason IN ('scheduled', 'early', 'decay', 'hint_followup', 'verify_in_platform', 'verify_self_report', 'slip_followup', 'slip'));"
  ["失误练习：练习任务可带轮次"]="ALTER TABLE platform.retest_task DROP CONSTRAINT retest_task_rung_reason; ALTER TABLE platform.retest_task ADD CONSTRAINT retest_task_rung_reason CHECK ((reason IN ('scheduled', 'early')) = (rung IS NOT NULL) OR reason = 'slip_followup');"
  ["失误练习：同一单元可有两条开着的练习"]="DROP INDEX platform.retest_task_open_uq; CREATE UNIQUE INDEX retest_task_open_uq ON platform.retest_task (student_id, subject, node_id, cognitive_level, reason) WHERE status = 'open' AND reason <> 'slip_followup';"
)

# “我其实会”冲突结案（0091，specs/t28-dispute-followups PR 3）：由 79zzh 发现。DBMUT_FILTER=冲突结案 只跑这一组
M+=(
  ["冲突结案：流转表没有 verification_below_claim"]="ALTER FUNCTION insight.dispute_step_allowed(text, text, text, text) RENAME TO dispute_step_allowed_orig; CREATE FUNCTION insight.dispute_step_allowed(p_kind text, p_from text, p_to text, p_code text) RETURNS boolean LANGUAGE sql IMMUTABLE AS \$\$ SELECT insight.dispute_step_allowed_orig(p_kind, p_from, p_to, p_code) AND p_code IS DISTINCT FROM 'verification_below_claim' \$\$; GRANT EXECUTE ON FUNCTION insight.dispute_step_allowed(text, text, text, text) TO starbuddy_insight, starbuddy_authz;"
  ["冲突结案：从 open 也能以 verification_below_claim 结案"]="ALTER FUNCTION insight.dispute_step_allowed(text, text, text, text) RENAME TO dispute_step_allowed_orig; CREATE FUNCTION insight.dispute_step_allowed(p_kind text, p_from text, p_to text, p_code text) RETURNS boolean LANGUAGE sql IMMUTABLE AS \$\$ SELECT insight.dispute_step_allowed_orig(p_kind, p_from, p_to, p_code) OR (p_kind = 'i_know' AND p_from = 'open' AND p_to = 'resolved_unsupported' AND p_code = 'verification_below_claim') \$\$; GRANT EXECUTE ON FUNCTION insight.dispute_step_allowed(text, text, text, text) TO starbuddy_insight, starbuddy_authz;"
  ["冲突结案：守卫不要求判断已推翻"]="DO \$m\$ DECLARE src text := pg_get_functiondef('insight.dispute_guard()'::regprocedure); BEGIN IF position(E'= ''verification_below_claim''\\n         AND v_claim IS DISTINCT FROM ''refuted''' IN src) = 0 THEN RAISE EXCEPTION 'mutation target not found'; END IF; EXECUTE replace(src, E'= ''verification_below_claim''\\n         AND v_claim IS DISTINCT FROM ''refuted''', E'= ''verification_below_claim''\\n         AND false'); END \$m\$;"
  ["冲突结案：守卫退回 0072（resolved_unsupported 一律要求判断成立）"]="DO \$m\$ DECLARE src text := pg_get_functiondef('insight.dispute_guard()'::regprocedure); BEGIN IF position(E'NEW.result_note_code = ''verification_not_supported''\\n         AND v_claim' IN src) = 0 THEN RAISE EXCEPTION 'mutation target not found'; END IF; EXECUTE replace(src, E'NEW.result_note_code = ''verification_not_supported''\\n         AND v_claim', 'v_claim'); END \$m\$;"
)

# 月度计划读时复核门槛（0092，specs/monthly-plan-gate-recheck）：由 79zc 发现（授权类的同时由 80 的快照发现）。DBMUT_FILTER=月度计划读时门槛 只跑这一组
MPN='insight.monthly_live_node(uuid, jsonb, text[])'
MPW='insight.monthly_live_student_plan(jsonb, uuid, text)'
M+=(
  ["月度计划读时门槛：优先知识点不核"]="$(afr "$MPW" "'''execute'', ''stable'']'" "'''execute'', ''stable'', ''transfer'', ''retain'']'")"
  ["月度计划读时门槛：上月点亮不核"]="$(afr "$MPG" "'AND insight.monthly_live_node(p_student, e, ARRAY[''transfer'', ''retain''])'" "''")"
  ["月度计划读时门槛：不核层次"]="$(afr "$MPN" "'c.value ->> ''level'' = p_entry ->> ''cognitive_level'''" "'true'")"
  ["月度计划读时门槛：不核学生"]="$(afr "$MPN" "' AND c.student_id = p_student'" "''")"
  ["月度计划读时门槛：不核节点"]="$(afr "$MPN" "'c.target_id = p_entry ->> ''node_id'''" "'true'")"
  ["月度计划读时门槛：洞察服务可调"]="GRANT EXECUTE ON FUNCTION $MPN TO starbuddy_insight;"
)

# 题目登记的题型（0093，specs/t3b-formal-mode-gaps）：由 79zzi 发现（授权类的同时由 80 的快照发现）。DBMUT_FILTER=题型 只跑这一组
M+=(
  ["题型：不限编码"]="ALTER TABLE platform.item DROP CONSTRAINT item_type_known;"
  ["题型：不许留空"]="ALTER TABLE platform.item DROP CONSTRAINT item_type_known, ADD CONSTRAINT item_type_known CHECK (item_type IS NOT NULL) NOT VALID;"
  ["题型：学习服务可改"]="GRANT UPDATE (item_type) ON platform.item TO starbuddy_learning;"
)

# 再练提示记录（0094，specs/t5-tutoring）：由 79zzj 发现（授权类的同时由 80 的快照发现）。DBMUT_FILTER=再练提示 只跑这一组
M+=(
  ["再练提示：不限等级"]="ALTER TABLE platform.practice_hint DROP CONSTRAINT practice_hint_level;"
  ["再练提示：学习服务可指定时间"]="GRANT INSERT (created_at) ON platform.practice_hint TO starbuddy_learning;"
  ["再练提示：学习服务可改等级"]="GRANT UPDATE (hint_level) ON platform.practice_hint TO starbuddy_learning;"
  ["再练提示：学习服务可改有没有给出"]="GRANT UPDATE (shown) ON platform.practice_hint TO starbuddy_learning;"
  ["再练提示：学习服务可删"]="GRANT DELETE ON platform.practice_hint TO starbuddy_learning;"
  ["再练提示：BFF 可读"]="GRANT SELECT ON platform.practice_hint TO starbuddy_bff;"
  ["再练提示：去掉删除封口"]="DROP TRIGGER erasure_fence ON platform.practice_hint;"
  ["再练提示：没进导出"]="UPDATE platform.personal_table_registry SET export_topic = NULL, export_columns = NULL WHERE relname = 'practice_hint';"
)

# 转介记录（0095，specs/t6-referral-record）：由 79zzk 发现（授权类的同时由 80 的快照发现）。DBMUT_FILTER=转介 只跑这一组
M+=(
  ["转介：同一入口可开多条"]="DROP INDEX platform.referral_notice_open_uq; CREATE UNIQUE INDEX referral_notice_open_uq ON platform.referral_notice (student_id, source) WHERE resolved_at IS NULL AND times > 9000;"
  ["转介：入口不限"]="ALTER TABLE platform.referral_notice DROP CONSTRAINT referral_source_known;"
  ["转介：结果不限"]="ALTER TABLE platform.referral_notice DROP CONSTRAINT referral_outcome_known;"
  ["转介：再触发不加次数"]="$(afr 'platform.record_referral(uuid, text)' "'least(n.times + 1, 9999)'" "'n.times'")"
  ["转介：学习服务可读"]="GRANT SELECT ON platform.referral_notice TO starbuddy_learning;"
  ["转介：BFF 可调汇总"]="GRANT EXECUTE ON FUNCTION platform.referral_overview() TO starbuddy_bff;"
  ["转介：汇总不核在职"]="$(afr 'platform.referral_overview()' "'PERFORM platform.review_current_staff();'" "''")"
  ["转介：不核跟进权限"]="$(afr 'platform.referral_current_follower()' "'IF NOT EXISTS'" "'IF false AND NOT EXISTS'")"
  ["转介：别的权限也算"]="$(afr 'platform.referral_current_follower()' "' AND p.permission = ''referral_followup'''" "''")"
  ["转介：列表给学生 ID"]="$(afr 'platform.referral_open_list()' "'platform.review_student_ref(x.student_id)'" "'x.student_id'")"
  ["转介：领取不记看过的人"]="$(afr 'platform.take_referral(uuid)' "'ELSE n.seen_by || v_me END'" "'ELSE n.seen_by END'")"
  ["转介：跟进完还能领取"]="$(afr 'platform.take_referral(uuid)' "' AND n.resolved_at IS NULL'" "''")"
  ["转介：不是领取人也能标记"]="$(afr 'platform.resolve_referral(uuid, text)' "'ELSIF r.taken_by IS DISTINCT FROM v_me'" "'ELSIF false'")"
  ["转介：跟进完还能改结果"]="$(afr 'platform.resolve_referral(uuid, text)' "' OR r.resolved_at IS NOT NULL'" "''")"
  ["转介：家长也导出"]="UPDATE platform.personal_table_registry SET export_audience = 'both' WHERE relname = 'referral_notice';"
  ["转介：去掉删除封口"]="DROP TRIGGER erasure_fence ON platform.referral_notice;"
  # 查看监护人手机号（0096，specs/referral-contact）：由 79zzl 发现
  ["转介：没领取也能看手机号"]="$(afr 'platform.referral_contact(uuid)' "' AND n.taken_by = v_me'" "''")"
  ["转介：跟进完还能看手机号"]="$(afr 'platform.referral_contact(uuid)' "'AND n.resolved_at IS NULL AND n.taken_by = v_me'" "'AND n.taken_by = v_me'")"
  ["转介：看手机号不核跟进权限"]="$(afr 'platform.referral_contact(uuid)' "'platform.referral_current_follower()'" "'platform.review_current_staff()'")"
  ["转介：看手机号不留记录"]="$(afr 'platform.referral_contact(uuid)' "' || jsonb_build_object(''by'', v_me, ''at'', now())'" "''")"
  ["转介：给已解除绑定的手机号"]="$(afr 'platform.referral_contact(uuid)' "' AND l.status = ''active'''" "''")"
  ["转介：给停用监护人的手机号"]="$(afr 'platform.referral_contact(uuid)' "' AND a.status = ''active'''" "''")"
  ["转介：BFF 可看手机号"]="GRANT EXECUTE ON FUNCTION platform.referral_contact(uuid) TO starbuddy_bff;"
  ["转介：审核台可直接读联系方式"]="GRANT SELECT ON platform.account_contact TO starbuddy_review;"
  # 保留期清理（0097、0098，specs/referral-retention）：由 79zzm 发现
  ["转介：保留期清理提前删"]="$(afr 'platform.retention_purge_referral_notice(timestamptz, integer)' "'180 days'" "'30 days'")"
  ["转介：保留期清理删没跟进完的"]="$(afr 'platform.retention_purge_referral_notice(timestamptz, integer)' "'WHERE x.resolved_at <'" "'WHERE coalesce(x.resolved_at, x.first_at) <'")"
  ["转介：保留期清理不分批"]="$(afr 'platform.retention_purge_referral_notice(timestamptz, integer)' "' LIMIT p_batch'" "''")"
  ["转介：单次记录提前删"]="$(afr 'platform.retention_purge_referral_notice(timestamptz, integer)' "'90 days'" "'30 days'")"
  ["转介：单次清理删够两次的"]="$(afr 'platform.retention_purge_referral_notice(timestamptz, integer)' "' AND x.times = 1'" "''")"
  ["转介：单次清理删有人领取的"]="$(afr 'platform.retention_purge_referral_notice(timestamptz, integer)' "' AND x.taken_by IS NULL'" "''")"
  ["转介：单次清理不看另一个入口"]="$(afr 'platform.retention_purge_referral_notice(timestamptz, integer)' "'o.id <> x.id'" "'false'")"
  ["转介：单次清理不加锁"]="$(afr 'platform.retention_purge_referral_notice(timestamptz, integer)' "' FOR UPDATE OF x SKIP LOCKED'" "''")"  # 由 race_sie.sh 的场景 S10 发现
  ["转介：保留期清理不核时钟"]="$(afr 'platform.retention_purge_referral_notice(timestamptz, integer)' "'PERFORM platform.retention_args_ok(p_now, p_batch);'" "''")"
)

# 并行执行（每个变异各起一个一次性 Postgres，互不影响）；DBMUT_JOBS 控制并发数，默认等于 CPU 核数
JOBS="${DBMUT_JOBS:-$(nproc 2>/dev/null || echo 2)}"
RES="$(mktemp -d "${TMPDIR:-/tmp}/starbuddy-dbmut.XXXXXX")"
trap 'rm -rf "$RES"' EXIT
# 攻击面变异：只跑 80（在渗透测试夹具上），而且第一条失败的必须是这里登记的断言（安全审查阻断 2）。
# 这样才能证明是 80 本身发现了变异，而不是 20–70 的逐表断言或快照先拦下。
# 除 KEEP_SNAPSHOT 里的以外，快照都按变异后的状态重新生成，不让快照先拦截。
declare -A EXPECT=(
  ["攻击面：考情库加学生键"]="攻击面：公共知识层与考情库（kge、policy）没有学生"
  ["攻击面：公共层加无外键的 uuid 列"]="攻击面：公共知识层与考情库的 uuid 列只能是"
  ["攻击面：公共层文本里写学生 ID"]="攻击面：公共知识层与考情库的文本与 jsonb 列里没有"
  ["攻击面：公共知识层加学生键"]="攻击面：公共知识层与考情库（kge、policy）没有学生"
  ["攻击面：公共知识层外键指向学生档案"]="攻击面：公共知识层与考情库的外键只指向"
  ["攻击面：新表不开 RLS"]="攻击面：每张表（含分区父表）都 ENABLE + FORCE RLS"
  ["攻击面：新表开了 RLS 却没有策略"]="攻击面：可见性矩阵——"
  ["攻击面：新分区授权给 BFF"]="攻击面：子分区对任何应用角色都没有权限"
  ["攻击面：SECURITY DEFINER 函数不固定 pg_temp"]="攻击面：每个 SECURITY DEFINER 函数"
  ["攻击面：计量函数对 PUBLIC 开放"]="攻击面：每个 SECURITY DEFINER 函数"
  ["攻击面：BFF 多了一条 USING (true) 策略"]="攻击面：可见性矩阵——"
  ["攻击面：BFF 能在 platform 上建对象"]="攻击面：应用角色在任何 schema"
  ["攻击面：默认授权给 BFF"]="攻击面：没有让新建对象自动授权"
  ["攻击面：维度表对 BFF 全开"]="攻击面：可见性矩阵——"
  ["攻击面：账号表对登录用户全开"]="攻击面：可见性矩阵——"
  ["攻击面：家庭表对登录用户全开"]="攻击面：可见性矩阵——"
  ["攻击面：可转授的授权"]="攻击面：授权快照"
  ["攻击面：应用角色带 BYPASSRLS"]="攻击面：应用角色没有危险属性"
  ["攻击面：登录角色同时继承定时任务与 BFF"]="攻击面：没有角色同时继承两个应用角色"
  ["攻击面：函数经 DETAIL 泄露学生是否存在"]="攻击面：函数越权矩阵——"
  ["攻击面：物化视图授权给 BFF"]="攻击面：物化视图与外部表"
  ["攻击面：insight 新函数对另一户返回数据"]="攻击面：函数越权矩阵——"
  ["攻击面：返回 NULL 的视图函数对另一户返回数据"]="攻击面：函数越权矩阵——"
  ["攻击面：新函数的学生参数换个名字躲过越权矩阵"]="攻击面：BFF 可执行的 SECURITY DEFINER 函数要么在函数越权矩阵里"
  ["攻击面：新函数删除个人层表"]="攻击面：除删除执行函数外，没有函数删除个人层清单里的表"
  ["攻击面：删除执行身份有成员"]="攻击面：starbuddy_eraser 没有任何成员"
  ["攻击面：周报不分受众"]="攻击面：可见性矩阵（按行）——"
  ["攻击面：家长看得到同一学生其他家长的绑定"]="攻击面：可见性矩阵（按行）——"
  ["攻击面：家长自述删除不看作者"]="攻击面：写矩阵——"
  ["攻击面：解除绑定不限本人"]="攻击面：写矩阵——"
  ["攻击面：复核队列认任何有效账号"]="攻击面：复核角色函数矩阵——"
  ["攻击面：签字发布认任何有效账号"]="攻击面：复核角色函数矩阵——"
  ["攻击面：删除执行接受未来时钟"]="攻击面：定时任务函数矩阵——"
  ["攻击面：抽检接受未来起点"]="攻击面：定时任务函数矩阵——"
  ["攻击面：调用记录留存删除接受未来时钟"]="攻击面：定时任务函数矩阵——"
  ["攻击面：分区续建接受未来时钟"]="攻击面：定时任务函数矩阵——"
  ["攻击面：保留期清理接受未来时钟"]="攻击面：定时任务函数矩阵——"
  ["攻击面：分区续建属主换成别的角色"]="攻击面：每个 SECURITY DEFINER 函数属主是 authz"
  ["攻击面：届别更正记录对 BFF 可读"]="攻击面：届别更正记录、staff 权限表、来源清单操作记录只有函数属主能写"
  ["攻击面：来源清单函数授给知识服务"]="攻击面：届别更正只授 BFF 与签字身份"
  ["攻击面：届别更正授给学习服务"]="攻击面：届别更正只授 BFF 与签字身份"
  ["攻击面：控制线归档表对 BFF 可读"]="攻击面：控制线旧值归档表只读"
  ["攻击面：客服更正不查 cohort_correction"]="攻击面：客服届别更正——"
  ["攻击面：来源清单下线不设锁等待上限"]="攻击面：来源清单的新增与下线有 5 秒锁等待上限"
  ["攻击面：清单取锁函数授给学习服务"]="攻击面：来源清单的新增与下线有 5 秒锁等待上限"
  ["攻击面：月度计划视图对 PUBLIC 开放"]="攻击面：每个 SECURITY DEFINER 函数"
  ["攻击面：月度计划写入函数不固定 pg_temp"]="攻击面：每个 SECURITY DEFINER 函数"
  ["攻击面：今日计划快照对 BFF 全开"]="攻击面：可见性矩阵——"
  ["攻击面：今日计划守卫不固定 pg_temp"]="攻击面：每个 SECURITY DEFINER 函数"
  ["攻击面：删除封口守卫不固定 pg_temp"]="攻击面：每个 SECURITY DEFINER 函数"
  ["攻击面：自述写入不固定 pg_temp"]="攻击面：每个 SECURITY DEFINER 函数"
  ["攻击面：自述删除不固定 pg_temp"]="攻击面：每个 SECURITY DEFINER 函数"
  ["攻击面：幂等清理不固定 pg_temp"]="攻击面：每个 SECURITY DEFINER 函数"
  ["攻击面：考试删除不固定 pg_temp"]="攻击面：每个 SECURITY DEFINER 函数"
  ["攻击面：考试范围读不固定 pg_temp"]="攻击面：每个 SECURITY DEFINER 函数"
)
declare -A KEEP_SNAPSHOT=(["攻击面：可转授的授权"]=1)
for name in "${!EXPECT[@]}"; do [ -n "${M[$name]+x}" ] || { echo "db-mutation: EXPECT 里的 $name 不是变异"; exit 1; }; done
for name in "${!M[@]}"; do
  case "$name" in 攻击面：*) [ -n "${EXPECT[$name]+x}" ] || { echo "db-mutation: 攻击面变异 $name 没有登记预期断言"; exit 1; } ;; esac
done

run_one() {  # $1 序号，$2 名字
  local out rc first
  if [ -n "${EXPECT[$2]+x}" ]; then
    out=$(DBTEST_ATTACK_ONLY=1 DBTEST_KEEP_SNAPSHOT="${KEEP_SNAPSHOT[$2]:-0}" DBTEST_MUTATION_SQL="${M[$2]}" bash "$HERE/run.sh" 2>&1); rc=$?
    first="$(printf '%s\n' "$out" | grep -m1 'FAIL' || true)"
    if [ $rc -ne 0 ] && [ $rc -ne 3 ] && [[ "$first" != *"FAIL: ${EXPECT[$2]}"* ]]; then
      rc=98; printf '%s\n' "${first:-$(printf '%s\n' "$out" | tail -3)}" > "$RES/why.$1"
    fi
  else
    out=$(DBTEST_MUTATION_SQL="${M[$2]}" bash "$HERE/run.sh" 2>&1); rc=$?
  fi
  if echo "$out" | grep -q '变异 SQL 执行失败'; then rc=97; fi
  printf '%s\t%s\t%s\n' "$rc" "$2" "$1" > "$RES/$1"
}
# DBMUT_FILTER=<前缀>：只跑名字以这个前缀开头的变异（本地调试用；make check 不设）
if [ -n "${DBMUT_FILTER:-}" ]; then
  for name in "${!M[@]}"; do [[ "$name" == "$DBMUT_FILTER"* ]] || unset "M[$name]"; done
fi
# DBMUT_SHARD=<k>/<n>：名字按字节序排序后，只跑第 k、k+n、k+2n…个变异（CI 分片用；k 取 1…n 的 n 个分片合起来正好覆盖全部）
SHARD_NOTE=""
if [ -n "${DBMUT_SHARD:-}" ]; then
  if ! [[ "$DBMUT_SHARD" =~ ^([1-9][0-9]*)/([1-9][0-9]*)$ ]] || [ "${BASH_REMATCH[1]}" -gt "${BASH_REMATCH[2]}" ]; then
    echo "db-mutation: 失败（DBMUT_SHARD 应为 k/n，且 1 ≤ k ≤ n，收到 $DBMUT_SHARD）"; exit 1
  fi
  shard_k="${BASH_REMATCH[1]}"; shard_n="${BASH_REMATCH[2]}"; j=0
  while IFS= read -r name; do
    [ $((j % shard_n)) -eq $((shard_k - 1)) ] || unset "M[$name]"
    j=$((j + 1))
  done < <(printf '%s\n' "${!M[@]}" | LC_ALL=C sort)
  SHARD_NOTE="分片 $DBMUT_SHARD，"
fi
# DBMUT_LIST=1：只列出本次会跑的变异名（核对分片覆盖用），不起数据库
if [ "${DBMUT_LIST:-}" = "1" ]; then printf '%s\n' "${!M[@]}" | LC_ALL=C sort; exit 0; fi
i=0
for name in "${!M[@]}"; do
  i=$((i + 1))
  while [ "$(jobs -rp | wc -l)" -ge "$JOBS" ]; do wait -n; done
  run_one "$i" "$name" &
done
wait
missed=0; total=0
while IFS=$'\t' read -r rc name idx; do
  total=$((total + 1))
  if [ "$rc" = "3" ]; then echo "db-mutation: 跳过（本机没有 Postgres）"; exit 3; fi
  if [ "$rc" = "0" ]; then echo "  漏检：$name"; missed=$((missed + 1)); fi
  if [ "$rc" = "97" ]; then echo "  变异本身写错：$name"; missed=$((missed + 1)); fi
  if [ "$rc" = "98" ]; then echo "  不是被预期的断言发现：$name（预期“${EXPECT[$name]}”，实际：$(cat "$RES/why.$idx")）"; missed=$((missed + 1)); fi
done < <(cat "$RES"/[0-9]*)
if [ "$total" -ne "${#M[@]}" ]; then echo "db-mutation: 失败（只收到 $total/${#M[@]} 个结果）"; exit 1; fi
if [ $missed -gt 0 ]; then echo "db-mutation: 失败，$missed/$total 个变异没有被发现"; exit 1; fi
echo "db-mutation: 通过（${SHARD_NOTE}$total 个变异全部被发现）"
