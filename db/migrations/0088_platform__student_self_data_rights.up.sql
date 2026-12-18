-- 0088 platform · 14 周岁以上学生本人的导出与删除（specs/b16-student-self-data-rights 第三节第 1 条；w13 B16 剩余）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、RLS 与权限、删除流程与冷静期、画像可见范围）。
-- 请以单事务执行（psql -1）。不在任何共享环境执行。
-- 依赖：0002（is_self_student、出生年月）、0029（会话、platform.auth_now）、0035（清单、删除请求、导出任务、删除执行）、
--       0074（insight.self_report_guardian_visible）、0079（近期登录）、0081（导出包暂存）、0083（删除执行的最新版本）。
--
-- 规格第六节六条 2026-12-18 按默认确认：
--   1. 年龄：按 student_profile.birth_year_month 算满 14 周岁（取当月最后一天，与 0059 同一算法，按北京时间、platform.auth_now()），
--      出生年月为空按不满 14；
--   2. 本人：学生会话（学生模式）就是本人；删除二次确认要求学生模式会话在窗口内签发——新函数 platform.auth_session_recent_handoff，
--      不改 0079 的 auth_session_recent_login（它只认家长经验证码登录，家长删除确认仍按它）；
--   3. 本人发起的删除申请只有本人能撤回，家长不能；
--   4. 家长经现有读策略能看到孩子本人发起的请求与状态（列 requested_by_kind 区分），看不到导出记录（导出任务表没有任何读策略）；
--   5、6. 开关与执行位置在 BFF 与手册。
-- 做法：
--   - 清单加 export_audience（both / guardian / student）：家长目标、家长观察、家长留言只给家长；其余两边都给。
--     导出构建函数在本事务里设 starbuddy.export_audience，清单的行过滤按它分受众：判断只导出对当前受众可见的；
--     学生自述对学生导出本人全部有效回答、对家长仍只导出已对家长生效的 5 项（0074）；
--   - 删除请求加 requested_by_kind（guardian / student），写入后不可改；撤回原因加 self（本人撤回）、account_inactive
--     （本人发起、执行时学生账号已停用或档案已删除）；
--   - 同一学生同时只有一条未结束的请求（0035 唯一索引）：本人与家长互相看不到、也操作不了对方发起的请求，所以对方已有未结束的请求时
--     返回冲突（check_violation），不返回对方那一条（与规格“返回那一条”的出入见 lessons）；家长之间维持现状（返回已有的那条）；
--   - 执行：本人发起的请求不核对家长绑定，核对学生账号仍有效、档案未删除；
--   - 导出包占用（0081）：本人导出的包由本人（满 14 周岁的学生）兑换。
-- 回滚见 0088 down：删掉新函数、新列与策略，恢复被替换的五个函数与约束。

-- ---------- 年龄与本人 ----------
-- 当前账号是这个学生本人，账号有效、档案未删除、满 14 周岁（出生年月为空按不满）
CREATE FUNCTION platform.student_self_rights_eligible(p_student uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$ SELECT p_student IS NOT NULL AND platform.is_self_student(p_student)
           AND EXISTS (SELECT 1 FROM platform.student_profile sp
                        WHERE sp.id = p_student AND sp.erased_at IS NULL AND sp.birth_year_month IS NOT NULL
                          AND (sp.birth_year_month + interval '1 month' - interval '1 day' + interval '14 years')::date
                              <= (platform.auth_now() AT TIME ZONE 'Asia/Shanghai')::date) $$;
COMMENT ON FUNCTION platform.student_self_rights_eligible(uuid) IS
  '本人数据权利（0088）：当前账号是该学生本人、账号有效、档案未删除、满 14 周岁（出生年月为空按不满）';

-- 当前学生账号的档案 ID（不论年龄；不是学生账号为空）
CREATE FUNCTION platform.own_student_id() RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$ SELECT sp.id FROM platform.student_profile sp JOIN platform.account a ON a.id = sp.account_id
         WHERE a.id = platform.current_account_id() AND a.kind = 'student' AND a.status = 'active' $$;

-- 学生模式会话在窗口内签发（本人删除的二次确认用；家长的近期登录仍是 0079 的 auth_session_recent_login）
CREATE FUNCTION platform.auth_session_recent_handoff(p_token text, p_window interval) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  v_now timestamptz := platform.auth_now();
  v_hash bytea := platform.auth_token_hash(p_token);
BEGIN
  IF p_window IS NULL OR p_window < interval '1 minute' OR p_window > interval '1 hour' THEN
    RAISE EXCEPTION 'invalid recent-handoff window' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_hash IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM platform.auth_session s JOIN platform.account a ON a.id = s.account_id
     WHERE s.token_hash = v_hash
       AND s.revoked_at IS NULL AND s.expires_at > v_now AND s.last_seen_at + s.idle_timeout > v_now
       AND a.status = 'active' AND s.origin = 'guardian_handoff' AND a.kind = 'student'
       AND s.created_at > v_now - p_window AND s.created_at <= v_now);
