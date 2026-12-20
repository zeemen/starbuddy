# 联调走通复测：已准入的合成题 · 经验、偏差与待人确认

规格：`specs/e2e-retest-admitted-synthetic/spec.md`（方案 B 增量切片，第六节 2–5 按推荐，2026-12-20 确认）。
实现：`tools/e2e-cohort/e2e_cohort/retest_slice.py`（新）、`tools/e2e-cohort/node/aya-register.mts`（新）、`checks.py` 的
`retest_via_admitted_slice`、`runner.py`、`evidence.py`（`retest_slice.csv`、`summary.md` 一节）、`stack.py`（`running_stack(before_publish=…)`）、
`replay.py`（`RetestTaskScheduler(items_of_node=…)`，缺省不变）；测试 `services/learning/tests/test_e2e_cohort.py`；样例 `tools/e2e-cohort/sample/`。
没有改迁移、契约、适配器代码、学习服务业务代码、掌握配置数值与 `evals/`。

## 结果

- 切片复测 **2 次**：R01（代数节点）复测做对、R02（几何节点）复测做错，都是 rung0、`reason = scheduled`、`ingest.purpose = retest`，
  都计入掌握重放；执行的那条复测轮任务被学习服务的重算关闭为 `passed` / `failed`。R03（3 级提示做对）只有 `hint_followup`，R04（做错）没有复测轮任务，都不执行。
- 切片 10 条判分（练习 8、复测 2）全部 `human_review_required = false`；同键整轮重发 10 条全部是重放、零新增、不调适配器。
- 基线不变：`students.csv`、`events.csv`、`nodes.csv`、`retests.csv`、`bff_slice.csv` 与改动前逐字节相同；`checks.json` 原有 14 项逐字相同，
  末尾多 `retest_via_admitted_slice`；`retest_via_retest_task` 仍“通过（0 次，未走到）”。
- `make e2e-cohort CONTRACT_STRICT=1` 连跑两次都是 26 + 21 passed；`make gate0-evidence` 再跑一次与样例逐字节一致（`run_metadata.json` 也一致）。

## 经验

1. **准入两头都要过**：只在库里签 `admitted` 不够，阿鸦按内容包自己的 `admission` 加 `content_not_admitted`；所以切片阿鸦读合成副本
   （副本里的题写 `admitted`），库里再经闸门签到 `admitted`，平台核对（只往更严改）才不补复核原因。
2. **登记必须在发布之前**：`registrationSql` 只往草稿内容版本追加，发布后静默写 0 行。切片题因此在起栈时就登记（`running_stack` 新参数
   `before_publish`，在三科登记之后、`seed_sql` 之前调用）；签准入与打标放到切片开始时（基线全部断言之后）——迁移 0039 允许已发布版本上只改准入，
   地图已发布时以 replica 模式补打标（同 `mastery.seed_sql` 的写法）。这样基线期间库里只多 8 道 `pending_review` 题，不在任何基线学生的题单里。
3. **高提示要用 3 级，不是 4 级**：阿鸦对 `hint_level_used ≥ 4` 把置信度压到 0.5（`HEAVY_HINT_MAX_CONFIDENCE`），掌握分类先查置信度门槛
   （0.6）再查提示，4 级会以 `low_confidence` 被挡掉、走不到 `hint_heavy`。合成配置 `low_hint_max_level = 2`，所以 3 级正好是“高提示”。
4. **复测怎么答不用改回放代码**：`replay.retest_step` 取 `Student.retest_answers[科目][题号]`，切片学生直接给出（R02 全部答错）；
   `RetestTaskScheduler` 只加了可选的 `items_of_node`（切片传自己的 8 道题），基线缺省不变。
5. **连库角色**：切片沿用联调栈的学习服务连接池，连接多半早已开着，连接日志里不一定有新登录；所以把连接日志与结束时的 `pg_stat_activity`
   并起来看，只记并集（新开了哪些连接随池子状态而变，并集是确定的），证据包才逐字节确定。
6. **确定性**：题号、学生 ID、幂等键都由固定标签派生；合成副本按 `sort_keys` 写出，副本摘要（阿鸦 `versionTag` 后缀）每次相同；
   `retest_slice.csv` 不写到期时间（服务器时间）。
