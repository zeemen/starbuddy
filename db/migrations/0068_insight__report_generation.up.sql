-- 学生自述与家长观察的代号与过期版本拒绝（specs/sie-deletion-generation 第 2 步 PR 2b，第 1、2 条）。草稿，待人在副本演练后执行。
--
-- 要解决的问题（第 1 步 lessons 记下的“过期覆盖”）：
--   两个写入函数是“旧行标记作废、再插新行”，谁后提交谁赢。两台设备、或刷新前后两次提交，拿着旧页面提交的一方会悄悄盖掉更新的答案。
--
-- 做法：
--   1. 代号 generation：每个（学生、字段）的学生自述，每个（学生、家长账号、字段）的家长观察，各自从 1 起单调递增；
--      每次写入加一。家长侧按每位家长单独计（2026-12-09 用户确认），与“各位家长各自作废自己的旧值”一致，两位家长不会互相冲突。
--      已有的行按创建时间（同一时刻按 id）回填 1、2、3……
--   2. 写入必须带上读到的代号（p_expected_generation，还没写过是 0）。在同一把字段级咨询锁里取该键的最大代号，对不上就
--      55000 STALE_GENERATION（BFF 回 409），不写入。取“最大代号”而不是“当前行的代号”：第 3 步逐条删除会留一条不带值的
--      删除代行（墓碑），删除之后读到的代号要包含它，拿着删除前代号的旧页面就不能把删掉的值写回来。
--   3. 建档视图（insight.onboarding_view）多一个 generations：调用者自己那一方各字段的最大代号（field_id → 代号），没写过的字段不出现。
--      reports 的形状不变。
--   4. 墓碑与逐条删除不在本迁移（随第 3 步，2026-12-09 用户确认）。档案整体删除后的写入由 0067 的删除封口拒绝，本迁移不重复。
--
-- 函数签名是破坏性改动：三参数版本删掉，唯一调用方 BFF（services/bff/src/onboarding/query.ts）在同一个 PR 里改成四参数。
-- 请以单事务执行（psql -1）。

-- ---------- 一、代号列与回填 ----------
-- 两张表有 0022 的只追加守卫 guard_fact_update（除 superseded_at 外任何列都不能改），回填期间在本事务里临时停用，回填完立即恢复。
-- 守卫按 to_jsonb 比较全部列，恢复后 generation 同样不能改。ALTER TABLE 持 ACCESS EXCLUSIVE 锁，回填期间没有并发写入。
ALTER TABLE insight.self_report ADD COLUMN generation integer;
ALTER TABLE insight.self_report DISABLE TRIGGER guard_fact_update;
UPDATE insight.self_report r SET generation = g.n
  FROM (SELECT id, row_number() OVER (PARTITION BY student_id, field_id ORDER BY created_at, id) AS n FROM insight.self_report) g
 WHERE g.id = r.id;
ALTER TABLE insight.self_report ENABLE TRIGGER guard_fact_update;
ALTER TABLE insight.self_report ALTER COLUMN generation SET NOT NULL,
  ADD CONSTRAINT self_report_generation CHECK (generation >= 1);
CREATE UNIQUE INDEX self_report_generation_key ON insight.self_report (student_id, field_id, generation);
COMMENT ON COLUMN insight.self_report.generation IS
  '代号（0068）：每个（学生、字段）从 1 起，每次写入加一；写入须带上读到的最大代号，对不上 55000 STALE_GENERATION';

ALTER TABLE insight.guardian_report ADD COLUMN generation integer;
ALTER TABLE insight.guardian_report DISABLE TRIGGER guard_fact_update;
UPDATE insight.guardian_report r SET generation = g.n
  FROM (SELECT id, row_number() OVER (PARTITION BY student_id, guardian_account_id, field_id ORDER BY created_at, id) AS n
          FROM insight.guardian_report) g
 WHERE g.id = r.id;
ALTER TABLE insight.guardian_report ENABLE TRIGGER guard_fact_update;
ALTER TABLE insight.guardian_report ALTER COLUMN generation SET NOT NULL,
  ADD CONSTRAINT guardian_report_generation CHECK (generation >= 1);
CREATE UNIQUE INDEX guardian_report_generation_key ON insight.guardian_report (student_id, guardian_account_id, field_id, generation);
COMMENT ON COLUMN insight.guardian_report.generation IS
  '代号（0068）：每个（学生、家长账号、字段）从 1 起，每次写入加一；各位家长各计各的；写入须带上读到的最大代号，对不上 55000 STALE_GENERATION';

-- ---------- 二、写入函数：换成带代号的四参数版本 ----------
DROP FUNCTION insight.submit_self_report(uuid, text, jsonb);
DROP FUNCTION insight.submit_guardian_report(uuid, text, jsonb);

