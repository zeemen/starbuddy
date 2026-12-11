-- 0074：家长读、导出、逐条删孩子的 5 项自述（specs/sie-guardian-item-deletion 第二节第 1 条、第七节第 1 与 6 条、第十节；
-- 2026-12-11 用户经菜单确认）
--
-- 字段字典里有 5 项学生自述标“家长可见”（outer.g1 的可用时间、设备、校外补习三项的自述版；through.g9 的重点学科、近期目标），
-- 库里家长却一项也读不到（0022），导出包也没有（0035）。本迁移按第十节的三处做法补上读、导出、逐条删：
--   1. 名单 insight.guardian_visible_self_field：这 5 个字段，每项带生效时间 visible_since。
--      孩子以前是在“你填的答案家长看不到”的提示下填的，只有填写时间不早于生效时间的当前回答对家长可见（第十节第 1 条）。
--      本迁移把生效时间留空（不生效）：家长读不到、导不出、删不了任何一条；PR 5 改学生端提示时，另起一个只设生效时间的迁移，
--      与提示同一次上线。名单与字典由 check_field_dictionary.py 第 10 条核对（字典里 storage 指向自述、visibility 含 guardian 的字段）。
--   2. 读取 insight.child_self_reports(学生)：只给有效绑定家长（规则 5，按 guardian_student_link），只授 BFF；
--      只回名单内、已生效、当前有值的回答（值、代号、填写时间）；其余自述（含 middle.g6 三项）照旧读不到。不开放自述表的整表读。
--   3. 逐条删：insight.delete_self_report 加家长分支，只限名单内、对家长可见的当前回答；名单外的字段家长照旧 42501（0069），
--      名单内但家长看不到的回答一律 P0002（与没有值同一个回答，不透露填没填、代号是多少）。删法与 0069 相同：历史全删，留一条墓碑；墓碑的填写人记删除它的家长（第十节第 3 条）。
--      学生本人照样能删、能重填（墓碑之后带新代号）。
--   4. 导出：自述表加导出主题 child_self_reports，只导名单内、已生效、当前有值的回答（字段、值、填写时间；第十节第 2 条），
--      不导历史与墓碑，不导填写人账号。
-- 不改建档视图：学生端照旧只看自己的；家长端读孩子回答走第 2 条的函数（BFF 与前端在 PR 5）。

-- ---------- 一、名单 ----------
CREATE TABLE insight.guardian_visible_self_field (
  field_id       text PRIMARY KEY,
  respondent     text NOT NULL DEFAULT 'self' CHECK (respondent = 'self'),
  visible_since  timestamptz,
  FOREIGN KEY (field_id, respondent) REFERENCES insight.report_field (field_id, respondent)
);
ALTER TABLE insight.guardian_visible_self_field ENABLE ROW LEVEL SECURITY;
ALTER TABLE insight.guardian_visible_self_field FORCE ROW LEVEL SECURITY;
REVOKE ALL ON insight.guardian_visible_self_field FROM PUBLIC;
GRANT SELECT ON insight.guardian_visible_self_field TO starbuddy_authz;
INSERT INTO insight.guardian_visible_self_field (field_id) VALUES
  ('outer.g1.weekly_available_time'), ('outer.g1.devices'), ('outer.g1.tutoring'),
  ('through.g9.focus_subject'), ('through.g9.near_term_goal');
COMMENT ON TABLE insight.guardian_visible_self_field IS
  '对有效绑定家长可见的学生自述字段（0074）：只由迁移写；visible_since 为空不生效，填写时间早于它的回答家长看不到（孩子当时被告知家长看不到）';

-- 一条自述（字段、填写时间）对家长是否可见。只在属主函数与导出里用，不授任何应用角色
CREATE FUNCTION insight.self_report_guardian_visible(p_field text, p_created_at timestamptz) RETURNS boolean
  LANGUAGE sql STABLE SET search_path = pg_catalog
  AS $$
    SELECT EXISTS (SELECT 1 FROM insight.guardian_visible_self_field v
                    WHERE v.field_id = p_field AND v.visible_since IS NOT NULL AND p_created_at >= v.visible_since)
  $$;
ALTER FUNCTION insight.self_report_guardian_visible(text, timestamptz) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION insight.self_report_guardian_visible(text, timestamptz) FROM PUBLIC;

