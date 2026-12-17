-- 0084 审核台两人审核（specs/b12-review-two-person/spec.md 第六节验收“库”）：提交审核、提交人不能签、批准人只数非提交人。
-- 合成数据（规则 8）：语文（wenli）的合成地图版本 9.x（接在 79b 已发布的 1.2.0 之后）、合成语文内容版本（前五段 syn-b12）。
-- staff：f6（10 号夹具，第三名合成教研）、sf1 = 5f（10 号夹具）、sf2 = 5e（76 号）、sf3 = 5c（79b）；已停用的 5d（79b）；家长 gA（10 号夹具）。
-- 用 76 号的 t.as_staff(账号, SQL)、79b 号的 t.rv_version(版本, 版本号)。
\set f6 '''f6000000-0000-4000-8000-0000000000f6'''
\set sf1 '''5f000000-0000-4000-8000-00000000005f'''
\set sf2 '''5e000000-0000-4000-8000-00000000005e'''
\set sf3 '''5c000000-0000-4000-8000-00000000005c'''
\set off '''5d000000-0000-4000-8000-00000000005d'''
\set gA '''a0000000-0000-4000-8000-00000000000a'''
\set v1 '''db120000-0000-4000-8000-0000000000a1'''
\set v2 '''db120000-0000-4000-8000-0000000000a2'''
\set v3 '''db120000-0000-4000-8000-0000000000a3'''
\set c1 '''db120000-0000-4000-8000-0000000000c1'''
\set c2 '''db120000-0000-4000-8000-0000000000c2'''
RESET ROLE;
SELECT t.as_account(NULL);

