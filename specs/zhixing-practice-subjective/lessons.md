# 道法简答题进再练与复测 · 实现记录

规格：`spec.md`（2026-12-04 用户“按默认，默认值都同意，开始实现”：第九节六条都按默认）。
必停项：计量与扣次规则；推翻“再练只出客观题”（#7）。各 PR 首行 `[NEEDS-HUMAN]`。

## 一、PR 1（学习服务）做了什么
1. **开关**：`practice/config.py` 新增可选键 `subjective_subjects`。
   - 缺省空；只允许 `zhixing`；不能重复；必须在 `subjects_enabled` 里。
   - 合成配置设 `["zhixing"]`；签字骨架写 `[]`（关），README 加了一行。
   - `PracticeConfig.subjective(subject)` 是唯一判断点。复测读同一个（`practice.cfg`）。
2. **选题**（`practice/service.py`、`practice/select.py`）：
   - 打开的学科，`objective` 收 `validator / deterministic_rubric / model_rubric`（`S.SUBJECTIVE_GRADING`）；判分方式未登记（`None`）的仍不出。
   - `filter_candidates` 新增参数 `no_objective`（缺省仍是 `no_objective_candidate`）。打开的学科传 `no_candidate`。
3. **题面**：
   - `PracticeService.formats(subject)`：打开的学科是 `CLASSIC | {text}`，其余 `CLASSIC`；
   - 用在出题（`pick`）、再练作答、复测作答三处 `present_view`；
   - 合成题面提供者（`practice/presenter.py`）带出 `max_length`，夹具加了 5 道道法简答（`SYNP-0101`–`0105`，`max_length` 300，`model_rubric`）。
4. **作答校验**（`practice/answer.py::validate_answer`）：
   - `format = text`：`{text}`，去掉首尾空白后非空，长度 ≤ 题面 `max_length`；
   - 不合格就 422 `INVALID_ANSWER`，不调适配器、不落库；
   - 作答原样送判分，不改写首尾空白（与诊断作答同口径）。复测复用同一个函数。
5. **等复核**（`practice/queue.py`、`retest/tasks.py`）：
   - 判定作答“仍待复核”（`awaiting_review`）：
     - 有判分且 `human_review_required`；
     - 通道是 keypad / canvas；
     - 有单元；
     - 诊断里的作答按 `include_diagnosis_attempts` 算。
   - 错题条目：本单元最近一次错题之后有这样的作答，条目就是 `waiting`、`next_round_at = null`、`waiting_reason = pending_review`。新的错题清掉这个标记。
   - hint_followup 条目：任务到期之后有这样的作答，同样处理。
   - 复测条目：任务到期之后本单元有这样的作答，`waiting / pending_review`。
     - 自述验证做满时 `done` 优先；
     - 列表（capped）现在保留 `due` 与 `waiting` 两种，原来只留 `due`。开关关着时不会有 `waiting`，所以列表不变。
   - `waiting_reason` 只在开关打开的学科给，包括 `round_delay`。开关关着时条目与原来逐字段相同。
6. **计量**：`PracticeService.meter_basis(subject, view)`。打开的学科里的 `text` 题按 `METER.DIRECT`（只认预留中），其余照旧 `METER.COUNTED`。
   用在再练与复测作答两处。
7. **内部 OpenAPI**（只增）：
   - `practice-internal.v0.yaml`：题面 `format` 加 `text` 与 `max_length`；条目与作答结果加可选 `waiting_reason`；
   - `retest-internal.v0.yaml`：题面同上；条目与作答结果的 `status` 加 `waiting`，加可选 `waiting_reason`。
8. **测试**：
   - 纯函数：`tests/test_practice_pure.py`、`tests/test_retest_pure.py` 各追加一节。
   - 库上端到端：新文件 `tests/test_practice_subjective.py`，一次性 Postgres，合成道法地图与题，经真实的复核结案函数与 `review_replace`，覆盖：
     - 错 → 简答 → 等复核 → 409 → upheld 替代判分 incorrect → 下一轮 → 做对 → upheld → 闭环；
     - 非 upheld 结案一直等，同票据换键再答 409；
     - 6 种不合格作答 422、不落库、不调判分，正好到上限的收；
     - real_meter：没有预留 409，只有自练计次 409，有预留 200；
     - 开关关着：`no_objective_candidate`，开着时签的简答票据到关着的服务上 501；
     - 复测：出简答、收文本、等复核、替代判分后回到 due。
     - 复测 real_meter：没有预留 409，只有自练计次 409，有预留 200（第一次跑变异时漏检“复测作答计量写死自练计次”，补的这一条）。
