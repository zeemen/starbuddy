# 家长观察采集 · lessons

## 起草时核对（2026-12-12，origin/main `b69c1c7`）
- BFF 建档的提交、删除路由不限定字段，字段由库里白名单 `insight.report_field` 决定，所以新增字段主要改迁移与前端。
- 建档视图（0073 版）给家长的 `reports` 只含调用者本人写的家长观察；另一位家长写的看不到。
- 导出主题 `guardian_observations` 与整档删除（0035）、删除封口（0067）已覆盖 `insight.guardian_report`，新字段自动跟随。
- `platform.guardian_report`（0006）仓库里从没有服务读写；它仍在 0035 的个人层表清单与导出主题 `guardian_notes` 里。
- 家长诉求页（`family_goals`）在 staging 保持关。

## 待人确认
- 见规格第七节，共 7 条，确认前不写迁移、不改代码。
