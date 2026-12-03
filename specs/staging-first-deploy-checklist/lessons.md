# lessons（staging 首次部署核对表与签字配置骨架）

## 交付（2026-12-03）
- 核对表 `deploy/runbooks/staging-first-deploy-checklist.md`：决定 8 项、第 0–6 节逐项、签字配置 10 份、pending 8 项、发现的缺口 4 条。
- 骨架 `deploy/signed-config/`：practice、retest、today、claims、report-check、sie03、weekly、weekly-check、schedule；掌握配置沿用已有草案。
- `check.py` 按文件名前缀选服务 `.venv` 与加载器，按 staging 环境加载，报告“通过（已签字）/ 拒绝 / 能加载但未签字”。

## 验证
- 9 份骨架与掌握草案：加载器全部拒绝（取值为空），退出码 1。
- 按合成值填满并加测试签名的 10 份临时文件：全部通过，退出码 0；与合成配置逐键比较一致（键由配置给出的对象除外：
  `degree_words`、`template_degrees`、`template_conclusions`、`exam.scales`）。

## 待人确认
1. ~~首次迁移范围~~：用户 12-03 定为一次到 0064（见下节）。
2. 首次部署是否包含知识服务（D3；11-01 决定知识服务暂缓）。
3. 签字版配置存放位置（D5）：只在 OOS，还是仓库里也留一份。
4. ~~周报接线~~：用户 12-03 指示修掉，已修（见下节）。
5. 判断模板在 staging 的登记方式（核对表 3-14）：claims、sie03 引用的模板键要先登记为 approved。
6. 时间表里的 `metrics`（SIE-05 静默重算）是否在 staging 启用；骨架里去掉了合成时间表的 `--skip persistence`，是否跳过由人定。

## 补记（2026-12-03）：周报接线
- 原因：调度器子进程只继承任务声明过且有值的附加变量；k8s 与 compose 的调度器都没设 `INSIGHT_WEEKLY_POLICY`、`INSIGHT_WEEKLY_CHECK`，
  周报子命令退回 `config/weekly*.synthetic.json`，staging 拒绝合成配置，周报任务每周失败。
- 修改：`deploy/k8s/staging.yaml`、`deploy/compose/staging.yaml` 的调度器加两个变量；手册 4.0 调度器一行、4.1 `starbuddy-signed-config` 文件清单加两份；
  `deploy/config/README.md` 第 1 节表格补“周报配置”。不改服务代码、开关矩阵与 `kms.tf`（它只列 Secret 名）。
- 测试：`test_scheduler_sets_job_env`——合成时间表与签字骨架里每个任务声明的附加变量，在 k8s 与 compose 的调度器里都要指向 `/run/config/` 且两边一致；
  反例：去掉周报两个变量要被报出。撤掉 k8s 的修改时该测试失败，恢复后 `deploy/tests` 336 条通过。
- 教训：给子进程按白名单传变量的设计，清单侧也要有“声明 ⊆ 已设”的核对，否则缺一个变量只会在任务运行时（周一凌晨）才暴露。

## 补记（2026-12-03）：首次迁移一次到 0064（用户决定，核对表 D2）
- 手册：总顺序、3.2（演练范围 0001–0064、草稿段 0010–0064）、3.3 第 2 条（不带 `--to`、最后版本 0064）与第 5 节 0059 / 0060 / 0064 三行同步；
  核对表 D2、3-7、3-11、第八节三行与第九节第 2、4 条同步。开关矩阵的 pending 不动：迁移真正执行之后再按手册第 5 节另起 PR 解除。
- 执行 0059 的连带影响（已写进手册 3.3）：`platform.student_processing_allowed` 在迁移执行后立即生效、不挂开关，学习服务的写入与模型处理入口、
  掌握对账、判分抽检只处理档案存在、未删除、未退出、有有效同意的学生。走查用的合成账号要先签同意书，而同意书版本要合规顾问的真实版本（4.2）——
  所以 staging 走查实际依赖同意书定稿登记。
- 0062 的续建函数属主是执行迁移的高权限账号，同一账号一次执行到 0064 正好满足；0062、0063、0064 都要求单事务执行，迁移执行器每个迁移本就单独一个事务。
