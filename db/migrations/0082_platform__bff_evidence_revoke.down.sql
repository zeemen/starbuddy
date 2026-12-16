-- 0082 回滚：恢复 BFF 对 6 张表的 SELECT 与 0004、0005 的读策略（原样）。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：回滚后已绑定家长的 BFF 会话重新能读孩子的全部作答原文、转写、错因与判分（B17 原问题）。
GRANT SELECT ON platform.evidence_event, platform.attempt, platform.skill_observation, platform.error_attribution,
  platform.grade_result, platform.grade_dimension TO starbuddy_bff;

CREATE POLICY evidence_read ON platform.evidence_event FOR SELECT TO starbuddy_bff
  USING (platform.can_read_student(student_id));
CREATE POLICY attempt_read ON platform.attempt FOR SELECT TO starbuddy_bff
  USING (platform.can_read_student(student_id));
CREATE POLICY obs_read ON platform.skill_observation FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));
CREATE POLICY attr_read ON platform.error_attribution FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));
CREATE POLICY grade_read ON platform.grade_result FOR SELECT TO starbuddy_bff USING (platform.can_read_student(student_id));
CREATE POLICY dim_read ON platform.grade_dimension FOR SELECT TO starbuddy_bff
  USING (EXISTS (SELECT 1 FROM platform.grade_result g
                 WHERE g.id = grade_result_id AND platform.can_read_student(g.student_id)));
