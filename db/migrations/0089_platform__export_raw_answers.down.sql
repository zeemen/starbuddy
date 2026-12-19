-- 0089 回滚：导出包不再含原始作答（specs/b16-export-raw-answers）。
-- 状态：草稿，由人执行，先在副本演练。请以单事务执行（psql -1）。
-- 清单两行恢复为 0035 的不导出（受众按 0088 回填的 both）；收回 starbuddy_authz 对证据表 subject、item_id 两列的读权限
-- （0065 授的 5 列不动）。已生成的导出包与导出任务不动：任务的主题列表照实记着当时导出了什么。

UPDATE platform.personal_table_registry
   SET export_topic = NULL, export_columns = NULL, export_filter = NULL, export_audience = 'both'
 WHERE (nspname, relname) IN (('platform', 'attempt'), ('platform', 'evidence_event'));

REVOKE SELECT (subject, item_id) ON platform.evidence_event FROM starbuddy_authz;
