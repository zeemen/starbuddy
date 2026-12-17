-- 0084 platform · 审核台两人审核：提交人不能自签（specs/b12-review-two-person，w13 B12）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、权限）。请以单事务执行（psql -1）。
-- 依赖 0018（签字人表与只追加触发器函数）、0019（地图版本签字与发布）、0023（platform.review_current_staff）、
-- 0035（个人层表清单）、0039（内容版本签字与发布）、0083（staff 守卫触发器函数）。
-- 生效时机（spec 第五节 #4）：执行即生效。执行前至少要有两名在职 staff（结构性发布要三名：一名提交、两名批准）；
-- v0 走查只有一名教研期间先不执行。
-- 要点：
--   1. 新表 platform.draft_submission（只追加）：谁在什么时候把草稿的哪一份内容（摘要）提交审核；只由提交函数写入，
--      提交人取当前登录的 active staff，不能自报。审核线：地图版本、内容版本（spec 第五节 #5）。
--   2. 签字（kge.sign_review 的地图版本分支、platform.sign_content_version）：当前摘要没有提交记录 → SQLSTATE SB12N；
--      签字人是当前摘要的提交人（之一）→ SB12S。同一摘要多人提交，都算提交人（spec 第五节 #3）。
--   3. 发布（kge.publish_map_version、platform.publish_content_version）：当前摘要必须有提交记录（SB12N）；批准人只数
--      不是提交人的 staff，且在最近一次驳回之后——结构性两名（spec 第五节 #2：两名都不能是提交人），其余一名。发布人不限。
--   4. 签后又改：摘要变了，原提交与原签字都不再计数，要重新提交、重新签。
--   5. 只读函数 platform.draft_submitters：当前摘要的提交人与时间（只授审核台签字身份）。
-- 不改：页面（0038 已拦提交方自签）、考情政策（0041 已是两人）、变更单（提交方是服务，结构性已两人）、知识服务写草稿的路径。
-- 新表只含 staff 账号，按 exempt 登记进个人层表清单（与 content_signoff 同类），加 0083 的 staff 守卫。

-- ---------- 一、提交记录 ----------
CREATE TABLE platform.draft_submission (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  line          text NOT NULL CHECK (line IN ('map_version', 'content_version')),
  object_id     uuid NOT NULL,   -- 地图版本或内容版本的 ID（不设外键：与 kge.content_review.object_id 一致，草稿行的增删不受影响）
  digest        text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),  -- 提交时的内容摘要：之后内容改了，这条提交不再计数
  account_id    uuid NOT NULL REFERENCES platform.account (id),
  submitted_at  timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (line, object_id, digest, account_id)   -- 同一人对同一份内容只记一次
);
COMMENT ON TABLE platform.draft_submission IS '草稿提交审核记录：只由 kge.submit_map_version / platform.submit_content_version 写入（0084）；提交人不能给同一份内容签字';
CREATE INDEX draft_submission_object ON platform.draft_submission (line, object_id, digest);

CREATE TRIGGER reject_signoff_change BEFORE UPDATE OR DELETE ON platform.draft_submission
  FOR EACH ROW EXECUTE FUNCTION platform.reject_signoff_change();
CREATE TRIGGER reject_signoff_truncate BEFORE TRUNCATE ON platform.draft_submission
  FOR EACH STATEMENT EXECUTE FUNCTION platform.reject_signoff_change();
CREATE TRIGGER guard_staff_account BEFORE INSERT ON platform.draft_submission
  FOR EACH ROW EXECUTE FUNCTION platform.guard_staff_account('account_id');

GRANT SELECT, INSERT ON platform.draft_submission TO starbuddy_authz;
ALTER TABLE platform.draft_submission ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.draft_submission FORCE ROW LEVEL SECURITY;
-- 没有任何策略：只有 BYPASSRLS 的 starbuddy_authz（函数属主）能读写

