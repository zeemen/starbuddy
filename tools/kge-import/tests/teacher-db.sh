#!/usr/bin/env bash
# 老师核题结果 → 地图草稿的库上验证（specs/math-content-opening）：只用本机一次性 Postgres，老师账号与确认结果都是合成的。
# 走一遍正式顺序：登记题目 → 导入草稿 → 三人发布地图 → 填地图 → 两人发布内容版本。题目准入不在这里（审核台逐题签字）。
# 退出码 3 = 本机没有 Postgres。
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TOOL="$HERE/.."
REPO="$(cd "$TOOL/../.." && pwd)"
# shellcheck source=/dev/null
source "$REPO/db/tests/pg-ephemeral.sh"
pg_ephemeral_start || exit $?
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"; pg_ephemeral_stop' EXIT
apply "$ROOT/db/bootstrap/roles.sql"
pg_ephemeral_migrations
apply "${UPS[@]}"
fail() { echo "kge-teacher-db: 失败：$*"; exit 1; }
q() { as_pg "$PGBIN/psql" -h "$WORK" -U postgres -d starbuddy_test -X -At -v ON_ERROR_STOP=1 -c "$1"; }
P=5f000000-0000-4000-8000-0000000000b1; A=5f000000-0000-4000-8000-0000000000b2; B=5f000000-0000-4000-8000-0000000000b3
q "INSERT INTO platform.account (id, kind) VALUES ('$P', 'staff'), ('$A', 'staff'), ('$B', 'staff')" >/dev/null
as() { q "SELECT set_config('app.account_id', '$1', false); SET ROLE starbuddy_review; $2" | tail -n +3; }

node - "$TOOL" "$TMP/result.json" <<'JS'
const fs = require('node:fs'); const [tool, out] = process.argv.slice(2);
const d = JSON.parse(fs.readFileSync(`${tool}/drafts/aya-fun.json`, 'utf8')), p = JSON.parse(fs.readFileSync(`${tool}/../../adapters/aya/content/pack.json`, 'utf8'));
const points = Object.fromEntries(d.nodes.map((n) => [n.id, { v: 'ok', n: '', includes: n.includes, excludes: n.excludes, examples: n.examples, levels: n.levels, prerequisites: n.prerequisites }]));
fs.writeFileSync(out, JSON.stringify({ format: 'aya-review-result/2', pack_version: p.pack_version, points, tags: d.items, items: Object.fromEntries(Object.keys(d.items).map((i) => [i, { v: 'ok', n: '' }])) }));
JS
node --no-warnings "$TOOL/src/teacher/main.ts" --result "$TMP/result.json" --out "$TMP/out"
(cd "$REPO/adapters/aya" && node --no-warnings ../../tools/content-register/aya.ts) | psql_run >/dev/null
psql_run < "$TMP/out/import.sql" >/dev/null
psql_run < "$TMP/out/tags.sql" >/dev/null
n="$(node -p "Object.keys(require('$TOOL/drafts/aya-fun.json').items).length")"
mv="$(q "SELECT id FROM kge.map_version WHERE subject = 'aya'")"
[ "$(q "SELECT count(*) FROM kge.validate_map_version('$mv') WHERE severity = 'error'")" = "0" ] || fail "草稿有阻断问题：$(q "SELECT check_name, object_id FROM kge.validate_map_version('$mv') WHERE severity = 'error'")"
seen() { q "SET ROLE starbuddy_kge_read; SELECT count(*) FROM kge.item_tag WHERE cognitive_level IS NOT NULL" | tail -1; }
[ "$(seen)" = "0" ] || fail "地图没批准之前，知识服务不应看到标签"

# 内容版本必须等地图发布；填地图用 bind-content.sql
cv="$(q "SELECT id FROM platform.curriculum_version WHERE subject = 'aya'")"
as "$P" "SELECT kge.submit_map_version('$mv', kge.map_version_digest('$mv'))" >/dev/null
as "$A" "SELECT kge.sign_review('map_version', '$mv', 'approved', 'high', NULL)" >/dev/null
if as "$A" "SELECT kge.publish_map_version('$mv')" >/dev/null 2>&1; then fail "只有一位老师批准时不应能发布"; fi
as "$B" "SELECT kge.sign_review('map_version', '$mv', 'approved', 'high', NULL)" >/dev/null
as "$A" "SELECT kge.publish_map_version('$mv')" >/dev/null
[ "$(seen)" = "$n" ] || fail "地图发布后，知识服务应看到 $n 道题，实际 $(seen)"
echo "ok - 两位老师批准地图后，$n 道题的标签一起生效；只有一位批准时发布不了"

psql_run < "$TMP/out/bind-content.sql" >/dev/null
as "$P" "SELECT platform.submit_content_version('$cv', platform.content_version_digest('$cv'))" >/dev/null
as "$A" "SELECT platform.sign_content_version('$cv', 'approved', platform.content_version_digest('$cv'), NULL)" >/dev/null
as "$A" "SELECT platform.publish_content_version('$cv')" >/dev/null
[ "$(q "SELECT status FROM platform.curriculum_version WHERE id = '$cv'")" = "published" ] || fail "内容版本没有发布"
if psql_run < "$TMP/out/bind-content.sql" >/dev/null 2>&1; then fail "内容版本发布后不应再能改地图"; fi
echo "ok - bind-content.sql 填好地图，内容版本能发布；发布后再执行会报错"
echo "kge-teacher-db: 通过"