END $$;

-- ---------- 清单：导出受众 ----------
ALTER TABLE platform.personal_table_registry
  ADD COLUMN export_audience text NOT NULL DEFAULT 'both' CHECK (export_audience IN ('both', 'guardian', 'student'));
COMMENT ON COLUMN platform.personal_table_registry.export_audience IS
  '导出受众（0088）：both 家长与学生本人都导出；guardian 只给家长；student 只给学生本人。行过滤可读 starbuddy.export_audience';
UPDATE platform.personal_table_registry SET export_audience = 'guardian'
 WHERE (nspname, relname) IN (('insight', 'guardian_goal'), ('insight', 'guardian_report'), ('platform', 'guardian_report'));
-- 默认值只用于给已有行回填；以后新登记的表必须写明受众（不写就插不进），免得新的家长主题默认也给学生导出
ALTER TABLE platform.personal_table_registry ALTER COLUMN export_audience DROP DEFAULT;
UPDATE platform.personal_table_registry
   SET export_filter = 'current_setting(''starbuddy.export_audience'', true) = ANY (visibility)'
                       || ' AND status IN (''hypothesis'', ''established'', ''to_verify'') AND expires_at > now()'
                       || ' AND EXISTS (SELECT 1 FROM insight.claim_template t WHERE t.template_key = claim.template_key AND t.version = claim.template_version'
                       || ' AND t.status = ''approved'')'
 WHERE nspname = 'insight' AND relname = 'claim';
UPDATE platform.personal_table_registry
   SET export_filter = 'superseded_at IS NULL AND value IS NOT NULL AND (current_setting(''starbuddy.export_audience'', true) = ''student'''
                       || ' OR insight.self_report_guardian_visible(field_id, created_at))'
 WHERE nspname = 'insight' AND relname = 'self_report';

-- ---------- 导出：构建（内部，只由下面两个函数调用） ----------
CREATE FUNCTION platform.export_build(p_student uuid, p_audience text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  t platform.personal_table_registry;
  v_rows jsonb;
  v_topics jsonb := '{}';
  v_names text[] := '{}';
  v_total integer := 0;
  v_ref text;
  v_job uuid;
  v_expires timestamptz := now() + interval '24 hours';
BEGIN
  IF p_student IS NULL OR p_audience IS NULL OR p_audience NOT IN ('guardian', 'student') THEN
    RAISE EXCEPTION 'invalid export audience' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform.export_job:' || p_student::text, 0));
  IF (SELECT count(*) FROM platform.export_job j WHERE j.student_id = p_student AND j.created_at > now() - interval '24 hours') >= 10 THEN
    RAISE EXCEPTION '导出过于频繁' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  PERFORM set_config('starbuddy.export_audience', p_audience, true);
  FOR t IN SELECT * FROM platform.personal_table_registry
            WHERE export_topic IS NOT NULL AND export_audience IN ('both', p_audience) ORDER BY export_topic LOOP
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text), ''[]'') FROM (SELECT %s FROM %I.%I WHERE (%s) AND (%s)) x',
                   (SELECT string_agg(quote_ident(c), ', ') FROM unnest(t.export_columns) c),
                   t.nspname, t.relname, t.student_predicate, coalesce(t.export_filter, 'true'))
      USING p_student INTO v_rows;
    v_topics := v_topics || jsonb_build_object(t.export_topic, v_rows);
    v_names := v_names || t.export_topic;
    v_total := v_total + jsonb_array_length(v_rows);
  END LOOP;
  PERFORM set_config('starbuddy.export_audience', '', true);
  v_ref := 'dl_' || encode(platform.auth_random_bytes(32), 'hex');
  INSERT INTO platform.export_job (student_id, requested_by, status, download_ref_digest, expires_at, topics, row_count)
  VALUES (p_student, platform.current_account_id(), 'ready', sha256(convert_to(v_ref, 'UTF8')), v_expires, v_names, v_total)
  RETURNING id INTO v_job;
  RETURN jsonb_build_object('format', 'starbuddy-export@1', 'export_job_id', v_job, 'status', 'ready', 'download_ref', v_ref,
                            'expires_at', v_expires, 'student_id', p_student, 'generated_at', now(), 'topics', v_topics);
