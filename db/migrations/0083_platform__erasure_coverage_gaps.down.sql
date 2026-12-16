-- 0083 回滚：删除执行函数恢复 0055 的写法（去掉置空 trial_claim）；清单去掉 auth_otp_challenge、trial_claim 理由恢复原文；
-- 收回 eraser 新增的授权；删除 staff 七表的守卫触发器与触发器函数。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：已执行的删除里被置空的 trial_claim.student_id 不会恢复（被删学生的 ID 本来就不该留）。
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

DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'auth_otp_challenge';
REVOKE SELECT (phone_e164) ON platform.account_contact FROM starbuddy_eraser;
REVOKE SELECT (phone_digest), DELETE ON platform.auth_otp_challenge FROM starbuddy_eraser;

UPDATE platform.personal_table_registry
   SET exempt_reason = '试用领取记录按家庭防重复领取，只含时间；档案删除时学生键置空（0015）'
 WHERE nspname = 'platform' AND relname = 'trial_claim';
REVOKE SELECT (student_id), UPDATE (student_id) ON platform.trial_claim FROM starbuddy_eraser;

DROP TRIGGER guard_staff_account ON platform.staff_session;
DROP TRIGGER guard_staff_account ON platform.content_signoff;
DROP TRIGGER guard_staff_account ON platform.map_change_signoff;
DROP TRIGGER guard_staff_account ON platform.tag_candidate_signoff;
DROP TRIGGER guard_staff_account ON platform.release_record;
DROP TRIGGER guard_staff_account ON platform.policy_signoff;
DROP TRIGGER guard_staff_account ON platform.policy_source_domain_change;
DROP FUNCTION platform.guard_staff_account();
