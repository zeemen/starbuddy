# 判断陈述显示节点名 · 实施记录

## 第一步（学习服务）
- 名称校验放在 `node_names.display_name`，渲染规则在代入 `{node_name}` 时调用它；`node_name_missing` 也用它——校验只有一份。
- `{node_name}` 只取自调用方传入的名称表，判断 `value` 里的同名键不生效（有测试与变异）。`{node_id}` / `{target_id}` 未改，
  现有 `test_mastery_profile.py`、`test_report.py` 里的编码断言逐字未动。
- 档案页摘要：只对用了 `{node_name}` 的判断追加 `name|claim_id|名称` 行，所以现有页面的摘要与 `COMPILER_VERSION` 都不变，上线后不会整体重编。
- 档案页取名在保存点（`conn.transaction()` 嵌套）里做：取名失败不让外层事务失效，只当作全部查不到。
- 跨语言口径测试单独放在 `tests/test_node_names_bff_parity.py`：掌握变异测试的临时目录只复制学习服务，读不到 BFF 源码。
