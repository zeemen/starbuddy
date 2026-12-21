# 月度计划读时复核门槛（迁移草稿 0092）

来源：specs/family-goals-monthly-plan/lessons.md 待人确认第 7 条（“月度计划读取不核判断修订标记（周报核），影响小，记录”）；
specs/pending-human-inventory/inventory.md 构建方可做项。PR 首行 [NEEDS-HUMAN]（db/migrations）。

## 一、核对结论（为什么不照周报按版本核）

1. 月度计划快照存的是“生成时引用了哪条判断”，句子只用快照里的计划事实（学科、节点、层次、5 分一档的分差），不渲染判断的数值。
2. “待点亮”判断（知识掌握类）在学生每次有新证据时都会被策略修订（`claims._revise`：证据、置信度、门槛、到期时间），
   每次修订都在 `insight.claim_history` 追加一行。若像周报那样“有任何新版本就不出句”，学生一练习，本月计划里这个知识点就会消失——
   计划的有效期是整月，代价远大于周报（一周）。
3. 真正会让句子说错的情况已核对：
   - 判断被撤回、驳回、转待验证、过期、可见范围收窄、模板下线：0054 的 `insight.monthly_live_claim` 读时已核，句子不出；
   - **门槛升到“迁移”及以上**：知识掌握类判断的支持条件是“门槛不低于判断时的门槛”（`claims._supports`），升到“迁移”仍算支持，
     判断只被修订、不撤回，值变为 `gate = transfer`。0054 读时不核门槛，于是家长与学生仍看到“本月优先、待点亮”——这是漏洞；
   - 上月点亮的判断若门槛退回“迁移”以下，会被撤回（支持条件不成立），读时已核；但读时同样不核门槛，作为防御一并补上。
4. 结论：不核版本，改为读时核门槛（与写入守卫同一口径）。

## 二、要做的事

迁移草稿 0092（只改 insight 函数，不改表、不改授权）：

1. 新函数 `insight.monthly_live_node(p_student uuid, p_entry jsonb, p_gates text[]) RETURNS boolean`
   （sql、STABLE、`search_path = pg_catalog, insight, pg_temp`，收回 PUBLIC，只授 starbuddy_authz，与 0054 同类函数一致）：
   判断 ID 合法，且该判断属于该学生、对象是节点、`target_id` 与条目 `node_id` 相同、学科相同、`value ->> 'gate'` 在 `p_gates` 里；
   条目带 `cognitive_level` 时另要求 `value ->> 'level'` 相同。非法 ID 返回 false（不抛错）。
2. `CREATE OR REPLACE` `insight.monthly_live_student_plan(jsonb, uuid, text)`（签名、属主、授权不变）：优先知识点在原有读时复核之外，
   另要求 `monthly_live_node(..., ARRAY['unseen','understand','execute','stable'])`。学生视图与家长视图都经这个函数，一处生效。
3. `CREATE OR REPLACE` `insight.monthly_plan_guardian_view(uuid, date)`（签名、属主、授权、注释不变）：上月点亮另要求
   `monthly_live_node(..., ARRAY['transfer','retain'])`；分差（考试判断，无门槛）不变。
4. 回滚 0092.down：恢复 0054 的两个函数定义，删除 `monthly_live_node`。
5. 门槛取值与写入守卫（0054 `monthly_plan_guard`）逐字一致；不读 `claim_history`，不碰 `input_refs`。

不做：按判断版本核（理由见第一节）；分差的考试判断加核（句子只依赖读时现算的成绩记录与诉求，0054 已核）；洞察服务、BFF、前端不改。

## 三、验收

1. 库测试（db/tests/79zc_monthly_plan.sql 追加，合成数据）：
   - 生成后把优先知识点的判断修订为同门槛内的新证据与置信度：学生与家长视图仍出这一条；
   - 修订为 `gate = transfer`（状态仍成立）：学生视图与家长视图的优先知识点都不出这一条，其余条目与顺序不变；
   - 修订层次不一致的值：不出；
   - 上月点亮的判断值改为门槛低于“迁移”（状态仍成立）：家长视图的上月点亮不出这一条；
   - 非法判断 ID 的条目：不出、不报错。
2. 库变异（db/tests/mutations.sh，0054 组旁加“月度计划读时门槛：”3 条）：优先知识点不核门槛、上月点亮不核门槛、不核层次——都须被发现。
3. 攻击面快照（80）如因新函数变化，同步更新快照并说明。
4. `make check-fast`、库测试全量、相关库变异通过。
5. 文档：0092 头注释写清来由与口径；family-goals-monthly-plan lessons 第 7 条改为“已处理（改核门槛，见本目录）”；
   本目录 lessons.md 记待人确认：迁移 0092 须副本演练后由人执行；“按版本核”不采用的取舍由人确认。
