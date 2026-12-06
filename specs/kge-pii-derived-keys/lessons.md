# 个人信息检查不误判机器派生的键与哈希 · 实现记录

规格：`spec.md`。

## 一、实现要点

1. `knowledge/lint/checks.py`：新增 `_DERIVED_KEY`（派生格式）、`_mask_derived`；`pii_hits` 先换占位再扫。
   改在 `pii_hits` 一处，页面体检、全量重编（`compiler/full.assert_public`）、变式题（`variants/explore.assert_public`）一起修好。
2. `tests/test_lint.py`：3 组回归测试（结构位置不误判；裸写、位数不对、非整串照拦；`pii_hits` 单元）。
3. `tests/mutations.sh`：2 条变异（去掉放行；放行范围扩到正文裸写）。在本机逐条手工改坏后跑 `tests/test_lint.py`，都失败（被发现）。

## 二、结果

- 抽样复核：80 万个随机派生串（整串、正文引用、原句占位三种位置）零误判。修复前约 0.05%～0.07%。
- `make knowledge-test`：744 项通过。

## 待人确认

1. 放行只看格式，不看这个键在不在快照里。不带快照跑体检时（本机自查），把手机号伪装成 16 位十六进制派生键的写法拦不住；
   导出与发布都带快照，会被引用检查拦下。如要在体检里也核对快照，再定。