7. **全量 `learning-test` 的顺序**：同一 pytest 会话共用一个库，切片题登记要求阿鸦 `suke-2024` 内容版本在联调起栈时仍是草稿。核对过：
   按文件名排序在 `test_e2e_cohort.py` 之前、会发布内容版本的只有 `test_admission_export.py`，它发布的是自己的内容版本（`CV = c0ad…c1`）；
   会发布的其余测试都排在后面。若以后顺序变了导致没登记上，切片标 skipped（严格模式判失败），不会静默通过。

## 与规格的偏差

1. **准入只签一轮**：规格写“两轮：source_unverified → pending_review → admitted”。实际登记脚本把内容包里的 `admitted` 登记为 `pending_review`
   （`registeredAdmission`，与 loadtest 相同），所以闸门只需签一轮 pending_review → admitted；`change_admission` 的方向检查照常生效。
2. **R04“不建任务”的实际含义**：R04 第一道做错后，合成配置下重算给该单元排了一条 `decay` 任务，第二道作答后的重算又把它撤销（`cancelled`）。
   R04 没有复测轮任务（scheduled / early）、没有 `hint_followup`、结束时没有开着的任务，断言按这三条写；`retest_slice.csv` 的 `tasks` 列如实列出
   `decay/-/cancelled=1`。R01、R02 同样各有一条被撤销的 `decay`。
3. **R02 换了节点**：规格写“R02 同 R01”。R01 用代数节点、R02 用几何节点（同样的做法），两个合成节点都覆盖到；R02 复测做错后重算另排一条 rung0（`open`），
   联调调度每名学生只读一次任务，不再执行（与基线口径相同）。
4. **题干不进内容包**：规格写“题干与答案自拟”。答案进内容包；题干只写在 `retest_slice.ITEMS` 里说明“题是自拟的”——真实内容包 721 道题都没有
   `stem` 字段，加题干要过富文本与答案泄露检查，联调用不到题面。
5. **复测作答的写入服务**：与基线一样用进程内 `IngestService(settings, pool, client, mastery=engine)`（不带 `processing` / `inference_level` 两个启动时探测的开关，
   它们只影响观察与错因是否带证据等级），没有经学习服务的复测模块（票据、`/retest` 路由）。

## 待人确认

1. ~~**Gate 0 文档的判定词**：H1“复测”分项写成“部分满足：……”与 `docs/gates/gate-0-evidence.md` 的三词口径冲突。~~
   **已确认（2026-12-20）**：改写进括号，分项判定写“无法自动判断（需人：已准入合成题的切片走通真实调度复测 2 次；基线因内容未准入与诊断无判分仍 0 次；合成切片能否作 Gate 证据由人定）”；开头口径不改。
2. ~~**R04 的反例口径**：是否接受“没有复测轮任务、没有 hint_followup、结束时没有开着的任务”作为“不建任务”（见偏差 2）。~~
   **已确认（2026-12-20）**：接受现口径；被重算撤销的 decay 任务不算“建了任务”，不改合成掌握配置。
3. **样例的提交号**：样例在未提交的工作区重生（`run_metadata.json` 记 `commit = 794751f…`、`worktree_dirty: true`，`starmap/provenance.md` 同步）。
   合入后按 `tools/e2e-cohort/sample/README.md` 的做法在干净工作区重生一次（先例：#217 的 `b9417f4` → `783381c`）。
   **已处理（2026-12-20）**：代码提交 `2e24542` 后在干净工作区重生，`run_metadata.json` 记 `commit = 2e24542…`、`worktree_dirty: false`，除这两项与 `provenance.md` 的证据包提交号外与原样例逐字节相同。
4. **复测切片是否也走学习服务的复测模块**（票据、BFF `/retest` 路由与 `meter_practice` 计次）：本任务按规格第五节不经 BFF；
   复测模块与计次仍只由 `bff-test`、`db-test` 与学习服务单测证明。
5. **诊断计入**（规格约束 5）照旧未做：基线 `no_grade` 80 条、`pending_review` 36 条不变；要让基线走到复测，需改第一步 #23 或 diagnose 契约（均 [NEEDS-HUMAN]）。
