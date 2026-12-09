-- 0069：建档答案逐条删除（specs/sie-deletion-generation 第二节第 3 步 3a，2026-12-09 用户经菜单确认口径）
--
-- 问题：0022 的 guard_fact_update 拒绝删除自述与家长观察，只放行 0035 的整档删除；学生和家长都没办法删掉一条答过的题。
-- 做法：
--   1. 两个删除函数，只授给 BFF：
--      - insight.delete_self_report：只有学生本人，删自己的自述；
--      - insight.delete_guardian_report：只有已绑定家长，删自己写的观察（不能删另一位家长的）。
--      家长不能删孩子的自述：现状家长读不到孩子任何自述，读与删字典里家长可见的 5 项另起任务（扩大可见范围，必停）。
--   2. 删除带 p_expected_generation（与 0068 写入同一把字段锁、同一口径），对不上 55000 STALE_GENERATION；
--      当前没有值（从没写过，或已经删过）报 P0002 NOTHING_TO_DELETE。
--   3. 该键的历史行全部物理删除，只留一条不带值的墓碑（value 为空，代号 = 旧代号 + 1，created_at 即删除时间），
--      墓碑挡住旧值复活：之后再写要带墓碑的代号（规格第七节第 2 条默认）。
--   4. 守卫放行删除只认两种情况：0035 的整档删除；本迁移的删除函数——当前角色是 starbuddy_authz（删除函数的属主）
--      且本事务里设了 starbuddy.report_delete = 表名:学生[:家长]:字段（只有删除函数会设，删完立刻清空）。
--      BFF 等应用角色没有这两张表的 DELETE 权限，设了这个参数也删不了。
--   5. 建档视图的 reports 不再列出墓碑；generations 照常含墓碑的代号，删完还能接着写。
-- 读这两张表的只有建档视图（洞察、学习服务有 SELECT 策略但代码里没有读，2026-12-09 核对），墓碑不影响别处。

-- ---------- 一、墓碑：value 可以为空 ----------
ALTER TABLE insight.self_report ALTER COLUMN value DROP NOT NULL,
  DROP CONSTRAINT self_report_value,
  ADD CONSTRAINT self_report_value CHECK (value IS NULL OR insight.valid_report_value(field_id, value));
ALTER TABLE insight.guardian_report ALTER COLUMN value DROP NOT NULL,
  DROP CONSTRAINT guardian_report_value,
  ADD CONSTRAINT guardian_report_value CHECK (value IS NULL OR insight.valid_report_value(field_id, value));
COMMENT ON COLUMN insight.self_report.value IS '答案；为空表示墓碑（0069 逐条删除后留下的一行，只记代号与删除时间）';
COMMENT ON COLUMN insight.guardian_report.value IS '答案；为空表示墓碑（0069 逐条删除后留下的一行，只记代号与删除时间）';

GRANT DELETE ON insight.self_report, insight.guardian_report TO starbuddy_authz;

-- ---------- 二、守卫：多放行逐条删除 ----------
-- 其余与 0035 相同。exam_record 也挂这个守卫，它没有 field_id，所以按表名分开判断（plpgsql 的条件不会短路，分层写）。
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

-- ---------- 三、删除函数 ----------
CREATE FUNCTION insight.delete_self_report(p_student uuid, p_field text, p_expected_generation integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  v_gen integer;
BEGIN
  IF p_student IS NULL OR NOT platform.is_self_student(p_student) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM insight.report_field WHERE field_id = p_field AND respondent = 'self')
     OR p_expected_generation IS NULL OR p_expected_generation < 0 THEN
    RAISE EXCEPTION '字段或代号不合要求' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('insight.self_report:' || p_student::text || ':' || p_field, 0));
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
  INSERT INTO insight.self_report (student_id, field_id, value, respondent_account_id, generation)
  VALUES (p_student, p_field, NULL, platform.current_account_id(), v_gen + 1);
  RETURN v_gen + 1;
END $$;

CREATE FUNCTION insight.delete_guardian_report(p_student uuid, p_field text, p_expected_generation integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE
  v_gen integer;
  v_me uuid := platform.current_account_id();
BEGIN
  IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM insight.report_field WHERE field_id = p_field AND respondent = 'guardian')
     OR p_expected_generation IS NULL OR p_expected_generation < 0 THEN
    RAISE EXCEPTION '字段或代号不合要求' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('insight.guardian_report:' || p_student::text || ':' || v_me::text || ':' || p_field, 0));
  SELECT coalesce(max(r.generation), 0) INTO v_gen FROM insight.guardian_report r
   WHERE r.student_id = p_student AND r.guardian_account_id = v_me AND r.field_id = p_field;
  IF v_gen <> p_expected_generation THEN
    RAISE EXCEPTION 'STALE_GENERATION' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM insight.guardian_report r WHERE r.student_id = p_student AND r.guardian_account_id = v_me
                    AND r.field_id = p_field AND r.superseded_at IS NULL AND r.value IS NOT NULL) THEN
    RAISE EXCEPTION 'NOTHING_TO_DELETE' USING ERRCODE = 'no_data_found';
  END IF;
  PERFORM set_config('starbuddy.report_delete', 'guardian_report:' || p_student::text || ':' || v_me::text || ':' || p_field, true);
  DELETE FROM insight.guardian_report WHERE student_id = p_student AND guardian_account_id = v_me AND field_id = p_field;
  PERFORM set_config('starbuddy.report_delete', '', true);
  INSERT INTO insight.guardian_report (student_id, guardian_account_id, field_id, value, generation)
  VALUES (p_student, v_me, p_field, NULL, v_gen + 1);
  RETURN v_gen + 1;
END $$;

ALTER FUNCTION insight.delete_self_report(uuid, text, integer) OWNER TO starbuddy_authz;
ALTER FUNCTION insight.delete_guardian_report(uuid, text, integer) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION insight.delete_self_report(uuid, text, integer), insight.delete_guardian_report(uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION insight.delete_self_report(uuid, text, integer), insight.delete_guardian_report(uuid, text, integer) TO starbuddy_bff;
COMMENT ON FUNCTION insight.delete_self_report(uuid, text, integer) IS
  '学生删自己的一条自述（0069）：代号对不上 55000 STALE_GENERATION，没有当前值 P0002 NOTHING_TO_DELETE；历史全删，只留墓碑，返回墓碑代号';
COMMENT ON FUNCTION insight.delete_guardian_report(uuid, text, integer) IS
  '家长删自己写的一条观察（0069）：只删本人的，口径同 delete_self_report；返回墓碑代号';

-- ---------- 四、建档视图：reports 不列墓碑 ----------
-- 其余与 0068 相同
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
                         WHERE r.student_id = p_student AND r.superseded_at IS NULL AND r.value IS NOT NULL)
      ELSE (SELECT coalesce(jsonb_object_agg(r.field_id, r.value), '{}') FROM insight.guardian_report r
             WHERE r.student_id = p_student AND r.guardian_account_id = v_me AND r.superseded_at IS NULL AND r.value IS NOT NULL) END,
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
