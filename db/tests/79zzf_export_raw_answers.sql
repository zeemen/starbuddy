-- 0089 导出包加入原始作答（specs/b16-export-raw-answers 第三节、第五节验收）。全部合成数据（规则 8）。
-- 学生 S1（账号 a1，2012-03 出生，家长 gA）：10 号夹具已有作答原文 e1（response_text “2(x-1)”）与作答 a7、a8；
-- 本文件再给 S1 写一道选择题（证据 EC → 作答 AC）、一段诊断书写（ET，没有作答行），
-- 以及三条不该导出的系统处理记录（验证器轨迹 EV、判分点片段 ES、交互信号 EI）；给 S2 写一条作答原文 E2X，验证不串学生。
-- 时钟：同 79zze，把 platform.auth_now() 换成读 t.zzf_clock 的版本（S1 在 2027-04 满 14 周岁，能本人导出）。
-- 整个文件在一个事务里，结束回滚（时钟函数一并恢复）。用 79m 的 t.m_as（以某角色、某账号执行）。
\set S1 '''c1000000-0000-4000-8000-0000000000c1'''
\set aS1 '''a1000000-0000-4000-8000-0000000000a1'''
\set S2 '''c2000000-0000-4000-8000-0000000000c2'''
\set gA '''a0000000-0000-4000-8000-00000000000a'''
\set EC '''f0890000-0000-4000-8000-0000000000e1'''
\set ET '''f0890000-0000-4000-8000-0000000000e2'''
\set EV '''f0890000-0000-4000-8000-0000000000e3'''
\set ES '''f0890000-0000-4000-8000-0000000000e4'''
\set EI '''f0890000-0000-4000-8000-0000000000e5'''
\set E2X '''f0890000-0000-4000-8000-0000000000e6'''
\set AC '''f0890000-0000-4000-8000-0000000000a1'''
BEGIN;
CREATE TABLE t.zzf_clock (now timestamptz NOT NULL);
INSERT INTO t.zzf_clock VALUES ('2027-04-01 02:00:00+00');
GRANT SELECT ON t.zzf_clock TO starbuddy_authz;
CREATE OR REPLACE FUNCTION platform.auth_now() RETURNS timestamptz
  LANGUAGE sql VOLATILE SET search_path = pg_catalog AS $$ SELECT now FROM t.zzf_clock $$;
CREATE FUNCTION t.zzf(p_acct uuid, p_sql text) RETURNS text LANGUAGE sql AS $$ SELECT t.m_as('starbuddy_bff', p_acct, p_sql) $$;

-- ================= 一、清单与授权 =================
SELECT t.ok((SELECT export_topic = 'attempts' AND export_audience = 'both' AND export_filter IS NULL
                    AND export_columns = ARRAY['subject', 'item_id', 'occurred_at', 'elapsed_sec', 'hint_level_used', 'self_report',
                                               'response_evidence_id']
               FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'attempt'),
            '作答记录登记为导出主题 attempts：七列（题目、时间、用时、提示级别、自评、作答证据），家长与本人都导出');
SELECT t.ok((SELECT export_topic = 'responses' AND export_audience = 'both'
                    AND export_columns = ARRAY['evidence_id', 'occurred_at', 'subject', 'item_id', 'kind', 'payload']
                    AND export_filter = 'kind IN (''response_text'', ''response_choice'', ''ocr_transcription'', ''asr_transcription'')'
               FROM platform.personal_table_registry WHERE nspname = 'platform' AND relname = 'evidence_event'),
            '作答原文登记为导出主题 responses：六列，只取学生写的、选的与转写四类');
SELECT t.ok(NOT EXISTS (SELECT 1 FROM platform.personal_table_registry g, unnest(g.export_columns) c
                         WHERE g.nspname = 'platform' AND g.relname IN ('attempt', 'evidence_event')
                           AND c IN ('request_idempotency_key', 'request_id', 'recorded_at', 'admission', 'skill_local_id', 'media_ref',
                                     'source_method', 'attempt_id', 'student_id')),
            '两个主题都不导出幂等键、请求 ID、入库时间、准入状态、能力点、媒体引用、来源方法与学生键');
SELECT t.ok((SELECT count(*) FROM platform.personal_table_registry WHERE export_topic IN ('attempts', 'responses')) = 2,
            '主题键 attempts、responses 各只用一次');
