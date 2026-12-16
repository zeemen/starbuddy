-- 0083：删除覆盖的已知缺口（specs/b16-erasure-coverage-gaps；第五节六条按默认，2026-12-16 用户确认）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、权限、删除执行）。请以单事务执行（psql -1）。
-- 依赖 0015（trial_claim）、0018 / 0020 / 0024 / 0039 / 0040 / 0048（staff 七表）、0029（auth_otp_challenge）、
--      0035（个人层表清单、删除执行身份 starbuddy_eraser）、0055（platform.execute_due_erasures 的最新定义）。
--
-- 一、staff 七表加库层守卫：清单把它们以“只含教研账号”豁免，但此前只有 staff_credential（0020）与 staff_permission（0048）
--     有触发器守卫，其余七张只靠属主 authz 的函数核对；误写入的学生账号行在删除时会按豁免留下。
--     共用一个触发器函数，参数传账号列名；只追加的六张（已拒绝 UPDATE / DELETE）只挂 INSERT，staff_session 挂 INSERT 与 UPDATE OF account_id。
--     迁移开头核对存量：任一行指向非 staff 账号就中止，由人处理后再执行。
-- 二、trial_claim：清单豁免理由原写“档案删除时学生键置空（0015）”，但删除执行不删档案行，外键的 SET NULL 从不触发。
--     改为删除执行时显式置空（行按家庭保留，防止删了孩子再领一次试用）；理由随之改写；仍是 exempt。
-- 三、auth_otp_challenge 进清单（delete）：phone_digest 是库里算的 sha256(手机号)，按被删学生账号的手机号匹配；
--     排在 account_contact（71）之前，否则号码先删了就算不出摘要。家里共用号码时会顺带删掉家长正在用的验证码（最长 15 分钟，重发即可）。
--     auth_rate_counter 的键是 BFF 用密钥算的 HMAC，库里没法按学生找到，不进清单，靠 0063 的留存清理兜底（窗口开始后 2 天）。

-- ---------- 一、staff 七表守卫 ----------
DO $$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(DISTINCT x.tbl, '、' ORDER BY x.tbl) INTO v_bad
    FROM (SELECT 'staff_session' AS tbl, account_id AS acct FROM platform.staff_session
          UNION ALL SELECT 'content_signoff', account_id FROM platform.content_signoff
          UNION ALL SELECT 'map_change_signoff', account_id FROM platform.map_change_signoff
          UNION ALL SELECT 'tag_candidate_signoff', account_id FROM platform.tag_candidate_signoff
          UNION ALL SELECT 'release_record', signer FROM platform.release_record
          UNION ALL SELECT 'policy_signoff', account_id FROM platform.policy_signoff
          UNION ALL SELECT 'policy_source_domain_change', actor_account_id FROM platform.policy_source_domain_change) x
    JOIN platform.account a ON a.id = x.acct
   WHERE a.kind <> 'staff';
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '0083 中止：这些表里有非 staff 账号的行，请先处理：%', v_bad USING ERRCODE = 'check_violation';
  END IF;
END $$;

CREATE FUNCTION platform.guard_staff_account() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, platform, pg_temp
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM platform.account a WHERE a.id = (to_jsonb(NEW) ->> TG_ARGV[0])::uuid AND a.kind = 'staff') THEN
    RAISE EXCEPTION '%.% 只收 staff 账号（%）', TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_ARGV[0] USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION platform.guard_staff_account() FROM PUBLIC;
COMMENT ON FUNCTION platform.guard_staff_account() IS
  'staff 表守卫（0083，B16）：触发器参数是账号列名；账号不是 staff 就抛 check_violation。个人层表清单以“只含教研账号”豁免这些表';

CREATE TRIGGER guard_staff_account BEFORE INSERT OR UPDATE OF account_id ON platform.staff_session
  FOR EACH ROW EXECUTE FUNCTION platform.guard_staff_account('account_id');
CREATE TRIGGER guard_staff_account BEFORE INSERT ON platform.content_signoff
  FOR EACH ROW EXECUTE FUNCTION platform.guard_staff_account('account_id');
CREATE TRIGGER guard_staff_account BEFORE INSERT ON platform.map_change_signoff
  FOR EACH ROW EXECUTE FUNCTION platform.guard_staff_account('account_id');
CREATE TRIGGER guard_staff_account BEFORE INSERT ON platform.tag_candidate_signoff
  FOR EACH ROW EXECUTE FUNCTION platform.guard_staff_account('account_id');
CREATE TRIGGER guard_staff_account BEFORE INSERT ON platform.release_record
  FOR EACH ROW EXECUTE FUNCTION platform.guard_staff_account('signer');
CREATE TRIGGER guard_staff_account BEFORE INSERT ON platform.policy_signoff
  FOR EACH ROW EXECUTE FUNCTION platform.guard_staff_account('account_id');
CREATE TRIGGER guard_staff_account BEFORE INSERT ON platform.policy_source_domain_change
  FOR EACH ROW EXECUTE FUNCTION platform.guard_staff_account('actor_account_id');

-- ---------- 二、trial_claim：删除执行时置空学生键 ----------
GRANT SELECT (student_id), UPDATE (student_id) ON platform.trial_claim TO starbuddy_eraser;
UPDATE platform.personal_table_registry
   SET exempt_reason = '试用领取记录按家庭防重复领取，只含时间；删除执行时学生键置空（0083）'
 WHERE nspname = 'platform' AND relname = 'trial_claim';

-- ---------- 三、auth_otp_challenge 进清单 ----------
GRANT SELECT (phone_digest), DELETE ON platform.auth_otp_challenge TO starbuddy_eraser;
GRANT SELECT (phone_e164) ON platform.account_contact TO starbuddy_eraser;
INSERT INTO platform.personal_table_registry (nspname, relname, key_path, student_predicate, strategy, exempt_reason, delete_order,
                                              erase_scope, export_topic, export_columns, export_filter)
VALUES ('platform', 'auth_otp_challenge', 'phone_digest → 学生账号手机号（platform.account_contact）的 sha256',
        'phone_digest IN (SELECT sha256(convert_to(c.phone_e164, ''UTF8'')) FROM platform.account_contact c '
        'WHERE c.account_id = (SELECT sp.account_id FROM platform.student_profile sp WHERE sp.id = $1))',
        'delete', NULL, 69, 'facts', NULL, NULL, NULL);

-- ---------- 删除执行函数：以 0055 为底本，停用账号前加一步置空 trial_claim（其余逐字相同；属主 eraser 与授权不变） ----------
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

-- 自检
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_trigger WHERE tgname = 'guard_staff_account' AND NOT tgisinternal) <> 7 THEN
    RAISE EXCEPTION '0083 自检：staff 守卫触发器不是 7 个';
  END IF;
  IF position('platform.trial_claim' IN (SELECT p.prosrc FROM pg_proc p
                                          WHERE p.oid = 'platform.execute_due_erasures(timestamptz)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '0083 自检：删除执行函数没有置空 trial_claim';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM platform.personal_table_registry
                  WHERE nspname = 'platform' AND relname = 'auth_otp_challenge' AND strategy = 'delete'
                    AND delete_order < (SELECT g.delete_order FROM platform.personal_table_registry g
                                         WHERE g.nspname = 'platform' AND g.relname = 'account_contact')) THEN
    RAISE EXCEPTION '0083 自检：auth_otp_challenge 没有排在 account_contact 之前登记为 delete';
  END IF;
END $$;
