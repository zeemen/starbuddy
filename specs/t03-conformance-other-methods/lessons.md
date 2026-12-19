# T03 平台侧核对扩到其余四个方法 · lessons

## PR 1（共享库、一致性测试、参考适配器）实现记录（2026-12-19）

1. **第 6 条“补 content_not_admitted”改为只在降级时补**（用户 2026-12-19 经菜单选“只在降级时补”）。
   - 起因：照 spec 字面，引用了未准入内容就补复核原因并置复核；但这四个方法不判分，三科都按“未准入只作练习、不进复核”实现
     （阿鸦见 `specs/adapter-aya-methods-sprint4` 设计要点第 0 节，`adapters/aya/src/adapter.ts` 的 `contentEnvelope`；
     知行、文砺的 report、generate_variation 同口径）。按字面，阿鸦的 `plan-retest-practice-with-path`、`report-parent`
     两条夹具不通过，真实内容包下 plan、report 每次都会进复核。
   - 现口径：适配器声明 formal 而平台降为 practice 时，平台补 `content_not_admitted` 并置复核；适配器已自标 practice 时不补。
     spec 第一节第 6 条已改写。grade、diagnose 的 `verify` 不变（仍然一律补）。
2. **三科适配器不用改**：新核对与泄露检查下，三科在 0.9.0 / 1.0.0 / 1.1.0 的全部夹具用例都通过。
3. **证据引用闭合把本次草稿算进允许集合**：草稿“允许、只进复核”，适配器把草稿 ID 写进 `evidence_ids` 是契约的正常写法，
   不能反而因此拒绝。草稿 ID 不能和请求里的证据 ID 重复。
4. **plan 的复数字段**：`PlanTask` 用 `skill_nodes`、`item_refs`（复数），原有 `collect_refs` 只收单数字段。
   `verify_output` 另收复数字段；`collect_refs` 不变（grade、diagnose 没有复数字段）。
5. **宽松模式下证据草稿里的引用仍严格**：spec 说草稿本身要过学科与登记两条，所以宽松模式只放过结果里的引用，草稿里的坏引用照常拒绝。
6. **`VariationCandidate.content_version`** 能过结构白名单（地区、教材版本是编码形状，年份、年级在数字白名单），不用登记新形状。
   另加了一条“候选的 `content_version.subject` 必须是请求学科”，属于第 4 条“学科一致”。
7. **teach 的答案类字段名检查跳过讲解 DSL 与台词稿子树**：契约 `StageScript.answers` 是预制答疑（第几步被问什么、回答哪句台词），
   不是题目答案，按字段名会误报；这两棵子树本来就在豁免范围里。子树之外 schema 已经不允许多余字段。
8. **一致性测试扮演平台时既有证据的准入**：取请求里证据自带的准入与题目登记中更严的一个（`support.platform_admission`）。
9. **复核标记的“不比平台更松”**：与 grade、diagnose 同口径，只比 semantics 与复核原因；另加“带了证据草稿就必须自己标复核”。
   没有比 `human_review_required` 本身：适配器给了复核原因却不置复核时，平台会置上，这在 grade、diagnose 也一样不算违约。
10. **参考适配器**：
    - 四个方法按契约只能同步（`JobAccepted.method` 只有 grade、diagnose），异步模式下也同步应答；
    - 新增 REF-3、REF-4 两道已准入题，只给 generate_variation 用；
    - report 夹具的证据用 `verifier_trace`：0.9 的证据不收 `attempt_id`，1.0 的作答类证据又必须带，两版都能用的只有非作答类；
    - 六个方法都实现后，`unimplemented_200` 无从注入，改为注入时把 report 声明为未实现再对它返回 200；
    - 新增 19 类故障注入（plan 5、teach 5、generate_variation 4、report 5），每条新规则至少一个；
      覆盖率报告的期望改为 implemented = passed = 6。

## 待人确认
- spec 待人定第 5 条仍未定：契约的复核原因要不要加“带了证据草稿”这一类。现用平台内部标记 `evidence_drafts_present`。

## PR 2（学习服务接入）
1. **接法**：学习服务的 `learning/checks.py` 加了 `verify_output`：先从响应里收题目与能力点引用（单复数字段都收），
   用 `store.registered` 一次查出登记情况，再调共享库。三处调用：
   - plan（`learning/plan.py`）：宽松模式。别科与未登记的引用丢掉、计数，其余不过整科 unavailable；
   - generate_variation（`learning/practice/service.py` 的 `_variation`）：不过按“适配器结果不合格”处理，这一轮出题不可用；
   - teach（`learning/lesson/service.py` 的打开与答疑）：不过走原有的不合格路径（打开 502 并标 failed，答疑 502）。
   report 没有平台调用方，PR 2 不接。
2. **计数日志就是计数器**：spec 说 plan 丢弃引用“计数日志”。日志键必须和 BFF 的 `LOG_FIELDS` 同步，
   所以没加日志键，只加计数器 `starbuddy_learning_plan_dropped_refs_total`（标签只有学科，不带引用本身）。
3. **plan 原有的 600 分钟检查删掉了**：共享库已管（`MAX_TASK_MINUTES`），平台摘要的上限同为 600，超出仍是整科不可用。
4. **plan 的“未登记”口径变了**：以前只靠 kge.skill_link 换不到节点就自然忽略；现在先按 `platform.skill_node`、`platform.item`
   登记判断，丢掉的引用不再参与节点换算。已登记但地图里没有对应节点的，照旧换不到、不报错。
5. **提示等级上限**：讲评课请求里的 `allowed_hint_level` 定为 1（打开用 0，答疑用 1），共享库核对 `hint_level_used` 不超过它。
6. **证据草稿**：三处都不落库。出题、计划本来就不写证据；讲评课的草稿也不写，只按平台规则判练习、进复核。
7. **变异**：`internal_v1_mutations.py` 加 3 类（宽松模式、丢弃计数、证据引用），`practice_mutations.py` 加 1 类（出题不经平台侧核对）。
   讲评课没有变异脚本，靠 `test_lesson_session.py` 的打开与答疑各 3 条用例覆盖。
