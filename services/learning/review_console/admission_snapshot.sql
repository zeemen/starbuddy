-- 阿鸦准入快照（specs/math-content-opening 第九节）：由人在跳板上对目标库执行，把标准输出存成文件，再交给
--   python -m review_console.admission_export export|verify --snapshot <文件> --target-label <标签>
--   psql "$PRIMARY_DSN" -X -q -At -v ON_ERROR_STOP=1 -f services/learning/review_console/admission_snapshot.sql > <快照文件>
-- 只读：一个只读、可重复读的事务，切到审核台的读身份 starbuddy_kge，只调用迁移 0042 的只读函数。
-- 只有题号、准入、来源编号与审核记录编号；没有题干、答案、签字人，也没有任何学生数据。
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TimeZone = 'UTC';
-- 库标签由迁移执行器写入（deploy/migrate），不是它管理的库没有标签，导出工具会拒绝
SELECT to_regclass('deploy_meta.target') IS NOT NULL AS has_label \gset
\if :has_label
SELECT coalesce((SELECT label FROM deploy_meta.target), '') AS label \gset
\else
\set label ''
\endif
SET LOCAL ROLE starbuddy_kge;
SELECT json_build_object(
  'format', 'aya-admission-snapshot/1',
  'target_label', nullif(:'label', ''),
  'read_at', now(),
  'versions', (SELECT coalesce(json_agg(json_build_object(
                 'version', s.j -> 'version',
                 'items', (SELECT coalesce(json_agg(json_build_object('item_id', i -> 'item_id', 'admission', i -> 'admission',
                             'source_ref', i -> 'source_ref', 'source_type', i -> 'source_type', 'license_status', i -> 'license_status')
                             ORDER BY i ->> 'item_id'), '[]') FROM jsonb_array_elements(s.j -> 'items') i))), '[]')
                 FROM platform.content_version_list('aya') v, LATERAL (SELECT platform.content_version_snapshot(v.id) AS j) s),
  'records', (SELECT coalesce(json_agg(json_build_object('id', r.id, 'line', r.line, 'action', r.action,
                'curriculum_version_id', r.curriculum_version_id, 'item_id', r.item_id, 'from_admission', r.from_admission,
                'to_admission', r.to_admission, 'review_level', r.review_level, 'applies_review_id', r.applies_review_id,
                'decided_at', r.decided_at) ORDER BY r.decided_at, r.id), '[]')
                FROM platform.release_record_export('aya') r WHERE r.line = 'admission' AND r.action = 'apply'));
COMMIT;
