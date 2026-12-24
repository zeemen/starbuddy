#!/usr/bin/env bash
# 往本机合成全栈（deploy/compose/local-test.yaml，可叠加 trial.yaml）灌合成种子：compose-smoke.sh 与 trial.sh 共用。
# 顺序与 apps/web/scripts/e2e.sh 相同：阿鸦内容登记 → 发布 → 各家庭的合成数据。库名固定 starbuddy_test_local，种子自带的保护只认 dev / test 库。
#   用法：seed-synthetic.sh base|all   base 只灌登录走查要用的；all 灌全部演示家庭。SB_COMPOSE_PROJECT 可选。需要环境变量 STARBUDDY_REGISTRY、STARBUDDY_IMAGE_TAG、SB_COMPOSE_FILES
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
read -r -a FILES <<< "${SB_COMPOSE_FILES:?}"
C=(docker compose ${SB_COMPOSE_PROJECT:+-p "$SB_COMPOSE_PROJECT"}); for f in "${FILES[@]}"; do C+=(-f "$ROOT/deploy/compose/$f"); done
sql() { "${C[@]}" exec -T -e PGOPTIONS='-c starbuddy.allow_synthetic_seed=on -c client_min_messages=warning' db \
  psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d starbuddy_test_local "$@" >/dev/null; }
S=/repo/db/seeds/dev
# 计量时钟（只在冒烟的一次性库里）：挪到当天北京时间 10:00 起连续走，否则夜里会撞上 22:00–06:00 的宵禁（同 e2e.sh）。
# 试用环境（all）不挪：学习服务按真实时间核对讲评课会话的有效期，两边差几个小时就打不开；宵禁由 trial-synthetic.sql 给合成孩子放开
[ "${1:-base}" = all ] || sql <<'SQL'
DO $do$ BEGIN EXECUTE format($f$CREATE OR REPLACE FUNCTION platform.meter_now() RETURNS timestamptz
  LANGUAGE sql STABLE SET search_path = pg_catalog AS $b$ SELECT now() + %L::interval $b$$f$,
  ((date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') + interval '10 hours') AT TIME ZONE 'Asia/Shanghai') - now()); END $do$;
SQL
docker run --rm --network none -v "$ROOT/tools/content-register:/srv/starbuddy/tools/content-register:ro" --entrypoint node \
  "${STARBUDDY_REGISTRY:?}/starbuddy-adapter-aya:${STARBUDDY_IMAGE_TAG:?}" --no-warnings /srv/starbuddy/tools/content-register/aya.ts | sql
sql -f $S/syn-publish-content.sql -c "SELECT pg_temp.syn_publish_content(v.id) FROM platform.curriculum_version v
  WHERE v.status = 'draft' AND v.id IN (SELECT n.curriculum_version_id FROM platform.skill_node n WHERE n.subject = 'aya')"
sql -f $S/syn-publish-content.sql -f $S/star-map-synthetic.sql
[ "${1:-base}" = all ] && sql -f $S/diagnosis-synthetic.sql
sql -f $S/auth-synthetic.sql
[ "${1:-base}" = all ] || exit 0
sql -f $S/syn-publish-content.sql -f $S/shell-synthetic.sql
for f in weekly first-report practice family-goals review review-pages star-map-v1 monthly-plan; do sql -f "$S/$f-synthetic.sql"; done
