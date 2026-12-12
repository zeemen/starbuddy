# 家长观察采集 · lessons

## 起草时核对（2026-12-12，origin/main `b69c1c7`）
- BFF 建档的提交、删除路由不限定字段，字段由库里白名单 `insight.report_field` 决定，所以新增字段主要改迁移与前端。
- 建档视图（0073 版）给家长的 `reports` 只含调用者本人写的家长观察；另一位家长写的看不到。
- 导出主题 `guardian_observations` 与整档删除（0035）、删除封口（0067）已覆盖 `insight.guardian_report`，新字段自动跟随。
- `platform.guardian_report`（0006）仓库里从没有服务读写；它仍在 0035 的个人层表清单与导出主题 `guardian_notes` 里。
- 家长诉求页（`family_goals`）在 staging 保持关。

## 待人确认
- 规格第七节 7 条——**已定（2026-12-12 用户经菜单确认，全部按默认）**：
  1. 落 `insight.guardian_report.value`；
  2. 五项都收原文 `{"text": …}`，1–200 字，结构化等有消费方时再加；
  3. `platform.guardian_report` 留表，收回 BFF 的 `INSERT`，注释写明停用，删表另议；
  4. 家校沟通只在家长建档首页随时可填，不进建档步骤，不做定期提醒；
  5. 不接任何消费方；
  6. 输入框下统一提示不要写孩子的身体、心理情况和学校、班级、老师的名字（文案待教研定稿）；
  7. 家长期望只作叙述文本，不指向家长诉求页（`family_goals` 在 staging 关）。