-- ---------- 二、家长读取 ----------
CREATE FUNCTION insight.child_self_reports(p_student uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
BEGIN
  IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN (SELECT coalesce(jsonb_object_agg(r.field_id, jsonb_build_object(
                   'value', r.value, 'generation', r.generation, 'answered_at', r.created_at)), '{}')
            FROM insight.self_report r
           WHERE r.student_id = p_student AND r.superseded_at IS NULL AND r.value IS NOT NULL
             AND insight.self_report_guardian_visible(r.field_id, r.created_at));
END $$;
ALTER FUNCTION insight.child_self_reports(uuid) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION insight.child_self_reports(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION insight.child_self_reports(uuid) TO starbuddy_bff;
COMMENT ON FUNCTION insight.child_self_reports(uuid) IS
  '有效绑定家长读孩子对名单内自述字段的当前回答（0074）：只回已生效、填写时间不早于生效时间、当前有值的；字段 → {value, generation, answered_at}';

-- ---------- 三、逐条删：家长分支 ----------
-- 其余与 0069 相同
CREATE OR REPLACE FUNCTION insight.delete_self_report(p_student uuid, p_field text, p_expected_generation integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  v_gen integer;
  v_guardian boolean;
BEGIN
  IF p_student IS NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF platform.is_self_student(p_student) THEN
    v_guardian := false;
  ELSIF platform.is_linked_guardian(p_student)
        AND EXISTS (SELECT 1 FROM insight.guardian_visible_self_field WHERE field_id = p_field) THEN
    v_guardian := true;  -- 名单外的字段（含 middle.g6 三项）家长仍无权删，与 0069 同一个 42501
  ELSE
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM insight.report_field WHERE field_id = p_field AND respondent = 'self')
     OR p_expected_generation IS NULL OR p_expected_generation < 0 THEN
    RAISE EXCEPTION '字段或代号不合要求' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('insight.self_report:' || p_student::text || ':' || p_field, 0));
  -- 家长：先看有没有对家长可见的当前回答，再核代号——看不到的回答不透露代号（与没有值同一个回答）
  IF v_guardian AND NOT EXISTS (SELECT 1 FROM insight.self_report r WHERE r.student_id = p_student AND r.field_id = p_field
                                   AND r.superseded_at IS NULL AND r.value IS NOT NULL
                                   AND insight.self_report_guardian_visible(r.field_id, r.created_at)) THEN
    RAISE EXCEPTION 'NOTHING_TO_DELETE' USING ERRCODE = 'no_data_found';
  END IF;
  SELECT coalesce(max(r.generation), 0) INTO v_gen FROM insight.self_report r WHERE r.student_id = p_student AND r.field_id = p_field;
  IF v_gen <> p_expected_generation THEN
    RAISE EXCEPTION 'STALE_GENERATION' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM insight.self_report r WHERE r.student_id = p_student AND r.field_id = p_field
                    AND r.superseded_at IS NULL AND r.value IS NOT NULL) THEN
    RAISE EXCEPTION 'NOTHING_TO_DELETE' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM set_config('starbuddy.report_delete', 'self_report:' || p_student::text || ':' || p_field, true);
  DELETE FROM insight.self_report WHERE student_id = p_student AND field_id = p_field;
  PERFORM set_config('starbuddy.report_delete', '', true);
  -- 墓碑的填写人：学生删的记学生，家长删的记删除它的家长（第十节第 3 条）
  INSERT INTO insight.self_report (student_id, field_id, value, respondent_account_id, generation)
  VALUES (p_student, p_field, NULL, platform.current_account_id(), v_gen + 1);
  RETURN v_gen + 1;
END $$;
COMMENT ON FUNCTION insight.delete_self_report(uuid, text, integer) IS
  '删一条学生自述（0069；0074 起有效绑定家长也能删名单内、对家长可见的当前回答，看不到的一律 P0002）：代号对不上 55000 STALE_GENERATION，'
  '没有当前值 P0002 NOTHING_TO_DELETE；历史全删，只留墓碑（填写人记删除者），返回墓碑代号';

-- ---------- 四、导出 ----------
UPDATE platform.personal_table_registry
   SET export_topic = 'child_self_reports',
       export_columns = ARRAY['field_id', 'value', 'created_at'],
       export_filter = 'superseded_at IS NULL AND value IS NOT NULL AND insight.self_report_guardian_visible(field_id, created_at)'
 WHERE nspname = 'insight' AND relname = 'self_report';

COMMENT ON TABLE insight.self_report IS
  '学生自述（0022，SIE-01）：只由学生本人经 insight.submit_self_report 写入；家长只经 insight.child_self_reports 读名单内已生效的当前回答（0074），'
  '其余读不到原文';
