-- 0082：收回 BFF 对原始证据与推断判分 6 张表的读权限（specs/b17-guardian-evidence-scope；第五节六条按默认，2026-12-16 用户确认）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、RLS 与权限）。请以单事务执行（psql -1）。
-- 依赖 0004（evidence_event、attempt）、0005（skill_observation、error_attribution、grade_result、grade_dimension）。
--
-- 问题（w13 B17，安全审查 S2）：这 6 张表给 BFF 授了表级 SELECT，RLS 按 can_read_student 放行，
-- 已绑定家长的 BFF 会话在库层能读孩子的全部作答原文与转写（含诊断作答与过程原文）、错因与能力观测（模型推断）、判分。
-- 核对（2026-12-16，main f58e883）：BFF 代码没有任何 SQL 读这 6 张表；导出（0035）也不含它们。读权限没有用途。
--
-- 做法：收回 BFF 的 SELECT，删掉 6 条 BFF 读策略。学生本人会话与家长会话用同一个库角色，一并收回（第五节第 3 条）。
-- 不动：学习服务（*_service）、洞察服务（*_insight_read，0028）、审核台的专用函数（0023、0065、0066，SECURITY DEFINER）、
--       mastery_estimate（星图在用）、diagnosis_session / diagnosis_step（学生本人只读的列级授权）。
-- 以后要给家长或学生看某类证据，另起只返回白名单字段、引用判断账本的库函数（规则 11），不放开表。

DROP POLICY evidence_read ON platform.evidence_event;
DROP POLICY attempt_read ON platform.attempt;
DROP POLICY obs_read ON platform.skill_observation;
DROP POLICY attr_read ON platform.error_attribution;
DROP POLICY dim_read ON platform.grade_dimension;
DROP POLICY grade_read ON platform.grade_result;

REVOKE SELECT ON platform.evidence_event, platform.attempt, platform.skill_observation, platform.error_attribution,
  platform.grade_result, platform.grade_dimension FROM starbuddy_bff;

-- 自检：BFF 对这 6 张表没有任何表级或列级 SELECT，也没有任何策略
DO $$
DECLARE
  v_rel regclass;
BEGIN
  FOREACH v_rel IN ARRAY ARRAY['platform.evidence_event', 'platform.attempt', 'platform.skill_observation',
                               'platform.error_attribution', 'platform.grade_result', 'platform.grade_dimension']::regclass[] LOOP
    IF has_table_privilege('starbuddy_bff', v_rel, 'SELECT') OR has_any_column_privilege('starbuddy_bff', v_rel, 'SELECT') THEN
      RAISE EXCEPTION '0082 自检：BFF 仍能读 %', v_rel;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = v_rel
                 AND 'starbuddy_bff'::regrole = ANY (p.polroles)) THEN
      RAISE EXCEPTION '0082 自检：% 仍有给 BFF 的策略', v_rel;
    END IF;
  END LOOP;
END $$;
