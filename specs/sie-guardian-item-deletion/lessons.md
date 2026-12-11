# 家长逐条删除其余字段 · lessons

## PR 1 实现记录（2026-12-11）：字段字典

### 做了什么
- D 类（作答过程中的逐条记录）3 项 `guardian_deletable` 改 false：`middle.g5.behavior_events`、`inner.g3.answer_confidence`、`middle.g7.confidence_probe`。
  note 写明经整档删除（0035）一并删除，行为事件另有保留期清理（0063）。
- E 类（证据、掌握与推断）21 项改 false。note 写明经整档删除一并删除，认为结论不对时走异议。
  `inner.g2.exam_prediction` 另写明随所属考试记录的逐条删除级联删除（0034 外键）。
- B′ 类：`outer.g8` 的 5 项指向 `platform.guardian_report`，仓库里没有服务读写这张表，状态由 live 改 planned，note 写明去向。
  `storage` 暂不改指：字典检查要求指向 `insight.guardian_report` 的字段与迁移 0022 的字段白名单不多不少，改指要随加白名单的迁移一起做。
- 仍为 true 的有三类，后续 PR 补逐条删除入口：
  - `outer.g1` 三项（自述 / 家长观察）、`outer.g8.cooperation_capacity`：0069 已有；
  - 考试记录四项：PR 2、PR 3；
  - `through.g9.focus_subject`、`through.g9.near_term_goal`：PR 4、PR 5；
  - `through.g9.disputes`：家长可见的自述，检查规则要求 true；提出人可撤回（3c），删除走整档删除。是否另开逐条删除见待人确认。

### 验证
- `make sie-dictionary-check`、`make check-fast` 通过。

## 待人确认
- `through.g9.disputes` 字典标家长可删，但异议只有撤回（3c）没有逐条删除。默认：保持 true，note 写明撤回与整档删除；若要严格一致，
  检查规则需为异议加例外，或给异议做逐条删除。
