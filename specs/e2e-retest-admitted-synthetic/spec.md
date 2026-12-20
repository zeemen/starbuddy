# 联调走通复测：已准入的合成题（KGE-04 第二步待人确认 S）· 规格

状态：2026-12-20 起草并确认——方案 B；第六节 2–5 全部按推荐。

## 一、来源与问题

- 来源：`specs/kge-04-mastery-step2/lessons.md` 待人确认 S——“是否在联调里登记一组已准入的合成题并给诊断题补判分口径，走通‘复测写入同一学生模型’”；
  Gate 0 证据包 H1“复测”分项仍是“不满足（真实调度在合成内容下走不到复测）”（`docs/gates/gate-0-evidence.md` 第 42、226 行）。
- 现状：`make e2e-cohort` 复测 0 次。掌握重放里数学证据全部不计入：
  - `no_grade` 80 条：插件 diagnose 契约不返回判分，诊断作答没有 `grade_result`（`mastery/evidence.py` 第 140 行；第一步 #23，`specs/mastery-estimate-sprint4/spec.md`）；
  - `pending_review` 36 条：联调用的 6 道阿鸦题来自真实内容包，721 道全是 `source_unverified`，阿鸦判分带 `content_not_admitted`、
    `human_review_required = true`（`adapters/aya/src/adapter.ts` 第 280–290 行），平台核对也按 `platform.item.admission` 补同一原因
    （`packages/contracts/python/starbuddy_contract/checks.py` 第 201–221 行）；按第一步 #11 不推动门槛。
  - 计入 0 条 → 没有节点键掌握 → 没有复测轮任务 → 不执行复测。

## 二、关键约束（决定方案）

1. **准入要两头都过**：平台只能把准入往更严改，所以只在一次性库里把题升为 `admitted` 不够；阿鸦也得读到“已准入”的题。
   阿鸦换内容包只能经 `AYA_CONTENT_PACK`，而它要求进程同时开 `STARBUDDY_ALLOW_CANDIDATE_CONTRACT=1`（`adapters/aya/src/content.ts` 第 313–317 行）。
2. **基线联调声明“不开候选版开关”**：`tools/e2e-cohort/e2e_cohort/stack.py` 第 155–156 行、第 241–244 行——联调本身验证插件缺省按 1.0.0 工作。
3. **一次性库的准入单向**：升到 `admitted` 后只能再改为 `rejected`，回不去；pytest 会话级共用一个库（`test_e2e_cohort.py`），所以不升真实那 6 道题，另用新的合成题号。
4. **不碰 [NEEDS-HUMAN] 项**：不改迁移、契约、判分（验证器与适配器代码）、掌握逻辑与 `synthetic-test.json` 数值、计量、`evals/` 金标。
   准入走现有闸门 `sign_admission` / `change_admission`（迁移 0039），做法与 `tools/loadtest/loadtest/writepath.py`（合成内容包副本 + 闸门签字）、
   `services/learning/tests/conftest.py`（SYN-ADM）一致。
5. **诊断的 `no_grade` 不在本任务里改**：让插件诊断计入，要么改第一步 #23（掌握逻辑），要么给 diagnose 契约加判分（`packages/contracts`），都需 [NEEDS-HUMAN]。

## 三、方案

- **A 改基线**：基线 20 名学生的阿鸦题整体换成已准入的合成题，阿鸦进程开候选版开关。
  缺点：推翻约束 2 的声明；基线事件、节点、复测计数与全部样例都变，Gate 0 前后对照断档。
- **B 增量切片（推荐）**：沿用 `bff_slice`（zeemen/starbuddy#217）的做法，基线不动，在基线全部断言之后另跑一段“复测切片”：
  - 另起一个阿鸦进程，只给它 `AYA_CONTENT_PACK`（运行时在临时目录生成的合成内容包副本）和候选版开关；基线阿鸦进程与断言不变；
  - 切片自己的合成题、合成学生，题在一次性库里经闸门签到 `admitted`；
  - 复测仍由现有 `RetestTaskScheduler` 读 `retest_task`、时钟推进到 `due_at` 后执行，经同一 grade 写入路径（`ingest.purpose = retest`）。