CREATE FUNCTION insight.submit_self_report(p_student uuid, p_field text, p_value jsonb, p_expected_generation integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  v_id uuid;
  v_gen integer;
BEGIN
  IF p_student IS NULL OR NOT platform.is_self_student(p_student) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM insight.report_field WHERE field_id = p_field AND respondent = 'self')
     OR p_value IS NULL OR NOT insight.valid_report_value(p_field, p_value)
     OR p_expected_generation IS NULL OR p_expected_generation < 0 THEN
    RAISE EXCEPTION '字段或取值不合要求' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('insight.self_report:' || p_student::text || ':' || p_field, 0));
  SELECT coalesce(max(r.generation), 0) INTO v_gen FROM insight.self_report r WHERE r.student_id = p_student AND r.field_id = p_field;
  IF v_gen <> p_expected_generation THEN
    RAISE EXCEPTION 'STALE_GENERATION' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  UPDATE insight.self_report SET superseded_at = now() WHERE student_id = p_student AND field_id = p_field AND superseded_at IS NULL;
  INSERT INTO insight.self_report (student_id, field_id, value, respondent_account_id, generation)
  VALUES (p_student, p_field, p_value, platform.current_account_id(), v_gen + 1) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION insight.submit_guardian_report(p_student uuid, p_field text, p_value jsonb, p_expected_generation integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  v_id uuid;
  v_gen integer;
  v_me uuid := platform.current_account_id();
BEGIN
  IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM insight.report_field WHERE field_id = p_field AND respondent = 'guardian')
     OR p_value IS NULL OR NOT insight.valid_report_value(p_field, p_value)
     OR p_expected_generation IS NULL OR p_expected_generation < 0 THEN
    RAISE EXCEPTION '字段或取值不合要求' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('insight.guardian_report:' || p_student::text || ':' || v_me::text || ':' || p_field, 0));
  SELECT coalesce(max(r.generation), 0) INTO v_gen FROM insight.guardian_report r
   WHERE r.student_id = p_student AND r.guardian_account_id = v_me AND r.field_id = p_field;
  IF v_gen <> p_expected_generation THEN
    RAISE EXCEPTION 'STALE_GENERATION' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  UPDATE insight.guardian_report SET superseded_at = now()
   WHERE student_id = p_student AND guardian_account_id = v_me AND field_id = p_field AND superseded_at IS NULL;
  INSERT INTO insight.guardian_report (student_id, guardian_account_id, field_id, value, generation)
  VALUES (p_student, v_me, p_field, p_value, v_gen + 1) RETURNING id INTO v_id;
  RETURN v_id;
END $$;

ALTER FUNCTION insight.submit_self_report(uuid, text, jsonb, integer) OWNER TO starbuddy_authz;
ALTER FUNCTION insight.submit_guardian_report(uuid, text, jsonb, integer) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION insight.submit_self_report(uuid, text, jsonb, integer), insight.submit_guardian_report(uuid, text, jsonb, integer)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION insight.submit_self_report(uuid, text, jsonb, integer), insight.submit_guardian_report(uuid, text, jsonb, integer)
  TO starbuddy_bff;
COMMENT ON FUNCTION insight.submit_self_report(uuid, text, jsonb, integer) IS
  '学生自述写入（0022，0068 加代号）：只有学生本人；p_expected_generation 是读到的最大代号（没写过为 0），对不上 55000 STALE_GENERATION';
COMMENT ON FUNCTION insight.submit_guardian_report(uuid, text, jsonb, integer) IS
  '家长观察写入（0022，0068 加代号）：只有已绑定家长，各位家长各计各的代号；p_expected_generation 是读到的最大代号（没写过为 0），对不上 55000 STALE_GENERATION';

-- ---------- 三、建档视图：多出 generations ----------
-- 其余与 0034 相同
CREATE OR REPLACE FUNCTION insight.onboarding_view(p_student uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  v_role text := insight.onboarding_role(p_student);
  v_me uuid := platform.current_account_id();
BEGIN
  IF v_role IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN jsonb_build_object(
    'role', v_role,
    'reports', CASE v_role
      WHEN 'self' THEN (SELECT coalesce(jsonb_object_agg(r.field_id, r.value), '{}') FROM insight.self_report r
                         WHERE r.student_id = p_student AND r.superseded_at IS NULL)
      ELSE (SELECT coalesce(jsonb_object_agg(r.field_id, r.value), '{}') FROM insight.guardian_report r
             WHERE r.student_id = p_student AND r.guardian_account_id = v_me AND r.superseded_at IS NULL) END,
    'generations', CASE v_role
      WHEN 'self' THEN (SELECT coalesce(jsonb_object_agg(g.field_id, g.n), '{}')
                          FROM (SELECT r.field_id, max(r.generation) AS n FROM insight.self_report r
                                 WHERE r.student_id = p_student GROUP BY r.field_id) g)
      ELSE (SELECT coalesce(jsonb_object_agg(g.field_id, g.n), '{}')
              FROM (SELECT r.field_id, max(r.generation) AS n FROM insight.guardian_report r
                     WHERE r.student_id = p_student AND r.guardian_account_id = v_me GROUP BY r.field_id) g) END,
    'exams', (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                'id', e.id, 'subject', e.subject, 'exam_type', e.exam_type, 'exam_date', e.exam_date,
                'full_score', e.full_score, 'raw_score', e.raw_score, 'scope_note', e.scope_note, 'entered_by_role', e.entered_by_role,
                'rank_band', CASE WHEN v_role = 'guardian' THEN e.rank_band END,
                'difficulty_note', CASE WHEN v_role = 'guardian' THEN e.difficulty_note END)) ORDER BY e.exam_date DESC, e.created_at DESC), '[]')
               FROM insight.exam_record e
              WHERE e.student_id = p_student AND e.superseded_at IS NULL AND e.raw_score IS NOT NULL
                AND (v_role = 'guardian' OR e.entered_by_account_id = v_me)),
    'textbooks', (SELECT coalesce(jsonb_object_agg(t.subject, t.textbook_version), '{}') FROM platform.student_subject_textbook t
                   WHERE t.student_id = p_student AND t.updated_by = v_me),
    'progress', (SELECT coalesce(jsonb_agg(jsonb_build_object('step', p.step, 'status', p.status) ORDER BY p.at, p.id), '[]')
                   FROM insight.onboarding_progress p WHERE p.student_id = p_student AND p.respondent_account_id = v_me));
END $$;
