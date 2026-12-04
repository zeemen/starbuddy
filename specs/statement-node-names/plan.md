# 判断陈述显示节点名 · 实施计划

依据 spec.md（已确认，方案 A）。两步，各自一个提交，PR 描述首行写 `[NEEDS-HUMAN]`（spec 待人确认 #7）。

## 第一步：学习服务（渲染规则与取名的唯一实现）
- `learning/mastery/node_names.py`（新）：`NODE_NAMES_SQL`（与 BFF `PUBLISHED_NODE_NAMES_SQL` 同条件，多取地图学科）、
  `fetch_node_names(conn, [(学科, 节点 ID)])`、`display_name(name, forbidden)`。纯标准库。
- `learning/mastery/render.py`：`render_text(..., names=None)` 增变量 `{node_name}`；`uses_node_name`、`node_name_missing`。
- `learning/mastery/profile.py`：`load_names`（保存点里查，失败当作全部查不到）；编译、读取传名称；摘要只对用了 `{node_name}` 的判断记名称。
- 测试：`tests/test_mastery_node_names.py`（纯函数）、`tests/test_mastery_profile_db.py` 追加两例（取名口径、档案页）、
  `tests/test_node_names_bff_parity.py`（跨语言口径）；`scripts/mastery_mutations.py` 追加变异。

## 第二步：洞察服务（对学生、家长可见的三条出口与月度计划）
- `insight/shared.py`：只读引用 `node_names`；`insight/render.py` 导出 `node_name_missing`、`uses_node_name`。
- 共用的取名助手（store 层）：按判断里用了 `{node_name}` 且对象是节点的那些取名；库错误当作全部查不到，日志只记事件名。
- `insight.explain`（`service/tools.py`）、`insight.reconcile` 的陈述：取名后渲染。
- 首份报告 `report.build_first_report(..., names)`、周报 `weekly.build_weekly(..., names)`：缺名跳过（不记 `render_failed`），
  结果带跳过计数；`jobs.first_report`、`store_weekly.generate_for_student` 取名后传入并记日志（`event` + `counts`）。
- 月度计划：资格判断不看名称（见 lessons“偏离默认 #5”），`_renders` 对节点判断用占位名称检查模板其余部分。
- 测试：洞察服务单测（报告、周报、explain、月度）与库上用例；一致性与禁用推断。

## 完成前
- `make check CONTRACT_STRICT=1 PYTHON=.venv-contracts/bin/python PGBIN=/usr/lib/postgresql/16/bin`。