INSERT INTO platform.personal_table_registry (nspname, relname, key_path, student_predicate, strategy, exempt_reason, delete_order,
                                              erase_scope, export_topic, export_columns, export_filter)
VALUES ('platform', 'draft_submission', 'account_id（只有教研账号）',
        'account_id = (SELECT sp.account_id FROM platform.student_profile sp WHERE sp.id = $1)', 'exempt',
        '公共内容草稿的提交审核记录，只含教研账号', NULL, NULL, NULL, NULL, NULL);

-- ---------- 二、当前摘要与签字人检查 ----------
CREATE FUNCTION platform.draft_digest(p_line text, p_object uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, kge, pg_temp
  AS $$
BEGIN
  IF p_line = 'map_version' THEN
    RETURN kge.map_version_digest(p_object);
  ELSIF p_line = 'content_version' THEN
    RETURN platform.content_version_digest(p_object);
  END IF;
  RAISE EXCEPTION '审核线只能是 map_version 或 content_version' USING ERRCODE = 'invalid_parameter_value';
END $$;
ALTER FUNCTION platform.draft_digest(text, uuid) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.draft_digest(text, uuid) FROM PUBLIC;

-- 签字前调用（属主 authz 的签字函数内部）：当前摘要要有提交记录，签字人不能是提交人
CREATE FUNCTION platform.check_draft_signer(p_line text, p_object uuid, p_digest text, p_staff uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM platform.draft_submission d WHERE d.line = p_line AND d.object_id = p_object AND d.digest = p_digest) THEN
    RAISE EXCEPTION '草稿当前内容还没有人提交审核，先提交再签' USING ERRCODE = 'SB12N';
  END IF;
  IF EXISTS (SELECT 1 FROM platform.draft_submission d
              WHERE d.line = p_line AND d.object_id = p_object AND d.digest = p_digest AND d.account_id = p_staff) THEN
    RAISE EXCEPTION '提交人不能给自己提交的内容签字' USING ERRCODE = 'SB12S';
  END IF;
END $$;
ALTER FUNCTION platform.check_draft_signer(text, uuid, text, uuid) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.check_draft_signer(text, uuid, text, uuid) FROM PUBLIC;

-- ---------- 三、提交审核 ----------
-- 调用方回传看到的摘要，与当前不符就拒绝（看到的就是提交的）；只能提交草稿；同一人重复提交同一份内容返回第一次的时间
CREATE FUNCTION kge.submit_map_version(p_version uuid, p_expected_digest text) RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, kge, platform, pg_temp SET TimeZone = 'UTC'
  AS $$
DECLARE
  v_staff uuid := kge.current_staff();
  v_digest text;
  v_at timestamptz;
BEGIN
  -- 对版本行加共享锁：与发布的 FOR UPDATE 互斥
  PERFORM 1 FROM kge.map_version v WHERE v.id = p_version AND v.status = 'draft' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '只能提交草稿地图版本' USING ERRCODE = 'check_violation';
  END IF;
  v_digest := kge.map_version_digest(p_version);
  IF p_expected_digest IS DISTINCT FROM v_digest THEN
    RAISE EXCEPTION '你看到的草稿与当前不一致（摘要不符），请刷新后再提交' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO platform.draft_submission (line, object_id, digest, account_id) VALUES ('map_version', p_version, v_digest, v_staff)
  ON CONFLICT (line, object_id, digest, account_id) DO NOTHING;
  SELECT d.submitted_at INTO v_at FROM platform.draft_submission d
   WHERE d.line = 'map_version' AND d.object_id = p_version AND d.digest = v_digest AND d.account_id = v_staff;
  RETURN v_at;
END $$;
ALTER FUNCTION kge.submit_map_version(uuid, text) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION kge.submit_map_version(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kge.submit_map_version(uuid, text) TO starbuddy_review;

CREATE FUNCTION platform.submit_content_version(p_cv uuid, p_expected_digest text) RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp SET TimeZone = 'UTC'
  AS $$
DECLARE
  v_staff uuid := platform.review_current_staff();
  v_digest text;
  v_at timestamptz;
BEGIN
  PERFORM 1 FROM platform.curriculum_version v WHERE v.id = p_cv AND v.status = 'draft' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '只能提交草稿内容版本' USING ERRCODE = 'check_violation';
  END IF;
  v_digest := platform.content_version_digest(p_cv);
  IF p_expected_digest IS DISTINCT FROM v_digest THEN
    RAISE EXCEPTION '你看到的内容版本与当前不一致（摘要不符），请刷新后再提交' USING ERRCODE = 'check_violation';
  END IF;
  INSERT INTO platform.draft_submission (line, object_id, digest, account_id) VALUES ('content_version', p_cv, v_digest, v_staff)
  ON CONFLICT (line, object_id, digest, account_id) DO NOTHING;
  SELECT d.submitted_at INTO v_at FROM platform.draft_submission d
   WHERE d.line = 'content_version' AND d.object_id = p_cv AND d.digest = v_digest AND d.account_id = v_staff;
  RETURN v_at;
END $$;
ALTER FUNCTION platform.submit_content_version(uuid, text) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.submit_content_version(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.submit_content_version(uuid, text) TO starbuddy_review;

-- ---------- 四、只读：当前摘要的提交人（审核台显示“本人 / 其他人”，只授签字身份，只给 active staff） ----------
CREATE FUNCTION platform.draft_submitters(p_line text, p_object uuid)
  RETURNS TABLE (account_id uuid, submitted_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  v_staff uuid := platform.review_current_staff();   -- 非 active staff 一律 42501（80 号复核角色函数矩阵）
BEGIN
  RETURN QUERY
  SELECT d.account_id, d.submitted_at FROM platform.draft_submission d
   WHERE d.line = p_line AND d.object_id = p_object AND d.digest = platform.draft_digest(p_line, p_object)
   ORDER BY d.submitted_at, d.account_id;
END $$;
ALTER FUNCTION platform.draft_submitters(text, uuid) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.draft_submitters(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.draft_submitters(text, uuid) TO starbuddy_review;

-- ---------- 五、签字：地图版本分支加提交检查（其余照 0019） ----------
CREATE OR REPLACE FUNCTION kge.sign_review(p_object_type text, p_object_id text, p_decision text, p_risk_level text, p_basis_code text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, kge, platform, pg_temp SET TimeZone = 'UTC'
  AS $$
DECLARE
  v_staff uuid := kge.current_staff();
  v_digest text;
  v_id uuid;
  v_parts text[];
  v_ts timestamptz := clock_timestamp();
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION '审核结论只能是 approved 或 rejected' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_object_type = 'map_version' THEN
    -- 对版本行加共享锁：与发布的 FOR UPDATE 互斥，签字与发布不会交错（安全审查建议 1）
    PERFORM 1 FROM kge.map_version v WHERE v.id::text = p_object_id AND v.status = 'draft' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION '只能对草稿地图版本签字' USING ERRCODE = 'check_violation';
    END IF;
    v_digest := kge.map_version_digest(p_object_id::uuid);
    -- 0084（B12）：当前内容必须有人提交审核，提交人不能签
    PERFORM platform.check_draft_signer('map_version', p_object_id::uuid, v_digest, v_staff);
  ELSIF p_object_type = 'item_tag' THEN
    v_parts := string_to_array(p_object_id, ':');
    SELECT kge.row_digest(to_jsonb(t) - 'tag_review_status') INTO v_digest FROM kge.item_tag t
     WHERE cardinality(v_parts) = 3 AND t.map_version_id::text = v_parts[1] AND t.subject::text = v_parts[2] AND t.item_id::text = v_parts[3];
  ELSIF p_object_type = 'current_affair' THEN
    SELECT kge.row_digest(to_jsonb(c) - 'review_status') INTO v_digest FROM kge.current_affair c WHERE c.id::text = p_object_id;
  ELSE
    RAISE EXCEPTION '审核台 v0 不支持对 % 单独签字', p_object_type USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_digest IS NULL THEN
    RAISE EXCEPTION '审核对象不存在' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO kge.content_review (object_type, object_id, risk_level, decision, decided_at, digest, basis_code)
  VALUES (p_object_type, p_object_id, p_risk_level, p_decision, v_ts, v_digest, p_basis_code)
  RETURNING id INTO v_id;
  INSERT INTO platform.content_signoff (content_review_id, account_id, signed_at) VALUES (v_id, v_staff, v_ts);
  RETURN v_id;
END $$;

-- ---------- 六、发布：地图版本（第 3 步改为只数非提交人的批准；其余照 0019） ----------
CREATE OR REPLACE FUNCTION kge.publish_map_version(p_version uuid) RETURNS timestamptz
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, kge, platform, pg_temp SET TimeZone = 'UTC'
  AS $$
DECLARE
  v_staff uuid := kge.current_staff();
  v kge.map_version%ROWTYPE;
  v_errors integer;
  v_now timestamptz := now();
  r kge.content_review%ROWTYPE;
  v_digest text;
  v_max integer[];
  v_new integer[];
  v_structural boolean;
  v_signers integer;
  v_last_reject timestamptz;
  v_old uuid;
  v_id uuid;
BEGIN
  SELECT * INTO v FROM kge.map_version WHERE id = p_version FOR UPDATE;
  IF NOT FOUND OR v.status <> 'draft' THEN
    RAISE EXCEPTION '只能发布草稿地图版本' USING ERRCODE = 'check_violation';
  END IF;
  -- 同一学科的发布串行执行（事务级咨询锁）：两个草稿并发发布时，后一个等前一个提交，不会静默撤下刚发布的版本（安全审查建议 2）
  PERFORM pg_advisory_xact_lock(hashtext('kge.publish_map_version:' || v.subject::text));
  PERFORM 1 FROM kge.map_version WHERE subject = v.subject AND status = 'published' FOR UPDATE;
  SELECT count(*) INTO v_errors FROM kge.validate_map_version(p_version) c WHERE c.severity = 'error';
  IF v_errors > 0 THEN
    RAISE EXCEPTION '发布校验有 % 个阻断问题，拒绝发布', v_errors USING ERRCODE = 'check_violation';
  END IF;
  -- 1. 最近一条审核结论必须是批准，且签字时的摘要与现在相同（签字后又改过要重签）
  v_digest := kge.map_version_digest(p_version);
  SELECT * INTO r FROM kge.content_review
   WHERE object_type = 'map_version' AND object_id = p_version::text AND action = 'review' AND decision <> 'pending'
   ORDER BY decided_at DESC, id DESC LIMIT 1;
  IF NOT FOUND OR r.decision <> 'approved' THEN
    RAISE EXCEPTION '地图版本没有批准的审核记录，拒绝发布' USING ERRCODE = 'check_violation';
  END IF;
  IF r.digest IS DISTINCT FROM v_digest THEN
    RAISE EXCEPTION '签字后草稿又被修改（摘要不符），请重新审核签字' USING ERRCODE = 'check_violation';
  END IF;
  -- 2. 目标为该版本、未被驳回的变更单全部已批准（驳回的不阻塞，契约审查建议 1）
  IF EXISTS (SELECT 1 FROM kge.map_change m WHERE m.target_version = p_version AND m.status NOT IN ('approved', 'rejected')) THEN
    RAISE EXCEPTION '目标为该版本的变更单未全部批准，拒绝发布' USING ERRCODE = 'check_violation';
  END IF;
  -- 3. 结构性变更（按与已发布版本的差异判定，或申报了结构性变更单）：两名不同 staff 对当前摘要批准，且升次版本号或主版本号
  v_structural := kge.structural_diff(p_version)
    OR EXISTS (SELECT 1 FROM kge.map_change m WHERE m.target_version = p_version AND m.status = 'approved'
                 AND kge.map_change_required_signers(m.change_type) >= 2);
  v_new := kge.version_parts(v.version);
  SELECT max(kge.version_parts(o.version)) INTO v_max FROM kge.map_version o
   WHERE o.subject = v.subject AND o.id <> p_version AND o.status IN ('published', 'retired');
  IF v_max IS NOT NULL THEN
    IF v_new <= v_max THEN
      RAISE EXCEPTION '版本号 % 必须大于同学科已有的最大版本', v.version USING ERRCODE = 'check_violation';
    END IF;
    IF v_structural AND v_new[1:2] = v_max[1:2] THEN
      RAISE EXCEPTION '含结构性变更时次版本号或主版本号必须增加' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- 0084（B12）：当前内容必须有人提交审核；批准人只数不是提交人的 staff（结构性两名，其余一名），且在最近一次驳回之后
  IF NOT EXISTS (SELECT 1 FROM platform.draft_submission d WHERE d.line = 'map_version' AND d.object_id = p_version AND d.digest = v_digest) THEN
    RAISE EXCEPTION '草稿当前内容还没有人提交审核，不能发布' USING ERRCODE = 'SB12N';
  END IF;
  SELECT max(x.decided_at) INTO v_last_reject FROM kge.content_review x
   WHERE x.object_type = 'map_version' AND x.object_id = p_version::text AND x.action = 'review' AND x.decision = 'rejected';
  SELECT count(DISTINCT s.account_id) INTO v_signers
    FROM kge.content_review x JOIN platform.content_signoff s ON s.content_review_id = x.id
   WHERE x.object_type = 'map_version' AND x.object_id = p_version::text AND x.action = 'review'
     AND x.decision = 'approved' AND x.digest = v_digest AND x.decided_at > coalesce(v_last_reject, '-infinity')
     AND NOT EXISTS (SELECT 1 FROM platform.draft_submission d
                      WHERE d.line = 'map_version' AND d.object_id = p_version AND d.digest = v_digest AND d.account_id = s.account_id);
  IF v_structural AND v_signers < 2 THEN
    RAISE EXCEPTION '结构性变更需要两名不同 staff（都不是提交人）对当前内容签字批准（现有 % 名）', v_signers USING ERRCODE = 'check_violation';
  END IF;
  IF v_signers < 1 THEN
    RAISE EXCEPTION '需要一名不是提交人的 staff 对当前内容签字批准' USING ERRCODE = 'check_violation';
  END IF;
  -- 4. 发布与自动撤下都留记录（签字人为发布人，安全审查建议 5）
  FOR v_old IN SELECT id FROM kge.map_version WHERE subject = v.subject AND status = 'published' LOOP
    UPDATE kge.map_version SET status = 'retired' WHERE id = v_old;
    INSERT INTO kge.content_review (object_type, object_id, risk_level, decision, decided_at, basis_code, action)
    VALUES ('map_version', v_old::text, 'high', 'approved', clock_timestamp(), 'superseded', 'retire') RETURNING id INTO v_id;
    INSERT INTO platform.content_signoff (content_review_id, account_id, signed_at) VALUES (v_id, v_staff, clock_timestamp());
  END LOOP;
  UPDATE kge.map_version SET status = 'published', published_at = v_now WHERE id = p_version;
  UPDATE kge.map_change SET status = 'applied' WHERE target_version = p_version AND status = 'approved';
  INSERT INTO kge.content_review (object_type, object_id, risk_level, decision, decided_at, digest, basis_code, action)
  VALUES ('map_version', p_version::text, 'high', 'approved', clock_timestamp(), v_digest, 'publish', 'publish') RETURNING id INTO v_id;
  INSERT INTO platform.content_signoff (content_review_id, account_id, signed_at) VALUES (v_id, v_staff, clock_timestamp());
  RETURN v_now;
END $$;

-- ---------- 七、签字：内容版本（加提交检查；其余照 0039） ----------
CREATE OR REPLACE FUNCTION platform.sign_content_version(p_cv uuid, p_decision text, p_expected_digest text, p_basis_code text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp SET TimeZone = 'UTC'
  AS $$
DECLARE
  v_staff uuid := platform.review_current_staff();
  v_subject platform.subject;
  v_digest text;
  v_id uuid;
BEGIN
  IF p_decision IS NULL OR p_decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION '审核结论只能是 approved 或 rejected' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  -- 对版本行加共享锁：与发布的 FOR UPDATE 互斥
  SELECT v.subject INTO v_subject FROM platform.curriculum_version v WHERE v.id = p_cv AND v.status = 'draft' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '只能对草稿内容版本签字' USING ERRCODE = 'check_violation';
  END IF;
  v_digest := platform.content_version_digest(p_cv);
  IF p_expected_digest IS DISTINCT FROM v_digest THEN
    RAISE EXCEPTION '你看到的内容版本与当前不一致（摘要不符），请刷新后再签' USING ERRCODE = 'check_violation';
  END IF;
  -- 0084（B12）：当前内容必须有人提交审核，提交人不能签
  PERFORM platform.check_draft_signer('content_version', p_cv, v_digest, v_staff);
  INSERT INTO platform.release_record (line, action, curriculum_version_id, subject, decision, digest, basis_code, signer, decided_at)
  VALUES ('content_version', 'review', p_cv, v_subject, p_decision, v_digest, p_basis_code, v_staff, clock_timestamp())
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- ---------- 八、发布：内容版本（加提交记录与非提交人批准；其余照 0039） ----------
CREATE OR REPLACE FUNCTION platform.publish_content_version(p_cv uuid) RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp SET TimeZone = 'UTC'
  AS $$
DECLARE
  v_staff uuid := platform.review_current_staff();
  c platform.curriculum_version%ROWTYPE;
  r platform.release_record%ROWTYPE;
  v_map_status text;
  v_max numeric[];
  v_digest text;
  v_now timestamptz := now();
  v_last_reject timestamptz;
  v_signers integer;
BEGIN
  SELECT * INTO c FROM platform.curriculum_version WHERE id = p_cv FOR UPDATE;
  IF NOT FOUND OR c.status <> 'draft' THEN
    RAISE EXCEPTION '只能发布草稿内容版本' USING ERRCODE = 'check_violation';
  END IF;
  -- 同前五段的发布串行（双参数咨询锁）：两个草稿并发发布时，版本号比较不会交错
  PERFORM pg_advisory_xact_lock(hashtext('platform.publish_content_version'),
                                hashtext(concat_ws('|', c.region, c.exam_year, c.grade, c.textbook_version, c.subject)));
  -- 1. 地图版本：有骨架的学科必填；填了就必须在发布时刻是已发布（对地图版本行加共享锁，发布期间不能被撤下）
  IF c.map_version_id IS NULL THEN
    IF platform.content_requires_map(c.subject) THEN
      RAISE EXCEPTION '% 有知识地图骨架：发布内容版本必须指定已发布的地图版本', c.subject USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    SELECT m.status INTO v_map_status FROM kge.map_version m WHERE m.id = c.map_version_id AND m.subject = c.subject FOR SHARE;
    IF v_map_status IS DISTINCT FROM 'published' THEN
      RAISE EXCEPTION '内容版本所指的地图版本不是已发布状态（%）', coalesce(v_map_status, 'missing') USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- 2. 同前五段下，版本号必须大于已发布过的最大值（含之后撤下的；从草稿直接撤下的不算）
  SELECT max(string_to_array(o.content_version, '.')::numeric[]) INTO v_max FROM platform.curriculum_version o
   WHERE o.region = c.region AND o.exam_year = c.exam_year AND o.grade = c.grade AND o.textbook_version = c.textbook_version
     AND o.subject = c.subject AND o.id <> c.id AND o.published_at IS NOT NULL;
  IF v_max IS NOT NULL AND string_to_array(c.content_version, '.')::numeric[] <= v_max THEN
    RAISE EXCEPTION '内容版本号 % 必须大于同前五段已发布过的最大版本', c.content_version USING ERRCODE = 'check_violation';
  END IF;
  -- 3. 最近一条审核结论必须是批准，且签字时的摘要与现在相同（签字后又追加了登记要重签）
  v_digest := platform.content_version_digest(p_cv);
  SELECT * INTO r FROM platform.release_record x
   WHERE x.line = 'content_version' AND x.curriculum_version_id = p_cv AND x.action = 'review'
   ORDER BY x.decided_at DESC, x.id DESC LIMIT 1;
  IF NOT FOUND OR r.decision <> 'approved' THEN
    RAISE EXCEPTION '内容版本没有批准的审核记录，拒绝发布' USING ERRCODE = 'check_violation';
  END IF;
  IF r.digest IS DISTINCT FROM v_digest THEN
    RAISE EXCEPTION '签字后内容版本又被修改（摘要不符），请重新审核签字' USING ERRCODE = 'check_violation';
  END IF;
  -- 0084（B12）：当前内容必须有人提交审核；至少一名不是提交人的 staff 在最近一次驳回之后对当前内容批准
  IF NOT EXISTS (SELECT 1 FROM platform.draft_submission d WHERE d.line = 'content_version' AND d.object_id = p_cv AND d.digest = v_digest) THEN
    RAISE EXCEPTION '内容版本当前内容还没有人提交审核，不能发布' USING ERRCODE = 'SB12N';
  END IF;
  SELECT max(y.decided_at) INTO v_last_reject FROM platform.release_record y
   WHERE y.line = 'content_version' AND y.curriculum_version_id = p_cv AND y.action = 'review' AND y.decision = 'rejected';
  SELECT count(DISTINCT x.signer) INTO v_signers FROM platform.release_record x
   WHERE x.line = 'content_version' AND x.curriculum_version_id = p_cv AND x.action = 'review' AND x.decision = 'approved'
     AND x.digest = v_digest AND x.decided_at > coalesce(v_last_reject, '-infinity')
     AND NOT EXISTS (SELECT 1 FROM platform.draft_submission d
                      WHERE d.line = 'content_version' AND d.object_id = p_cv AND d.digest = v_digest AND d.account_id = x.signer);
  IF v_signers < 1 THEN
    RAISE EXCEPTION '需要一名不是提交人的 staff 对当前内容签字批准' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE platform.curriculum_version SET status = 'published', published_at = v_now WHERE id = p_cv;
  INSERT INTO platform.release_record (line, action, curriculum_version_id, subject, decision, digest, basis_code, signer, decided_at)
  VALUES ('content_version', 'publish', p_cv, c.subject, 'approved', v_digest, 'publish', v_staff, clock_timestamp());
  RETURN v_now;
END $$;

-- 自检
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_trigger WHERE tgname = 'guard_staff_account' AND NOT tgisinternal) <> 8 THEN
    RAISE EXCEPTION '0084 自检：staff 守卫触发器不是 8 个';
  END IF;
  IF position('check_draft_signer' IN (SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'kge.sign_review(text, text, text, text, text)'::regprocedure)) = 0
     OR position('check_draft_signer' IN (SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'platform.sign_content_version(uuid, text, text, text)'::regprocedure)) = 0
     OR position('draft_submission' IN (SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'kge.publish_map_version(uuid)'::regprocedure)) = 0
     OR position('draft_submission' IN (SELECT p.prosrc FROM pg_proc p WHERE p.oid = 'platform.publish_content_version(uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '0084 自检：签字或发布函数没有接上提交检查';
  END IF;
  IF has_table_privilege('starbuddy_review', 'platform.draft_submission', 'INSERT')
     OR has_table_privilege('starbuddy_kge', 'platform.draft_submission', 'INSERT') THEN
    RAISE EXCEPTION '0084 自检：提交记录只能经提交函数写入';
  END IF;
END $$;