END $$;

-- 家长导出：口径不变（有效绑定家长；家长受众）
CREATE OR REPLACE FUNCTION platform.export_student_data(p_student uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
BEGIN
  IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN platform.export_build(p_student, 'guardian');
END $$;

-- 本人导出：身份只取自当前会话账号，不收学生 ID；不满 14 周岁、不是学生账号一律同一个错
CREATE FUNCTION platform.export_own_data() RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_student uuid := platform.own_student_id();
BEGIN
  IF NOT coalesce(platform.student_self_rights_eligible(v_student), false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN platform.export_build(v_student, 'student');
END $$;

-- ---------- 删除请求：发起人类型与撤回原因 ----------
ALTER TABLE platform.erasure_request
  ADD COLUMN requested_by_kind text NOT NULL DEFAULT 'guardian' CHECK (requested_by_kind IN ('guardian', 'student'));
COMMENT ON COLUMN platform.erasure_request.requested_by_kind IS
  '发起人类型（0088）：guardian 有效绑定家长发起；student 满 14 周岁的学生本人发起。写入后不可改';
ALTER TABLE platform.erasure_request DROP CONSTRAINT erasure_request_cancel_reason_check;
ALTER TABLE platform.erasure_request ADD CONSTRAINT erasure_request_cancel_reason_check
  CHECK (cancel_reason IN ('guardian', 'self', 'link_revoked', 'account_inactive', 'confirm_expired'));
ALTER TABLE platform.erasure_request DROP CONSTRAINT erasure_cancelled;
ALTER TABLE platform.erasure_request ADD CONSTRAINT erasure_cancelled
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL)
         AND ((cancelled_by IS NOT NULL) = (cancel_reason IS NOT NULL AND cancel_reason IN ('guardian', 'self')))
         AND (cancel_reason IS NULL OR cancel_reason NOT IN ('guardian', 'link_revoked') OR requested_by_kind = 'guardian')
         AND (cancel_reason IS NULL OR cancel_reason NOT IN ('self', 'account_inactive') OR requested_by_kind = 'student')
         AND (cancel_reason IS DISTINCT FROM 'self' OR cancelled_by = requested_by));

