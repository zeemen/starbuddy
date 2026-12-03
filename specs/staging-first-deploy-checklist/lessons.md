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
1. 首次迁移范围：只到 0058 还是一次到 0064（核对表 D2）；手册 3.2 的“0001–0058”已过时。
2. 首次部署是否包含知识服务（D3；11-01 决定知识服务暂缓）。
3. 签字版配置存放位置（D5）：只在 OOS，还是仓库里也留一份。
4. 周报接线（核对表第九节第 1 条）：调度器清单加 `INSIGHT_WEEKLY_POLICY`、`INSIGHT_WEEKLY_CHECK`，手册 4.1 文件清单加两份——是否现在修。
5. 判断模板在 staging 的登记方式（核对表 3-14）：claims、sie03 引用的模板键要先登记为 approved。
6. 时间表里的 `metrics`（SIE-05 静默重算）是否在 staging 启用；骨架里去掉了合成时间表的 `--skip persistence`，是否跳过由人定。
