-- 0095 platform · 转介记录（specs/t6-referral-record/spec.md 第二节，PR 1）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、RLS 与权限、个人数据的可见范围）。不在任何共享环境执行。
-- 请以单事务执行（psql -1）。
-- 依赖：0002（档案、账号）、0023（review_current_staff、review_student_ref）、0035（个人层表清单、删除执行身份）、0048 / 0049（staff 权限）、
--       0067（删除封口）、0088（导出受众）。
-- 依据：CLAUDE.md 规则 2、5、6、8、11、12、13。
--
-- 问题：学生说到要找大人的事，页面只给一句固定的转介话术，没有记录，也没有人会知道。
-- 做法：
--   1. 新表 platform.referral_notice：一行 = 某学生在某个入口触发过转介话术、还没跟进完的一件事。只存学生、入口、首末时间、次数与跟进情况。
--      不存学生说的话，不存置信度；它记的是“系统给过转介话术”，不是对学生状态的判断，不进判断账本与任何画像视图。
--      同一学生、同一入口未跟进完的只有一行（部分唯一索引），再触发只加次数。
--   2. 没有任何应用角色能直接读写这张表（RLS 打开并强制、没有策略），全部经下面五个 SECURITY DEFINER 函数（属主 authz）：
--      - record_referral：只授学习服务；
--      - referral_overview：在职教研都能看的汇总，只有条数、最早时间、跟进人数，不含学生；
--      - referral_open_list / take_referral / resolve_referral：只给带 staff 权限 referral_followup 的在职教研。
--        列表只给不透明指针；领取才返回学生 ID，领取人与看过的人记在行里；只有当前领取人能标记结果。
--   3. staff 权限加一种 referral_followup：与已有两种一样只由 DBA 授予。
--   4. 个人层表清单：随删除请求删除（范围 evidence）；导出主题 referral_notices，只给学生本人，不给家长。

-- ---------- 1. 表 ----------
CREATE TABLE platform.referral_notice (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id   uuid NOT NULL REFERENCES platform.student_profile (id) ON DELETE CASCADE,
  source       text NOT NULL CONSTRAINT referral_source_known CHECK (source IN ('practice_chat', 'entry')),
  first_at     timestamptz NOT NULL DEFAULT now(),
  last_at      timestamptz NOT NULL DEFAULT now(),
  times        integer NOT NULL DEFAULT 1 CHECK (times BETWEEN 1 AND 9999),
  taken_by     uuid REFERENCES platform.account (id),
  taken_at     timestamptz,
  seen_by      uuid[] NOT NULL DEFAULT '{}',
  outcome      text CONSTRAINT referral_outcome_known CHECK (outcome IN ('guardian_contacted', 'other_channel', 'false_alarm')),
  resolved_at  timestamptz,
  CONSTRAINT referral_taken CHECK ((taken_by IS NULL) = (taken_at IS NULL)),
  CONSTRAINT referral_resolved CHECK ((outcome IS NULL) = (resolved_at IS NULL) AND (outcome IS NULL OR taken_by IS NOT NULL))
);
CREATE UNIQUE INDEX referral_notice_open_uq ON platform.referral_notice (student_id, source) WHERE resolved_at IS NULL;
COMMENT ON TABLE platform.referral_notice IS
  '转介记录（0095，t6-referral-record）：某学生在某个入口触发过转介话术；不存学生说的话，不是对学生状态的判断。只经五个函数读写';
COMMENT ON COLUMN platform.referral_notice.seen_by IS '领取过（因而看到过学生 ID）的教研账号，只增不减';

CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.referral_notice FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();

ALTER TABLE platform.referral_notice ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.referral_notice FORCE ROW LEVEL SECURITY;
REVOKE ALL ON platform.referral_notice FROM PUBLIC;
-- 函数与导出的属主（authz，BYPASSRLS）
GRANT SELECT, INSERT (student_id, source), UPDATE (last_at, times, taken_by, taken_at, seen_by, outcome, resolved_at)
  ON platform.referral_notice TO starbuddy_authz;
-- 删除执行身份（eraser，0035）
GRANT DELETE, SELECT (student_id) ON platform.referral_notice TO starbuddy_eraser;

-- ---------- 2. staff 权限 ----------
ALTER TABLE platform.staff_permission DROP CONSTRAINT staff_permission_permission_check;
ALTER TABLE platform.staff_permission ADD CONSTRAINT staff_permission_permission_check
  CHECK (permission IN ('policy_source_admin', 'cohort_correction', 'referral_followup'));
COMMENT ON TABLE platform.staff_permission IS
  'staff 的附加权限（0048）：只由迁移或 DBA 授予与收回；审核台签字身份只读自己的权限。policy_source_admin（维护官方来源清单，0048）、'
  'cohort_correction（客服更正学生届别，0049）、referral_followup（跟进转介记录，0095）';

-- 当前账号是带 referral_followup 权限的在职教研，否则一律同一个 42501
CREATE FUNCTION platform.referral_current_follower() RETURNS uuid
  LANGUAGE plpgsql STABLE SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v uuid := platform.review_current_staff();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM platform.staff_permission p WHERE p.staff_id = v AND p.permission = 'referral_followup') THEN
    RAISE EXCEPTION 'referral follow-up permission required' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN v;
