-- 0089 platform · 导出包加入原始作答（specs/b16-export-raw-answers 第三节；w13 B16 剩余“导出不含原始作答”）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、权限、画像可见范围）。
-- 请以单事务执行（psql -1）。不在任何共享环境执行。
-- 依赖：0004（作答与证据）、0035（清单与导出）、0065（starbuddy_authz 对证据的列授权）、0082（BFF 不读证据表）、
--       0088（导出受众与构建函数 platform.export_build）。排在 0088 之后。
--
-- 规格第六节七条 2026-12-18 按默认确认：
--   1. 可携带权含作答原文与作答记录；
--   2. 判分结果（grade_result、grade_dimension）不导出；模型推断（skill_observation、error_attribution）不导出（规则 11）；
--   3. 只导出学生写的、选的与转写：response_text、response_choice、ocr_transcription、asr_transcription；
--      判分点片段、验证器轨迹（系统处理）与交互信号、语音特征（行为数据，规则 12）不导出；
--   4. 家长与本人都给（both）；
--   5. 不另设大小上限：单包超过 8 MB 时沿用 0081 的行为（暂存失败，BFF 回 503，不截断）；
--   6. 导出 evidence_id、response_evidence_id，用来把作答记录与原文对上（随机 UUID，不含个人信息）；
--   7. 执行位置排在 0088 之后。
-- 做法：
--   - 只改清单两行（attempt → attempts、evidence_event → responses），导出构建函数不动；
--   - 导出构建函数的属主 starbuddy_authz 原来只有证据表的 5 列（0065：审核台看作答原文），补授 subject、item_id 两列；
--     作答表 0035 起已有整表 SELECT。不给任何服务新增读权限。
--   - 不导出：幂等键、请求 ID、入库时间、准入状态、能力坐标、对象存储引用、来源方法。
-- 回滚见 0089 down：两行恢复为不导出，收回两列授权。

UPDATE platform.personal_table_registry
   SET export_topic = 'attempts',
       export_columns = ARRAY['subject', 'item_id', 'occurred_at', 'elapsed_sec', 'hint_level_used', 'self_report', 'response_evidence_id'],
       export_filter = NULL,
       export_audience = 'both'
 WHERE nspname = 'platform' AND relname = 'attempt';

UPDATE platform.personal_table_registry
   SET export_topic = 'responses',
       export_columns = ARRAY['evidence_id', 'occurred_at', 'subject', 'item_id', 'kind', 'payload'],
       export_filter = 'kind IN (''response_text'', ''response_choice'', ''ocr_transcription'', ''asr_transcription'')',
       export_audience = 'both'
 WHERE nspname = 'platform' AND relname = 'evidence_event';

DO $$
BEGIN
  IF (SELECT count(*) FROM platform.personal_table_registry
       WHERE (nspname, relname) IN (('platform', 'attempt'), ('platform', 'evidence_event')) AND export_topic IS NOT NULL) <> 2 THEN
    RAISE EXCEPTION '0089：清单里没有找到作答与证据两行';
  END IF;
END $$;

GRANT SELECT (subject, item_id) ON platform.evidence_event TO starbuddy_authz;