9. **变异**：
   - `scripts/practice_mutations.py` 纯函数组加 24 个、库上组加 6 个，库上组测试加 `test_practice_subjective.py`；
   - `scripts/retest_mutations.py` 纯函数组加 5 个、库上组加 7 个，同样加测试文件；
   - 9 个旧变异的原文随代码改动重新指向（计量核对改成按学科与题型选、题面取用加了题型参数、复测列表保留等复核）。

## 二、与规格的出入（都不涉及迁移、契约、授权）
1. **`waiting_reason` 只在开关打开的学科里给**，包括 `round_delay`。
   - 规格第三节第 5 条只说“新增可选字段”；
   - 这样做是为了满足第八节第 1 条“开关关着逐项不变”：开关关着时 `waiting` 只有轮次延迟一种，不给原因也不丢信息。
2. **复测条目也加了 `waiting` 状态**。
   - 规格第八节只写“复测同样能出简答、收文本、等复核”；
   - 复测原来只有 `due / done`、列表只留 `due`，所以复测接口的 `status` 枚举加了 `waiting`，列表也留下等复核的条目，不让它从学生的列表里消失。
   - 复测的“等复核”从任务到期时算起：任务到期后本单元有待复核的作答就等。开关关着时不出现。
3. **复测条目的判定看“本单元”的作答，不只看用这条任务票据答的题**：
   - 同单元在再练里的待复核作答，也会让复测条目等复核；
   - 这样复核结果出来之前，同一单元不会在两处各调一次模型。
4. **合成题面夹具加了道法题**（`SYNP-01xx`）。压测（`tools/loadtest`）只读阿鸦的题，不受影响。
5. **打开的学科里的客观题（如果有）照旧按计次**：计量按“学科 + 题型”选，不只看学科。道法现在没有客观题。

## 三、核对
- **开关关着不变**：
  - 原有的 `test_practice_service.py`、`test_retest_service.py`、`test_present_item.py`、`test_review_replace.py`、`test_practice_properties.py` 都没改，全部通过；
  - 阿鸦的选题、题面、计量、条目状态都走原路径。
- **规则 3、11**：作答返回仍只有判分结论、待复核标记与条目状态（库上测试逐字段断言）。`waiting_reason` 是条目状态，不是关于学生的陈述。
- **规则 12**：作答文本只进判分请求，日志字段没变（`practice_answer`、`retest_answer` 两条日志不含作答）。
- **检查结果**：见 PR 描述。

## 四、待人确认
1. 沿用规格第九节的默认，没有新增。
2. 给 PR 2（BFF）的提示：
   - 简答作答的 `ai_active_time` 预留量按规格第九节 #2 的默认，沿用 BFF 现有判分预留的取值；没有现成口径就停下问人。
   - 学习服务这边只认“预留中”，不看预留量。

## 五、PR 2（BFF）做了什么
用户决定（2026-12-04，计量必停项）：简答作答按 `ai_active_time` **每次 1 分钟**预留、结算（“每次 1 分钟 (Recommended)”）。
BFF 原来没有现成的 `ai_active_time` 判分预留口径（只有诊断、讲评课、语音各自的资源），所以 PR 2 按第九节 #2 停下问人，得到这个答复。

1. **票据**（`src/practice/ticket.ts`）：
   - `ItemFormat` 加 `text`；简答票据另封 `max_length`（键 `m`，1–4000），没有选项键；
   - 其余题型不带这一项，封装内容与原来相同；
   - 封装时不合格就抛错，解开时同样核对（缺上限、越界、带选项键、客观题带上限都解不开）。
2. **题面**（`readItem`，再练与复测共用一份白名单）：
   - 收 `format = text`，必须带 1–4000 的 `max_length`、不能有选项，转给前端；
   - 客观题即使上游带了 `max_length` 也不转。
3. **作答校验**（都在计量之前）：
   - 解析时文本上限放宽到 4000（最宽的）；打开票据之后按题型收紧：填空仍是 200，简答按票据里的 `max_length`。
     超了回 `422 INVALID`，与原来填空超 200 字同一个编码；
   - 长度按 UTF-16 码元计，与前端 `maxLength`、道法诊断同口径，不会比学习服务按字符计更宽；
   - 简答只收 `{text}`，给 `choice` 回 `422 INVALID_ANSWER`。
