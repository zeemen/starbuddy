-- 讲评课验收清单 A 节：证据情境只读导出（specs/lesson-acceptance-auto-a 第二节第 2 条）。
-- 由人在本地或 staging 用只读身份执行（待人确认 #1），检查器只读导出文件，不连库；不在生产执行（规则 9）。
-- 只按测试者列出的合成账号作答 ID 查（规则 8）；只输出作答 ID、作答时间、作答的证据情境与提示等级、这次作答各条证据的情境，
-- 不输出学生 ID、作答原文、判分、错因与载荷（规则 8、13）。
--
-- 用法（三个 psql 变量都必填；sql_sha256 是本文件的 SHA-256，检查器据此确认用的是这份查询）：
--   psql "$DSN" -X -q -tA -v ON_ERROR_STOP=1 \
--     -v ids='{作答ID1,作答ID2}' -v env=staging \
--     -v sql_sha256="$(sha256sum evals/lesson-acceptance/sql/export-a.readonly.sql | cut -d' ' -f1)" \
--     -f evals/lesson-acceptance/sql/export-a.readonly.sql > 导出.json
--
-- “这次作答的证据”：作答证据（response_evidence_id），加同一学生、同一请求幂等键、同一道题的其他证据；
-- 交互信号、语音特征不属于某次作答（迁移 0017 evidence_event_kind_applies），不计。
BEGIN TRANSACTION READ ONLY;

SELECT json_build_object(
         'schema_version', 'lesson-acceptance-evidence/0.1',
         'environment', :'env',
         'exported_at', to_char(now() AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD"T"HH24:MI:SS"+08:00"'),
         'sql_sha256', :'sql_sha256',
         'row_count', count(*),
         'rows', coalesce(json_agg(json_build_object(
                   'attempt_id', r.attempt_id,
                   'occurred_at', r.occurred_at,
                   'attempt_evidence_kind', r.attempt_evidence_kind,
                   'hint_level_used', r.hint_level_used,
                   'evidence_kinds', r.evidence_kinds) ORDER BY r.attempt_id), '[]'::json))
  FROM (
    SELECT a.attempt_id::text AS attempt_id,
           to_char(a.occurred_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD"T"HH24:MI:SS"+08:00"') AS occurred_at,
           a.evidence_kind AS attempt_evidence_kind,
           a.hint_level_used,
           (SELECT coalesce(json_agg(DISTINCT e.evidence_kind), '[]'::json)
              FROM platform.evidence_event e
             WHERE e.student_id = a.student_id
               AND e.kind NOT IN ('interaction_signal', 'speech_features')
               AND (e.evidence_id = a.response_evidence_id
                    OR (e.request_idempotency_key = a.request_idempotency_key AND e.item_id = a.item_id))) AS evidence_kinds
      FROM platform.attempt a
     WHERE a.attempt_id = ANY (:'ids'::uuid[])
  ) r;

ROLLBACK;
