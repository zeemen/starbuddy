-- 0092 insight · 月度计划读时复核门槛（specs/monthly-plan-gate-recheck；family-goals-monthly-plan lessons 待人确认第 7 条）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移）。请以单事务执行（psql -1）。不在任何共享环境执行。
-- 依赖：0054（月度计划快照与两个视图函数）。排在 0091 之后。
--
-- 问题：0054 的读时复核（insight.monthly_live_claim）只核判断状态、到期、模板、可见范围与来源，不核门槛。
-- “知识掌握”判断的支持条件是“门槛不低于判断时的门槛”，门槛升到“迁移”时判断只被修订（value.gate = transfer）、不撤回，
-- 于是本月计划仍把这个知识点当“待点亮”给学生与家长看。上月点亮同理：门槛退回“迁移”以下时判断会被撤回，读时已核；
-- 门槛一项作为防御一并核对。
-- 不按判断版本核（周报的做法）：学生每次练习都会修订判断（新证据、置信度），计划有效期是整月，按版本核会让句子月中消失
-- （spec 第一节）。
-- 做法：
--   - 新函数 insight.monthly_live_node(学生, 快照条目, 门槛集合)：判断属于该学生、对象是该节点、学科相同、门槛在集合里；
--     条目带 cognitive_level（优先知识点）时另要求层次相同。判断 ID 不合法返回 false。门槛集合与写入守卫（0054）逐字一致；
--   - insight.monthly_live_student_plan：优先知识点另要求门槛低于“迁移”（学生视图与家长视图都经它）；
--   - insight.monthly_plan_guardian_view：上月点亮另要求门槛在“迁移”或“保持”；分差不变；
--   - 两个函数 CREATE OR REPLACE，签名、属性、属主、授权与注释不变；不改表、守卫与已有数据，不读 claim_history 与 input_refs。
-- 回滚见 0092 down。

-- 读时再核门槛：判断仍属于该学生、对象是该节点（学科、节点 ID 相同）、门槛在给定集合里；条目带层次时层次也相同
CREATE FUNCTION insight.monthly_live_node(p_student uuid, p_entry jsonb, p_gates text[]) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog, insight, pg_temp
  AS $$ SELECT CASE WHEN p_entry ->> 'claim_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
           EXISTS (SELECT 1 FROM insight.claim c
                    WHERE c.id = (p_entry ->> 'claim_id')::uuid AND c.student_id = p_student AND c.target_type = 'node'
                      AND c.target_id = p_entry ->> 'node_id' AND c.subject::text = p_entry ->> 'subject'
                      AND c.value ->> 'gate' = ANY (p_gates)
                      AND (p_entry -> 'cognitive_level' IS NULL OR c.value ->> 'level' = p_entry ->> 'cognitive_level'))
           ELSE false END $$;
REVOKE EXECUTE ON FUNCTION insight.monthly_live_node(uuid, jsonb, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION insight.monthly_live_node(uuid, jsonb, text[]) TO starbuddy_authz;

-- 学习计划按受众过滤优先知识点：0054 的读时复核之外，门槛仍低于“迁移”、层次一致
CREATE OR REPLACE FUNCTION insight.monthly_live_student_plan(p_plan jsonb, p_student uuid, p_audience text) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog, insight, pg_temp
  AS $$ SELECT p_plan || jsonb_build_object('priority_nodes',
           (SELECT coalesce(jsonb_agg(e ORDER BY o), '[]'::jsonb) FROM jsonb_array_elements(p_plan -> 'priority_nodes') WITH ORDINALITY x(e, o)
             WHERE insight.monthly_live_claim(p_student, e ->> 'claim_id', e ->> 'template_key', (e ->> 'template_version')::integer, p_audience)
               AND insight.monthly_live_node(p_student, e, ARRAY['unseen', 'understand', 'execute', 'stable']))) $$;

-- 家长视图：上月点亮另核门槛仍在“迁移”或“保持”；其余逐字同 0054
CREATE OR REPLACE FUNCTION insight.monthly_plan_guardian_view(p_student uuid, p_month date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  m insight.monthly_plan;
  v_me uuid := platform.current_account_id();
BEGIN
  IF p_student IS NULL OR p_month IS NULL OR NOT platform.is_linked_guardian(p_student) THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM platform.student_profile s WHERE s.id = p_student AND s.erased_at IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  SELECT * INTO m FROM insight.monthly_plan x WHERE x.student_id = p_student AND x.month = p_month;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'month', m.month, 'generated_at', m.generated_at, 'config_version', m.config_version, 'template_version', m.template_version,
    'student_plan', insight.monthly_live_student_plan(m.student_plan, p_student, 'guardian'),
    'guardian_notes', m.guardian_notes,
    'review', jsonb_build_object(
      'last_month', CASE WHEN jsonb_typeof(m.review -> 'last_month') = 'object' THEN
                      (m.review -> 'last_month') || jsonb_build_object('lit',
                        (SELECT coalesce(jsonb_agg(e ORDER BY o), '[]'::jsonb)
                           FROM jsonb_array_elements(m.review #> '{last_month,lit}') WITH ORDINALITY x(e, o)
                          WHERE insight.monthly_live_claim(p_student, e ->> 'claim_id', e ->> 'template_key', (e ->> 'template_version')::integer,
                                                           'guardian')
                            AND insight.monthly_live_node(p_student, e, ARRAY['transfer', 'retain'])))
                    END,
      'score_gaps', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                       'subject', e ->> 'subject', 'exam_type', r.exam_type, 'exam_date', r.exam_date,
                                       'gap_band', insight.monthly_gap_band(ts.target - r.raw_score),
                                       'claim_id', e ->> 'claim_id', 'template_key', e ->> 'template_key',
                                       'template_version', (e ->> 'template_version')::integer, 'copy_key', e ->> 'copy_key') ORDER BY o), '[]'::jsonb)
                       FROM jsonb_array_elements(m.review -> 'score_gaps') WITH ORDINALITY x(e, o)
                       JOIN insight.exam_record r ON r.id = (e ->> 'exam_record_id')::uuid AND r.student_id = p_student
                                                 AND r.superseded_at IS NULL AND r.raw_score IS NOT NULL
                       JOIN insight.guardian_goal g ON g.id = (e ->> 'goal_id')::uuid AND g.student_id = p_student
                                                   AND g.guardian_account_id = v_me AND g.superseded_at IS NULL
                       CROSS JOIN LATERAL (SELECT (t ->> 'target_score')::numeric AS target FROM jsonb_array_elements(g.target_scores) t
                                            WHERE t ->> 'subject' = e ->> 'subject' AND (t ->> 'full_score')::numeric = r.full_score
                                            LIMIT 1) ts
                      WHERE insight.monthly_live_claim(p_student, e ->> 'claim_id', e ->> 'template_key', (e ->> 'template_version')::integer,
                                                       'guardian'))));
END $$;
