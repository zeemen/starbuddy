#!/usr/bin/env bash
# 试用环境：一条命令在本机起全栈，用浏览器试用（合成账号，数学诊断出真题；不接任何外部服务）。只需要 Docker 与 bash。
#   bash deploy/scripts/trial.sh up            构建（首次几分钟）、启动、灌合成账号，然后打开 http://127.0.0.1:3000
#   bash deploy/scripts/trial.sh code [号码]   取最近一次验证码（页面上点“获取验证码”之后）
#   bash deploy/scripts/trial.sh accounts      列出合成账号
#   bash deploy/scripts/trial.sh staff         审核台的合成账号与现在的 6 位码（http://127.0.0.1:3000/review/login）
#   bash deploy/scripts/trial.sh down          停掉并清空全部数据
# up 加 --no-build 用已有镜像。令牌每次随机生成，不落盘。
# 云上试用机不直接用本脚本：deploy/scripts/trial-cloud.sh 经 TRIAL_OVERLAY、TRIAL_URL 调它，多叠加一层带口令的 HTTPS 入口。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
export STARBUDDY_REGISTRY="${STARBUDDY_REGISTRY:-starbuddy-local}" STARBUDDY_IMAGE_TAG="${STARBUDDY_IMAGE_TAG:-trial}" STARBUDDY_IMAGE_ENV=test STARBUDDY_DEV_PAGES=1
# 官方基础镜像，以摘要锁定（多架构索引，Apple 芯片与 x86 通用）
export PYTHON_IMAGE="${PYTHON_IMAGE:-python:3.11-slim-bookworm@sha256:239247b4474bd06f64928957080b8b3f0e6b889288c1d1c9cbe77ad489628254}"
export NODE_IMAGE="${NODE_IMAGE:-node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e}"
export POSTGRES_IMAGE="${POSTGRES_IMAGE:-postgres:16-bookworm@sha256:13549a9e842d6c688c77087e518976f54fa998fb961eeb642e9f86ff0af27caa}"
VARS=(LEARNING_SERVICE_TOKEN LEARNING_SESSION_TOKEN AYA_ADAPTER_SERVICE_TOKEN ZHIXING_ADAPTER_SERVICE_TOKEN WENLI_ADAPTER_SERVICE_TOKEN KNOWLEDGE_TOKEN_LEARNING
  LEARNING_INSIGHT_CLIENT_TOKEN LEARNING_PRACTICE_TICKET_SECRET LEARNING_LESSON_TICKET_SECRET INSIGHT_TOKEN_BFF)
for v in "${VARS[@]}"; do export "$v=syn-$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"; done
FILES="local-test.yaml trial.yaml${TRIAL_OVERLAY:+ $TRIAL_OVERLAY}" URL="${TRIAL_URL:-http://127.0.0.1:3000}"
C=(docker compose -p starbuddy-trial); for f in $FILES; do C+=(-f "$ROOT/deploy/compose/$f"); done
accounts() {
  echo "合成账号（全部是虚构的；页面上点“获取验证码”后运行 trial.sh code 取码）"
  awk -F'\t' -v u="$URL" '{ print "  " $1 "  " $2 ($3 ? "：" u $3 : "") }' "$ROOT/deploy/compose/trial-accounts.tsv"
}
case "${1:-}" in
  up)
    docker info >/dev/null 2>&1 || { echo "trial: Docker 没有运行，请先打开 Docker"; exit 3; }
    [ "${2:-}" = --no-build ] || bash "$ROOT/deploy/scripts/build-images.sh"
    mkdir -p "$ROOT/deploy/compose/.trial"
    # 合成判断模板白名单（只有 syn.* 占位模板）：由镜像里的正式 shell.json 加上演示要用的模板生成，不改正式配置
    docker run --rm --network none --entrypoint node "$STARBUDDY_REGISTRY/starbuddy-bff:$STARBUDDY_IMAGE_TAG" -e '
      const c = JSON.parse(require("node:fs").readFileSync("config/shell.json", "utf8"));
      const m = "syn.starmap.node_mastery@1", t = "syn.starmap.node_transfer@1";
      c.external_claim_templates = ["syn.weekly.node_mastery@1", m, t, "syn.report.node_mastery@1", "syn.report.node_transfer@1",
        "syn.math.node_mastery@1", "syn.math.node_transfer@1", "syn.exam.reconcile@1"];
      c.rationale_templates = {};  // 只能引用白名单里的模板；正式模板不在演示白名单里，留着 BFF 拒绝启动
      c.star_map.mastery_templates = [m]; c.star_map.transfer_templates = [t];
      console.log(JSON.stringify(c));' > "$ROOT/deploy/compose/.trial/shell.json"
    "${C[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
    "${C[@]}" up -d --wait --wait-timeout 300 db knowledge learning adapter-aya adapter-zhixing adapter-wenli insight review-console review-replace bff web gateway \
      || { "${C[@]}" ps; "${C[@]}" logs --tail 20; echo "trial: 没有全部启动"; exit 1; }
    SB_COMPOSE_PROJECT=starbuddy-trial SB_COMPOSE_FILES="$FILES" bash "$ROOT/deploy/compose/local-init/seed-synthetic.sh" all
    "${C[@]}" exec -T -e PGOPTIONS='-c starbuddy.allow_synthetic_seed=on' db psql -X -q -v ON_ERROR_STOP=1 -U postgres -d starbuddy_test_local \
      -f /repo/db/seeds/dev/trial-synthetic.sql
    accounts; echo; echo "已就绪：打开 $URL/login" ;;
  code)
    "${C[@]}" exec -T bff node -e '
      const l = require("node:fs").readFileSync("/var/lib/starbuddy/audit/sms-capture.jsonl", "utf8").trim().split("\n").map(JSON.parse)
        .filter((m) => !process.argv[1] || m.phone === process.argv[1]).pop();
      console.log(l ? `${l.phone}  ${l.code}` : "还没有验证码");' "${2:-}" 2>/dev/null || { echo "还没有验证码（先在页面上点“获取验证码”）"; exit 1; } ;;
  accounts) accounts ;;
  staff)
    docker run --rm --network none -v "$ROOT/deploy/compose:/srv/trial:ro" --entrypoint node "$STARBUDDY_REGISTRY/starbuddy-bff:$STARBUDDY_IMAGE_TAG" \
      /srv/trial/trial-cloud/trial-staff.mjs /srv/trial/trial-staff.tsv ;;
  down) "${C[@]}" down -v --remove-orphans; rm -rf "$ROOT/deploy/compose/.trial"; echo "已停掉并清空" ;;
  *) sed -n 2,9p "$0"; exit 2 ;;
esac
