-- 0084 回滚：签字与发布函数恢复 0019 / 0039 的写法；删除提交函数、只读函数、检查函数与提交记录表，清单去掉这张表。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 注意：提交记录随表删除；回滚后恢复“一名批准即可发布（结构性两名）”的旧规则。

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
  IF v_structural THEN
    SELECT max(x.decided_at) INTO v_last_reject FROM kge.content_review x
     WHERE x.object_type = 'map_version' AND x.object_id = p_version::text AND x.action = 'review' AND x.decision = 'rejected';
    SELECT count(DISTINCT s.account_id) INTO v_signers
      FROM kge.content_review x JOIN platform.content_signoff s ON s.content_review_id = x.id
     WHERE x.object_type = 'map_version' AND x.object_id = p_version::text AND x.action = 'review'
       AND x.decision = 'approved' AND x.digest = v_digest AND x.decided_at > coalesce(v_last_reject, '-infinity');
    IF v_signers < 2 THEN
      RAISE EXCEPTION '结构性变更需要两名不同 staff 对当前内容签字批准（现有 % 名）', v_signers USING ERRCODE = 'check_violation';
    END IF;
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
  INSERT INTO platform.release_record (line, action, curriculum_version_id, subject, decision, digest, basis_code, signer, decided_at)
  VALUES ('content_version', 'review', p_cv, v_subject, p_decision, v_digest, p_basis_code, v_staff, clock_timestamp())
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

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
  UPDATE platform.curriculum_version SET status = 'published', published_at = v_now WHERE id = p_cv;
  INSERT INTO platform.release_record (line, action, curriculum_version_id, subject, decision, digest, basis_code, signer, decided_at)
  VALUES ('content_version', 'publish', p_cv, c.subject, 'approved', v_digest, 'publish', v_staff, clock_timestamp());
  RETURN v_now;
END $$;

DROP FUNCTION platform.draft_submitters(text, uuid);
DROP FUNCTION platform.submit_content_version(uuid, text);
DROP FUNCTION kge.submit_map_version(uuid, text);
DROP FUNCTION platform.check_draft_signer(text, uuid, text, uuid);
DROP FUNCTION platform.draft_digest(text, uuid);
DELETE FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'draft_submission';
DROP TABLE platform.draft_submission;
