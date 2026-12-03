# staging 首次部署核对表与签字配置骨架（spec）

来源：`specs/launch-test-2026/plan-from-1203.md` 第五节第 1、2 项（W8 工程第①②项）。用户 2026-12-03 指示“先做首次部署核对表和签字配置骨架”，
直接开做，不另等 spec 确认。

## 目标
1. 把 `deploy/runbooks/staging-first-deploy.md` 里要人填写、批准、拍板的地方逐条列成一页核对表，标出已完成、暂缓与待办，避免部署当天卡住。
2. 给 staging 要用的每份签字配置一个骨架：只有结构与键、取值留空，配逐字段说明（类型、加载器的合法范围、含义、建议签字人），
   以及一个用各服务真实加载器核对填好文件的脚本。

## 范围
- 新增：`deploy/runbooks/staging-first-deploy-checklist.md`；`deploy/signed-config/`（9 份骨架、`README.md`、`check.py`）。
- 修改：`deploy/runbooks/README.md` 登记核对表；`specs/launch-test-2026/plan-from-1203.md` 第五节标注进度。

## 不做
- 不填任何取值，不改服务代码、加载器、k8s 清单、手册正文、迁移；不建任何云资源。
- 合成配置里的数字不搬进骨架（它们是测试占位，不是建议值）。
- 掌握配置已有草案 `services/learning/config/mastery/aya.draft.json`，不另建骨架（避免两份）。
- 发现的缺口（周报未接线、手册迁移范围过时等）只记录，待人确认后另起 PR。

## 验收
- 每份骨架交给真实加载器（staging 环境）都被拒绝，拒绝原因是“取值未填”，不是“键不对”。
- 把骨架按合成值填满、加测试签名后（只在临时目录，不提交），10 份文件经 `check.py` 全部“通过（已签字）”，说明键结构与加载器一致。
- `deploy/tests` 全部通过。
