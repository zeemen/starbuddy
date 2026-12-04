# 过程诊断认简答作答的 AI 预留 · 规格草稿

状态：**已确认（2026-12-04，用户“按默认”）**：第九节三条都按默认。实现记录见 lessons.md。
来源：
- `specs/zhixing-practice-subjective/lessons.md` 第七节第 2 条：判分后过程诊断的计量口径与简答不兼容（PR 1 遗留）；
- 用户 2026-12-04：“已合并，按建议起草下一步的规格”（PR #96 合并之后）。

依据：
- `specs/zhixing-process-diagnose-trigger/spec.md` 第三节第 3 条与第八节第 2 条：过程诊断不另扣次，搭这道作答的计次（已确认）；
- `specs/zhixing-practice-subjective/spec.md` 与 lessons 第七节第 1 条：简答作答按 AI 资源计量，BFF 预留 `ai_active_time`、方法 `grade`、每次 1 分钟（已确认）；
- 迁移 0058 `platform.learning_meter_check`（只读核对，按 usage_id + 幂等键 + 学生 + 方法返回状态编码）；
- CLAUDE.md 规则 4（计量）、规则 11（适配器与过程诊断只经学习服务落库）。

**必停项**：
- 计量与扣次规则：**是**（一笔诊断写入由哪种计量记录放行，属于放行口径）；
- 判分与掌握计算：否（不改证据权重、Rubric、复核与门槛）；
- 迁移、契约、学生可见文案：否。

PR 描述首行写 `[NEEDS-HUMAN]`。

## 一、问题
道法再练、复测的作答判分落库后，学习服务会接着跑一次过程诊断（`learning/process_after.py`，开关 `LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE`，默认关）。
它的计量核对是 `meter.follows_counted_grade`：按刚才那次判分的 usage_id、幂等键、方法 `grade` 去查，**只放行 `counted`**。

这是给客观题定的口径：客观题由 BFF 按题库自练计次，判分时状态是 `counted`。PR #95、#96 之后道法简答也进了再练与复测，但简答的计量是另一种：
1. BFF 先以学生身份预留 `ai_active_time`（方法 `grade`，1 分钟），再调学习服务，成功后结算；
2. 学习服务判分时，这笔记录的状态是 `reserved`，判分本身按 `METER.SUBJECTIVE` 放行；
3. 紧接着的过程诊断仍按 `follows_counted_grade` 去查同一笔记录，看到 `reserved`，不在放行集合里 → `409 IDEMPOTENCY_KEY_SEALED`；
4. 同一作答在 BFF 结算之后重放，判分直接回放已存结果，过程诊断再查一次看到的是 `settled`，同样 409。

结果：开关打开后，道法简答作答（而道法的题现在全是简答）**一次过程诊断都写不进去**。每次只记一条 `error / IDEMPOTENCY_KEY_SEALED` 计数，作答本身照常返回，不影响学生。
也就是说，过程诊断对道法这一科形同虚设。

## 二、做什么（一句话）
过程诊断的放行口径改为“跟着这道作答的判分口径走”：客观题照旧只认 `counted`；简答认这道作答的 AI 预留，状态为 `reserved` 或 `settled` 时放行。
仍不另扣次。

## 三、设计要点（默认做法）
1. **放行口径由判分口径派生**（`learning/meter.py`）。
   - `follows_counted_grade(usage_id, grade_key)` 改为 `follows_grade(usage_id, grade_key, grade_basis)`，判分那次用什么口径，过程诊断就跟着认对应的状态：

     | 判分口径 | 过程诊断放行 |
     |---|---|
     | `COUNTED`（题库自练计次） | `counted`（不变） |
     | `SUBJECTIVE`（AI 预留） | `reserved`、`settled` |
     | 其他（如 `DIRECT`） | 不构造，抛 `ValueError`（进程内编程错误，不会走到 HTTP） |

   - 两种口径都按判分那次的 usage_id、幂等键、方法 `grade` 核对，`trusted_purpose = True`，只在进程内构造。
   - 直接经 HTTP 的 `/internal/v1/diagnose` 仍是 `DIRECT`，不变。
2. **为什么认 `settled`**：同一作答在 BFF 结算后重放时，判分直接回放；如果过程诊断上一次超时、没写成，重放会再跑一次，这时状态是 `settled`。
   - 这次结算的就是这道作答，属于同一笔消耗。这与诊断会话步骤认 `settled` 是同一个道理。
   - 过程诊断上一次写成了的话，在核对之前就按幂等键回放，不会走到这里。
3. **为什么不认 `lapsed` / `expired` / `released`**：
   - `released`：BFF 认定这次调用确定失败，判分没有落库，本来就走不到过程诊断；
   - `lapsed` / `expired`：预留过期，说明 BFF 没拿到结果（不确定失败）且没结算。这时不再新增写入，与直接诊断同一口径。
   - 0058 里 `started_in_time` 只对方法 `diagnose` 成立，这里查的是 `grade`，不会出现。
