# 审核台修订开关误设：由抛错改为记日志、按关处理

状态：2026-12-22 用户经菜单确认用甲（记日志、按关处理）；已实现。
来源：`specs/kge06-weekly-revision/lessons.md` 待人确认 7；`specs/pending-human-inventory/inventory.md` 同一条。
只改前端一个开关的解析与测试。不触 `[NEEDS-HUMAN]`。

## 一、现状（2026-12-22，origin/main `aa4ea88`）
- `STARBUDDY_REVIEW_FEATURES`（低置信打标、修订发布预检）是前端唯一一个误设就抛错的开关（`apps/web/src/lib/review-features.ts`）；
  其余开关误设时一律按关，不报错也不记日志。
- 审核台的公共布局每次渲染都读它。所以在 staging 误设一次，整个审核台（包括登录页）都打不开，不只是这两个功能页。学生端和家长端不受影响。
- 前端启动核对只收 dev / test / staging，所以实际会碰到的误设环境只有 staging。启动核对不查这个开关，服务能起来，打开页面才出错。
- 前端没有日志工具。前端容器的日志也不在集中采集范围内（`deploy/k8s/observability.yaml`），只能用 `kubectl logs` 看。

## 二、做法
| | 甲：读开关时记日志（推荐） | 乙：启动时拒绝 |
|---|---|---|
| 误设之后 | 审核台照常可用，这两个功能保持关闭，容器日志里有一条告警 | 前端容器起不来，与后端同名开关、`STARBUDDY_DEV_PAGES` 的处理一致 |
| 好处 | 误设不影响任何人使用 | 部署时马上发现 |
| 代价 | 不看容器日志就不会发现 | 一个审核台开关会拦住整个前端（含学生端、家长端）的发布 |

按甲：
1. 环境不是 dev / test 而开关有取值：返回空集合（全关），记一条告警。
2. 告警每个进程只记一次，不随页面刷新重复。
3. 告警写到标准错误，一行 JSON，字段名用 BFF 与 Python 服务共用的日志字段：
   `{"ts":"…","level":"warning","service":"web","event":"flag_ignored","reason":"env_not_allowed","detail":"STARBUDDY_REVIEW_FEATURES"}`。
   只写变量名，不写取值。
4. dev / test 里名字拼错仍然抛错：这是开发时发现拼写错误的手段，后端也是这样。

## 三、不做
- 不改其余开关，也不改后端同名开关的启动拒绝。
- 不把前端容器接入集中日志采集。要接的话另起任务。

## 四、验收
- 单测：staging、pilot、production、空值、没设环境这五种情况下返回空集合；第一次记一条，再读不重复；日志是合法 JSON、不含取值。
- 单测：没设或只有逗号空格时不记日志；dev / test 正常打开时不记日志；dev / test 拼错仍抛错。
- 既有的两份审核台端到端（开关打开、关闭）与 `make check-fast` 通过。

## 五、已确认
1. 用甲（2026-12-22）。