SELECT t.ok(has_column_privilege('starbuddy_authz', 'platform.evidence_event', 'subject', 'SELECT')
            AND has_column_privilege('starbuddy_authz', 'platform.evidence_event', 'item_id', 'SELECT')
            AND NOT has_column_privilege('starbuddy_authz', 'platform.evidence_event', 'request_idempotency_key', 'SELECT')
            AND NOT has_column_privilege('starbuddy_authz', 'platform.evidence_event', 'admission', 'SELECT')
            AND NOT has_column_privilege('starbuddy_bff', 'platform.evidence_event', 'subject', 'SELECT'),
            '导出构建的属主 authz 能读证据的学科与题目两列（0089），读不到幂等键与准入状态；BFF 照旧读不到证据表（0082）');

-- ================= 二、夹具：学习服务写作答与系统处理记录 =================
SET ROLE starbuddy_learning;
INSERT INTO platform.evidence_event (evidence_id, occurred_at, student_id, subject, kind, item_id, skill_local_id, admission, payload,
  source_method, request_id, request_idempotency_key) VALUES
  (:EC, '2026-10-12 11:30:00+00', :S1, 'aya', 'response_choice', 'synthetic-0301-07', 'K-QF-0301', 'admitted', '{"choice": "C"}',
   'grade', gen_random_uuid(), 'synthetic-0089-choice-0001'),
  (:ET, '2026-10-12 11:40:00+00', :S1, 'aya', 'response_text', 'synthetic-0301-07', 'K-QF-0301', 'admitted',
   '{"text": "合成：诊断书写第一步"}', 'diagnose', gen_random_uuid(), 'synthetic-0089-diag-0001'),
  (:EV, '2026-10-12 11:31:00+00', :S1, 'aya', 'verifier_trace', 'synthetic-0301-07', 'K-QF-0301', 'admitted',
   '{"sampled_points": 7, "agreeing_points": 7, "reason_codes": ["synthetic_trace_marker"]}', 'grade', gen_random_uuid(),
   'synthetic-0089-trace-0001'),
  (:ES, '2026-10-12 11:32:00+00', :S1, 'aya', 'scoring_point_span', 'synthetic-0301-07', 'K-QF-0301', 'admitted',
   '{"source_evidence_id": "e1000000-0000-4000-8000-000000000001", "span_start": 0, "span_end": 3}', 'grade', gen_random_uuid(),
   'synthetic-0089-span-0001'),
  (:EI, '2026-10-12 11:33:00+00', :S1, 'aya', 'interaction_signal', 'synthetic-0301-07', 'K-QF-0301', 'admitted',
   '{"signal_code": "synthetic_signal_marker", "value": 1}', 'grade', gen_random_uuid(), 'synthetic-0089-signal-0001'),
  (:E2X, '2026-10-12 11:30:00+00', :S2, 'aya', 'response_text', 'synthetic-0301-07', 'K-QF-0301', 'admitted',
   '{"text": "合成：别的学生的作答"}', 'grade', gen_random_uuid(), 'synthetic-0089-other-0001');
INSERT INTO platform.attempt (attempt_id, occurred_at, student_id, subject, item_id, elapsed_sec, hint_level_used, self_report,
  response_evidence_id, request_idempotency_key) VALUES
  (:AC, '2026-10-12 11:30:00+00', :S1, 'aya', 'synthetic-0301-07', 42, 2, 'unsure', :EC, 'synthetic-0089-choice-0001');
RESET ROLE;

-- ================= 三、家长导出与本人导出 =================
SELECT t.zzf(:gA, format('SELECT platform.export_student_data(%L)::text', :S1))::jsonb AS theirs \gset
SELECT t.zzf(:aS1, 'SELECT platform.export_own_data()::text')::jsonb AS mine \gset
CREATE TABLE t.zzf_pkg (who text PRIMARY KEY, pkg jsonb NOT NULL);
INSERT INTO t.zzf_pkg VALUES ('家长导出', :'theirs'), ('本人导出', :'mine');

SELECT t.ok((pkg -> 'topics') ?& ARRAY['attempts', 'responses'], who || '含 attempts、responses 两个主题') FROM t.zzf_pkg ORDER BY who;
SELECT t.ok((SELECT array_agg(x ->> 'response_evidence_id' ORDER BY x ->> 'response_evidence_id')
               FROM jsonb_array_elements(pkg -> 'topics' -> 'attempts') x)
            = (SELECT array_agg(response_evidence_id::text ORDER BY response_evidence_id::text) FROM platform.attempt WHERE student_id = :S1::uuid),
            who || '：作答记录恰好是这个学生的全部作答（' || jsonb_array_length(pkg -> 'topics' -> 'attempts') || ' 行）')
  FROM t.zzf_pkg ORDER BY who;