- **C 只写文档**：维持 0 次，把原因写全，不走通。Gate 0 复测分项继续不满足。

## 四、方案 B 的范围

1. **合成题**：每个合成节点（沿用 `mastery.py` 的 `MATH.E2E.T1.ALG` / `.GEO`）4 道阿鸦填空题，新题号 `SYN-RT-*`，题干与答案自拟，不取真实内容包，
   来源 `self_authored`、授权 `cleared`、审核等级 Q2、准入摘要用全零占位（与 loadtest 相同，注明“不是真实准入依据”）。
   每题自成一族（与基线打标一致）。
2. **登记与准入**：在内容发布之前登记到草稿版本（发布后登记会写 0 行），发布后用合成审核员账号经闸门签到 `admitted`（两轮：`source_unverified → pending_review → admitted`）。
3. **切片学生 4 名**（合成，固定 ID）：
   - R01：同一节点两道不同的题独立做对 → 到“执行” → 建 rung0 复测任务 → 复测做对；
   - R02：同 R01，复测做错；
   - R03：两道都靠高提示做对 → 只建 `hint_followup` 任务，联调调度不执行（反例：确认只执行 scheduled / early）；
   - R04：两道都做错 → 不建任务（反例）。
   每节点 4 道题，保证 R01、R02 复测时选得到没做过的题（避开基线估算里的 `no_item`）。
4. **断言**（新检查 `retest_via_admitted_slice`）：R01、R02 各执行 1 次复测，复测证据 `purpose = retest`、计入掌握重放；R03、R04 没有执行复测；
   切片题的判分 `human_review_required = false`；复测作答同键重放不新增行；基线 `retest_via_retest_task` 照旧（仍 0 次）。
5. **证据包**：新增 `retest_slice.csv`（学生、节点、轮次、原因、复测判定，只写固定 ID 与计数），`checks.json` 多一项，`summary.md` 多一节；
   样例按现有做法重生，连跑逐字节一致。
6. **文档**：`docs/gates/gate-0-evidence.md` 记一笔；`tools/e2e-cohort/README.md`；KGE-04 lessons 的 S 项标为按本 spec 处理；本任务 lessons。
7. **测试**：`services/learning/tests/test_e2e_cohort.py` 补切片断言；`make e2e-cohort CONTRACT_STRICT=1` 连跑两次一致；`make check-fast`。

## 五、不做

- 不改迁移、契约、判分、掌握逻辑与配置数值、计量、金标；不升真实内容包里的任何题。
- 不让插件诊断计入（见约束 5）；基线的 `no_grade` 80 条、`pending_review` 36 条照旧。
- 不改 Gate 0 判定本身：H1“复测”分项写成什么由人定（第六节 4）。
- 复测切片不经 BFF（BFF 路径的复测计量仍由 `bff-test` 与 `db-test` 证明）。

## 六、待人确认（2026-12-20 已确认：1 选 B，2–5 均按推荐）

1. **方案**：A 改基线 / B 增量切片（推荐）/ C 只写文档。
2. **候选版开关只开给切片的阿鸦进程**（推荐）：基线仍验证缺省 1.0.0；切片进程开关仅为读合成内容包副本，运行元数据里写明。
3. **准入依据用占位**（推荐）：全零摘要、合成审核员、合成导出编号，与 loadtest 同一口径；只在一次性库。
4. **Gate 0 H1“复测”分项的写法**：推荐改为“部分满足：已准入合成题的切片走通真实调度复测（2 次）；基线因内容未准入与诊断无判分仍 0 次”。或维持“不满足”，只加注。
   **2026-12-20 补定**：为守 Gate 0 文档“判定只用三种”的口径，实际写成“无法自动判断（需人：已准入合成题的切片走通真实调度复测 2 次；基线因内容未准入与诊断无判分仍 0 次；合成切片能否作 Gate 证据由人定）”。
5. **切片学生构成**：推荐第四节 3 的 4 名（2 名走通 + 2 名反例）。
