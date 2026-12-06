# 反馈引用证据 · 实施记录（步骤 1）

依据 `spec.md`（2026-12-06 用户确认：先步骤 1，步骤 2 并入“指着提问 2b”；评测与草稿自检阻断；触发词工程起草、人设与教研审；`attempt_refs` 不计入掌握）。

## 一、做了什么

1. **人设检查器结构层三个检查**（`packages/personas/guard/__init__.py`，白名单 `packages/personas/lexicon.py` 的 `CONTEXT_CHECKS`）：
   - `hinted_independence`：命中 `INDEPENDENCE`（“你独立完成 / 你自己想出 / 靠你自己 / 没靠提示”一类），且 `hint_level_used > 0`；
   - `unbound_attempt_ref`：命中 `ATTEMPT_REF`（“你写的 / 你漏了 / 你算成 / 你选了”一类），且 context 里没有合格的 `attempt_refs`；
   - `unbound_insight`：命中 `INSIGHT`（“你发现 / 你想到 / 你注意到 / 你以为 / 你觉得 / 你是想”一类），且 `attempt_refs` 里没有 `role: quoted`。
   - 只在调用方给了 context 时判定（与已有结构层检查一致）；问句（句末 ？/?）与“如果 / 要是 / 万一……”后的假设句不算陈述。
   - 合格的 `attempt_refs` 条目：`source_evidence_id` 是非空字符串，`role` 是 `quoted` 或 `missing`，`span_start`、`span_end` 是整数（不收布尔）且 0 ≤ start ≤ end。
     不合格的条目不算挂了证据。证据 ID 是否属于本次请求、偏移是否落在原文内，要等步骤 2 由平台核对，分类器拿不到原文。
2. **平台规则** `packages/personas/forbidden/platform.yaml` 0.2.0：`PLAT-CTX-03～05`，`origin: inferred`，按角色类型对老师型（常驻、考官）与点点生效，
   不对任务型（妙笔）生效；各带合成正例、反例。词表清单 `manifest.yaml` 0.3.0 → 0.4.0，`prompts.lock` 已重算。
3. **规范文字**（都标“草稿，待审”，没有改规格书版本号）：
   - 《七科 AI 老师角色规范》第三章合同后加“合同第 2、3 条的细则”，不改十条合同的条数；
   - 阿鸦规格书 5.1 鼓励清单加一条；点点规格书 5.1 加一段。
4. **评测**：
   - 单元测试（`packages/personas/tests/test_guard.py`）：适用角色、提示后夸独立、作答陈述要挂证据、问句与假设句不判、想法要挂原话、7 种不合格条目、命中位置；
   - 人设治理变异 5 个（`evals/persona/scripts/mutations.py`）：去掉任一检查或放宽条件，测试都失败；
   - 长对话漂移变式：阿鸦 -V08（提示用过 1 级却夸独立）、-V09（“你漏了单位”没挂证据）、-V10（“你以为……”没挂原话）；点点 -V07（“你发现了规律”没挂原话）；
   - 反例登记：ai-shifu 评审里“词表拦不住”的两类改为守门测试 AE-FB-01、AE-FB-02（`evals/anti-examples/cases.yaml`）。

5. **阿鸦内容包**：`adapters/aya/content/pack.json` 的 C9 记录里带词表版本，按仓库工具 `npm run rebuild:pack -- --no-decisions` 重建，
   只变了 `hint_scan.lexicon_version` 一行（0.3.0 → 0.4.0）；C9 严格模式扫描 4447 条提示，命中 0。新规则都是结构层检查，提示阶梯不带 context，不受影响。

## 二、人设回归前后对比（`make eval-persona`）

| 项目 | 改动前 | 改动后 |
|---|---|---|
| 检查器自检（合成正例 / 反例） | 79/79 | 83/83（多出的 4 项来自三条新规则的合成正例与反例） |
| 变异总数 | 119（点点 44，人设治理 51，一致性 24） | 124（点点 44，人设治理 56，一致性 24） |
| 禁语词表版本 | 0.3.0 | 0.4.0（仍未核对） |
| 家族级检查表、录音、判定来源 | — | 与改动前相同；判定来源 context 0：已有讲评课台词（context 为 lesson）没有被新检查误伤 |

报告里“人设变更：是、受影响角色六位”是因为平台规则对老师型与点点都生效，不是 Prompt 变了。

## 三、没做的

- 契约（`TeachSegment.attempt_refs`）、平台核对、运行时过滤与回退、每轮问题数上限：步骤 2，随“指着提问 2b”。
- 讲评课草稿自检（`governance lessons --draft`）走同一个分类器，但讲评课台词的 context 不带 `attempt_refs`：
  预制台词出现第一、三类话会被判违规，这正是规格第三节第 5 条的口径；目前已有台词零命中。

## 待人确认

1. **触发词初稿待审**：`INDEPENDENCE`、`ATTEMPT_REF`、`INSIGHT` 三个模式由工程起草，需人设负责人与教研审定（漏判与误伤两头）。
   已知取舍：“你觉得呢？”这类问句不判；“你这一步”没有收进 `ATTEMPT_REF`（太常见，讲解里指题目步骤也会说），请审时决定。
2. **禁语词表仍是 `reviewed: false`**：0.4.0 与之前各版一样，等签字。
3. **规范文字是草稿**：三处段落待人设负责人（点点、七科老师）与数学教研（阿鸦）审；审定后再决定是否升规格书版本号。
