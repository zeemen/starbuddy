-- 0088 回滚：删掉本人导出与本人删除（specs/b16-student-self-data-rights），恢复被替换的函数与约束。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 已有学生本人发起的删除请求时中止（回滚后列与撤回原因都不复存在，这些请求会失去发起人类型），由人处理后再执行。
-- 恢复的函数体与 0035（导出、发起、撤回、守卫）、0081（导出包占用）、0083（删除执行）执行后的定义逐字相同，属主与授权不变。

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM platform.erasure_request WHERE requested_by_kind = 'student') THEN
    RAISE EXCEPTION '0088 回滚中止：已有学生本人发起的删除请求，请先由人处理';
  END IF;
END $$;

DROP POLICY erasure_request_self_read ON platform.erasure_request;
REVOKE SELECT (requested_by_kind) ON platform.erasure_request FROM starbuddy_bff;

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
  -- 仍是有效绑定家长；学生未删除、没有已确认或已执行的删除请求（解绑与删除确认时触发器已清掉，这里再核一次）
  IF NOT platform.is_linked_guardian(p_student)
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

CREATE OR REPLACE FUNCTION platform.execute_due_erasures(p_now timestamp with time zone)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'platform', 'pg_temp'
AS $function$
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
    IF NOT EXISTS (SELECT 1 FROM platform.guardian_student_link l JOIN platform.account a ON a.id = l.guardian_account_id
                    WHERE l.student_id = r.student_id AND l.guardian_account_id = r.requested_by AND l.status = 'active'
                      AND a.kind = 'guardian' AND a.status = 'active') THEN
      UPDATE platform.erasure_request SET status = 'cancelled', cancelled_at = p_now, cancel_reason = 'link_revoked' WHERE id = r.id;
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
END $function$;

CREATE OR REPLACE FUNCTION platform.cancel_erasure(p_request uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'platform', 'pg_temp'
AS $function$
DECLARE r platform.erasure_request;
BEGIN
  SELECT * INTO r FROM platform.erasure_request x WHERE x.id = p_request FOR UPDATE;
  IF NOT FOUND OR NOT platform.is_linked_guardian(r.student_id) THEN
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
END $function$;

CREATE OR REPLACE FUNCTION platform.request_erasure(p_student uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'platform', 'pg_temp'
AS $function$
DECLARE v_id uuid;
BEGIN
  IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF EXISTS (SELECT 1 FROM platform.student_profile s WHERE s.id = p_student AND s.erased_at IS NOT NULL) THEN
    RAISE EXCEPTION '该学生的数据已删除' USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform.erasure_request:' || p_student::text, 0));
  SELECT r.id INTO v_id FROM platform.erasure_request r WHERE r.student_id = p_student AND r.status = 'pending';
  IF FOUND THEN
    RETURN v_id;
  END IF;
  IF (SELECT count(*) FROM platform.erasure_request r WHERE r.student_id = p_student AND r.requested_at > now() - interval '24 hours') >= 5 THEN
    RAISE EXCEPTION '删除请求过多' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  INSERT INTO platform.erasure_request (student_id, requested_by) VALUES (p_student, platform.current_account_id())
  RETURNING id INTO v_id;
  RETURN v_id;
END $function$;

CREATE OR REPLACE FUNCTION platform.erasure_request_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'platform', 'pg_temp'
AS $function$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION '删除请求与回执不能删除' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status <> 'pending' THEN
      RAISE EXCEPTION '已结束的删除请求不能再修改' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.id, NEW.student_id, NEW.requested_by, NEW.requested_at) IS DISTINCT FROM (OLD.id, OLD.student_id, OLD.requested_by, OLD.requested_at)
       OR (OLD.confirmed_at IS NOT NULL AND (NEW.confirmed_at, NEW.cooling_off_until) IS DISTINCT FROM (OLD.confirmed_at, OLD.cooling_off_until)) THEN
      RAISE EXCEPTION '删除请求的学生、发起人与确认时间不能修改' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.receipt IS NOT NULL AND EXISTS (
       SELECT 1 FROM jsonb_object_keys(NEW.receipt) k
        WHERE NOT EXISTS (SELECT 1 FROM platform.personal_table_registry r WHERE r.nspname || '.' || r.relname = k)) THEN
    RAISE EXCEPTION '回执只能列清单里的表' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION platform.export_student_data(p_student uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'platform', 'pg_temp'
AS $function$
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
  IF p_student IS NULL OR NOT platform.is_linked_guardian(p_student) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('platform.export_job:' || p_student::text, 0));
  IF (SELECT count(*) FROM platform.export_job j WHERE j.student_id = p_student AND j.created_at > now() - interval '24 hours') >= 10 THEN
    RAISE EXCEPTION '导出过于频繁' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  FOR t IN SELECT * FROM platform.personal_table_registry WHERE export_topic IS NOT NULL ORDER BY export_topic LOOP
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text), ''[]'') FROM (SELECT %s FROM %I.%I WHERE (%s) AND (%s)) x',
                   (SELECT string_agg(quote_ident(c), ', ') FROM unnest(t.export_columns) c),
                   t.nspname, t.relname, t.student_predicate, coalesce(t.export_filter, 'true'))
      USING p_student INTO v_rows;
    v_topics := v_topics || jsonb_build_object(t.export_topic, v_rows);
    v_names := v_names || t.export_topic;
    v_total := v_total + jsonb_array_length(v_rows);
  END LOOP;
  v_ref := 'dl_' || encode(platform.auth_random_bytes(32), 'hex');
  INSERT INTO platform.export_job (student_id, requested_by, status, download_ref_digest, expires_at, topics, row_count)
  VALUES (p_student, platform.current_account_id(), 'ready', sha256(convert_to(v_ref, 'UTF8')), v_expires, v_names, v_total)
  RETURNING id INTO v_job;
  RETURN jsonb_build_object('format', 'starbuddy-export@1', 'export_job_id', v_job, 'status', 'ready', 'download_ref', v_ref,
                            'expires_at', v_expires, 'student_id', p_student, 'generated_at', now(), 'topics', v_topics);
