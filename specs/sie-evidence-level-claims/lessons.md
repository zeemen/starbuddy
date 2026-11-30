# 判断按证据等级把关 · 实现记录

- 规格：`spec.md`（2026-11-29 用户确认，第五节五条都按默认）。一个 `[NEEDS-HUMAN]` PR。

## 改了什么
| 位置 | 改动 |
|---|---|
| `services/insight/insight/claims.py` | `grade_rows`：去掉 C 级证据、数 A 级条数，去掉后没有证据的行不再作为依据；`MasteryRow.a_evidence`（缺省 0）；`plan_node_claims` 多一个**必填**参数 `levels`；“成立”的门槛加“至少一条 A 级”；成立的判断失去全部 A 级证据时撤回 |
| `services/insight/insight/store.py` | `evidence_levels`：同一事务里从 `platform.evidence_event` 读本批证据的等级（0028 已授权的列）；`sync_in` 把等级交给判断生成；“我其实会”结案要回到成立时也要求 A 级，没有就记 `pending_evidence`，不写 |
| `services/insight/tests/test_evidence_levels.py`（新） | 8 条纯函数用例 + 1 条库上用例（A、B、C 合成证据） |
| `services/insight/tests/test_sie03_db.py` | “我其实会”只有 B 级证据时回不到成立 |
| `services/insight/tests/sie03_seed.py` | S4 的合成证据由 B 改为 A（见下方第 4 条） |
| `services/insight/tests/support.py`、`test_claims.py`、`test_properties.py` | 原有生命周期测试显式传“全部记 A”的等级 |
| `services/insight/tests/mutations.sh` | 两条原有变异的锚点随代码更新；新增 7 条 |
| `docs/gates/gate-0-evidence.md`、`docs/gates/w13-debt-and-decisions.md` | 硬 5 一行与 B18 更新证据；结论写“无法自动判断（需人）”，由人判 |
| `specs/evidence-attributes-sprint1/lessons.md` 第 8 条、`specs/kge-m2-gate-sprint5/lessons.md` A3 | 注明判断账本这一半已处理 |

## 实现时定下的细节
1. **等级必须显式给出**：`plan_node_claims` 的 `levels` 没有缺省值，漏传会直接报错；`MasteryRow.a_evidence` 缺省为 0，没分级的行不能让判断成立。两处都是“忘了就更严”，不会“忘了就放行”。
2. **查不到的证据按等级未知**：`evidence_levels` 只按本学生查（`student_id` 与证据 ID 同时匹配）。别的学生的证据、库里没有的证据都查不到，按未知处理（同 B：能引用，不能单凭它成立）。
3. **C 级只去掉、不报错**：C 级证据本不该出现在掌握行里（学习服务不让它进学习者模型）；万一出现，判断层把它去掉，并按“依据变了”处理（引用过它的判断撤回）。
4. **S4 夹具的证据等级由 B 改为 A**：这批合成证据的通道是 `keypad`，学习服务对键盘作答记 A；原来写 B 与通道不一致，用它的测试只测生命周期。改成 A 后，原有测试的期望不变。B 级的行为由新测试专门覆盖。
5. **“我其实会”结案**：原判断仍被支持（not_supported），但新掌握行里没有 A 级证据时，判断回不到成立。新增结果 `pending_evidence`：不写判断，也不结案异议，等下一次有 A 级证据的掌握行。这个结果只在同步结果里出现，契约里没有对应的枚举。
6. **证据条数门槛只数 A 与 B**：去掉 C 之后再数，所以混进来的 C 级证据不会帮判断凑够条数。

## 检查
- `services/insight` 全部测试严格模式通过（含库上测试）。
- 变异：新增 7 条与两条改了锚点的原有变异单独跑，结果见 PR 描述。

## 待人确认
- 无新增。规格第三节的几项照旧另起：`skill_observation` 等级标记；输入通道服务上线后画布与语音的定级。
  （2026-11-30 更正：KGE 掌握计算按等级过滤早已做了（`services/learning/learning/mastery/evidence.py`），规格第三节把它列为“不做”是因为不在本规格范围，不是因为没做；申诉期间原证据不降级 2026-11-22 已定为维持现状。）