END $$;
REVOKE EXECUTE ON FUNCTION platform.referral_current_follower() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.referral_current_follower() TO starbuddy_authz;

-- ---------- 3. 函数 ----------
CREATE FUNCTION platform.record_referral(p_student uuid, p_source text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
  INSERT INTO platform.referral_notice AS n (student_id, source) VALUES (p_student, p_source)
  ON CONFLICT (student_id, source) WHERE resolved_at IS NULL
  DO UPDATE SET times = least(n.times + 1, 9999), last_at = greatest(n.last_at, now()) $$;

CREATE FUNCTION platform.referral_overview() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
BEGIN
  PERFORM platform.review_current_staff();
  RETURN (SELECT jsonb_build_object('open', count(*), 'untaken', count(*) FILTER (WHERE n.taken_by IS NULL), 'oldest_at', min(n.first_at))
            FROM platform.referral_notice n WHERE n.resolved_at IS NULL)
         || jsonb_build_object('followers', (SELECT count(*) FROM platform.staff_permission p JOIN platform.account a ON a.id = p.staff_id
                                              WHERE p.permission = 'referral_followup' AND a.kind = 'staff' AND a.status = 'active'));
END $$;

-- 未跟进完的，最早的在前，最多 200 条；不含学生 ID
CREATE FUNCTION platform.referral_open_list() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_me uuid := platform.referral_current_follower();
BEGIN
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'student_ref', platform.review_student_ref(x.student_id), 'source', x.source,
                                                       'first_at', x.first_at, 'last_at', x.last_at, 'times', x.times,
                                                       'taken', x.taken_by IS NOT NULL, 'mine', x.taken_by IS NOT DISTINCT FROM v_me)
                                    ORDER BY x.first_at, x.id), '[]')
            FROM (SELECT * FROM platform.referral_notice n WHERE n.resolved_at IS NULL ORDER BY n.first_at, n.id LIMIT 200) x);
END $$;

-- 领取（别人领取过的可以接手；自己领取过的可以再看）：返回学生 ID，并记下看过的人
CREATE FUNCTION platform.take_referral(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_me uuid := platform.referral_current_follower(); v_out jsonb;
BEGIN
  UPDATE platform.referral_notice n
     SET taken_at = CASE WHEN n.taken_by = v_me THEN n.taken_at ELSE now() END, taken_by = v_me,
         seen_by = CASE WHEN v_me = ANY (n.seen_by) THEN n.seen_by ELSE n.seen_by || v_me END
   WHERE n.id = p_id AND n.resolved_at IS NULL
  RETURNING jsonb_build_object('id', n.id, 'student_id', n.student_id, 'source', n.source, 'first_at', n.first_at, 'last_at', n.last_at,
                               'times', n.times) INTO v_out;
  IF v_out IS NULL THEN
    RAISE EXCEPTION '转介记录不存在或已跟进完' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN v_out;
END $$;

CREATE FUNCTION platform.resolve_referral(p_id uuid, p_outcome text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_me uuid := platform.referral_current_follower(); r platform.referral_notice;
BEGIN
  IF p_outcome IS NULL THEN
    RAISE EXCEPTION 'outcome is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO r FROM platform.referral_notice WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR r.resolved_at IS NOT NULL THEN
    RAISE EXCEPTION '转介记录不存在或已跟进完' USING ERRCODE = 'no_data_found';
  ELSIF r.taken_by IS DISTINCT FROM v_me THEN
    RAISE EXCEPTION '先领取才能标记结果' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE platform.referral_notice SET outcome = p_outcome, resolved_at = now() WHERE id = p_id;
END $$;

ALTER FUNCTION platform.record_referral(uuid, text) OWNER TO starbuddy_authz;
ALTER FUNCTION platform.referral_overview() OWNER TO starbuddy_authz;
ALTER FUNCTION platform.referral_open_list() OWNER TO starbuddy_authz;
ALTER FUNCTION platform.take_referral(uuid) OWNER TO starbuddy_authz;
ALTER FUNCTION platform.resolve_referral(uuid, text) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.record_referral(uuid, text), platform.referral_overview(), platform.referral_open_list(),
  platform.take_referral(uuid), platform.resolve_referral(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.record_referral(uuid, text) TO starbuddy_learning;
GRANT EXECUTE ON FUNCTION platform.referral_overview(), platform.referral_open_list(), platform.take_referral(uuid),
  platform.resolve_referral(uuid, text) TO starbuddy_review;
COMMENT ON FUNCTION platform.take_referral(uuid) IS '领取一条转介记录（0095）：返回学生 ID，领取人与看过的人记在行里；只给带 referral_followup 权限的在职教研';

-- ---------- 4. 个人层表清单 ----------
INSERT INTO platform.personal_table_registry (nspname, relname, key_path, student_predicate, strategy, exempt_reason, delete_order,
                                              erase_scope, export_topic, export_columns, export_filter, export_audience)
VALUES ('platform', 'referral_notice', 'student_id', 'student_id = $1', 'delete', NULL, 44, 'evidence', 'referral_notices',
        ARRAY['source', 'first_at', 'last_at', 'times', 'resolved_at'], NULL, 'student');