END $function$;

DROP FUNCTION platform.cancel_own_erasure(uuid);
DROP FUNCTION platform.confirm_own_erasure(uuid);
DROP FUNCTION platform.request_own_erasure();
DROP FUNCTION platform.export_own_data();
DROP FUNCTION platform.export_build(uuid, text);
DROP FUNCTION platform.auth_session_recent_handoff(text, interval);
DROP FUNCTION platform.own_student_id();
DROP FUNCTION platform.student_self_rights_eligible(uuid);

ALTER TABLE platform.erasure_request DROP CONSTRAINT erasure_cancelled;
ALTER TABLE platform.erasure_request ADD CONSTRAINT erasure_cancelled
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL AND cancel_reason IS NOT NULL)
         AND (cancelled_by IS NULL OR cancel_reason = 'guardian')
         AND (cancel_reason <> 'guardian' OR cancelled_by IS NOT NULL));
ALTER TABLE platform.erasure_request DROP CONSTRAINT erasure_request_cancel_reason_check;
ALTER TABLE platform.erasure_request ADD CONSTRAINT erasure_request_cancel_reason_check
  CHECK (cancel_reason IN ('guardian', 'link_revoked', 'confirm_expired'));
ALTER TABLE platform.erasure_request DROP COLUMN requested_by_kind;

UPDATE platform.personal_table_registry
   SET export_filter = '''guardian'' = ANY (visibility) AND status IN (''hypothesis'', ''established'', ''to_verify'') AND expires_at > now()'
                       || ' AND EXISTS (SELECT 1 FROM insight.claim_template t WHERE t.template_key = claim.template_key AND t.version = claim.template_version'
                       || ' AND t.status = ''approved'')'
 WHERE nspname = 'insight' AND relname = 'claim';
UPDATE platform.personal_table_registry
   SET export_filter = 'superseded_at IS NULL AND value IS NOT NULL AND insight.self_report_guardian_visible(field_id, created_at)'
 WHERE nspname = 'insight' AND relname = 'self_report';
ALTER TABLE platform.personal_table_registry DROP COLUMN export_audience;
