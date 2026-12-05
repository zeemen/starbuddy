# 复核确认的判分推动掌握 · 实现记录

规格：`spec.md`（2026-12-05 用户经菜单选项确认，第九节六条均按默认）。一个 PR，`[NEEDS-HUMAN]`（掌握计算口径）。

## 一、实现要点

1. **配置位**：`review_confirmed_confidence` 加进配置位清单，属于可选（`_OPTIONAL`），并且是唯一可以写 `null` 的配置位（`_NULLABLE`，
   签字配置里也可以写 null）。取值 (0, 1]；低于 `grade_confidence_min` 时加载打一条警告日志，不拒绝。
   - 合成测试配置 `synthetic-test.json` 给 0.8；数学草案 `aya.draft.json` 加这一位、留空（null），草案“没有任何数值”的检查不受影响。
   - 签字配置说明 `deploy/signed-config/README.md` 第 1 节加一段，告诉数学教研这一位怎么填、留空即不生效。
2. **有效置信度**（`evidence.effective_confidence`）：复核确认、不待复核、配置有值时取 max(原置信度, 配置值)，其余照原值。
   第 5 步判分门槛与 `gates` 的置信度质量都用它；原置信度为空的仍按 `low_confidence` 排除（不靠复核补）。
3. **读取层**（`store._EVIDENCE_SQL`）：多取一列 `review_confirmed`，条件是当前判分不需复核、`source_request_id` 是一条
   `source_kind = grade_result`、已结案、结案码为 `upheld` 或 `regrade_required` 的复核任务，且那条任务指向的原判分的 `superseded_by`
   正是当前判分。学习服务对 `platform.review_task` 本来就有整表 SELECT（迁移 0006），没有新增权限。
   - `t.status = 'resolved'` 与 `resolution_code IN (...)` 重复（表上 CHECK 要求结案与结案码同时有值），保留作说明，没有单独的变异。
   - `NOT g.human_review_required` 在读取层与分类里各挡一次（分类第 4 步本来就先排除待复核），也没有单独能触发的库上用例，靠纯函数测试
     `review_confirmed_applies` 覆盖。
4. **注记**：计入的证据若按复核确认口径换算，`explain_gates` 的 `annotations` 带 `review_confirmed`。只在服务内解释函数与开发命令里，
   契约 `mastery.explain` 不变，不对学生、家长显示（规则 11）。被同族重做等排除的证据不注记。
5. **算法版本** 0.1.0 → 0.2.0：掌握记录的 `algorithm_version` 与 `mastery.get / explain` 的 `model_version` 随之变成 0.2.0。
   契约里的 `0.1.0` 只是示例，没有改契约。没有写回填（第九节 #5）。

## 二、对已有测试的改动

- `test_mastery_config.py`：算法版本前缀 0.1.0 → 0.2.0。`test_mastery_db.py` 的全库不变量、`test_mastery_api.py` 的 `model_version`
  原来写死 0.1.0，改成读 `ALGORITHM_VERSION`。规格第八节写“现有 `test_mastery*` 不改即过”，这三处是版本号字面量，不是口径。
- `test_review_replace.py` 的两条掌握用例（PR 91 维持原判、PR 105 改判）原来断言“0.4 改判后仍按低置信度排除”，那是配置位不存在时的口径；
  改为显式用“配置位为 null”的配置跑，断言不变，证明留空与以前一致。有值（0.8）的情形放在新文件 `test_mastery_review_confirmed_db.py`。
- 道法“改判为错误进再练”一例里掌握的注释改了：partial 不计分，与复核确认无关。

## 三、新增测试

- `tests/test_mastery_review_confirmed.py`（纯函数）：配置位缺省 / null / 合法值 / 越界 / 低于门槛打警告；分类在有值时计入、null 与缺省时排除；
  非复核判分不受影响；0.9 不降；partial、待复核、C 级、猜的、高级提示照旧不计入；置信度质量按有效置信度累计；注记；
  配置位留空时带不带复核确认标记重放结果逐项相同。
- `tests/test_mastery_review_confirmed_db.py`（库上）：
  - 维持原判（0.4，因低置信度进队）与改判（`needs_review` 0.4 → 正确）写出后被认出、推动 `understand`、带注记，判分记录仍是 0.4；
  - 改判为部分正确：认出但照旧 `not_scored`；
  - 伪造来源认不出：指向另一条 upheld 任务（自己的任务也以 upheld 结案）、自己的任务结案码是 `content_issue` / `not_actionable`、
    自己的任务未结案、没有取代原判分、随机来源。伪造用 `session_replication_role = replica` 绕过 0066 的取代绑定，证明读取层不靠库的绑定也认不出。

## 四、结果

- 压测工具的掌握配置副本 `tools/loadtest/config/mastery.synthetic.json` 有“与单测配置数值一致”的检查，同步加了 0.8。
- 学习服务全量 4388 项通过（2 项 xfail 与以前相同）；洞察服务 593 项、调度器 258 项通过。
- `scripts/mastery_mutations.py`：纯函数组 103 条、库上组 65 条全部被发现（新增纯函数 8 条、库上 4 条；“低置信判分计入”一条的匹配原文随代码改了）。
- `make check-fast`、`make deploy-check`、`make loadtest-test`、`make review-replace-mutation`（33 条）通过。
  `make check` 全量交给 CI 分片。

## 待人确认

（无新增。数学 `review_confirmed_confidence` 的取值由数学教研在签字配置里填写；不填就与现在完全一样。）