4. **计量**（`reserveSubjective / settleSubjective / releaseSubjective`，只在 `src/practice/service.ts`，H6 的 `METER_CALLERS` 不变）：
   - **预留**：以学生本人身份调 `meter_reserve(ai_active_time, 1, method = grade)`；
     - 幂等键仍是票据里的那个，`usage_id` 由它派生；同一个 `usage_id` 与键转学习服务（学习服务按新增的 `METER.SUBJECTIVE` 只认预留中，见第 9 条）；
     - 计量指纹含用途（practice / retest）、学科、条目、学习服务票据与作答。同一张票据换作答，在预留时就冲突，回 `409 TICKET_USED`（与客观题同一个），不调学习服务、不动原预留；
   - **结算与释放**：
     - 确定成功：结算预留的量；
     - 确定失败：释放；
     - 结果未知、或返回形状不对（学习服务已执行）：不结算、不释放，同一张票据重试会找回同一笔预留；
     - 预留不在“预留中”（已结算、已释放、已过期）：只转学习服务，不再结算或释放。已成功的键由学习服务在核对计量之前按幂等回放；
       没成功过的键，学习服务回 `409 IDEMPOTENCY_KEY_SEALED` → `409 KEY_SEALED`。不会出现一次没有预留的判分。
       这里与 `meteredCall` 不同：`meteredCall` 对已过期的键只查重放接口，不发原请求。现在学习服务写入前有 0058 的计量核对，所以直接发原请求也安全，再练接口也没有单独的重放接口；
   - **402 拒绝**：`insufficient`、`daily_cap_reached`、`curfew`、`curfew_soon`、`retained_no_ai`、`no_entitlement`、`dedup_in_progress` 都回 402，`reason` 是原编码；
   - **“这张票据已计量过”**：简答按预留表查（`alreadyReserved`），客观题照旧按自练计次表；
     - 用在过期票据放行、闸门绕过、复测的宵禁找回与免预检；
     - 预留表的幂等键列不给 BFF 读，所以按派生的 `usage_id` 查。
   - **复测**：同一口径。只读预检仍在预留之前，预检不过不预留。
5. **`waiting_reason`**：
   - 条目与作答结果转出可选的 `waiting_reason`。再练是 `round_delay / pending_review`，复测只有 `pending_review`；
   - 只在 `status = waiting` 时认，其余不合格整页不给；
   - 复测的条目与作答后状态加 `waiting`。
6. **OpenAPI**：`openapi/practice.v0.yaml`、`retest.v0.yaml` 只增不改：
   - 题面 `text`、`max_length`；
   - 作答文本上限 4000（按题型再收紧）；
   - `waiting_reason`、复测 `waiting`；
   - 402 的 `reason` 加了 AI 资源预留的结果编码。
7. **测试**：
   - 新增 `tests/practice-subjective-units.test.ts`（7 个）与 `tests/practice-subjective.integration.test.ts`（11 个，真库，复测也覆盖超长拒绝）；
   - 原有单测只改了一行：解析时的超长样例从 201 改成 4001。
8. **变异**：`tests/mutations.sh` 新增“简答：”一组 29 条，并按代码改动重新指向 8 条旧变异：
   - 再练：作答在计次之后才查宵禁；
   - 再练：已计次的键过期后不放行；
   - 闸门：再练作答不经闸门；
   - 再练 / 复测：讲评课引用不合格照样给；
   - 再练：`usage_id` 不由幂等键派生、作答结果不过白名单、重放不标响应头。
     这三条的锚点原来只取文件里第一处，新的简答函数排在客观题路径前面，锚点就落到了简答上，再练的测试自然发现不了；
     加了上下文，让它们只命中客观题路径。简答路径上的同类两条另记在“简答：”组里。
9. **学习服务的修补（安全审查发现）**：
   - 复测有两种来源：`verify_in_platform` 与 `decay`。`decay` 来源的复测，衰减锚点写的用途是 `retest`；
   - PR 1 里简答作答的计量依据用的是 `METER.DIRECT`（`trusted_purpose = False`），`attributes.derive` 见到用途不是 `practice` 就拒，
     所以 `decay` 复测的简答作答回 400，学生答不了；
   - 修法：`learning/meter.py` 新增 `METER.SUBJECTIVE`，同样只认预留中，但信任服务端写的用途（与 `DIRECT` 只差这一项）；
     `practice/service.py` 的 `meter_basis` 对开了简答的学科、`format = text` 的题返回它；
   - `tests/test_practice_subjective.py` 的复测用例按两种来源参数化，修之前 `decay` 一例复现了 400；
     学习服务的变异脚本相应改了 3 条锚点，另加 2 条（“简答计量依据不信任服务端写的用途”“简答计量用直接写入的依据”）。
10. **安全审查结论**（只读审查）：没有阻断问题。
    - 上面第 9 条已修；
    - 两条低风险照现状接受：结果未知时不结算、不释放，与 `meteredCall` “宁可少扣”同一取向；
    - 复测不在 H6 的 `METER_CALLERS` 里，因为它经 `src/practice/service.ts` 导出的函数调计量，名单本身不用改。