-- 守卫：发起人类型写入后不可改；写入时发起人与类型对得上（学生发起的必须是该学生本人的账号，家长发起的必须是家长账号）
CREATE OR REPLACE FUNCTION platform.erasure_request_guard() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, platform, pg_temp
  AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION '删除请求与回执不能删除' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'pending' THEN
      RAISE EXCEPTION '已结束的删除请求不能再修改' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.id, NEW.student_id, NEW.requested_by, NEW.requested_at, NEW.requested_by_kind)
         IS DISTINCT FROM (OLD.id, OLD.student_id, OLD.requested_by, OLD.requested_at, OLD.requested_by_kind)
       OR (OLD.confirmed_at IS NOT NULL AND (NEW.confirmed_at, NEW.cooling_off_until) IS DISTINCT FROM (OLD.confirmed_at, OLD.cooling_off_until)) THEN
      RAISE EXCEPTION '删除请求的学生、发起人与确认时间不能修改' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' AND NOT (
       (NEW.requested_by_kind = 'student'
        AND EXISTS (SELECT 1 FROM platform.student_profile sp WHERE sp.id = NEW.student_id AND sp.account_id = NEW.requested_by))
       OR (NEW.requested_by_kind = 'guardian'
           AND EXISTS (SELECT 1 FROM platform.account a WHERE a.id = NEW.requested_by AND a.kind = 'guardian'))) THEN
    RAISE EXCEPTION '删除请求的发起人与类型不符' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.receipt IS NOT NULL AND EXISTS (
       SELECT 1 FROM jsonb_object_keys(NEW.receipt) k
        WHERE NOT EXISTS (SELECT 1 FROM platform.personal_table_registry r WHERE r.nspname || '.' || r.relname = k)) THEN
    RAISE EXCEPTION '回执只能列清单里的表' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- ---------- 家长侧：本人发起的请求不能借用、不能撤回 ----------
CREATE OR REPLACE FUNCTION platform.request_erasure(p_student uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE r platform.erasure_request;
BEGIN
  IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM platform.student_profile s WHERE s.id = p_student AND s.erased_at IS NOT NULL) THEN
    RAISE EXCEPTION '该学生的数据已删除' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform.erasure_request:' || p_student::text, 0));
  SELECT * INTO r FROM platform.erasure_request x WHERE x.student_id = p_student AND x.status = 'pending';
  IF FOUND THEN
    IF r.requested_by_kind = 'student' THEN
      RAISE EXCEPTION '已有未结束的删除请求' USING ERRCODE = 'check_violation';
    END IF;
    RETURN r.id;
  END IF;
  IF (SELECT count(*) FROM platform.erasure_request x WHERE x.student_id = p_student AND x.requested_at > now() - interval '24 hours') >= 5 THEN
    RAISE EXCEPTION '删除请求过多' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  INSERT INTO platform.erasure_request (student_id, requested_by, requested_by_kind)
  VALUES (p_student, platform.current_account_id(), 'guardian')
  RETURNING id INTO r.id;
  RETURN r.id;
END $$;

