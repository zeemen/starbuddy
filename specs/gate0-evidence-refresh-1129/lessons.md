# Gate 0 证据包刷新 · 实现记录

- 规格：`spec.md`（2026-11-29 用户确认，第五节五条都按默认）。一个 PR，只改文档，外加一处测试修复（见下方第 2 条）。

## 改了什么
| 位置 | 改动 |
|---|---|
| `docs/gates/gate-0-evidence.md` | 按 `91cb9d2` 逐条重写 H1–H5、S1–S5；补“与上一版的差异”；“运行检查”一节换成本次分段运行的摘录 |
| `docs/gates/w13-debt-and-decisions.md` | 新增“2026-11-30 核对（阻断级）”一节（B01–B24 的现状、变化与依据）；原表不改；B18 的“默认建议”列退回 #75 之前的原文（那一列由人定） |
| `specs/evidence-attributes-sprint1/lessons.md` 第 8 条、`specs/sie-evidence-level-claims/lessons.md` 待人确认 | 改正 #75 写错的“KGE 侧按等级过滤未做” |
| `db/tests/78_metering_v2.sql` | 日期炸弹修复（第 2 条） |

## 实现时定下的细节
1. **结论有变化的只有 S1**：“无法自动判断（需人）”→“满足”。上一版需人的原因（阿鸦只在未签字候选版下 6/6、三科版本口径不一致）已消除。S3a 的写法改回三个判定词之一，理由不变；其余条件级判定不变。分项变化见证据包文末。
2. **日期炸弹**：`db/tests/78_metering_v2.sql` 把 `v12-pilot@1` 的发布时刻写死为 2026-11-30 00:00 UTC，靠它晚于 `60_metering.sql` 按真实时钟发布的合成配置。真实时间过了这一刻，断言必败，`main` 上所有 PR 的 contracts 组都会红。改用 `clock_timestamp()`，断言意图不变；只改测试，不改迁移与计量函数。
3. **全量 `make check` 分段跑**：本机一遍超过两小时，超出会话里单个后台任务的时长上限。按 `check` 的先决目标原顺序拆成几段，`db-mutation` 按 CI 的做法分片。证据包逐段写明提交、时间与结果。
4. **本机没通过的两处照实写**：`glyphs.spec` DPR2 两例（本机 Chromium 渲染差异，引用 CI 通过的 run）；`knowledge-mutation` 对照超时（见待人确认）。

## 待人确认
- S1 改为“满足”是否认可（T02 一致性夹具独立复核、T03 平台侧核对只覆盖 grade / diagnose 仍未做，已在证据包里写明，不影响通过线）。
- `services/knowledge/tests/mutations.sh` 的对照只给 120 秒，本机整套知识服务测试已要 182 秒，本机 `knowledge-mutation` 因此跑不成。修正属于测试脚本，另起任务，不在本 PR。
- `db-mutation` 已有 1306 条变异，本机全量约 1 小时 50 分钟；`Makefile` 注释仍写“约 1–2 分钟”。是否更新注释或调整本机默认分片，另定。
