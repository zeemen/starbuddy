# 审核台题目准入表单分页 · 记录

2026-12-22 实现，按 spec 推荐方案，只改审核台前端。

## 做了什么
- `apps/web/src/lib/review.ts`：`parseAdmissionFilter`、`admissionQuery`、`admissionPage`、`admissionApplyBatch` 四个纯函数，
  与 `ADMISSION_PAGE_SIZE`（50）、`ADMISSION_APPLY_MAX`（200）。`actions.ts` 的上限改用同一个常量，单测核对它与后端
  `AdmissionApplyBody` 的 `max_length` 一致。
- 内容版本页：准入状态与题目编号筛选、翻页、分批执行；链接都带 `#h-cv-admission`，翻页后停在准入这一段（上面的差异表很长）。
- 端到端 `apps/web/e2e/review-admission.spec.ts`：这一页此前没有端到端用例。201 条待执行的用例确认了分两批执行完，库里状态对得上。

## 踩到的
- 筛选是普通 GET 表单，没有 `data-hydrated` 标记；等水合的选择器要把 `method="get"` 的表单排除掉，否则一直等。
- 本机预装的浏览器与项目锁定的 Playwright 版本不同，本地跑端到端要设 `PW_CHROMIUM_EXECUTABLE`。

## 待人确认
1. **差异表的横向滚动区键盘聚焦不到**（axe `scrollable-region-focusable`，WCAG 2.1 A 级）。`DiffTable.tsx` 原有的问题，本次新用例第一次查这一页才发现；
   不在本规格范围，没改，用例的无障碍检查只查准入这一段。改法是给滚动容器加 `tabIndex={0}` 与可读名称；
   别的页面也用 `.table-scroll`，建议另起一个小 PR 逐页核对。
   （2026-12-22 已处理：`specs/table-scroll-focus`。订正：当前 Chromium 能自动聚焦到它，受影响的是没有这个行为的浏览器，另缺角色与名称；用例已改回查整页。）
2. 差异表与签字记录表仍整张列出。721 题首次发布时差异表仍很长，这是有意的（签字人要看到全部差异）。