CREATE OR REPLACE FUNCTION platform.cancel_erasure(p_request uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE r platform.erasure_request;
BEGIN
  SELECT * INTO r FROM platform.erasure_request x WHERE x.id = p_request FOR UPDATE;
  IF NOT FOUND OR r.requested_by_kind <> 'guardian' OR NOT platform.is_linked_guardian(r.student_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF r.status = 'executed' THEN
    RAISE EXCEPTION '删除已执行，不能撤回' USING ERRCODE = 'check_violation';
  END IF;
  IF r.status = 'cancelled' THEN
    RETURN;
  END IF;
  UPDATE platform.erasure_request
     SET status = 'cancelled', cancelled_at = now(), cancelled_by = platform.current_account_id(), cancel_reason = 'guardian'
   WHERE id = p_request;
END $$;

-- ---------- 本人侧：发起、二次确认、撤回 ----------
-- 发起：满 14 周岁的学生本人；已有本人未结束的请求时返回它（幂等）；家长已有未结束的请求时冲突；同一学生 24 小时内最多 5 次（与家长合计）
CREATE FUNCTION platform.request_own_erasure() RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  v_student uuid := platform.own_student_id();
  r platform.erasure_request;
BEGIN
  IF NOT coalesce(platform.student_self_rights_eligible(v_student), false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform.erasure_request:' || v_student::text, 0));
  SELECT * INTO r FROM platform.erasure_request x WHERE x.student_id = v_student AND x.status = 'pending';
  IF FOUND THEN
    IF r.requested_by_kind = 'student' AND r.requested_by = platform.current_account_id() THEN
      RETURN r.id;
    END IF;
    RAISE EXCEPTION '已有未结束的删除请求' USING ERRCODE = 'check_violation';
  END IF;
  IF (SELECT count(*) FROM platform.erasure_request x WHERE x.student_id = v_student AND x.requested_at > now() - interval '24 hours') >= 5 THEN
    RAISE EXCEPTION '删除请求过多' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  INSERT INTO platform.erasure_request (student_id, requested_by, requested_by_kind)
  VALUES (v_student, platform.current_account_id(), 'student')
  RETURNING id INTO r.id;
  RETURN r.id;
END $$;

-- 二次确认：只有本人（仍满足本人条件），发起后 24 小时内；确认后冷静期 7 天。近期学生模式由 BFF 经 auth_session_recent_handoff 核对。
-- 请求不存在、不是本人发起一律报同一个错
CREATE FUNCTION platform.confirm_own_erasure(p_request uuid) RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE r platform.erasure_request;
BEGIN
  SELECT * INTO r FROM platform.erasure_request x WHERE x.id = p_request FOR UPDATE;
  IF NOT FOUND OR r.requested_by_kind <> 'student' OR r.requested_by IS DISTINCT FROM platform.current_account_id()
     OR NOT coalesce(platform.student_self_rights_eligible(r.student_id), false) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF r.status <> 'pending' THEN
    RAISE EXCEPTION '删除请求已结束' USING ERRCODE = 'check_violation';
  END IF;
  IF r.confirmed_at IS NOT NULL THEN
    RETURN r.cooling_off_until;
  END IF;
  IF r.requested_at < now() - interval '24 hours' THEN
    RAISE EXCEPTION '确认已超时，请重新发起' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE platform.erasure_request SET confirmed_at = now(), cooling_off_until = now() + interval '7 days' WHERE id = p_request
  RETURNING cooling_off_until INTO r.cooling_off_until;
  RETURN r.cooling_off_until;
END $$;

-- 撤回：只有本人，执行前都能撤回；已撤回的再撤回是幂等的。撤回不再核对年龄（本人随时可以撤回自己的申请）
CREATE FUNCTION platform.cancel_own_erasure(p_request uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE r platform.erasure_request;
BEGIN
  SELECT * INTO r FROM platform.erasure_request x WHERE x.id = p_request FOR UPDATE;
  IF NOT FOUND OR r.requested_by_kind <> 'student' OR r.requested_by IS DISTINCT FROM platform.current_account_id()
     OR NOT platform.is_self_student(r.student_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF r.status = 'executed' THEN
    RAISE EXCEPTION '删除已执行，不能撤回' USING ERRCODE = 'check_violation';
  END IF;
  IF r.status = 'cancelled' THEN
    RETURN;
  END IF;
  UPDATE platform.erasure_request
     SET status = 'cancelled', cancelled_at = now(), cancelled_by = platform.current_account_id(), cancel_reason = 'self'
   WHERE id = p_request;
END $$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['platform.student_self_rights_eligible(uuid)', 'platform.own_student_id()',
                           'platform.auth_session_recent_handoff(text, interval)', 'platform.export_build(uuid, text)',
                           'platform.export_own_data()', 'platform.request_own_erasure()', 'platform.confirm_own_erasure(uuid)',
                           'platform.cancel_own_erasure(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO starbuddy_authz', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
-- export_build、own_student_id 只供上面的函数内部调用（属主 authz 自己执行），不授任何应用角色
GRANT EXECUTE ON FUNCTION platform.student_self_rights_eligible(uuid), platform.auth_session_recent_handoff(text, interval),
  platform.export_own_data(), platform.request_own_erasure(), platform.confirm_own_erasure(uuid), platform.cancel_own_erasure(uuid)
  TO starbuddy_bff;

-- ---------- 执行到期的删除：本人发起的不核对家长绑定 ----------
CREATE OR REPLACE FUNCTION platform.execute_due_erasures(p_now timestamptz) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  r platform.erasure_request;
  t platform.personal_table_registry;
  v_n integer := 0;
  v_count bigint;
  v_receipt jsonb;
  v_account uuid;
  v_lock text;
BEGIN
  IF p_now IS NULL OR p_now > now() OR p_now < now() - interval '1 day' THEN
    RAISE EXCEPTION 'p_now must be within the last day and not in the future' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- 今日计划快照保留期（0055）：plan_date ≤ 北京时间今天 − 保留天数的行到期删除（不写回执：不是删除请求）。
  -- 放在子事务里、锁等待最多 2 秒：清理失败（锁等待超时等）只回滚这一步、发一条警告，不影响下面到期删除请求的执行；
  -- 锁等待上限只在这一步内有效（子事务结束时恢复原值，出错回滚时自动恢复）
  BEGIN
    v_lock := current_setting('lock_timeout');
    PERFORM set_config('lock_timeout', '2s', true);
    DELETE FROM platform.today_plan_item
     WHERE plan_date <= (p_now AT TIME ZONE 'Asia/Shanghai')::date - platform.today_plan_retention_days();
    PERFORM set_config('lock_timeout', v_lock, true);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'today_plan_item 保留期清理失败（%），本次跳过', SQLSTATE;
  END;
  UPDATE platform.erasure_request SET status = 'cancelled', cancelled_at = p_now, cancel_reason = 'confirm_expired'
   WHERE status = 'pending' AND confirmed_at IS NULL AND requested_at < p_now - interval '24 hours';
  FOR r IN SELECT * FROM platform.erasure_request x
            WHERE x.status = 'pending' AND x.confirmed_at IS NOT NULL AND x.cooling_off_until <= p_now
            ORDER BY x.cooling_off_until, x.id FOR UPDATE SKIP LOCKED LOOP
    -- 家长发起：发起人仍是有效绑定家长；本人发起（0088）：学生账号仍有效、档案未删除（不核对家长绑定）
    IF r.requested_by_kind = 'guardian' AND NOT EXISTS (
         SELECT 1 FROM platform.guardian_student_link l JOIN platform.account a ON a.id = l.guardian_account_id
          WHERE l.student_id = r.student_id AND l.guardian_account_id = r.requested_by AND l.status = 'active'
            AND a.kind = 'guardian' AND a.status = 'active') THEN
      UPDATE platform.erasure_request SET status = 'cancelled', cancelled_at = p_now, cancel_reason = 'link_revoked' WHERE id = r.id;
      CONTINUE;
    END IF;
    IF r.requested_by_kind = 'student' AND NOT EXISTS (
         SELECT 1 FROM platform.student_profile sp JOIN platform.account a ON a.id = sp.account_id
          WHERE sp.id = r.student_id AND sp.account_id = r.requested_by AND sp.erased_at IS NULL
            AND a.kind = 'student' AND a.status = 'active') THEN
      UPDATE platform.erasure_request SET status = 'cancelled', cancelled_at = p_now, cancel_reason = 'account_inactive' WHERE id = r.id;
      CONTINUE;
    END IF;
    SELECT s.account_id INTO v_account FROM platform.student_profile s WHERE s.id = r.student_id FOR UPDATE;
    PERFORM set_config('starbuddy.erasure_student', r.student_id::text, true);
    v_receipt := '{}';
    FOR t IN SELECT * FROM platform.personal_table_registry WHERE strategy = 'delete' ORDER BY delete_order LOOP
      EXECUTE format('SELECT count(*) FROM %I.%I WHERE %s', t.nspname, t.relname, t.student_predicate) USING r.student_id INTO v_count;
      v_receipt := v_receipt || jsonb_build_object(t.nspname || '.' || t.relname, v_count);
    END LOOP;
    FOR t IN SELECT * FROM platform.personal_table_registry WHERE strategy = 'delete' ORDER BY delete_order LOOP
      EXECUTE format('DELETE FROM %I.%I WHERE %s', t.nspname, t.relname, t.student_predicate) USING r.student_id;
    END LOOP;
    FOR t IN SELECT * FROM platform.personal_table_registry WHERE strategy = 'delete' ORDER BY delete_order LOOP
      EXECUTE format('SELECT count(*) FROM %I.%I WHERE %s', t.nspname, t.relname, t.student_predicate) USING r.student_id INTO v_count;
      IF v_count <> 0 THEN
        RAISE EXCEPTION '删除后 %.% 仍有 % 行', t.nspname, t.relname, v_count USING ERRCODE = 'internal_error';
      END IF;
    END LOOP;
    -- 试用领取（0083，B16）：行按家庭保留（防重复领取），只把被删学生的键置空；外键的 ON DELETE SET NULL 不会触发（档案行不删）
    UPDATE platform.trial_claim SET student_id = NULL WHERE student_id = r.student_id;
    UPDATE platform.account SET status = 'disabled' WHERE id = v_account;
    UPDATE platform.student_profile SET erased_at = p_now WHERE id = r.student_id;
    PERFORM set_config('starbuddy.erasure_student', '', true);
    UPDATE platform.erasure_request
       SET status = 'executed', executed_at = p_now, receipt = v_receipt,
           scopes = (SELECT array_agg(DISTINCT g.erase_scope ORDER BY g.erase_scope) FROM platform.personal_table_registry g WHERE g.strategy = 'delete')
     WHERE id = r.id;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $$;

-- ---------- 导出包占用（0081）：本人导出的包由本人兑换 ----------
CREATE OR REPLACE FUNCTION platform.export_package_claim(p_ref text, p_job uuid, p_student uuid)
  RETURNS TABLE (body bytea, attempt integer, claim_seq integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  e platform.export_package;
BEGIN
  IF p_ref IS NULL OR p_ref !~ '^dl_[0-9a-f]{64}$' OR p_job IS NULL OR p_student IS NULL THEN
    RETURN;
  END IF;
  SELECT * INTO e FROM platform.export_package x WHERE x.download_ref_digest = sha256(convert_to(p_ref, 'UTF8')) FOR UPDATE;
  IF NOT FOUND OR e.export_job_id <> p_job OR e.student_id <> p_student OR e.account_id IS DISTINCT FROM platform.current_account_id() THEN
    RETURN;  -- 别的账号、任务、学生拿同一凭据：不兑换，也不消耗次数
  END IF;
  -- 仍是有效绑定家长或满 14 周岁的学生本人（0088）；学生未删除、没有已确认或已执行的删除请求（解绑与删除确认时触发器已清掉，这里再核一次）
  IF NOT (platform.is_linked_guardian(p_student) OR coalesce(platform.student_self_rights_eligible(p_student), false))
     OR EXISTS (SELECT 1 FROM platform.student_profile s WHERE s.id = p_student AND s.erased_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM platform.erasure_request r
                 WHERE r.student_id = p_student AND (r.status = 'executed' OR (r.status = 'pending' AND r.confirmed_at IS NOT NULL))) THEN
    RETURN;
  END IF;
  IF e.expires_at <= now() THEN
    PERFORM platform.export_package_drop(e.download_ref_digest);
    RETURN;
  END IF;
  IF e.claim_until IS NOT NULL AND e.claim_until > now() THEN
    RETURN;  -- 正被占用
  END IF;
  IF e.attempts >= 3 THEN
    PERFORM platform.export_package_drop(e.download_ref_digest);  -- 最后一次占用超时也没写完：作废
    RETURN;
  END IF;
  UPDATE platform.export_package x
     SET attempts = x.attempts + 1, claim_seq = x.claim_seq + 1, claim_until = now() + interval '2 minutes'
   WHERE x.download_ref_digest = e.download_ref_digest
  RETURNING x.body, x.attempts::integer, x.claim_seq INTO body, attempt, claim_seq;
  RETURN NEXT;
END $$;

-- ---------- 读：家长看得到本人发起的（现有策略已覆盖，加列）；本人只读自己发起的 ----------
GRANT SELECT (requested_by_kind) ON platform.erasure_request TO starbuddy_bff;
CREATE POLICY erasure_request_self_read ON platform.erasure_request FOR SELECT TO starbuddy_bff
  USING (requested_by_kind = 'student' AND requested_by = platform.current_account_id() AND platform.is_self_student(student_id));
