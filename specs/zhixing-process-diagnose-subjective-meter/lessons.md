# 过程诊断认简答作答的 AI 预留 · 实现记录

## 一、确认
2026-12-04 用户“按默认”：spec 第九节三条都按默认。
1. 过程诊断认简答作答的 AI 预留：判分是 `SUBJECTIVE` 时放行 `reserved` 与 `settled`；
2. 不另扣次：搭这道作答的 1 分钟，BFF 不改；
3. 预留过期后重放不补过程诊断：`lapsed` / `expired` 一律 409。

## 二、做了什么（一个 PR，只动学习服务，`[NEEDS-HUMAN]`）
1. `learning/meter.py`：`follows_counted_grade` 换成 `follows_grade(usage_id, grade_key, grade_basis)`。
   - `COUNTED` → `{counted}`；`SUBJECTIVE` → `{reserved, settled}`；其他口径抛 `ValueError`；
   - 都按判分那次的 usage_id、幂等键、方法 `grade` 核对，`trusted_purpose = True`。
2. `learning/process_after.py`：`after_grade` 多收一个必填的 `grade_basis`（关键字参数）。
   - 口径不认识时，`ValueError` 在 try 里，记一次 `error`，不调适配器，仍不抛出。
3. 接线（`practice/answer.py`、`retest/service.py`）：判分前算一次 `basis = svc.meter_basis(subject, view)`，同一个对象传给判分 ingest 和 `after_grade`。
4. 测试：
   - `test_process_after.py`：`follows_grade` 两种口径、其他口径抛错、不认识的口径记 `error`；
   - `test_process_after.py` 的 real_meter 核对：两种口径 × 各种记录（简答：`reserved`、`settled` 放行；`lapsed`、`expired`、`released`、
     只有计次、别的学生、记在过程诊断自己键上的、方法是 diagnose 的预留都 409）；
   - `test_e2e_zhixing.py`：真实知行适配器上，简答预留中写入、按客观口径核对 409、结算后重放回放、结算后首次跑在 `settled` 上写入、过期 409 一条不写；
   - `test_practice_subjective.py`：再练、复测简答作答的接线（预留中放行、结算后重放在 `settled` 上放行，按调到适配器的次数判断）；
   - 再练、复测客观题接线测试里的 spy 断言收到的口径是 `COUNTED`。
5. 变异：
   - `scripts/internal_v1_mutations.py` 新增简答口径不认 `settled`、认了过期 / 释放 / 计次、简答按客观口径核对、其他口径照判分放行、再练 / 复测接线写死客观口径；
   - 原“放行口径也收预留”改为“客观口径也收预留”；
   - `practice_mutations.py`、`retest_mutations.py` 里锚在判分 ingest 那一行的变异改锚到 `meter=basis)`。

## 三、待人确认
无新增。部署（打开 `LEARNING_PROCESS_DIAGNOSE_AFTER_GRADE`）仍按 staging 规程另议。