4. **接线**（两处，`learning/practice/answer.py`、`learning/retest/service.py`）：
   - 判分前先算出 `basis = svc.meter_basis(subject, view)`，同一个对象既传给判分 ingest，也传给 `process_after.after_grade(..., grade_basis=basis)`；
   - 保证两边看到的一定是同一口径，不在 `process_after` 里另推一次题型。
5. **不另扣次**：简答每次仍预留、结算 1 分钟，过程诊断搭这 1 分钟（与客观题“搭计次”一致）。BFF 不改。
6. **不改**：0058 函数、BFF、前端、契约、迁移、过程诊断的开关、时间预算、幂等键派生与失败不外溢。

## 四、PR 划分
一个 PR，只动学习服务（`[NEEDS-HUMAN]`：计量放行口径）：
- `learning/meter.py`：`follows_grade`（替换 `follows_counted_grade`，模块说明同步）；
- `learning/process_after.py`：`after_grade` 收 `grade_basis`，模块说明同步；
- 两处接线；
- 测试与变异（见第八节）；
- `specs/zhixing-practice-subjective/lessons.md` 第七节第 2 条标“已另起”，并链到本目录；
- 本目录 `lessons.md` 记实现。

## 五、不做
- 简答预留改为 2 分钟，或给过程诊断单独预留（见第九节第 2 条，默认不做）；
- 预留过期后仍放行的“在有效期内开始”口径（诊断会话那种 `started_in_time`）；
- 打开 `LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE` 开关（部署与 staging 另议）；
- 过程诊断的产出怎么进画像、怎么展示（判断账本相关，另起）。

## 六、影响
- **计量：是**。新增一种放行口径（判分的 AI 预留放行随后的过程诊断写入）。
  - 不改额度与扣次数量；
  - 一次简答作答从“一次模型调用”变成“最多两次”（判分 + 过程诊断），仍按 1 分钟计；
  - 属于扣次规则的口径变化，PR 首行 `[NEEDS-HUMAN]`。
- 判分、掌握、证据权重：否。过程诊断只写观察，口径同 `specs/zhixing-process-diagnose`。
- 学生可见：否（过程诊断不返回给学生；开关默认关）。
- 迁移、契约、RLS：否。

## 七、输入契约与禁止修改的范围
- 不改 `packages/contracts`、`db/migrations`、`services/bff`、`apps/web`；
- 不改 0058 的返回值集合，不在学习服务里读任何计量表或时间；
- 不改 `evals/` 金标；只用合成数据；
- `process_after` 仍从不抛出，作答返回不受过程诊断结果影响。

## 八、验收标准
- [ ] 单测：`follows_grade` 对 `COUNTED` 只放行 `{counted}`、对 `SUBJECTIVE` 放行 `{reserved, settled}`；usage_id、键、方法 `grade`、`trusted_purpose` 都取自判分；
  对其他口径抛错；`DIRECT` 仍只认 `reserved`。
- [ ] 单测：`after_grade` 把收到的 `grade_basis` 原样派生为过程诊断的放行口径（客观、简答各一例），其余行为（开关、学科、C 级跳过、计数、不抛出）不变。
- [ ] `real_meter` 集成测试，按判分那次的记录逐一核对：
  - 判分口径 `SUBJECTIVE`：`reserved` 放行、`settled` 放行；`lapsed`（预留中但已过期）、`expired`、`released`、只有自练计次（`counted`）、别的学生、记在过程诊断自己键上的，都 409；
  - 判分口径 `COUNTED`：原有用例不变（`counted` 放行，`reserved` 409 等）。
- [ ] 端到端（学习服务 `test_e2e_zhixing` 或再练 / 复测服务测试，开关打开）：
  - 道法简答作答一次，判分落库，过程诊断写入成功（计数 `ok`）；
  - BFF 结算后同键重放：判分回放，过程诊断回放（`dedup`），不再调适配器；
  - 过程诊断首次超时、结算后重放：这次写入成功（`settled` 放行）；
  - 客观题路径不变。
- [ ] 变异（`scripts/internal_v1_mutations.py`）至少覆盖：
  - 简答口径不认 `settled`；
  - 简答口径认了 `lapsed` / `expired`；
  - 接线把 `grade_basis` 写死为 `COUNTED`（再练、复测各一）；
  - 客观口径认了 `reserved`。
  每条都要被测试杀掉。
- [ ] `make check` 通过（或说明哪部分因时长交给 CI 分片，并给出各分项单独运行的结果）。

## 九、待人确认（括号里是默认）
1. **过程诊断认简答作答的 AI 预留**（认：判分是 `SUBJECTIVE` 时放行 `reserved` 与 `settled`）。
   不认的话，道法开了开关也写不进过程诊断，等于这一科不做过程诊断。
2. **算不算另一次消耗**（不算，搭这道作答的 1 分钟，BFF 不改）。
   - 另一种是简答每次预留 2 分钟，覆盖两次模型调用；
   - 再一种是过程诊断单独预留，但学生看不到这次诊断，单独扣次说不清，与已确认的“搭计次”口径也不一致。
3. **预留过期后重放不补过程诊断**（不补：`lapsed` / `expired` 一律 409）。
   只影响“首次过程诊断超时、且预留已过期”这种少见情况，代价是这道作答少一条过程观察。
