-- 0087 能力观测与错因带证据等级（specs/b18-observation-evidence-level 第三节第 1 条）。
-- 全部合成数据（规则 8）：本文件自建一户一名学生，以学习服务角色写观测与错因（RLS 照常生效）。整个文件在一个事务里，结束回滚。
-- 判据：等级只能是 A、B 或空（未知）；C 与其他值写不进；学习服务写入后不能改等级；洞察服务能读这一列，BFF、复核角色不能。
\set G '''f0870000-0000-4000-8000-0000000000a1'''
\set aS '''f0870000-0000-4000-8000-0000000000a2'''
\set H '''f0870000-0000-4000-8000-0000000000b1'''
\set S '''f0870000-0000-4000-8000-0000000000c1'''
\set R '''f0870000-0000-4000-8000-0000000000d1'''
\set E '''f0870000-0000-4000-8000-0000000000e1'''
BEGIN;

INSERT INTO platform.account (id, kind) VALUES (:G, 'guardian'), (:aS, 'student');
INSERT INTO platform.household (id, created_by_account) VALUES (:H, :G);
INSERT INTO platform.student_profile (id, account_id, household_id, grade, region) VALUES (:S, :aS, :H, 9, 'nanjing');

-- 调用辅助：以学习服务角色写一条观测 / 错因（SET LOCAL ROLE 在 t.throws 的子事务里失败时随之回滚）
CREATE FUNCTION t.iel_obs(lvl text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  SET LOCAL ROLE starbuddy_learning;
  INSERT INTO platform.skill_observation (student_id, subject, skill_local_id, outcome, confidence, algorithm_version, evidence_ids,
                                          source_request_id, evidence_level)
  VALUES ('f0870000-0000-4000-8000-0000000000c1', 'aya', 'K-SYN-0087', 'demonstrated', 0.8, 'syn-obs@0.0.1',
          ARRAY['f0870000-0000-4000-8000-0000000000e1'::uuid], 'f0870000-0000-4000-8000-0000000000d1', lvl)
  RETURNING id INTO v;
  RESET ROLE;
  RETURN v;
END $$;
CREATE FUNCTION t.iel_attr(lvl text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  SET LOCAL ROLE starbuddy_learning;
  INSERT INTO platform.error_attribution (student_id, subject, subject_category, cross_subject_category, confidence, algorithm_version,
                                          evidence_ids, source_request_id, evidence_level)
  VALUES ('f0870000-0000-4000-8000-0000000000c1', 'aya', 'syn_category', 'computation_or_grammar', 0.7, 'syn-attr@0.0.1',
          ARRAY['f0870000-0000-4000-8000-0000000000e1'::uuid], 'f0870000-0000-4000-8000-0000000000d1', lvl)
  RETURNING id INTO v;
  RESET ROLE;
  RETURN v;
END $$;

-- ================= 一、列与约束 =================
SELECT t.ok((SELECT format_type(a.atttypid, a.atttypmod) = 'text' AND NOT a.attnotnull
               FROM pg_attribute a WHERE a.attrelid = 'platform.skill_observation'::regclass AND a.attname = 'evidence_level')
            AND (SELECT format_type(a.atttypid, a.atttypmod) = 'text' AND NOT a.attnotnull
                   FROM pg_attribute a WHERE a.attrelid = 'platform.error_attribution'::regclass AND a.attname = 'evidence_level'),
            '观测与错因都有 evidence_level（text，可空：空 = 未知，按 B）');
SELECT t.ok(t.iel_obs('A') IS NOT NULL AND t.iel_obs('B') IS NOT NULL AND t.iel_obs(NULL) IS NOT NULL,
            '观测：A、B、空都能写');
SELECT t.ok(t.iel_attr('A') IS NOT NULL AND t.iel_attr('B') IS NOT NULL AND t.iel_attr(NULL) IS NOT NULL,
            '错因：A、B、空都能写');
SELECT t.throws($$SELECT t.iel_obs('C')$$, '23514', '观测：C 级写不进（C 不进入学习者模型，库层约束）');
SELECT t.throws($$SELECT t.iel_attr('C')$$, '23514', '错因：C 级写不进');
SELECT t.throws($$SELECT t.iel_obs('a')$$, '23514', '观测：小写或其他值写不进');
SELECT t.throws($$SELECT t.iel_attr('')$$, '23514', '错因：空串写不进（未知只能是空值）');

-- ================= 二、写入后不能改、读权限 =================
SELECT t.ok(NOT has_column_privilege('starbuddy_learning', 'platform.skill_observation', 'evidence_level', 'UPDATE')
            AND NOT has_column_privilege('starbuddy_learning', 'platform.error_attribution', 'evidence_level', 'UPDATE'),
            '学习服务不能改已写的等级（UPDATE 仍只限更正两列）');
SELECT t.throws(format($$SET LOCAL ROLE starbuddy_learning; UPDATE platform.skill_observation SET evidence_level = 'A' WHERE id = %L$$,
                       t.iel_obs('B')), '42501', '学习服务把 B 级观测改成 A 被拒');
SELECT t.ok(has_column_privilege('starbuddy_insight', 'platform.skill_observation', 'evidence_level', 'SELECT')
            AND has_column_privilege('starbuddy_insight', 'platform.error_attribution', 'evidence_level', 'SELECT'),
            '洞察服务能读两张表的等级（0028 的列级口径）');
SELECT t.ok(NOT has_column_privilege('starbuddy_insight', 'platform.skill_observation', 'evidence_level', 'UPDATE')
            AND NOT has_column_privilege('starbuddy_insight', 'platform.error_attribution', 'evidence_level', 'INSERT'),
            '洞察服务对等级没有写权限');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM unnest(ARRAY['starbuddy_bff', 'starbuddy_review', 'starbuddy_scheduler', 'starbuddy_kge']) r(role)
                         WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r.role)
                           AND (has_column_privilege(r.role, 'platform.skill_observation', 'evidence_level', 'SELECT')
                                OR has_column_privilege(r.role, 'platform.error_attribution', 'evidence_level', 'SELECT'))),
            'BFF、复核、定时任务、知识服务都读不到等级');
SELECT t.ok((SELECT count(*) FROM platform.skill_observation WHERE student_id = :S AND evidence_level IS NULL) = 1
            AND (SELECT count(*) FROM platform.skill_observation WHERE student_id = :S AND evidence_level = 'B') = 2,
            '写入的等级原样落库（空值不被改写成别的等级）');

ROLLBACK;
DROP FUNCTION IF EXISTS t.iel_obs(text);
DROP FUNCTION IF EXISTS t.iel_attr(text);