SELECT t.ok((pkg -> 'topics' -> 'attempts') @> jsonb_build_array(jsonb_build_object(
               'subject', 'aya', 'item_id', 'synthetic-0301-07', 'elapsed_sec', 42, 'hint_level_used', 2, 'self_report', 'unsure',
               'response_evidence_id', :EC::text)),
            who || '：作答记录带用时、提示级别、自评与作答证据 ID') FROM t.zzf_pkg ORDER BY who;
SELECT t.ok((SELECT array_agg(x ->> 'evidence_id' ORDER BY x ->> 'evidence_id') FROM jsonb_array_elements(pkg -> 'topics' -> 'responses') x)
            = (SELECT array_agg(evidence_id::text ORDER BY evidence_id::text) FROM platform.evidence_event
                WHERE student_id = :S1::uuid AND kind IN ('response_text', 'response_choice', 'ocr_transcription', 'asr_transcription')),
            who || '：作答原文恰好是这个学生写的、选的与转写（' || jsonb_array_length(pkg -> 'topics' -> 'responses') || ' 行）')
  FROM t.zzf_pkg ORDER BY who;
SELECT t.ok((pkg -> 'topics' -> 'responses') @> jsonb_build_array(
               jsonb_build_object('evidence_id', 'e1000000-0000-4000-8000-000000000001', 'kind', 'response_text',
                                  'subject', 'aya', 'item_id', 'synthetic-0301-07', 'payload', jsonb_build_object('text', '2(x-1)')),
               jsonb_build_object('evidence_id', :EC::text, 'kind', 'response_choice', 'payload', jsonb_build_object('choice', 'C')),
               jsonb_build_object('evidence_id', :ET::text, 'kind', 'response_text',
                                  'payload', jsonb_build_object('text', '合成：诊断书写第一步'))),
            who || '：作答原文含写的、选的与诊断书写（没有作答行的书写也在）') FROM t.zzf_pkg ORDER BY who;
SELECT t.ok(EXISTS (SELECT 1 FROM jsonb_array_elements(pkg -> 'topics' -> 'attempts') a, jsonb_array_elements(pkg -> 'topics' -> 'responses') r
                     WHERE a ->> 'response_evidence_id' = :EC::text AND r ->> 'evidence_id' = a ->> 'response_evidence_id'),
            who || '：作答记录与作答原文靠 response_evidence_id = evidence_id 对上') FROM t.zzf_pkg ORDER BY who;
SELECT t.ok(position(:EV IN pkg::text) = 0 AND position(:ES IN pkg::text) = 0 AND position(:EI IN pkg::text) = 0
            AND position('synthetic_trace_marker' IN pkg::text) = 0 AND position('synthetic_signal_marker' IN pkg::text) = 0
            AND NOT (pkg::text ~ '"(sampled_points|agreeing_points|reason_codes|span_start|span_end|signal_code)"'),
            who || '：验证器轨迹、判分点片段、交互信号都不在包里') FROM t.zzf_pkg ORDER BY who;
SELECT t.ok(position(:E2X IN pkg::text) = 0 AND position('别的学生的作答' IN pkg::text) = 0 AND position(:S2 IN pkg::text) = 0,
            who || '：不含别的学生的作答') FROM t.zzf_pkg ORDER BY who;
SELECT t.ok(NOT EXISTS (SELECT 1 FROM jsonb_array_elements((pkg -> 'topics' -> 'attempts') || (pkg -> 'topics' -> 'responses')) x,
                               jsonb_object_keys(x) k
                         WHERE k IN ('request_idempotency_key', 'request_id', 'recorded_at', 'admission', 'skill_local_id', 'media_ref',
                                     'source_method', 'attempt_id', 'student_id'))
            AND position('synthetic-0089-' IN pkg::text) = 0 AND position('synthetic-aya-grade-' IN pkg::text) = 0,
            who || '：两个主题没有白名单外的列（幂等键、请求 ID、准入状态等），幂等键原值也不出现') FROM t.zzf_pkg ORDER BY who;
SELECT t.ok((SELECT row_count >= 6 AND topics @> ARRAY['attempts', 'responses'] FROM platform.export_job
              WHERE id = (pkg ->> 'export_job_id')::uuid),
            who || '：导出审计记下两个新主题，行数含作答') FROM t.zzf_pkg ORDER BY who;
ROLLBACK;