## 六、PR 2 与规格的出入
1. **填空超 200 字的拒绝挪到了打开票据之后**。
   - 编码没变，仍是 `422 INVALID`；
   - 解析时还不知道题型，所以对“不是本人”或“票据不合格”的请求，现在先回 404 或 `TICKET_INVALID`。客观题其余行为不变。
2. **复测 `waiting` 与 `text` 题面，前端随 PR 3 补**。
   - 枚举对照测试里，复测的两行登记为“有意更窄”（subset）；
   - 只有学习服务打开 `subjective_subjects` 的学科才会出现，签字骨架是空的。

## 七、待人确认（PR 2 新增）
1. **简答每次预留 1 分钟（用户已定）**。
   - 留存态不能用（`retained_no_ai`），也就是留存态学生在道法再练里遇到简答会 402；
   - 简答占 `ai_active_time` 的单日上限（180 分钟）。
2. **过程诊断搭车的计量口径与简答不兼容**（学习服务侧，PR 1 遗留）。
   - `learning/process_after.py` 在道法判分之后接着跑过程诊断，计量按 `follows_counted_grade`，只认 `counted`；
   - 简答作答是预留而不是计次，开关 `LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE` 打开时，这一步会被 409 拒收。
     只记一次 `error` 计数，不影响作答返回；
   - 要不要让过程诊断也认简答的预留（`reserved` / `settled`），需要人定。计量口径属于必停项。
   - **已另起**：`specs/zhixing-process-diagnose-subjective-meter`（2026-12-04 用户确认按默认：认 `reserved` 与 `settled`，不另扣次，过期不补）。

## 八、PR 3（前端）做了什么
1. **题面**（`src/practice/view.ts` 的 `pickItem`，再练与复测共用一份）：
   - 收 `format = text`，必须带 1–4000 的 `max_length`、没有选项；客观题的 `max_length` 不转；与 BFF 的 `readItem` 同一口径；
   - 复测原来抄了一份题面挑选，现在改用同一个 `pickItem`。
2. **简答输入框**（`src/practice/TextAnswer.tsx`，再练与复测共用）：
   - 写法同道法诊断：原生 textarea、有 label、`maxLength` 取题面的 `max_length`，下方显示已写字数与上限（`aria-describedby` 关联）；
   - “字数 / 上限”整段放在 `data-value` 里，文案只是一条中性标签；结果未知或限流后原样重发时输入框锁住；
   - 纯文字题面按换行分段（材料与设问）。
3. **等复核**（`waiting_reason`）：
   - 再练条目与作答结果收可选的 `waiting_reason`（`round_delay / pending_review`），复测只有 `pending_review`；只在 `status = waiting` 时认，不合格整条不给；
   - 复测条目与作答后状态加 `waiting`；
   - 等复核时列表显示 `{{TODO_COPY:practice.pending_review_wait.status}}`，作答后显示 `{{TODO_COPY:practice.pending_review_wait.after}}`，
     不显示下一轮时间、不给“再练一道”；复测用 `retest.pending_review_wait.*`。都是占位，人写人审，已并入壳文案的禁语扫描。
4. **server action**：作答文本的上限从 200 放宽到 4000（最宽的简答上限）；按题型收紧仍由 BFF 打开票据之后核对。
5. **枚举对照**（`services/bff/tests/enum-drift.integration.test.ts`）：去掉复测两行的 subset，另加再练、复测的“等待原因”两行。
6. **测试**：
   - 新增 `tests/practice-subjective.test.ts`（7 个）；原有单测只把期望值补上 `waiting_reason: null`、组件文件数 2 → 3；
   - e2e：合成学习服务桩给 P1 的道法加两条再练条目（一条 due 简答、一条等复核）和一条复测简答；
     `practice.spec.ts`、`retest.spec.ts` 各加一条“简答作答 → 等待复核 → 条目变等复核”的用例；原来“道法列表为空”的断言相应改掉；
   - `dom-leak.ts` 的 `data-format` 登记 `text`。

## 九、PR 3 与规格的出入、待人确认
1. **AI 资源的 402 原因没有专门文案**。PR 2 起简答作答的 402 可能是 `insufficient`、`daily_cap_reached`、`curfew_soon`、`retained_no_ai` 等；
   前端照旧只认 `curfew`、`no_entitlement`、`daily_limit_reached`，其余都显示“暂时无法完成，请稍后再试”。
   要不要为留存态、AI 时长用完各写一条提示，属于面向学生的话术，人写人审，这里不加占位。
2. **复测等复核的条目在列表里没有入口**，与再练一致：复核结案前不出新题（学习服务侧）。
