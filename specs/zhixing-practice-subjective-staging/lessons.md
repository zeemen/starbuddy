# 道法简答进再练在 staging 打开 · 实现记录

## 一、确认
2026-12-04 用户“按默认”：spec 第八节四条都按默认。
1. staging 标为打开，随依附项一起生效；真正打开由道法教研在签字再练配置里填 `subjective_subjects: ["zhixing"]`；
2. staging 可带占位文案，pilot 之前须换掉（pending `human`）；
3. 每道道法简答作答进复核队列，由道法教研处理，沿用 `StarbuddyReviewQueueBacklog`；
4. 不另加告警。

## 二、做了什么（一个 PR，只改 `deploy/` 与本目录）
1. `deploy/flags/staging.yaml`：
   - 新增 `practice_subjective`：on，pending `[migration_0058, signed_content, model_provider, human]`，`switches: []`；
   - notes 写明开关是签字配置里的键、由谁填、计量与过程诊断口径、复核与回滚；
   - `practice`、`retest` 的 notes 补“道法简答改按 AI 资源计量”；
   - `process_diagnose_after_grade` 的 notes 改为 `meter.follows_grade`（PR 98）。
2. `deploy/signed-config/README.md` 第 2 节与核对表第七节：`subjective_subjects` 由道法教研决定，staging 打开时填 `["zhixing"]`。骨架不改。
3. `deploy/runbooks/staging-first-deploy.md`：
   - 第 5 节 pending 表四行加 `practice_subjective`，`signed_content` 与 `human` 两行写明各自的解除前提与解除前的预期；
   - 第 6 节走查第 4 条加“道法简答”一段（作答、计量、过程诊断、复核结案、复测、占位文案）；
   - 第 7 节回滚加一行。
4. `deploy/tests/test_flags_matrix.py`：
   - `practice_subjective` 为 on、`switches` 为空，pending 是再练、复测、道法判分的并集再加 `human`；
   - notes 写了 `subjective_subjects` 与 `practice.signed.json`；
   - 过程诊断的 notes 不再出现 `follows_counted_grade`。
5. 验证：
   - `make deploy-check` 通过；
   - 反向验证：从第 5 节 `signed_content` 一行删掉 `practice_subjective`，`test_first_deploy_flags_metrics_alerts_and_roles_exist` 失败，恢复后通过。

## 三、待人确认
无新增。签字配置的填写与签字、文案人写人审、staging 部署都由人做。
