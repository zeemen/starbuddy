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

## PR 2（迁移 0076）
- 建档进度只加四个步骤名（`routine`、`sleep`、`accompany`、`expectation`）：规格第二节第 3 条写的“五个”是第七节第 4 条确认前的说法，家校沟通不进建档步骤，所以不加。
- 收回 BFF 对 `platform.guardian_report` 的 `INSERT` 后，原来借 BFF 身份往旧表插测试数据的五处改为由建库身份插入，读与删的 RLS 断言不变：
  `20_rls_household`、`79q_erasure_coverage`、`79zn_erasure_fence`（封口改用建库身份写，仍被拒）、`race_sie.sh` 的 S7。
- `79p_erasure` 的导出列白名单只对旧表的 `content` 放行：字典不再指向它，但旧表留表期间仍导出（有存量也给家长看）。删表时一并去掉这条例外。
- 回滚 0076 时，若已有这五项的家长观察或新步骤的进度，回滚中止（与 0057 同一做法），不替家长删数据。