-- ---------- 辅助：以某个账号提交、签字、发布（摘要缺省取当前摘要） ----------
CREATE FUNCTION t.b12_submit(p_staff uuid, p_version uuid, p_digest text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT t.as_staff(p_staff, format('SELECT kge.submit_map_version(%L, %L)::text', p_version, coalesce(p_digest, kge.map_version_digest(p_version)))) $$;
CREATE FUNCTION t.b12_sign(p_staff uuid, p_version uuid, p_decision text DEFAULT 'approved') RETURNS text LANGUAGE sql AS $$
  SELECT t.as_staff(p_staff, format('SELECT kge.sign_review(''map_version'', %L, %L, ''high'', ''t'')::text', p_version, p_decision)) $$;
CREATE FUNCTION t.b12_publish(p_staff uuid, p_version uuid) RETURNS text LANGUAGE sql AS $$
  SELECT t.as_staff(p_staff, format('SELECT kge.publish_map_version(%L)::text', p_version)) $$;
CREATE FUNCTION t.b12_submitters(p_line text, p_object uuid) RETURNS text LANGUAGE sql AS $$
  SELECT t.as_staff('5f000000-0000-4000-8000-00000000005f',
                    format('SELECT coalesce(string_agg(account_id::text, '','' ORDER BY account_id), '''') FROM platform.draft_submitters(%L, %L)', p_line, p_object)) $$;
CREATE FUNCTION t.b12_csubmit(p_staff uuid, p_cv uuid, p_digest text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT t.as_staff(p_staff, format('SELECT platform.submit_content_version(%L, %L)::text', p_cv, coalesce(p_digest, platform.content_version_digest(p_cv)))) $$;
CREATE FUNCTION t.b12_csign(p_staff uuid, p_cv uuid, p_decision text DEFAULT 'approved') RETURNS text LANGUAGE sql AS $$
  SELECT t.as_staff(p_staff, format('SELECT platform.sign_content_version(%L, %L, platform.content_version_digest(%L), ''t'')::text', p_cv, p_decision, p_cv)) $$;
CREATE FUNCTION t.b12_cpublish(p_staff uuid, p_cv uuid) RETURNS text LANGUAGE sql AS $$
  SELECT t.as_staff(p_staff, format('SELECT platform.publish_content_version(%L)::text', p_cv)) $$;
GRANT EXECUTE ON FUNCTION t.b12_submit(uuid, uuid, text), t.b12_sign(uuid, uuid, text), t.b12_publish(uuid, uuid), t.b12_submitters(text, uuid),
  t.b12_csubmit(uuid, uuid, text), t.b12_csign(uuid, uuid, text), t.b12_cpublish(uuid, uuid) TO PUBLIC;

SET ROLE starbuddy_kge;
SELECT t.rv_version(:v1, '9.0.0');   -- 相对已发布的 1.2.0 少了一个节点：结构性
RESET ROLE;

-- ================= 一、提交审核：谁能提交、看到的就是提交的 =================
SELECT t.throws_like(format('SELECT t.b12_sign(%L, %L)', :sf1, :v1), 'SB12N', '还没有人提交审核', '没有提交记录时不能签字');
SELECT t.throws(format('SELECT t.b12_submit(%L, %L)', :gA, :v1), '42501', '家长账号不能提交审核');
SELECT t.throws(format('SELECT t.b12_submit(%L, %L)', :off, :v1), '42501', '已停用的 staff 不能提交审核');
SELECT t.throws(format('SELECT t.b12_submit(NULL, %L)', :v1), '42501', '没有设当前账号时不能提交审核');
SELECT t.throws_like(format('SELECT t.b12_submit(%L, %L, %L)', :f6, :v1, repeat('0', 64)), '23514', '摘要不符', '提交时带的摘要与当前内容不符：拒绝');
SELECT t.ok(t.b12_submit(:f6, :v1) IS NOT NULL, 'staff 可以提交草稿当前内容');
SELECT t.ok(t.b12_submit(:f6, :v1) = (SELECT d.submitted_at::text FROM platform.draft_submission d WHERE d.object_id = :v1 AND d.account_id = :f6::uuid)
            AND (SELECT count(*) FROM platform.draft_submission WHERE object_id = :v1) = 1,
            '同一人重复提交同一份内容：只记一次，返回第一次的时间');
SELECT t.ok(t.b12_submitters('map_version', :v1) = :f6, '审核台能读当前内容的提交人');

-- ================= 二、提交人不能签 =================
SELECT t.throws_like(format('SELECT t.b12_sign(%L, %L)', :f6, :v1), 'SB12S', '提交人不能', '提交人不能给自己提交的内容签字（批准）');
SELECT t.throws_like(format('SELECT t.b12_sign(%L, %L, ''rejected'')', :f6, :v1), 'SB12S', '提交人不能', '提交人也不能驳回自己提交的内容');
SELECT t.ok(t.b12_sign(:sf1, :v1) IS NOT NULL AND t.b12_sign(:sf2, :v1) IS NOT NULL, '两名非提交人签字批准');

-- ================= 三、结构性变更：两名非提交人；签字后又提交的人不再计数 =================
SELECT t.ok(t.b12_submit(:sf2, :v1) IS NOT NULL, '签过字的 sf2 也可以再提交同一份内容');
SELECT t.ok(t.b12_submitters('map_version', :v1) = concat_ws(',', :sf2, :f6), '同一份内容可由多人提交，都算提交人');
SELECT t.throws_like(format('SELECT t.b12_publish(%L, %L)', :sf1, :v1), '23514', '都不是提交人',
                     '结构性变更：sf2 成了提交人后它的批准不计数，只剩一名非提交人批准时拒绝发布');
SELECT t.throws_like(format('SELECT t.b12_sign(%L, %L)', :sf2, :v1), 'SB12S', '提交人不能', '成了提交人的 sf2 不能再签');
SELECT t.ok(t.b12_sign(:sf3, :v1) IS NOT NULL, '第三名非提交人签字批准');
-- 发布与读状态分两句：同一语句里的子查询看不到函数刚写入的状态
SELECT t.ok(t.b12_publish(:f6, :v1) IS NOT NULL, '两名非提交人批准后可以发布（发布人可以是提交人）');
SELECT t.ok((SELECT status FROM kge.map_version WHERE id = :v1) = 'published', '9.0.0 已发布');
SELECT t.throws_like(format('SELECT t.b12_submit(%L, %L)', :f6, :v1), '23514', '只能提交草稿', '已发布的版本不能再提交');

-- ================= 四、非结构性变更：一名非提交人；改过的内容要重新提交 =================
SET ROLE starbuddy_kge;
SELECT t.rv_version(:v2, '9.0.1');   -- 与 9.0.0 结构相同
RESET ROLE;
SELECT t.ok(NOT kge.structural_diff(:v2), '9.0.1 相对已发布的 9.0.0 没有结构性差异');
SELECT t.ok(t.b12_submit(:f6, :v2) IS NOT NULL AND t.b12_sign(:sf1, :v2) IS NOT NULL, 'f6 提交、sf1 批准');
SET ROLE starbuddy_kge;
UPDATE kge.knowledge_node SET examples = '{c-b12}' WHERE map_version_id = :v2 AND id = 'CHN.REV.T.A';
RESET ROLE;
SELECT t.ok(t.b12_submitters('map_version', :v2) = '', '内容改过后，旧摘要的提交不再算当前内容的提交');
SELECT t.throws_like(format('SELECT t.b12_sign(%L, %L)', :sf2, :v2), 'SB12N', '还没有人提交审核', '改过的内容没有重新提交：不能签');
SELECT t.ok(t.b12_submit(:sf1, :v2) IS NOT NULL, '改稿人 sf1 提交改过的内容');
SELECT t.throws_like(format('SELECT t.b12_sign(%L, %L)', :sf1, :v2), 'SB12S', '提交人不能', '改稿并提交的 sf1 不能签自己的改动');
SELECT t.ok(t.b12_sign(:f6, :v2) IS NOT NULL, 'f6 不是新内容的提交人，可以签');
SELECT t.ok(t.b12_submit(:f6, :v2) IS NOT NULL, 'f6 签字后又提交同一份内容');
SELECT t.throws_like(format('SELECT t.b12_publish(%L, %L)', :sf1, :v2), '23514', '需要一名不是提交人',
                     '非结构性变更：唯一的批准人也是提交人时拒绝发布');
SELECT t.ok(t.b12_sign(:sf2, :v2) IS NOT NULL AND t.b12_publish(:sf1, :v2) IS NOT NULL,
            '非结构性变更：一名非提交人批准即可发布（发布人可以是提交人）');
SELECT t.ok((SELECT status FROM kge.map_version WHERE id = :v2) = 'published', '9.0.1 已发布');

-- ================= 五、0084 之前的批准（没有提交记录）：要补提交才能发布 =================
SET ROLE starbuddy_kge;
SELECT t.rv_version(:v3, '9.0.2');
RESET ROLE;
WITH r AS (INSERT INTO kge.content_review (object_type, object_id, risk_level, decision, decided_at, digest, basis_code)
           VALUES ('map_version', :v3, 'high', 'approved', clock_timestamp(), kge.map_version_digest(:v3), 't') RETURNING id, decided_at)
INSERT INTO platform.content_signoff (content_review_id, account_id, signed_at) SELECT id, :sf1, decided_at FROM r;
SELECT t.throws_like(format('SELECT t.b12_publish(%L, %L)', :sf2, :v3), 'SB12N', '还没有人提交审核',
                     '有批准、摘要一致但当前内容没有提交记录：拒绝发布');
SELECT t.ok(t.b12_submit(:f6, :v3) IS NOT NULL AND t.b12_publish(:sf2, :v3) IS NOT NULL,
            '补上提交（提交人不是原批准人）后，原批准计数，可以发布');

-- ================= 六、内容版本：同样的规则（只需一名非提交人） =================
INSERT INTO platform.curriculum_version (id, region, exam_year, grade, textbook_version, subject, content_version) VALUES
  (:c1, 'nanjing', 2027, 9, 'syn-b12', 'wenli', '0.1.0'), (:c2, 'nanjing', 2027, 9, 'syn-b12', 'wenli', '0.2.0');
SELECT t.throws_like(format('SELECT t.b12_csign(%L, %L)', :sf1, :c1), 'SB12N', '还没有人提交审核', '内容版本：没有提交记录时不能签字');
SELECT t.throws(format('SELECT t.b12_csubmit(%L, %L)', :gA, :c1), '42501', '内容版本：家长账号不能提交审核');
SELECT t.throws_like(format('SELECT t.b12_csubmit(%L, %L, %L)', :f6, :c1, repeat('0', 64)), '23514', '摘要不符', '内容版本：提交时摘要不符拒绝');
SELECT t.ok(t.b12_csubmit(:f6, :c1) IS NOT NULL, '内容版本：staff 提交当前内容');
SELECT t.ok(t.b12_submitters('content_version', :c1) = :f6, '内容版本：审核台能读当前内容的提交人');
SELECT t.throws_like(format('SELECT t.b12_csign(%L, %L)', :f6, :c1), 'SB12S', '提交人不能', '内容版本：提交人不能签');
SELECT t.ok(t.b12_csign(:sf1, :c1) IS NOT NULL AND t.b12_csubmit(:sf1, :c1) IS NOT NULL, '内容版本：sf1 批准后又提交');
SELECT t.throws_like(format('SELECT t.b12_cpublish(%L, %L)', :sf2, :c1), '23514', '需要一名不是提交人',
                     '内容版本：唯一的批准人也是提交人时拒绝发布');
SELECT t.ok(t.b12_csign(:sf2, :c1) IS NOT NULL AND t.b12_cpublish(:f6, :c1) IS NOT NULL, '内容版本：一名非提交人批准后可以发布');
SELECT t.ok((SELECT status FROM platform.curriculum_version WHERE id = :c1) = 'published', '内容版本 0.1.0 已发布');
SELECT t.throws_like(format('SELECT t.b12_csubmit(%L, %L)', :f6, :c1), '23514', '只能提交草稿', '内容版本：已发布的不能再提交');
-- 0084 之前的批准（没有提交记录）
INSERT INTO platform.release_record (line, action, curriculum_version_id, subject, decision, digest, basis_code, signer, decided_at)
VALUES ('content_version', 'review', :c2, 'wenli', 'approved', platform.content_version_digest(:c2), 't', :sf1, clock_timestamp());
SELECT t.throws_like(format('SELECT t.b12_cpublish(%L, %L)', :sf2, :c2), 'SB12N', '还没有人提交审核', '内容版本：有批准但没有提交记录时拒绝发布');
SELECT t.ok(t.b12_csubmit(:f6, :c2) IS NOT NULL AND t.b12_cpublish(:sf2, :c2) IS NOT NULL, '内容版本：补上提交后可以发布');

-- ================= 七、提交记录只经函数写、只追加 =================
SELECT t.ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['starbuddy_bff', 'starbuddy_learning', 'starbuddy_review', 'starbuddy_scheduler', 'starbuddy_insight',
                                                   'starbuddy_kge', 'starbuddy_kge_read', 'starbuddy_report', 'starbuddy_eraser']) r(role),
                                   unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p(priv)
                         WHERE has_table_privilege(r.role, 'platform.draft_submission', p.priv)),
            '应用角色对提交记录表没有任何表权限（只能经提交函数写、经提交人函数读）');
SET ROLE starbuddy_kge;
SELECT t.throws(format('SELECT kge.submit_map_version(%L, kge.map_version_digest(%L))', :v3, :v3), '42501', '知识服务不能提交审核');
SELECT t.throws(format('SELECT * FROM platform.draft_submitters(''map_version'', %L)', :v3), '42501', '知识服务读不到提交人');
RESET ROLE;
SET ROLE starbuddy_learning;
SELECT t.throws(format('SELECT platform.submit_content_version(%L, repeat(''0'', 64))', :c2), '42501', '学习服务不能提交内容版本');
RESET ROLE;
SET ROLE starbuddy_review;
SELECT t.throws(format('SELECT platform.check_draft_signer(''map_version'', %L, repeat(''0'', 64), %L)', :v3, :sf1), '42501', '审核台不能直接调签字人检查');
SELECT t.throws(format('SELECT platform.draft_digest(''map_version'', %L)', :v3), '42501', '审核台不能直接调内部摘要函数');
RESET ROLE;
SELECT t.throws($$UPDATE platform.draft_submission SET account_id = account_id$$, '42501', '超级用户也不能改提交记录（触发器）');
SELECT t.throws($$DELETE FROM platform.draft_submission$$, '42501', '超级用户也不能删提交记录');
SELECT t.throws($$TRUNCATE platform.draft_submission$$, '42501', '提交记录不能清空');
SELECT t.throws_like(format($$INSERT INTO platform.draft_submission (line, object_id, digest, account_id) VALUES ('map_version', %L, repeat('a', 64), %L)$$, :v3, :gA),
                     '23514', 'staff', '提交记录只收教研账号（库层守卫）');
SELECT t.ok((SELECT strategy = 'exempt' AND exempt_reason LIKE '%只含教研账号%' FROM platform.personal_table_registry
              WHERE nspname = 'platform' AND relname = 'draft_submission'), '提交记录表登记为豁免（只含教研账号）');
