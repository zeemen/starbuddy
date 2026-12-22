# 审核台修订开关误设 · 记录

- 用真实前端（`STARBUDDY_ENV=staging`，开关设为 `tag_worklist`）对比过：改之前登录页和两个功能页都是 500；
  改之后登录页 200，两个功能页 404，请求四次只记一条告警。
- “每个进程只记一次”的标记放在 `globalThis`：Next 会把同一模块打进多个包，模块级变量可能各记一次。

## 待人确认
1. 前端容器的日志不进集中采集（`deploy/k8s/observability.yaml`），这条告警只能用 `kubectl logs` 看到。要不要接入，另起任务决定。
