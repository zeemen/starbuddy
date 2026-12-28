#!/usr/bin/env bash
# BFF 集成测试的变异测试：逐条去掉计量函数里的加锁或并发判断，断言 Gate 0 集成测试能发现；
# 另有星图读模块、建档与行为事件接口的源码变异（见下方 SM），断言对应的集成测试能发现；
# 冲刺 4-H H6 起每类第二轮第 7 节回归（授权矩阵、身份注入、连接池、会话、限流、安全头、计量入口）至少一条（“H6：”）。
# 这几条只有在多连接并发下才会出错，所以放在这里而不是 db/tests/mutations.sh。
# 并发相关的失败依赖时序：每个变异最多跑 3 次，任何一次失败就算“被发现”。
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../../.." && pwd)"
. "$ROOT/scripts/require-bash43.sh"  # declare -A 要 bash 4+（macOS 自带 3.2）
cd "$HERE/.."

fr() {  # 函数定义里的文本替换；找不到模式时让变异本身失败
  printf "DO \$\$ DECLARE d text := pg_get_functiondef('%s'::regprocedure); BEGIN IF position(%s IN d) = 0 THEN RAISE EXCEPTION 'pattern not found'; END IF; EXECUTE replace(d, %s, %s); END \$\$;" "$1" "$2" "$2" "$3"
}
RS='platform.meter_reserve_impl(uuid, text, text, text, numeric, text, text, boolean)'  # 0015 起预留主体在 meter_reserve_impl
declare -A M=(
  ["预留不锁额度桶"]="$(fr "$RS" "'ORDER BY en.id FOR UPDATE OF en;'" "'ORDER BY en.id;'")"
  ["预留加锁后不再查同 key"]="$(fr "$RS" "E'SELECT * INTO r FROM platform.usage_reservation WHERE idempotency_key = p_key;\n  IF FOUND THEN\n    RETURN platform.meter_same_key(r, p_student, p_resource, p_fingerprint, p_content_fingerprint, p_source_method);\n  END IF;\n\n  IF rt.dedup_window IS NOT NULL THEN'" "'IF rt.dedup_window IS NOT NULL THEN'")"
  ["单日上限不按学生加锁"]="$(fr "$RS" "'PERFORM pg_advisory_xact_lock(hashtextextended(''platform.meter_daily:'''" "'PERFORM pg_advisory_xact_lock_shared(hashtextextended(''platform.meter_daily:'''")"
  ["单日上限拿锁后不重查同 key"]="$(fr "$RS" "E'-- 拿锁后重查同 key：同 key 的并发重试要拿到已有预留，而不是被上限拒绝（安全审查必须改 1）\n    SELECT * INTO r FROM platform.usage_reservation WHERE idempotency_key = p_key;\n    IF FOUND THEN'" "E'IF false THEN'")"
  ["自练不按学生加锁"]="$(fr 'platform.meter_practice(uuid, text)' "'PERFORM pg_advisory_xact_lock(hashtextextended'" "'PERFORM pg_advisory_xact_lock_shared(hashtextextended'")"
  ["试用领取不加锁"]="$(fr 'platform.meter_open_subscription(uuid, text)' "'PERFORM pg_advisory_xact_lock(hashtextextended(''platform.trial_claim'', 0));'" "''")"
  ["选科不按学生加锁"]="$(fr 'platform.enroll_subject(uuid, platform.subject)' "'PERFORM pg_advisory_xact_lock(hashtextextended'" "'PERFORM pg_advisory_xact_lock_shared(hashtextextended'")"
)

# BFFMUT_FILTER=信任：只跑名字里含这段文字的变异（对照组照跑）；缺省全跑
FILTER="${BFFMUT_FILTER:-}"
missed=0; total=0
for name in "${!M[@]}"; do
  if [ -n "$FILTER" ] && [[ "$name" != *"$FILTER"* ]]; then continue; fi
  total=$((total + 1)); caught=0
  for attempt in 1 2 3; do
    out=$(PGEPHEMERAL_EXTRA_SQL="${M[$name]}" bash "$ROOT/db/tests/pg-ephemeral.sh" -- \
          node --no-warnings --test --test-concurrency=1 tests/gate0.integration.test.ts 2>&1); rc=$?
    if [ $rc -eq 3 ]; then echo "bff-mutation: 跳过（本机没有 Postgres）"; exit 3; fi
    if echo "$out" | grep -q '附加 SQL 执行失败'; then echo "  变异本身写错：$name"; missed=$((missed + 1)); caught=2; break; fi
    if [ $rc -ne 0 ]; then caught=1; break; fi
  done
  if [ $caught -eq 0 ]; then echo "  漏检：$name"; missed=$((missed + 1)); fi
done

# 星图（冲刺 3-H）的源码变异：把 services/bff 复制到临时目录（保持仓库结构），改一处源码，跑星图测试，断言能发现。
# 每条是“名字<TAB>文件<TAB>原文<TAB>替换为”（替换为可以为空，表示删掉原文）；原文找不到时算变异本身写错。
SM=(
  $'星图不按 is_current 过滤\tsrc/star-map/query.ts\t AND m.is_current'
  $'星图把 understand 当半亮\tsrc/star-map/display-state.ts\tunderstand: \'unlit\'\tunderstand: \'half\''
  $'星图不标保持层\tsrc/star-map/display-state.ts\tretained: state === \'retain\'\tretained: false'
  $'星图也显示已暂停的学科\tsrc/star-map/query.ts\t AND e.status = \'active\'\t'
  $'连接角色核对放过 BYPASSRLS\tsrc/star-map/query.ts\tNOT r.rolsuper AND NOT r.rolbypassrls\tNOT r.rolsuper'
  $'未授权与不存在的响应不同\tsrc/http/feature-routes.ts\treturn map ? json(200, map) : problem(P.NOT_FOUND);\treturn map ? json(200, map) : problem(P.FORBIDDEN);'
  $'星图响应可以缓存\tsrc/http/server.ts\t\'cache-control\': \'no-store\',\t'
  $'日志记原始 student_id\tsrc/http/server.ts\trecord[\'student\'] = logHash(deps.keys, params[\'student_id\']);\trecord[\'student\'] = params[\'student_id\'];'
  # 行为事件与探针（冲刺 2-L）：日志不记学生 ID 原文；BFF 拒收未知键；无权回 403
  $'事件请求体放过未知键\tsrc/events/query.ts\treturn got.length === want.length && got.every((k, i) => k === want[i]);\treturn want.every((k) => got.includes(k));'
  $'事件无权当成功\tsrc/events/query.ts\tif (code === \'42501\') return { kind: \'not_found\' };\tif (code === \'42501\') return { kind: \'ok\', value: null as T };'
  # 审查处理（契约审查 6、安全审查 B1）：重放回 200 并带响应头；54000 映射 429；幂等键冲突与“已关联别的作答”各有错误码
  $'事件重放也回 201\tsrc/http/feature-routes.ts\tjson(r.replayed ? 200 : 201,\tjson(201,'
  $'事件重放不标响应头\tsrc/http/feature-routes.ts\t{ \'idempotent-replayed\': r.replayed ? \'true\' : \'false\' }\t{ \'idempotent-replayed\': \'false\' }'
  $'事件写入上限不映射 429\tsrc/events/query.ts\tif (code === \'54000\') return { kind: \'too_many\' };\t'
  $'幂等键冲突复用 CONFLICT 文案\tsrc/http/feature-routes.ts\tP.PROBE_LINKED, () => OK\tP.CONFLICT, () => OK'
  # 建档答案的代号（迁移 0068，specs/sie-deletion-generation PR 2b）：过期代号回 409 STALE_GENERATION（不是可原样重试的 CONFLICT）；代号必须是非负整数
  $'建档：过期代号当成 CONFLICT\tsrc/onboarding/query.ts\treturn { kind: \'stale\' };\treturn { kind: \'conflict\' };'
  $'建档：不校验代号类型\tsrc/onboarding/query.ts\t|| typeof expectedGeneration !== \'number\' || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0 || expectedGeneration > 2147483647\t'
  # 逐条删除（0069，3a）：按身份选删除函数；P0002 NOTHING_TO_DELETE 转 404；删除也校验代号类型
  $'建档：删除不按身份选函数\tsrc/onboarding/query.ts\tconst fn = role === \'self\' ? \'insight.delete_self_report\' : \'insight.delete_guardian_report\';\tconst fn = \'insight.delete_self_report\';'
  $'建档：已删过不转 404\tsrc/onboarding/query.ts\tif (code === \'P0002\' && (e as Error).message === \'NOTHING_TO_DELETE\') return { kind: \'not_found\' };\t'
  $'建档：删除不校验代号类型\tsrc/onboarding/query.ts\t&& !(typeof expectedGeneration !== \'number\' || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0 || expectedGeneration > 2147483647);\t;'
  # 考试记录逐条删除（0072，specs/sie-guardian-item-deletion PR 3-3）：ID 先校验；只在删成之后通知洞察服务，身份按库里判断的角色；通知失败不改变回答
  $'建档：删考试不校验 ID 格式\tsrc/onboarding/query.ts\tif (typeof examId !== \'string\' || !isUuid(examId)) return { kind: \'invalid\' };\tif (typeof examId !== \'string\') return { kind: \'invalid\' };'
  $'建档：删考试不通知洞察服务\tsrc/http/feature-routes.ts\tawait ctx.deps.onboarding?.examDeleted?.notify(student(ctx), o.value === \'self\' ? \'student\' : \'guardian\', account(ctx));\t'
  $'建档：删考试通知身份一律家长\tsrc/http/feature-routes.ts\to.value === \'self\' ? \'student\' : \'guardian\'\t\'guardian\''
  $'建档：删考试没删成也通知\tsrc/http/feature-routes.ts\tif (o.kind !== \'ok\') return onboardingReply(o);\tif (o.kind !== \'ok\') { await ctx.deps.onboarding?.examDeleted?.notify(student(ctx), \'guardian\', account(ctx)); return onboardingReply(o); }'
  # 家长读删孩子的 5 项回答（0074 / 0075，specs/sie-guardian-item-deletion PR 5）：只有家长视图带 child_reports；删除路由只给家长（路由守卫 + 函数里再核一次）
  $'建档：学生视图也读孩子回答\tsrc/onboarding/query.ts\tif (v?.role === \'guardian\') {\tif (v) {'
  $'建档：家长视图不读孩子回答\tsrc/onboarding/query.ts\tv.child_reports = c2.rows[0]?.c ?? {};\tv.child_reports = {};'
  $'建档：删孩子回答不限家长\tsrc/http/feature-routes.ts\t\'session\', onboardingChildAnswerDelete), guardianOnly404: true },\t\'session\', onboardingChildAnswerDelete) },'
  $'建档：删孩子回答走家长观察\tsrc/onboarding/query.ts\tawait c.query(\'SELECT insight.delete_self_report($1, $2, $3::integer)\', [student, fieldId, expectedGeneration]);\tawait c.query(\'SELECT insight.delete_guardian_report($1, $2, $3::integer)\', [student, fieldId, expectedGeneration]);'
  $'建档：删考试通知失败改变回答\tsrc/http/feature-routes.ts\tawait ctx.deps.onboarding?.examDeleted?.notify(student(ctx), o.value === \'self\' ? \'student\' : \'guardian\', account(ctx));\\n  return OK;\tif (!(await ctx.deps.onboarding?.examDeleted?.notify(student(ctx), o.value === \'self\' ? \'student\' : \'guardian\', account(ctx)))) return problem(P.CONFLICT);\\n  return OK;'
  $'删考试通知：非 200 也算成功\tsrc/onboarding/exam-deleted.ts\tif (raw === null || res.status !== 200) return false;\tif (raw === null) return false;'
  $'删考试通知：跟随重定向\tsrc/onboarding/exam-deleted.ts\tredirect: \'error\',\tredirect: \'follow\','
  $'删考试通知：不限时\tsrc/onboarding/exam-deleted.ts\tsignal: AbortSignal.timeout(opts.timeoutMs ?? NOTIFY_TIMEOUT_MS),\t'
  $'删考试通知：不核对回答形状\tsrc/onboarding/exam-deleted.ts\treturn body !== null && typeof body === \'object\' && COUNT(body[\'withdrawn\']) && COUNT(body[\'settled\']);\treturn true;'
  # 计量（plugin-api-v1.0-step2）：预留过期后只查询重放接口，不发原请求；这几条跑计量测试
  $'计量：过期后仍发原请求\tsrc/metering/meter.ts\tif (r.state === \'expired\') return replayAfterExpiry(\t if (false) return replayAfterExpiry('
  $'计量：重放没有结果当成功\tsrc/metering/meter.ts\tif (out.kind === \'found\') {\tif (out.kind !== \'busy\') {'
  $'计量：路由 404 当作已封存\tsrc/metering/learning-client.ts\tif (status === 404 && problem.code === \'REPLAY_NOT_FOUND\')\tif (status === 404)'
  $'计量：重放 BUSY 当作已封存\tsrc/metering/learning-client.ts\tif (status === 409 && problem.code === \'BUSY\') return { kind: \'busy\' };\tif (status === 409) return { kind: \'not_found\', problem };'
  # LT-04：BFF 写入切到 learning-internal v1（信封 {request, ingest}、契约版本 1.0.0、只给键盘通道）
  $'计量：写入仍发 v0\tsrc/metering/learning-client.ts\t/internal/v1/${method}\t/internal/v0/${method}'
  $'计量：写入不包信封\tsrc/metering/learning-client.ts\tconst payload = JSON.stringify(ingestEnvelope(body));\tconst payload = JSON.stringify(body);'
  $'计量：信封版本错误当成结果未知（在 try 里包信封）\tsrc/metering/learning-client.ts\tconst payload = JSON.stringify(ingestEnvelope(body));\tconst payload = (() => { try { return JSON.stringify(ingestEnvelope(body)); } catch { return \'\'; } })();'
  $'计量：信封缺省时不补契约版本\tsrc/metering/learning-client.ts\tcontext: { ...context, contract_version: LEARNING_CONTRACT_VERSION }\tcontext: { ...context }'
  # LT-04 审查建议：调用方给了 1.0.0 以外的契约版本抛 TypeError（预留之前），缺省时补 1.0.0
  $'计量：信封不核对契约版本（改写成 1.0.0 放行）\tsrc/metering/learning-client.ts\t  assertLearningContractVersion(context);\t'
  $'计量：预留前不核对契约版本\tsrc/metering/meter.ts\t  assertLearningContractVersion(given);\t'
  $'计量：版本核对放过 0.9.0\tsrc/metering/learning-client.ts\tif (v !== undefined && v !== LEARNING_CONTRACT_VERSION) {\tif (v !== undefined && v !== LEARNING_CONTRACT_VERSION && v !== \'0.9.0\') {'
  $'计量：信封自报用途\tsrc/metering/learning-client.ts\tingest: { channel: \'keypad\' } };\tingest: { channel: \'keypad\', purpose: \'practice\' } as { channel: \'keypad\' } };'
  $'计量：信封改了调用方的请求体\tsrc/metering/learning-client.ts\tconst context = (body[\'context\'] ?? {}) as Record<string, unknown>;\tconst context = (body[\'context\'] ?? {}) as Record<string, unknown>; context[\'contract_version\'] = LEARNING_CONTRACT_VERSION;'
  # 数学自适应诊断（SIE-02a）：只认学生本人、计量（开始预留、结束结算、放弃与确定失败释放、结果未知不释放、续做不另占）、
  # 视图不带题号、日志只记哈希；这几条跑诊断集成测试（学习服务与阿鸦适配器进程）
  $'诊断：开始不核对学生本人\tsrc/diagnosis/service.ts\tif (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\t'
  $'诊断：取当前题不核对会话归属\tsrc/diagnosis/service.ts\t  if (subject === null) return NOT_FOUND;\\n  // 闸门：包住转发（\t  // 闸门：包住转发（'
  $'诊断：学习服务确定拒绝时不释放\tsrc/diagnosis/service.ts\t    if (holding) await releaseQuietly(deps, account, usage, \'upstream_rejected\');\t'
  $'诊断：结果未知就释放\tsrc/diagnosis/service.ts\t  if (r.kind === \'unknown\') return UNAVAILABLE;  // 不释放\t  if (r.kind === \'unknown\') { await releaseQuietly(deps, account, usage, \'unknown\'); return UNAVAILABLE; }  // 不释放'
  $'诊断：续做也另占一笔额度\tsrc/diagnosis/service.ts\t  if (open !== null) {\t  if (open === \'never\') {'
  # 审查处理（安全审查 B1、B2、S3）：第一道题判分即结算、答过题放弃不退、没答题放弃才退；宵禁挡续做 / 探针 / 作答并暂停会话；探针键派生
  $'诊断：第一道题判分后不结算（等会话结束）\tsrc/diagnosis/service.ts\t  await settleQuietly(deps, account, r.body.usage_id);\t  if (r.body.status === \'finished\') await settleQuietly(deps, account, r.body.usage_id);'
  $'诊断：没答题放弃不释放\tsrc/diagnosis/service.ts\t    else await releaseQuietly(deps, account, v.usage_id, \'abandoned\');\t'
  $'诊断：续做不查宵禁\tsrc/diagnosis/service.ts\tawait curfewGate(deps, account, student, open);  // 宵禁：续做\tnull;'
  $'诊断：取当前题不查宵禁\tsrc/diagnosis/service.ts\tawait curfewGate(deps, account, student, session);  // 宵禁：取题\tnull;'
  $'诊断：探针不查宵禁\tsrc/diagnosis/service.ts\tawait curfewGate(deps, account, student, session);  // 宵禁：探针\tnull;'
  $'诊断：宵禁不把会话置为暂停\tsrc/diagnosis/service.ts\t  if (session !== null) {\t  if (session === \'never\') {'
  # 宵禁读取在错题再练 PR 3（审查 B1）抽成共享的 src/metering/curfew.ts，诊断与再练共用；这条仍跑诊断集成测试
  $'诊断：宵禁不看计量只读函数的结果\tsrc/metering/curfew.ts\treturn rows[0]!.s.in_curfew === true;\treturn false;'
  $'诊断：探针幂等键不按步骤派生\tsrc/diagnosis/service.ts\t[student, step.subject, step.item_id, input.prediction, input.asked_at, probeKey]\t[student, step.subject, step.item_id, input.prediction, input.asked_at, input.idempotency_key]'
  $'诊断：视图带出题号\tsrc/diagnosis/service.ts\t    seq: v.step.seq, kind: v.step.kind,\t    seq: v.step.seq, item_id: v.step.item_id, kind: v.step.kind,'
  # 道法（specs/zhixing-diagnosis-session PR 2）：开始只收阿鸦、道法；未结束会话按学科查；作答文本按会话学科收紧；简答带字数上限
  $'诊断：开始收任意学科\tsrc/diagnosis/service.ts\t|| !isSubject(subject) ||\t|| typeof subject !== \'string\' ||'
  $'诊断：开始不收道法\tsrc/diagnosis/service.ts\texport const DIAGNOSIS_SUBJECTS = [\'aya\', \'zhixing\'] as const;\texport const DIAGNOSIS_SUBJECTS = [\'aya\'] as const;'
  $'诊断：未结束会话不分学科\tsrc/diagnosis/service.ts\tWHERE student_id = $1::uuid AND subject = $2::platform.subject AND status\tWHERE student_id = $1::uuid AND $2::text IS NOT NULL AND status'
  $'诊断：数学会话收道法长度的作答\tsrc/diagnosis/service.ts\t  if (\'text\' in input.answer && input.answer.text.length > MAX_TEXT[subject]) return INVALID;\\n\t'
  $'诊断：作答上限一律按数学\tsrc/diagnosis/service.ts\t  if (\'text\' in input.answer && input.answer.text.length > MAX_TEXT[subject]) return INVALID;\t  if (\'text\' in input.answer && input.answer.text.length > MAX_TEXT.aya) return INVALID;'
  $'诊断：简答视图不带字数上限\tsrc/diagnosis/service.ts\t            ...(v.step.item.format === \'text\' && v.step.item.max_length !== undefined ? { max_length: v.step.item.max_length } : {}),\\n\t'
  $'诊断：会话学科不核对\tsrc/diagnosis/service.ts\t    return isSubject(s) ? s : null;\t    return (s ?? null) as DiagnosisSubject | null;'
  $'诊断：日志记原始 student_id\tsrc/http/server.ts\trecord[\'student\'] = logHash(deps.keys, params[\'student_id\']);\trecord[\'student\'] = params[\'student_id\'];'
  # 统一壳 H2（specs/unified-shell-sprint4）：星图、建档、事件挂到路由表上，身份只来自会话；这几条跑星图、建档、事件的集成测试
  $'壳：身份改从 x-dev-account-id 读\tsrc/http/server.ts\tlet session: Session | null = null;\tlet session: Session | null = header(req, \'x-dev-account-id\') ? { token: \'\', accountId: header(req, \'x-dev-account-id\')!, kind: \'student\', origin: \'otp\' } : null;'
  $'壳：星图不需要会话\tsrc/http/feature-routes.ts\tread(\'/students/{student_id}/star-map\', \'session\', starMap)\tread(\'/students/{student_id}/star-map\', \'public\', starMap)'
  $'壳：建档与事件写入不开 CSRF\tsrc/http/feature-routes.ts\t({ method, path, auth, csrf: \'session\',\t({ method, path, auth, csrf: \'none\','
  $'壳：表外路径不回 404\tsrc/http/server.ts\t      res.writeHead(404, {\t      res.writeHead(200, {'
  # 统一壳 H1 认证与会话（specs/unified-shell-sprint4，第二轮 7.8 的 H1 部分）：这几条跑 tests/auth.integration.test.ts
  $'认证：身份改从请求头读\tsrc/http/server.ts\tsession = { token: presented, accountId: rows[0].account_id,\tsession = { token: presented, accountId: header(req, \'x-account-id\') ?? rows[0].account_id,'
  $'认证：set_config 第三个参数改为 false\tsrc/metering/db.ts\tset_config(\'app.account_id\', $1, true)\tset_config(\'app.account_id\', $1, false)'
  $'认证：限流按原因返回不同错误\tsrc/http/server.ts\tif (!rows[0]?.ok) throw new Stop(P.TOO_MANY);\tif (!rows[0]?.ok) throw new Stop(bucket.startsWith(\'otp_request\') ? P.TOO_MANY : P.FORBIDDEN);'
  $'认证：新路由绕过鉴权\tsrc/http/routes.ts\tauth: \'guardian\', csrf: \'session\', body: false, handler: openStudentMode\tauth: \'public\', csrf: \'session\', body: false, handler: openStudentMode'
  $'认证：学生会话可调家长路由\tsrc/http/server.ts\t(route.auth === \'guardian\' && session.kind !== \'guardian\') || \t'
  $'认证：CSRF 不核对会话令牌\tsrc/http/server.ts\tif (route.csrf === \'session\') {\tif (false) {'
  $'认证：CSRF 不核对 Origin\tsrc/http/server.ts\tif (origin === null || !safeEqual(origin, deps.shellOrigin)) throw new Stop(P.CSRF);\t'
  $'认证：无权打开学生模式回 403\tsrc/http/routes.ts\tif (pgCode(e) === \'42501\') return problem(P.NOT_FOUND);  // 未绑定\tif (pgCode(e) === \'42501\') return problem(P.FORBIDDEN);  // 未绑定'
  $'认证：日志记原始 student_id\tsrc/http/server.ts\trecord[\'student\'] = logHash(deps.keys, params[\'student_id\']);\trecord[\'student\'] = params[\'student_id\'];'
  $'认证：登录不作废本设备旧令牌\tsrc/http/routes.ts\tlife.absolute_seconds, life.idle_seconds, ctx.presentedToken]\tlife.absolute_seconds, life.idle_seconds, null]'
  $'认证：登出不废会话\tsrc/http/routes.ts\tawait ctx.q(\'SELECT platform.auth_session_revoke($1)\', [ctx.session!.token]);\t'
  $'认证：捕获桩收真实号码\tsrc/http/sms.ts\tif (!SYNTHETIC_PHONE.test(phone)) throw new Error(\'capture stub only accepts synthetic +999 numbers\');\t'
  # 统一壳 H4 页面与读路由（第二轮 7.8 的 H4 部分）：这几条跑 tests/shell-pages.integration.test.ts
  $'页面：无判断也显示推荐理由\tsrc/http/shell-routes.ts\tlet rationale: Rationale = null;\tlet rationale: Rationale = { kind: \'content\', code: t.rationale_code };'
  $'页面：白名单检查去掉\tsrc/shell/statements.ts\tif (!cfg.externalTemplates.has(templateRef(r.template_key, r.template_version))) continue;\t'
  $'页面：学生会话可以选科\tsrc/http/shell-routes.ts\tauth: \'guardian\', csrf: \'session\', body: false, handler: subjectOp(\'enroll_subject\')\tauth: \'session\', csrf: \'session\', body: false, handler: subjectOp(\'enroll_subject\')'
  $'页面：学生端也给分来源明细\tsrc/http/shell-routes.ts\t(guardian ? b : {\t(true ? b : {'
  $'页面：宵禁临近不看配置阈值\tsrc/http/shell-routes.ts\tg.minutes_until_curfew <= cfg.curfewNearMinutes\tg.minutes_until_curfew <= 0'
  $'页面：今日计划不按优先级排序\tsrc/http/shell-routes.ts\tconst sorted = [...sec.tasks].sort((a, b) => b.priority - a.priority || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));\tconst sorted = [...sec.tasks];'
  $'页面：理由不看编码的模板映射\tsrc/http/shell-routes.ts\t.filter((c) => allowed?.has(templateRef(c.template_key, c.template_version)))\t.filter(() => true)'
  $'页面：整页不设总时限\tsrc/shell/statements.ts\tawait Promise.race([Promise.all(\tawait Promise.all([Promise.all('
  $'页面：今日计划不限流\tsrc/http/shell-routes.ts\trateLimits: [{ bucket: \'today.session.minute\', dim: \'session\' }]\trateLimits: []'
  $'页面：默认宵禁不取单处配置\tsrc/http/shell-routes.ts\tdefault_curfew: { start: shellConfig(ctx.deps).meterDefaults.curfewStart,\tdefault_curfew: { start: \'22:30\','
  $'页面：选科口径不看周期\tsrc/http/shell-routes.ts\tAND $2::timestamptz >= s.period_start AND $2::timestamptz < s.period_end\tAND $2::timestamptz IS NOT NULL'
  $'认证：发验证码不核对号码格式\tsrc/http/routes.ts\tif (!onlyKeys(b, [\'phone\']) || typeof b[\'phone\'] !== \'string\' || !E164.test(b[\'phone\'])) return problem(P.INVALID);\tif (!onlyKeys(b, [\'phone\']) || typeof b[\'phone\'] !== \'string\') return problem(P.INVALID);'
  # SIE-03 PR③ 信任界面（异议、考试、预测与对账卡、导出、删除；开关与授权矩阵）：这几条跑 tests/trust-units.test.ts 与 tests/trust.integration.test.ts
  $'信任：开关关闭也注册路由\tsrc/http/routes.ts\t...TRUST_ROUTES.filter((r) => r.feature !== undefined && features.has(r.feature))\t...TRUST_ROUTES'
  $'信任：导出路由学生会话可用\tsrc/http/trust-routes.ts\t`${S}/exports`, \'guardian\', false, exportCreate\t`${S}/exports`, \'session\', false, exportCreate'
  $'信任：写路由不开 CSRF\tsrc/http/trust-routes.ts\t({ feature, method: \'POST\', path, auth, csrf: \'session\',\t({ feature, method: \'POST\', path, auth, csrf: \'none\','
  $'信任：家长可提“那次只是失误”\tsrc/http/trust-routes.ts\tif (kind === \'one_off_slip\' && s.kind !== \'student\') return problem(P.FORBIDDEN);\t'
  $'信任：异议不核对判断可见\tsrc/http/trust-routes.ts\tif (!(await visibleClaims(q, id, audience, [claimId], DISPUTABLE)).has(claimId)) return null;\t'
  $'信任：异议幂等键原样转发\tsrc/http/trust-routes.ts\tkind: kind as DisputeKind, idempotencyKey: idem }\tkind: kind as DisputeKind, idempotencyKey: key }'
  # 考试范围可选项（specs/sie-exam-scope PR 3a）
  $'信任：考试范围不核对可读\tsrc/http/trust-routes.ts\tif (!SCOPE_SUBJECTS.has(subject) || !(await readable(ctx.q, id))) return problem(P.NOT_FOUND);\tif (!SCOPE_SUBJECTS.has(subject)) return problem(P.NOT_FOUND);'
  $'信任：考试范围不看在读\tsrc/http/trust-routes.ts\tconst version = (subjects as string[]).includes(subject) ? maps.versions.get(subject)! : null;\tconst version = maps.versions.get(subject) ?? \'0\';'
  $'信任：考试范围列出空主题\tsrc/kge-map.ts\t.map((d) => ({ ...d, topics: d.topics.filter((t) => t.nodes.length > 0) }))\t.map((d) => ({ ...d, topics: d.topics }))'
  $'信任：考试范围列出空领域\tsrc/kge-map.ts\t.filter((d) => d.topics.length > 0);\t;'
  # 读一场考试安排的范围（specs/sie-exam-scope PR 3b）
  $'信任：考试范围读不核对可读\tsrc/http/trust-routes.ts\tif (!(await readable(ctx.q, id))) return problem(P.NOT_FOUND);\n  const examId = ctx.params[\'exam_id\']!;\n  const { rows } = await ctx.q<{ v:\tconst examId = ctx.params[\'exam_id\']!;\n  const { rows } = await ctx.q<{ v:'
  $'信任：考试范围读看不到时 404\tsrc/http/trust-routes.ts\tif (!v) return json(200, { student_id: id, exam_id: examId, scope: null });\tif (!v) return problem(P.NOT_FOUND);'
  $'信任：考试范围读名称不限知识点层\tsrc/http/trust-routes.ts\tmaps.rows.filter((r) => r.level === \'node\')\tmaps.rows'
  # 撤回异议（sie-deletion-generation 3c）
  $'信任：撤回不在库里找本人的异议\tsrc/http/trust-routes.ts\t    if (rows.length === 0) return null;\t'
  $'信任：撤回幂等键原样转发\tsrc/http/trust-routes.ts\tdisputeId, idempotencyKey: idem }\tdisputeId, idempotencyKey: key }'
  $'信任：撤回幂等键与提出异议同一个用途标签\tsrc/http/trust-routes.ts\t\'dispute-withdraw-idem\'\t\'dispute-idem\''
  $'信任：撤回结果不核对是哪条异议\tsrc/trust/clients.ts\tif (r[\'dispute_id\'] !== disputeId || r[\'status\'] !== \'withdrawn\'\tif (r[\'status\'] !== \'withdrawn\''
  $'信任：异议结果转发 fact_ref\tsrc/trust/clients.ts\treturn { dispute_id: r[\'dispute_id\'], next_step: step as NextStep,\treturn { ...r, dispute_id: r[\'dispute_id\'], next_step: step as NextStep,'
  $'信任：考试录入无权回 403\tsrc/http/trust-routes.ts\tif (code === \'42501\') return problem(P.NOT_FOUND);\tif (code === \'42501\') return problem(P.FORBIDDEN);'
  $'信任：预测不核对判断可见\tsrc/http/trust-routes.ts\tconst view = p && shown.has(p.claim_id) ? p : null;\tconst view = p;'
  $'信任：对账句子不核对判断可见\tsrc/http/trust-routes.ts\tconst statements = card.statements.filter((s) => shown.get(s.claim_id) === templateRef(s.template_key, s.template_version) && s.display === \'solid\');\tconst statements = card.statements;'
  $'信任：对账卡保留没有 claim_id 的句子\tsrc/trust/clients.ts\tif (st) statements.push(st); else dropped += 1;\tstatements.push((st ?? s) as RenderedStatement);'
  # 导出包暂存落库（0081，specs/b22-in-process-state PR 3）：占用排他、次数上限、超时接手、1 小时与总量上限、核对账号 / 学生 / 绑定 / 删除状态、
  # 删除确认与解除绑定时清掉，这些规则都在库函数与触发器里，变异在 db/tests/mutations.sh 的“导出暂存”组（79zz 发现）。
  # BFF 下载路由先核绑定与删除状态、库里的占用函数再核一次：去掉 BFF 这一道回的是同一个 404，是等价变异，不登记
  $'信任：导出凭据可重复兑换\tsrc/trust/exports.ts\t        await finish(true);\n\t'
  $'信任：导出凭据释放即作废\tsrc/trust/exports.ts\t        const outcome = await finish(false);\t        const outcome = await finish(true);'
  $'信任：导出结算不带占用序号\tsrc/trust/exports.ts\t[downloadRef, row.claim_seq, delivered]\t[downloadRef, 1, delivered]'
  $'信任：导出结算失败不兜住\tsrc/http/trust-routes.ts\t          outcome = \'error\';\t          throw new Error(\'synthetic\');'
  $'信任：导出默认仍按实例暂存\tsrc/http/trust-routes.ts\t    s = new DbExportStore(deps.pool);\t    s = new (class { m = new Map<string, unknown>(); async put(r: string, e: unknown) { this.m.set(r, e); return true; } async claim() { return null; } })() as unknown as ExportStore;'
  $'信任：删除确认不核对会话内凭据\tsrc/http/trust-routes.ts\tif (!safeEqual(b[\'confirm_token\'], confirmTokenFor(ctx, requestId))) return problem(P.CONFIRM_REQUIRED);\t'
  $'信任：删除凭据不绑定会话\tsrc/http/trust-routes.ts\t`${ctx.session!.token}:${requestId}`\t`${ctx.session!.accountId}:${requestId}`'
  # 审查处理（安全审查 M1–M3、H1、H2、L4b；契约审查 L1）
  $'信任：已确认删除仍可导出\tsrc/http/trust-routes.ts\tif (await erasureBlocked(q, id)) return \'blocked\' as const;\t'
  $'信任：导出下载日志不记账号摘要\tsrc/http/trust-routes.ts\t  ctx.note(\'account\', logHash(ctx.deps.keys, account));\t'
  # 导出凭据响应写完才作废（specs/export-download-voucher，PR 28 增量审查 N8）：占用排他、断开可重试、重试上限、超时接手、送达判据
  $'信任：导出下载 finish 即送达（不看连接是否已断）\tsrc/http/server.ts\tconst intact = (): boolean => sock !== null && !sock.destroyed && !sock.errored;\tconst intact = (): boolean => true;'
  # “close 早于 finish 当成送达”不登记：Node 22 里调用过 res.end() 之后，对端重置、服务器自己销毁连接都先发 finish 再发 close，
  # 这个分支走不到，是等价变异（specs/export-download-voucher/lessons.md 经验 3）；分支留作防御
  $'信任：导出下载事务提交失败不释放\tsrc/http/server.ts\t      settle(false);  // handler 的回复没送出去\t      // handler 的回复没送出去'
  $'信任：导出下载写完不结算\tsrc/http/trust-routes.ts\t          if (delivered) await claim.commit();\t          if (delivered) { /* 不作废 */ }'
  $'信任：删除确认不要求近期登录\tsrc/http/trust-routes.ts\tif (!(await recentLogin(ctx.q, ctx.session!.token))) return problem(P.REAUTH_REQUIRED);\t'
  $'信任：对账卡不核对预测判断\tsrc/http/trust-routes.ts\tif (!pred || pred.prediction_id !== card.prediction_id || !shown.has(pred.claim_id)) {\tif (false) {'
  $'信任：异议结果不要求 fact_ref\tsrc/trust/clients.ts\tif (step === \'open_fact_for_correction\' && (typeof r[\'fact_ref\'] !== \'string\' || !FACT_REF.test(r[\'fact_ref\']))) return null;\t'
  $'信任：验证任务引用当题目展示\tsrc/trust/clients.ts\tconst NOT_ITEM_PREFIXES = [\'verify-task-\', \'stub-verify-\'] as const;\tconst NOT_ITEM_PREFIXES = [\'stub-verify-\'] as const;'
  $'信任：不核对统一信封\tsrc/trust/clients.ts\tconst value = envelopeOk(body) ? pickDispute(body.result) : null;\tconst value = pickDispute(body.result);'
  $'信任：异议列表不限流\tsrc/http/trust-routes.ts\tdisputeList, [{ bucket: \'trust_read.session.minute\', dim: \'session\' }]\tdisputeList, []'
  $'信任：近期登录库没回答 true 也算\tsrc/trust/proof.ts\treturn rows[0]?.fresh === true;\treturn rows[0]?.fresh !== false;'
  $'信任：近期登录窗口按毫秒传给库\tsrc/trust/proof.ts\t[sessionToken, REAUTH_WINDOW_MS / 1000]\t[sessionToken, REAUTH_WINDOW_MS]'
  # B22 PR 2：连续使用提醒计时落库（0080）；这几条跑 tests/shell-units.test.ts 与 tests/shell-pages.integration.test.ts（BFFMUT_FILTER=提醒计时：）
  $'提醒计时：到阈值不提醒\tsrc/shell/rest.ts\treturn { show: minutes >= rule.continuousMinutes,\treturn { show: minutes > rule.continuousMinutes,'
  $'提醒计时：休息时长按秒传给库\tsrc/shell/rest.ts\t[sessionToken, rule.breakMinutes]\t[sessionToken, rule.breakMinutes * 60]'
  $'提醒计时：确认休息不重置\tsrc/http/shell-routes.ts\tconst view = reset ? await restAck(ctx.q, token, cfg) : await restTouch(ctx.q, token, cfg);\tconst view = await restTouch(ctx.q, token, cfg);'
  $'提醒计时：库没回答也提醒\tsrc/shell/rest.ts\treturn r ? restView(r.since.getTime(), r.now.getTime(), rule) : null;\treturn r ? restView(r.since.getTime(), r.now.getTime(), rule) : restView(0, Date.now(), rule);'
  # 冲刺 5-H 跨科周报 v0（weekly，0036）：每句库内再核判断、白名单、学生版不收家长观察、形状再挑、按会话限流
  $'信任：周报不在库内再核判断\tsrc/http/trust-routes.ts\t    return c !== undefined && c.ref === ref && cfg.externalTemplates.has(ref) && clean(s.text);\t    return clean(s.text);'
  $'信任：周报不看对外模板白名单\tsrc/http/trust-routes.ts\t && c.ref === ref && cfg.externalTemplates.has(ref) && clean(s.text);\t && c.ref === ref && clean(s.text);'
  $'信任：周报学生版收家长观察\tsrc/http/trust-routes.ts\t        AND ($4 <> \'student\' OR c.source_type <> \'guardian\')`,\t`,'
  $'信任：周报不核对修订标记\tsrc/http/trust-routes.ts\tJOIN insight.claim c ON c.id = x.id AND c.updated_at = x.rev\tJOIN insight.claim c ON c.id = x.id'
  $'信任：周报不过禁用推断词表\tsrc/http/trust-routes.ts\t && cfg.externalTemplates.has(ref) && clean(s.text);\t && cfg.externalTemplates.has(ref);'
  $'信任：周报不按判断当前状态标初步判断\tsrc/http/trust-routes.ts\t...(c.status === \'hypothesis\' ? { label: \'preliminary\' } : {})\t...{}'
  $'信任：周报没有修订标记也收\tsrc/trust/weekly.ts\t      || typeof s[\'claim_revision\'] !== \'string\' || !REVISION.test(s[\'claim_revision\'])) {\t      ) {'
  $'信任：周报收已撤回的判断\tsrc/http/trust-routes.ts\tAND c.status IN (\'hypothesis\', \'established\') AND c.target_type = \'node\'\tAND c.target_type = \'node\''
  $'信任：周报句子不核对 claim_id\tsrc/trust/weekly.ts\t  if (typeof s[\'claim_id\'] !== \'string\' || !UUID.test(s[\'claim_id\']) || typeof s[\'template_key\']\t  if (typeof s[\'template_key\']'
  $'信任：周报学生版可带置信度\tsrc/trust/weekly.ts\t  if (audience === \'guardian\' ? typeof band !== \'string\' || !BANDS.includes(band) : band !== undefined) return null;\t'
  $'信任：周报客观栏不核来源\tsrc/trust/weekly.ts\t  if (o[\'source_type\'] !== \'objective\' || \t  if ('
  $'信任：周报自己标记栏不核来源\tsrc/trust/weekly.ts\t    if (plan[\'source_type\'] !== \'self\') return null;\t'
  $'信任：周报自己标记栏与顶层计数并存也收\tsrc/trust/weekly.ts\t || \'plan_done\' in o || \'plan_skipped\' in o) return null;\t) return null;'
  $'信任：周报只给家长\tsrc/http/trust-routes.ts\t`${S}/weekly-report`, \'session\', weeklyReport\t`${S}/weekly-report`, \'guardian\', weeklyReport'
  $'信任：周报不限流\tsrc/http/trust-routes.ts\tweeklyReport, [{ bucket: \'trust_read.session.minute\', dim: \'session\' }]\tweeklyReport, []'
  # KGE-04 第二步 PR 4 学情档案页（profile）：白名单、实线核对、初步判断标注、谁能读、限流
  $'信任：档案页不看对外模板白名单\tsrc/http/trust-routes.ts\t && pre.shown.get(r.claim_id) === ref && cfg.externalTemplates.has(ref);\t && pre.shown.get(r.claim_id) === ref;'
  $'信任：档案页收洞察服务给的虚线陈述\tsrc/shell/statements.ts\tst.display !== \'solid\' || (st.status !== \'hypothesis\' && st.status !== \'established\')\tfalse'
  $'信任：档案页不按判断当前状态标初步判断\tsrc/http/trust-routes.ts\t              ...(r.claim_status === \'hypothesis\' ? { label: \'preliminary\' } : {}) }];\t }];'
  $'信任：档案页只给家长\tsrc/http/trust-routes.ts\t`${S}/profile-pages/{subject}`, \'session\', profilePage\t`${S}/profile-pages/{subject}`, \'guardian\', profilePage'
  $'信任：档案页不限流\tsrc/http/trust-routes.ts\tprofilePage, [{ bucket: \'trust_read.session.minute\', dim: \'session\' }], true)\tprofilePage, [], true)'
  $'信任：档案页不核对学科码（英语也读）\tsrc/http/shell-routes.ts\tWHERE code = $1 AND status <> \'planned\' AND product IS NOT NULL`\tWHERE code = $1 AND product IS NOT NULL`'
  # SIE-02b 第二步 PR 2 首份报告（report）与单条解释（why）：先按档案授权、只转发 result、契约逐字段核对、库内再核、禁用推断、限流；
  # 这几条跑 tests/report-units.test.ts 与 tests/report.integration.test.ts（BFFMUT_FILTER=报告：）
  $'报告：转发信封外层字段\tsrc/http/trust-routes.ts\treturn json(200, { student_id: who.studentRef, report });\treturn json(200, { student_id: who.studentRef, report, ...out.envelope });'
  $'报告：不按档案授权就调洞察服务\tsrc/http/trust-routes.ts\tconst who = await examWho(ctx);\\n  if (!who) return problem(P.NOT_FOUND);\\n  const client = ctx.deps.trust?.read;\tconst who = { studentRef: student(ctx), audience: audienceOf(ctx), actorRef: ctx.session!.accountId };\\n  const client = ctx.deps.trust?.read;'
  $'报告：不在库内再核判断\tsrc/http/trust-routes.ts\t  if (bad > 0) {\t  if (false) {'
  $'报告：不过对外白名单\tsrc/http/trust-routes.ts\treturn !c || c.ref !== ref || c.status !== x.status || !cfg.externalTemplates.has(ref);\treturn !c || c.ref !== ref || c.status !== x.status;'
  $'报告：不核对判断状态（初步判断标注可能错）\tsrc/http/trust-routes.ts\treturn !c || c.ref !== ref || c.status !== x.status || !cfg.externalTemplates.has(ref);\treturn !c || c.ref !== ref || !cfg.externalTemplates.has(ref);'
  $'报告：库内再核不看可见范围\tsrc/http/trust-routes.ts\tAND $3 = ANY (c.visibility) AND c.expires_at > now()\\n        AND c.status::text = ANY ($4::text[]) AND ($5::boolean\tAND c.expires_at > now()\\n        AND c.status::text = ANY ($4::text[]) AND ($5::boolean'
  $'报告：收非知识节点的判断\tsrc/http/trust-routes.ts\tAND ($5::boolean IS FALSE OR c.target_type = \'node\')\tAND ($5::boolean IS FALSE OR true)'
  $'报告：不过禁用推断词表\tsrc/http/trust-routes.ts\tif (!inferenceFree(ctx, reportTexts(report))) {\tif (false) {'
  $'报告：要人工复核也照出\tsrc/http/trust-routes.ts\t  if (out.envelope.human_review_required) return none;\t'
  $'报告：不核对受众\tsrc/trust/report.ts\tformat !== \'sie-first-report/0.1\' || v[\'audience\'] !== audience ||\tformat !== \'sie-first-report/0.1\' ||'
  $'报告：claim_ids 不核对顺序\tsrc/trust/report.ts\t!ids.every((id, i) => id === order[i])\tfalse'
  $'报告：学生版放过置信度\tsrc/trust/report.ts\tif (audience === \'guardian\' ? typeof band !== \'string\' || !BANDS.includes(band) : band !== undefined) return null;\tif (audience === \'guardian\' && (typeof band !== \'string\' || !BANDS.includes(band))) return null;'
  $'报告：信封不合也当成功\tsrc/trust/report.ts\tif (!envelopeOk(env) || !(\'result\' in env)) return { kind: \'unavailable\' };\tif (!(\'result\' in env)) return { kind: \'unavailable\' };'
  $'报告：不限流\tsrc/http/trust-routes.ts\tfirstReport, [{ bucket: \'trust_read.session.minute\', dim: \'session\' }], true)\tfirstReport, [], true)'
  $'报告：解释不过对外白名单\tsrc/http/trust-routes.ts\tif (!st || !cfg.externalTemplates.has(st.ref)) return null;\tif (!st) return null;'
  $'报告：解释转发证据 ID\tsrc/trust/report.ts\tevidence.push({ occurred_at:\tevidence.push({ evidence_id: eid as string, occurred_at:'
  $'报告：解释不核对陈述状态\tsrc/http/trust-routes.ts\t || view.statement.status !== pre.st.status) {\t) {'
  $'报告：解释的洞察服务 404 改回 503\tsrc/http/trust-routes.ts\t  if (out.kind === \'not_found\') return problem(P.NOT_FOUND);\t  if (out.kind === \'not_found\') return problem(P.TRUST_UNAVAILABLE);'
  # 审查意见：解释按受众裁剪、节键与模板类别、策略版本记日志、响应体上限
  $'报告：解释不按受众裁剪\tsrc/http/trust-routes.ts\t...explainForAudience(view, audience) });\t...view });'
  $'报告：解释学生版放过顶层置信度\tsrc/trust/report.ts\t...(audience === \'guardian\' ? { confidence_band: v.confidence_band } : {}),\tconfidence_band: v.confidence_band,'
  $'报告：解释学生版放过陈述内置信度\tsrc/trust/report.ts\t...(audience === \'guardian\' ? { confidence_band: s.confidence_band } : {}) },\tconfidence_band: s.confidence_band },'
  $'报告：待验证解释带文字\tsrc/trust/report.ts\t...(solid ? { text: s.text } : {}),\ttext: s.text,'
  $'报告：不核对节键与模板类别\tsrc/http/trust-routes.ts\tif (sectionMismatches(report) > 0) {\tif (false) {'
  $'报告：类别按前缀而非整段比较\tsrc/trust/report.ts\treturn SECTION_KEYS.includes(last) ? last as ReportSection[\'key\'] : null;\treturn SECTION_KEYS.find((k) => last.startsWith(k)) as ReportSection[\'key\'] ?? null;'
  $'报告：不记策略版本\tsrc/http/trust-routes.ts\t  if (POLICY_VERSION.test(report.policy_version)) ctx.note(\'policy_version\', report.policy_version);\t'
  $'报告：响应体不设上限\tsrc/trust/report.ts\tconst max = opts.maxBytes ?? MAX_READ_BYTES;\tconst max = Number.MAX_SAFE_INTEGER;'
  $'报告：不看 content-length\tsrc/trust/report.ts\tif (len !== null && (!/^\\d{1,15}$/.test(len.trim()) || Number(len.trim()) > max)) {\tif (false) {'
  $'报告：流式超限不 cancel\tsrc/trust/report.ts\t      await reader.cancel().catch(() => undefined);\\n      return null;\t      return null;'
  # H5 星图 v1（specs/star-map-v1-h5，统一壳 7.2 节；验收“星图不核对 basis_id”“白名单检查去掉”等）：这几条跑 tests/star-map-v1*.test.ts
  $'星图v1：basis 不比对\tsrc/star-map/v1.ts\tnode.basis_id !== null && c.basis_id === node.basis_id\ttrue'
  $'星图v1：中性星泄露 state\tsrc/star-map/v1.ts\tif (s.display === \'neutral\') return { node_id: s.node_id, name, display: \'neutral\' };\tif (s.display === \'neutral\') return { node_id: s.node_id, name, display: \'neutral\', state: nodes.find((n) => n.node_id === s.node_id)!.state } as OutStar;'
  $'星图v1：跳过授权直接调用\tsrc/star-map/v1.ts\treturn rows[0]?.ok === true;\treturn true;'
  $'星图v1：用迁移判断画星\tsrc/star-map/v1.ts\tconst mastery = matching.filter((c) => rules.mastery.has(templateRef(c.template_key, c.template_version)));\tconst mastery = matching.filter((c) => rules.mastery.has(templateRef(c.template_key, c.template_version)) || rules.transfer.has(templateRef(c.template_key, c.template_version)));'
  $'星图v1：白名单不检查\tsrc/star-map/v1.ts\t\\n      && rules.external.has(templateRef(c.template_key, c.template_version))\t'
  $'星图v1：暂停学科也取\tsrc/kge-map.ts\tWHERE e.student_id = $1 AND e.status = \'active\' AND c.status\tWHERE e.student_id = $1 AND c.status'
  $'星图v1：虚线开关关也画虚线\tsrc/star-map/v1.ts\tconst pending = rules.dashed ? mastery.find(\tconst pending = true ? mastery.find('
  $'星图v1：开关关闭也注册 v1\tsrc/http/routes.ts\t...(starMap.has(\'starmap_v1\') ? STAR_MAP_V1_ROUTES : [])\t...STAR_MAP_V1_ROUTES'
  $'星图v1：学习服务响应多字段也收\tsrc/star-map/nodes-client.ts\tif (Object.keys(n).sort().join(\',\') !== NODE_KEYS || \tif ('
  $'星图v1：不核对学习服务的地图版本\tsrc/star-map/v1.ts\tif (o.mapVersion !== first.versions.get(e.product) || \tif ('
  $'星图v1：不核对节点集合\tsrc/star-map/v1.ts\t || ours.length !== theirs.length || ours.some((id, i) => id !== theirs[i])\t'
  $'星图v1：去掉禁用推断词表过滤\tsrc/star-map/v1.ts\tif (st && !clean(st.text)) {\tif (false) {'
  # 届别为真相源（specs/policy-decisions-v0.9.1 PR2）：年级读点按届别与请求时钟推算、家长届别更正入口的授权、请求体与频控；
  # 这几条跑 tests/cohort.integration.test.ts
  $'届别：/me 读存下的建档年级\tsrc/http/routes.ts\tplatform.current_grade(s.exam_cohort, $1::timestamptz) AS grade\tCASE WHEN $1::timestamptz IS NULL THEN NULL ELSE s.grade END AS grade'
  $'届别：/me 不用请求时钟\tsrc/http/routes.ts\tORDER BY l.created_at, l.student_id`, [asOf(ctx.deps)]);\tORDER BY l.created_at, l.student_id`, [new Date()]);'
  $'届别：选科目录读存下的建档年级\tsrc/http/shell-routes.ts\t\'SELECT platform.current_grade(s.exam_cohort, $2::timestamptz) AS grade FROM platform.student_profile s WHERE s.id = $1\'\t\'SELECT s.grade FROM platform.student_profile s WHERE s.id = $1 AND $2::timestamptz IS NOT NULL\''
  $'届别：更正收未知字段\tsrc/http/shell-routes.ts\tif (!b || Object.keys(b).join(\',\') !== \'exam_cohort\') return problem(P.INVALID);\tif (!b || !(\'exam_cohort\' in b)) return problem(P.INVALID);'
  $'届别：更正无权回 403\tsrc/http/shell-routes.ts\tif (code === \'42501\' || code === \'P0002\') return problem(P.NOT_FOUND);\tif (code === \'42501\' || code === \'P0002\') return problem(P.FORBIDDEN);'
  $'届别：更正不限流\tsrc/http/shell-routes.ts\trateLimits: [{ bucket: \'cohort_correction.link.day\', dim: \'link\' }, { bucket: \'cohort_correction.account.day\', dim: \'account\' }]\trateLimits: []'
  $'届别：更正没有按账号的总量上限\tsrc/http/shell-routes.ts\t, { bucket: \'cohort_correction.account.day\', dim: \'account\' }]\t]'
  $'届别：步长错误映射成 404\tsrc/http/shell-routes.ts\tif (code === \'22023\' || code === \'23514\') return problem(P.INVALID);\tif (code === \'22023\' || code === \'23514\') return problem(P.NOT_FOUND);'
  $'届别：步长错误不映射（500）\tsrc/http/shell-routes.ts\tif (code === \'22023\' || code === \'23514\') return problem(P.INVALID);\t'  $'届别：频控只按学生计数\tsrc/http/server.ts\t`${session!.accountId}:${params[\'student_id\'] ?? \'\'}`\t`${params[\'student_id\'] ?? \'\'}`'
  $'届别：学生 /me 读存下的建档年级\tsrc/http/routes.ts\tplatform.current_grade(p.exam_cohort, $1::timestamptz) AS grade\tCASE WHEN $1::timestamptz IS NULL THEN NULL ELSE p.grade END AS grade'
  # 届别 PR3（#12，迁移 0049）：会话中途届别被改时 409 透传 session_id 与 reason，因届别变化放弃即使答过题也退回额度（跑诊断集成测试）
  $'诊断：届别变化放弃不退额度\tsrc/diagnosis/service.ts\tif (v.status === \'abandoned\' && v.abandon_reason === \'grade_changed\') {\tif (false) {'
  $'诊断：409 不透传会话 ID\tsrc/diagnosis/service.ts\t{ reason: \'grade_changed\', session_id: expected }\t{ reason: \'grade_changed\' }'
  $'诊断：续做的 409 不认会话\tsrc/diagnosis/service.ts\tif (r.kind === \'failure\') return fromFailure(r, open);\tif (r.kind === \'failure\') return fromFailure(r, null);'
  $'诊断：退回走结算\tsrc/diagnosis/service.ts\t    await refundQuietly(deps, account, v.usage_id);\\n    return;\t    await settleQuietly(deps, account, v.usage_id);\\n    return;'
  # 届别 PR3（#10）：年级不在 7–9 时选科只能暂停、今日计划不排学科
  $'届别：毕业后也能新选\tsrc/http/shell-routes.ts\t    if (p.grade === null) return problem(P.GRADE_OUT_OF_RANGE);\t'
  $'届别：毕业后选科列表为空\tsrc/http/shell-routes.ts\t OR ($2::smallint IS NULL AND e.status IS NOT NULL)\t'
  $'届别：毕业后选科列表列出全部学科\tsrc/http/shell-routes.ts\t($2::smallint IS NULL AND e.status IS NOT NULL)\t$2::smallint IS NULL'
  $'届别：毕业后今日计划仍排学科\tsrc/http/shell-routes.ts\t    if (p.grade === null) return { subjects: [] as { code: string; product: PlanSubject }[], linkId: undefined };\t'
  $'届别：can_enroll 恒为真\tsrc/http/shell-routes.ts\tcan_enroll: p.grade !== null,\tcan_enroll: true,'
  $'届别：年级检查先于授权\tsrc/http/shell-routes.ts\t    if (!p) return problem(P.NOT_FOUND);\\n    if (p.grade === null) return problem(P.GRADE_OUT_OF_RANGE);\t    if (!p || p.grade === null) return problem(P.GRADE_OUT_OF_RANGE);'
  # 届别 PR4（迁移 0051）：库函数 enroll_subject 的年级拒绝（55000 GRADE_OUT_OF_RANGE）映射成与前置检查相同的 409
  $'届别：库层年级拒绝不映射（500）\tsrc/http/shell-routes.ts\t    if (fn === \'enroll_subject\' && isGradeOutOfRange(e)) return problem(P.GRADE_OUT_OF_RANGE);\t'
  $'届别：库层年级拒绝映射成 404\tsrc/http/shell-routes.ts\t    if (fn === \'enroll_subject\' && isGradeOutOfRange(e)) return problem(P.GRADE_OUT_OF_RANGE);\t    if (fn === \'enroll_subject\' && isGradeOutOfRange(e)) return problem(P.NOT_FOUND);'
  # 冲刺 4-H H6 第二轮第 7 节回归（每类至少一条）：这几条跑 tests/route-matrix.integration.test.ts
  # 7.1 授权矩阵与路由表覆盖
  $'H6：新路由不登记样例\tsrc/http/shell-routes.ts\t  read(`${S}/balance`, \'session\', balance),\t  read(`${S}/balance`, \'session\', balance), read(`${S}/balance-copy`, \'session\', balance),'
  $'H6：学生会话可改时长设置\tsrc/http/shell-routes.ts\tauth: \'guardian\', csrf: \'session\', body: true, handler: timeGuardPut\tauth: \'session\', csrf: \'session\', body: true, handler: timeGuardPut'
  $'H6：选科越权回 403\tsrc/http/shell-routes.ts\t    return json(200, Object.fromEntries(ENROLL_KEYS.filter((k) => k in r).map((k) => [k, r[k]])));\\n  } catch (e) {\\n    if (pgCode(e) === \'42501\') return problem(P.NOT_FOUND);\t    return json(200, Object.fromEntries(ENROLL_KEYS.filter((k) => k in r).map((k) => [k, r[k]])));\\n  } catch (e) {\\n    if (pgCode(e) === \'42501\') return problem(P.FORBIDDEN);'
  # 安全审查 M1：跨对象（自己孩子的路径带兄妹的导出任务与凭据）——0081 起占用函数在库里核对学生，变异在 db/tests/mutations.sh“导出暂存：占用不核对学生”
  # 契约审查 M3：只认本人路由的拒绝码按接口定义（x-sb-not-self）
  $'H6：事件与探针的“不是本人”改回 403\tsrc/http/feature-routes.ts\tReply): Reply =>\\n  o.kind === \'not_found\' ? problem(P.NOT_FOUND)\tReply): Reply =>\\n  o.kind === \'not_found\' ? problem(P.FORBIDDEN)'
  $'H6：方法不对回 404\tsrc/http/server.ts\tif (!found) throw new Stop(P.METHOD_NOT_ALLOWED);\tif (!found) throw new Stop(P.NOT_FOUND);'
  # 7.2 身份注入
  $'H6：身份改从查询参数读\tsrc/http/server.ts\tsession = { token: presented, accountId: rows[0].account_id,\tsession = { token: presented, accountId: url.searchParams.get(\'account_id\') ?? rows[0].account_id,'
  $'H6：路径参数可被查询参数覆盖\tsrc/http/server.ts\tparams[n] = found.m![i + 1]!;\tparams[n] = url.searchParams.get(n) ?? found.m![i + 1]!;'
  # 7.3 连接池串号
  $'H6：set_config 第三个参数改为 false\tsrc/metering/db.ts\tset_config(\'app.account_id\', $1, true)\tset_config(\'app.account_id\', $1, false)'
  # 7.4 会话
  $'H6：退出所有设备不废会话\tsrc/http/routes.ts\tawait ctx.q(\'SELECT platform.auth_session_revoke_all($1)\', [ctx.session!.token]);\t'
  $'H6：登出不废会话\tsrc/http/routes.ts\tawait ctx.q(\'SELECT platform.auth_session_revoke($1)\', [ctx.session!.token]);\t'
  # 7.5 限流
  $'H6：导出不挂限流桶\tsrc/http/trust-routes.ts\texportCreate, [{ bucket: \'export.account.hour\', dim: \'account\' }]\texportCreate, []'
  $'H6：按账号限流的键每次不同\tsrc/http/server.ts\tawait limit(r.bucket, \'account\', session!.accountId);\tawait limit(r.bucket, \'account\', randomUUID());'
  $'H6：限流按原因返回不同错误\tsrc/http/server.ts\tif (!rows[0]?.ok) throw new Stop(P.TOO_MANY);\tif (!rows[0]?.ok) throw new Stop(dim === \'ip\' ? P.TOO_MANY : P.FORBIDDEN);'
  # 7.6 安全头与缓存
  $'H6：响应可以缓存\tsrc/http/server.ts\t        \'cache-control\': \'no-store\',\t        \'cache-control\': \'private, max-age=60\','
  $'H6：响应带 CORS 放行头\tsrc/http/server.ts\t        \'x-content-type-options\': \'nosniff\',\t        \'x-content-type-options\': \'nosniff\', \'access-control-allow-origin\': \'*\','
  # 7.7 计量入口
  $'H6：诊断开始收前端带来的字段\tsrc/diagnosis/service.ts\tif (!exactKeys(b, [\'subject\', \'idempotency_key\']) || !isSubject(subject)\tif (!isSubject(subject)'
  $'H6：诊断失败不释放预留\tsrc/diagnosis/service.ts\t    if (holding) await releaseQuietly(deps, account, usage, \'upstream_rejected\');\t'
  # 冲刺 4-I 第二部分 语音分钟计量辅助（src/voice/minutes.ts）：取整、封顶、只扣 voice_realtime、失败回滚、未知不释放、同 key 重放、结算余量；
  # 这几条跑 tests/voice-minutes*.test.ts
  $'语音：向下取整\tsrc/voice/minutes.ts\treturn Math.ceil(durationMs / MS_PER_MINUTE);\treturn Math.floor(durationMs / MS_PER_MINUTE);'
  $'语音：四舍五入\tsrc/voice/minutes.ts\treturn Math.ceil(durationMs / MS_PER_MINUTE);\treturn Math.round(durationMs / MS_PER_MINUTE);'
  $'语音：超出预留不按预留封顶\tsrc/voice/minutes.ts\tconst charged = Math.min(billable, reservation.reservedMinutes);\tconst charged = billable;'
  $'语音：调用方可指定别的资源\tsrc/voice/minutes.ts\tif (input.resourceType !== undefined && input.resourceType !== VOICE_RESOURCE) {\tif (false) {'
  $'语音：预留改扣 ai_active_time\tsrc/voice/minutes.ts\t[input.studentId, VOICE_RESOURCE, input.idempotencyKey,\t[input.studentId, \'ai_active_time\', input.idempotencyKey,'
  $'语音：会话失败不释放\tsrc/voice/minutes.ts\t    await releaseVoiceMinutes(deps.pool, input.accountId, res, \'voice_session_failed\');\t'
  $'语音：结果未知就释放\tsrc/voice/minutes.ts\t    emit(\'session_result_unknown\');\t    emit(\'session_result_unknown\'); await releaseVoiceMinutes(deps.pool, input.accountId, res, \'unknown\');'
  $'语音：已结算的 key 重放再开会话\tsrc/voice/minutes.ts\tif (state === \'settled\') return\tif (false) return'
  $'语音：已释放的 key 重放再开会话\tsrc/voice/minutes.ts\tif (state === \'released\') return\tif (false) return'
  $'语音：会话时长不留结算余量\tsrc/voice/minutes.ts\tDate.parse(res.expiresAt) - now() - SETTLE_MARGIN_MS\tDate.parse(res.expiresAt) - now()'
  $'语音：结算不核对 usage_id 属于这个 key\tsrc/voice/minutes.ts\tif (checkKey(r.idempotencyKey) !== r.usageId) throw\tif (false) throw'
  $'语音：指纹不含预计分钟\tsrc/voice/minutes.ts\tresource: VOICE_RESOURCE, estimated_minutes: estimatedMinutes }\tresource: VOICE_RESOURCE }'
  # 审查处理（B1、5）：同 key 找回仍在预留中的那笔不开新会话；核对库返回的 usage_id；no_time_left 时释放
  $'语音：resumed 时照样开会话\tsrc/voice/minutes.ts\t  if (r.resumed) return { status: \'in_progress\', usageId: r.reservation.usageId };\t'
  $'语音：不核对库返回 usage_id\tsrc/voice/minutes.ts\tif (r[\'usage_id\'] !== usageId) throw\tif (false) throw'
  $'语音：no_time_left 时不释放\tsrc/voice/minutes.ts\t    await releaseVoiceMinutes(deps.pool, input.accountId, res, \'voice_no_time_left\');\t'
  # 错题再练（specs/practice-loop-stage1 PR 3）：只认学生本人、开关、计次（作答计一次、一张票据最多扣一次、本地可判的拒绝不计次）、票据绑定学生、
  # 宵禁、响应白名单、失败映射、重试；这几条跑 tests/practice-units.test.ts、tests/practice.integration.test.ts、tests/shell-openapi.test.ts
  $'再练：作答不核对学生本人\tsrc/practice/service.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\\n  // 本地能判的拒绝\t  // 本地能判的拒绝'
  $'再练：列表不核对学生本人\tsrc/practice/service.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\\n  const r = await withRetry(deps, (ms) => deps.learning.queue(\t  const r = await withRetry(deps, (ms) => deps.learning.queue('
  $'再练：取题不核对本人\tsrc/practice/service.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\\n  const blocked = await curfewBlocked(deps, account, student);  // 宵禁：取题\t  const blocked = await curfewBlocked(deps, account, student);  // 宵禁：取题'
  $'再练：开关关闭也注册路由\tsrc/http/routes.ts\t...(practice ? PRACTICE_ROUTES : [])\t...PRACTICE_ROUTES'
  $'再练：家长会话可读列表\tsrc/http/practice-routes.ts\t{ method: \'GET\', path: S, auth: \'student\'\t{ method: \'GET\', path: S, auth: \'session\''
  $'再练：不限流\tsrc/http/practice-routes.ts\tconst RL = [{ bucket: \'practice.session.minute\', dim: \'session\' }] as const;\tconst RL = [] as const;'
  $'再练：改挂别的限流桶\tsrc/http/practice-routes.ts\tconst RL = [{ bucket: \'practice.session.minute\', dim: \'session\' }] as const;\tconst RL = [{ bucket: \'trust_read.session.minute\', dim: \'session\' }] as const;'
  $'再练：不挡宵禁\tsrc/practice/service.ts\t  return c ? CURFEW : null;\t  return null;'
  # PLT-16 起作答在宵禁检查与计次之间进分学科闸门（计次移到 answerAdmitted）：锚点连同闸门一段，把宵禁检查挪到计次之后
  $'再练：作答在计次之后才查宵禁\tsrc/practice/service.ts\t  const blocked = await curfewBlocked(deps, account, student);  // 宵禁：作答（计量之前）\\n  if (blocked) return blocked;\\n  // 闸门（PLT-16）：宵禁检查之后、计量之前（被拒的请求本次不计量）；同一张票据已经计量过（上一次结果未知或被拒后重试）绕过闸门，不再被拒\\n  const counted = deps.gate !== undefined && (await alreadyMetered(deps.pool, account, student, t));\\n  return withSubjectSlot(deps.gate, gateSlot(deps, subject, student, counted), subjectBusy,\\n                         () => (t.format === \'text\' ? subjectiveAdmitted(deps, account, student, subject, t, input)\\n                           : answerAdmitted(deps, account, student, subject, t, key, input)));\\n}\\n\\n/** 已入闸的简答作答：预留 ai_active_time，再调学习服务，成功结算、确定失败释放（名额由 withSubjectSlot 在 finally 里释放） */\\nasync function subjectiveAdmitted(deps: PracticeDeps, account: string, student: string, subject: string, t: OpenedTicket,\\n                                  input: AnswerInput): Promise<Reply> {\\n  const key = t.idempotencyKey;\\n  const hold = await reserveSubjective(deps, account, student, key, subjectiveFingerprint(\'practice\', subject, t, input.answer), \'practice\');\\n  if (hold.outcome === \'forbidden\') return NOT_FOUND;\\n  if (hold.outcome === \'conflict\') return TICKET_USED;  // 同一张票据换作答：与客观题同一个 409（这里在预留时就挡住，不调学习服务）\\n  if (hold.outcome === \'quota\') return quota(hold.reason);\\n  const r = await withRetry(deps, (ms) => deps.learning.answer(student, subject, { ticket: t.ticket, answer: input.answer, idempotency_key: key,\\n                                                                                    usage_id: hold.usage }, ms));\\n  if (r.kind === \'unknown\') return fromUnknown(r);  // 不结算、不释放：同一张票据重试找回同一笔预留，学习服务按幂等找回\\n  if (r.kind === \'failure\') {\\n    if (hold.holding) await releaseSubjective(deps, account, hold.usage, \'practice\');\\n    return fromFailure(r, \'answer\');\\n  }\\n  const out = pickAnswer(r.body);\\n  // 形状不对：学习服务已经执行（判分落库），不释放；按结果未知处理，不结算（同一张票据重试拿回原结果时再结算）\\n  if (!out || (out[\'entry\'] as { entry_id: string }).entry_id !== t.entryId) return UPSTREAM_UNAVAILABLE;\\n  if (hold.holding) await settleSubjective(deps, account, hold, \'practice\');\\n  return json(200, out, replayHeader(r.replayed));\\n}\\n\\n/** 已入闸的作答：计次，再调学习服务（名额由 withSubjectSlot 在 finally 里释放） */\\nasync function answerAdmitted(deps: PracticeDeps, account: string, student: string, subject: string, t: OpenedTicket, key: string,\\n                              input: AnswerInput): Promise<Reply> {\\n  const usage = usageIdFor(key);\\n  const m = await countPractice(deps.pool, account, student, key);\\n\t  // 闸门（PLT-16）：宵禁检查之后、计量之前（被拒的请求本次不计量）；同一张票据已经计量过（上一次结果未知或被拒后重试）绕过闸门，不再被拒\\n  const counted = deps.gate !== undefined && (await alreadyMetered(deps.pool, account, student, t));\\n  return withSubjectSlot(deps.gate, gateSlot(deps, subject, student, counted), subjectBusy,\\n                         () => (t.format === \'text\' ? subjectiveAdmitted(deps, account, student, subject, t, input)\\n                           : answerAdmitted(deps, account, student, subject, t, key, input)));\\n}\\n\\n/** 已入闸的简答作答：预留 ai_active_time，再调学习服务，成功结算、确定失败释放（名额由 withSubjectSlot 在 finally 里释放） */\\nasync function subjectiveAdmitted(deps: PracticeDeps, account: string, student: string, subject: string, t: OpenedTicket,\\n                                  input: AnswerInput): Promise<Reply> {\\n  const key = t.idempotencyKey;\\n  const hold = await reserveSubjective(deps, account, student, key, subjectiveFingerprint(\'practice\', subject, t, input.answer), \'practice\');\\n  if (hold.outcome === \'forbidden\') return NOT_FOUND;\\n  if (hold.outcome === \'conflict\') return TICKET_USED;  // 同一张票据换作答：与客观题同一个 409（这里在预留时就挡住，不调学习服务）\\n  if (hold.outcome === \'quota\') return quota(hold.reason);\\n  const r = await withRetry(deps, (ms) => deps.learning.answer(student, subject, { ticket: t.ticket, answer: input.answer, idempotency_key: key,\\n                                                                                    usage_id: hold.usage }, ms));\\n  if (r.kind === \'unknown\') return fromUnknown(r);  // 不结算、不释放：同一张票据重试找回同一笔预留，学习服务按幂等找回\\n  if (r.kind === \'failure\') {\\n    if (hold.holding) await releaseSubjective(deps, account, hold.usage, \'practice\');\\n    return fromFailure(r, \'answer\');\\n  }\\n  const out = pickAnswer(r.body);\\n  // 形状不对：学习服务已经执行（判分落库），不释放；按结果未知处理，不结算（同一张票据重试拿回原结果时再结算）\\n  if (!out || (out[\'entry\'] as { entry_id: string }).entry_id !== t.entryId) return UPSTREAM_UNAVAILABLE;\\n  if (hold.holding) await settleSubjective(deps, account, hold, \'practice\');\\n  return json(200, out, replayHeader(r.replayed));\\n}\\n\\n/** 已入闸的作答：计次，再调学习服务（名额由 withSubjectSlot 在 finally 里释放） */\\nasync function answerAdmitted(deps: PracticeDeps, account: string, student: string, subject: string, t: OpenedTicket, key: string,\\n                              input: AnswerInput): Promise<Reply> {\\n  const usage = usageIdFor(key);\\n  const m = await countPractice(deps.pool, account, student, key);\\n  const blocked = await curfewBlocked(deps, account, student);\\n  if (blocked) return blocked;\\n'
  $'再练：一张票据可扣多次（用前端或随机的键）\tsrc/practice/service.ts\tconst key = t.idempotencyKey;\tconst key = crypto.randomUUID();'
  $'再练：同票据换作答不回 TICKET_USED\tsrc/practice/service.ts\t(code === \'TICKET_USED\' || code === \'IDEMPOTENCY_CONFLICT\')\t(code === \'TICKET_USED\')'
  $'再练：确定失败兜底回 422\tsrc/practice/service.ts\t  return PRACTICE_UNAVAILABLE;\\n}\\n\\nconst replayHeader\t  return INVALID;\\n}\\n\\nconst replayHeader'
  $'再练：取题收到其他 409 不回 503\tsrc/practice/service.ts\t  if (op !== \'answer\' && op !== \'hint\' && op !== \'chat\') return PRACTICE_UNAVAILABLE;\t'
  # 再练提示（specs/t5-tutoring 第二节）：本人、票据、过期、宵禁、键与作答相同、响应白名单、失败映射、hints 只认 true
  $'再练提示：不核对学生本人\tsrc/practice/service.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\n  const t = openTicket(deps.key, student, input.ticket);\n  if (!t || t.subject !== subject) return TICKET_INVALID;\n  if (deps.now() >= Date.parse(t.expiresAt) - EXPIRY_MARGIN_MS) return TICKET_EXPIRED;\t  const t = openTicket(deps.key, student, input.ticket);\n  if (!t || t.subject !== subject) return TICKET_INVALID;\n  if (deps.now() >= Date.parse(t.expiresAt) - EXPIRY_MARGIN_MS) return TICKET_EXPIRED;'
  $'再练提示：本地不判过期\tsrc/practice/service.ts\t  if (deps.now() >= Date.parse(t.expiresAt) - EXPIRY_MARGIN_MS) return TICKET_EXPIRED;\n\t'
  $'再练提示：宵禁不挡\tsrc/practice/service.ts\t  const blocked = await curfewBlocked(deps, account, student);  // 宵禁：要提示\n  if (blocked) return blocked;\n\t'
  $'再练提示：不用票据里的键\tsrc/practice/service.ts\tconst key = t.idempotencyKey;  // 这张票据\tconst key = crypto.randomUUID();  // 这张票据'
  $'再练提示：响应不过白名单\tsrc/practice/service.ts\t    const out = pickHint(r.body, input.level);\t    const out = r.body as Record<string, unknown>;'
  $'再练提示：没给出的级别也转原文\tsrc/practice/service.ts\t  if (status !== \'given\') return text === undefined ? { status, level, next_level } : null;\t  if (status !== \'given\') return { status, level, next_level, text };'
  $'再练提示：不核对等级\tsrc/practice/service.ts\t || v[\'level\'] !== level) return null;\t) return null;'
  $'再练提示：跳级不映射\tsrc/practice/service.ts\tf.status === 409 && code === \'HINT_SKIPPED\' ? HINT_SKIPPED : \t'
  $'再练提示：请求体放过多余字段\tsrc/practice/service.ts\t  if (!exactKeys(b, [\'ticket\', \'level\'])) return null;\n\t'
  $'再练提示：等级不设上限\tsrc/practice/service.ts\t!isInt(level, 0, MAX_HINT_LEVEL)\t!isInt(level, 0, 99)'
  $'再练提示：hints 不转给前端\tsrc/practice/service.ts\t...(ready.hints ? { hints: true } : {})\t...{}'
  $'再练提示：家长会话可要\tsrc/http/practice-routes.ts\tpath: `${S}/hint`, auth: \'student\'\tpath: `${S}/hint`, auth: \'session\''
  # 讲题对话（specs/t5-tutoring 第三节，计量）：历史封存与绑定、条数、幂等键派生、预留与结算释放、白名单、开关；跑 tests/practice-chat*.test.ts 与接口定义测试
  $'讲题对话：不核对学生本人\tsrc/practice/chat.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\\n\t'
  $'讲题对话：换学科的票据也收\tsrc/practice/chat.ts\tif (!t || t.subject !== subject) return\tif (!t) return'
  $'讲题对话：本地不判过期\tsrc/practice/chat.ts\t  if (deps.now() >= Date.parse(t.expiresAt) - EXPIRY_MARGIN_MS) return TICKET_EXPIRED;\\n\t'
  $'讲题对话：宵禁不挡在预留之前\tsrc/practice/chat.ts\t  if (blocked) return blocked;\\n\t'
  $'讲题对话：历史解不开当第一句\tsrc/practice/chat.ts\tif (!history) return PROBLEM.HISTORY_INVALID;\\n  if (history.count\tif (history && history.count'
  $'讲题对话：不设条数上限\tsrc/practice/chat.ts\t  if (history.count >= CHAT_LIMIT) return PROBLEM.LIMIT;\\n\t'
  $'讲题对话：条数上限多一条\tsrc/practice/chat.ts\thistory.count >= CHAT_LIMIT\thistory.count > CHAT_LIMIT'
  $'讲题对话：历史不绑定学生\tsrc/practice/chat.ts\tv1:${student}:${ticketKey}`, \'utf8\')\tv1:${ticketKey}`, \'utf8\')'
  $'讲题对话：历史不绑定票据\tsrc/practice/chat.ts\tv1:${student}:${ticketKey}`, \'utf8\')\tv1:${student}`, \'utf8\')'
  $'讲题对话：历史不过期\tsrc/practice/chat.ts\t    if (now >= v.x) return null;\\n\t'
  $'讲题对话：幂等键不分第几条\tsrc/practice/chat.ts\t${ticketKey}|${count}|${attempt}\t${ticketKey}|${attempt}'
  $'讲题对话：幂等键不分第几次尝试\tsrc/practice/chat.ts\t${ticketKey}|${count}|${attempt}\t${ticketKey}|${count}'
  $'讲题对话：释放过的键还用\tsrc/practice/chat.ts\t  return keys.find((k) => !closed.has(usageIdFor(k))) ?? null;\t  return keys[0] ?? null;'
  $'讲题对话：指纹不含这句话\tsrc/practice/chat.ts\thistory: history.turns, message });\\n  const hold\thistory: history.turns });\\n  const hold'
  $'讲题对话：固定的话也结算\tsrc/practice/chat.ts\t  if (out.status !== \'reply\') await release();\\n  else if (hold\t  if (hold'
  $'讲题对话：老师的话不结算\tsrc/practice/chat.ts\t  else if (hold.holding) await settleSubjective(deps, account, hold, \'chat\');\\n\t'
  $'讲题对话：确定失败不释放\tsrc/practice/chat.ts\t    await release();\\n    return fromFailure\t    return fromFailure'
  $'讲题对话：没配好不释放\tsrc/practice/chat.ts\t    if (isDeterministic(r)) await release();\t    if (false) await release();'
  $'讲题对话：结果未知也释放\tsrc/practice/chat.ts\t    if (isDeterministic(r)) await release();\t    await release();'
  $'讲题对话：不合约定的应答不释放\tsrc/practice/chat.ts\t    await release();\\n    return UPSTREAM_UNAVAILABLE;\t    return UPSTREAM_UNAVAILABLE;'
  $'讲题对话：额度不足照样调\tsrc/practice/chat.ts\t  if (hold.outcome === \'quota\') return quota(hold.reason);\t  if (hold.outcome === \'quota\') return UPSTREAM_UNAVAILABLE;'
  $'讲题对话：冲突回成功之外的码\tsrc/practice/chat.ts\treturn PROBLEM.OUT_OF_SYNC\treturn PROBLEM.LIMIT'
  $'讲题对话：用不了的那轮也进历史\tsrc/practice/chat.ts\tout.status === \'reply\' || out.status === \'blocked\'\tout.status !== \'referral\''
  $'讲题对话：转介那轮也进历史\tsrc/practice/chat.ts\tout.status === \'reply\' || out.status === \'blocked\'\tout.status !== \'unavailable\''
  $'讲题对话：历史不截到三轮\tsrc/practice/chat.ts\tturns: turns.slice(-2 * MAX_ROUNDS)\tturns'
  $'讲题对话：条数不往前走\tsrc/practice/chat.ts\tconst count = history.count + 1;\tconst count = history.count;'
  $'讲题对话：响应不查控制字符\tsrc/practice/chat.ts\t || HINT_CONTROL.test(text)\t'
  $'讲题对话：响应不设字数上限\tsrc/practice/chat.ts\t || length(text) > MAX_CHAT_TEXT\t'
  $'讲题对话：响应状态不按枚举\tsrc/practice/chat.ts\t || !(CHAT_STATUSES as readonly unknown[]).includes(v[\'status\'])\t'
  $'讲题对话：请求体放过多余字段\tsrc/practice/chat.ts\t  if (!Object.keys(b).every((k) => k === \'ticket\' || k === \'message\' || k === \'history\')) return null;\\n\t'
  $'讲题对话：一句话不设上限\tsrc/practice/chat.ts\t || length(message) > MAX_CHAT_MESSAGE\t'
  $'讲题对话：计量方法记成判分\tsrc/practice/service.ts\tdomain === \'chat\' ? \'teach\' : \'grade\'\t\'grade\' as string as \'grade\''
  $'讲题对话：取题不看开关就带 chat\tsrc/practice/service.ts\tready.chat && deps.chat ?\tready.chat ?'
  $'讲题对话：先看提示不映射\tsrc/practice/service.ts\tcode === \'HINT_FIRST\' ? chatProblem.HINT_FIRST\\n      : \t'
  $'讲题对话：开关关闭也注册路由\tsrc/http/routes.ts\t...(practice && practiceChat ? PRACTICE_CHAT_ROUTES : [])\t...(practice ? PRACTICE_CHAT_ROUTES : [])'
  $'讲题对话：家长会话可聊\tsrc/http/practice-routes.ts\tpath: `${S}/chat`, auth: \'student\'\tpath: `${S}/chat`, auth: \'session\''
  $'讲题对话：开关放到 staging\tsrc/practice/features.ts\t  if (!isLocalEnv(env)) throw new Error(\'STARBUDDY_PRACTICE_CHAT\t  if (!launchFeatureEnv(env)) throw new Error(\'STARBUDDY_PRACTICE_CHAT'
  $'再练：确定性拒绝也重试\tsrc/practice/service.ts\tconst DETERMINISTIC = /^(?:501\\b|502 ADAPTER_RESULT_REJECTED$)/;\tconst DETERMINISTIC = /^$/;'
  $'再练：重试不设总时限\tsrc/practice/service.ts\t    if (left() - d <= 0) {\t    if (false) {'
  $'再练：判分结论不按契约枚举\tsrc/practice/service.ts\t!(VERDICTS as readonly unknown[]).includes(v[\'verdict\'])\ttypeof v[\'verdict\'] !== \'string\''
  $'再练：作答不计次\tsrc/practice/service.ts\tconst m = await countPractice(deps.pool, account, student, key);\tconst m = { outcome: \'allowed\', usage_id: usage } as PracticeCount;'
  $'再练：usage_id 不由幂等键派生\tsrc/practice/service.ts\tconst usage = usageIdFor(key);\\n  const m = await countPractice(\tconst usage = key;\\n  const m = await countPractice('
  $'再练：额度拒绝不回 402\tsrc/practice/service.ts\t    case \'no_entitlement\': case \'daily_limit_reached\':\\n      return quota(m.outcome);\t    case \'no_entitlement\': case \'daily_limit_reached\':'
  $'再练：票据不绑定学生\tsrc/practice/ticket.ts\t`starbuddy-practice-ticket:v1:${student}`\t`starbuddy-practice-ticket:v1`'
  $'再练：换学科的票据也收\tsrc/practice/service.ts\tif (!t || t.subject !== subject) return TICKET_INVALID;\tif (!t) return TICKET_INVALID;'
  $'再练：作答形状不在计次前核对\tsrc/practice/service.ts\t  if (!answerFits(t.format, t.optionKeys, input.answer)) return INVALID_ANSWER;\t'
  $'再练：本地不判过期\tsrc/practice/service.ts\tif (deps.now() >= Date.parse(t.expiresAt) - EXPIRY_MARGIN_MS && \tif (false && '
  $'再练：过期不留余量\tsrc/practice/service.ts\tDate.parse(t.expiresAt) - EXPIRY_MARGIN_MS\tDate.parse(t.expiresAt)'
  $'再练：已计次的键过期后不放行\tsrc/practice/service.ts\t && !(await alreadyMetered(deps.pool, account, student, t))\t'
  $'再练：作答请求体放过未知键\tsrc/practice/service.ts\tif (!exactKeys(rest, [\'ticket\', \'answer\'])) return null;\tif (![\'ticket\', \'answer\'].every((k) => k in rest)) return null;'
  $'再练：不认识的把握度当没选\tsrc/practice/service.ts\t  if (\'self_report\' in b && !isSelfReport(self_report)) return null;\t'
  $'再练：简答带把握度也放行\tsrc/practice/service.ts\t  if (t.format === \'text\' && input.self_report !== undefined) return INVALID_ANSWER;\t'
  $'再练：把握度不转给学习服务\tsrc/practice/service.ts\t...(input.self_report === undefined ? {} : { self_report: input.self_report })\t...{}'
  $'再练：取题下发学习服务票据\tsrc/practice/service.ts\titem: ready.item, ticket: sealed,\titem: ready.item, ticket: ready.ticket,'
  $'再练：取题转发题目引用\tsrc/practice/service.ts\treturn json(200, { status: \'ready\', entry_id: ready.entry_id,\treturn json(200, { status: \'ready\', item_ref: body[\'item_ref\'], entry_id: ready.entry_id,'
  $'再练：条目不过白名单\tsrc/practice/service.ts\tconst entries = body[\'entries\'].map((e) => pickEntry(e, deps.lessons === true));\tconst entries = body[\'entries\'].map((e) => e);'
  $'再练：作答结果不过白名单\tsrc/practice/service.ts\tconst out = pickAnswer(r.body);\\n  if (!out ||\tconst out = r.body as Record<string, unknown> | null;\\n  if (!out ||'
  $'再练：结果未知不重试\tsrc/practice/service.ts\t    if (out.kind !== \'unknown\' || isDeterministic(out)) break;\t    break;'
  $'再练：PRACTICE_NOT_DUE 不映射\tsrc/practice/service.ts\t  if (f.status === 409 && code === \'PRACTICE_NOT_DUE\') return op === \'queue\' ? PRACTICE_UNAVAILABLE : NOT_DUE;\t'
  $'再练：410 不映射\tsrc/practice/service.ts\t  if (f.status === 410) return TICKET_EXPIRED;\t'
  $'再练：重放不标响应头\tsrc/practice/service.ts\treturn UPSTREAM_UNAVAILABLE;\\n  return json(200, out, replayHeader(r.replayed));\treturn UPSTREAM_UNAVAILABLE;\\n  return json(200, out, replayHeader(false));'
  # PLT-12 受限富文本题面（审查建议 16）：BFF 第三道白名单 src/item-rich.ts 与诊断、再练两条路径；这几条跑 tests/item-rich.test.ts
  $'题面：rich 顶层放过多余字段\tsrc/item-rich.ts\tif (!isRecord(v) || !only(v, [\'stem\', \'options\'])\tif (!isRecord(v)'
  $'题面：文字允许双向控制符与零宽字符\tsrc/item-rich.ts\t\\u007F-\\u009F\\u200B-\\u200F\\u2028\\u2029\\u202A-\\u202E\\u2066-\\u2069\\uFEFF]{1,2000}$/u;\t\\u007F]{1,2000}$/u;'
  $'题面：图片允许公网地址\tsrc/item-rich.ts\texport const IMAGE_REF_RE = /^objstore:\\/\\/\texport const IMAGE_REF_RE = /^(?:objstore|https):\\/\\/'
  $'题面：公式不核对认得的命令\tsrc/item-rich.ts\t\\n      && latexCommandsKnown(v[\'latex\'])) {\t) {'
  $'题面：不限总字数\tsrc/item-rich.ts\treturn totalChars(stem, options) <= MAX_TOTAL_CHARS ? { stem, options } : null;\treturn { stem, options };'
  $'题面：诊断不过白名单直接转 rich\tsrc/diagnosis/service.ts\t: pickRich(v.step.item.rich, (v.step.item.options ?? []).map((o) => o.key));\t: (v.step.item.rich as never);'
  $'题面：再练 rich 不合格整道题不出\tsrc/practice/service.ts\t    rich = pickRich(item[\'rich\'], (opts ?? []).map((o) => o.key)) ?? undefined;\t    rich = pickRich(item[\'rich\'], (opts ?? []).map((o) => o.key)) ?? undefined;\\n    if (rich === undefined) return null;'
  $'题面：再练选项键只认大写字母\tsrc/practice/service.ts\tconst CHOICE_KEY = /^[A-Za-z0-9]{1,8}$/;\tconst CHOICE_KEY = /^[A-Z]$/;'
  # 复测与验证题（specs/retest-delivery-kge05）：只认学生本人、开关、计次（复用题库自练、一张票据最多扣一次、本地可判的拒绝不计次）、
  # 票据与再练不通用、宵禁、响应白名单、失败映射；这几条跑 tests/retest-units.test.ts、tests/retest.integration.test.ts、tests/shell-openapi.test.ts
  $'复测：作答不核对学生本人\tsrc/retest/service.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\\n  // 本地能判的拒绝\t  // 本地能判的拒绝'
  $'复测：列表不核对学生本人\tsrc/retest/service.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\\n  const r = await withRetry(deps, (ms) => deps.learning.queue(\t  const r = await withRetry(deps, (ms) => deps.learning.queue('
  $'复测：取题不核对本人\tsrc/retest/service.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\\n  const blocked = await curfewBlocked(deps, account, student);  // 宵禁：取题\t  const blocked = await curfewBlocked(deps, account, student);  // 宵禁：取题'
  $'复测：开关关闭也注册路由\tsrc/http/routes.ts\t...(retest ? RETEST_ROUTES : [])\t...RETEST_ROUTES'
  $'复测：家长会话可读列表\tsrc/http/retest-routes.ts\t{ method: \'GET\', path: S, auth: \'student\'\t{ method: \'GET\', path: S, auth: \'session\''
  $'复测：不限流\tsrc/http/retest-routes.ts\tconst RL = [{ bucket: \'practice.session.minute\', dim: \'session\' }] as const;\tconst RL = [] as const;'
  $'复测：取题不挡宵禁\tsrc/retest/service.ts\t  const blocked = await curfewBlocked(deps, account, student);  // 宵禁：取题\\n  if (blocked) return blocked;\\n\t'
  $'复测：作答不挡宵禁\tsrc/retest/service.ts\t  if (blocked) {\\n    if (!counted) return blocked;\t  if (false) {\\n    if (!counted) return blocked;'
  $'复测：宵禁中没计次的票据也去找回\tsrc/retest/service.ts\t    if (!counted) return blocked;\\n\t'
  $'复测：不预检就计次\tsrc/retest/service.ts\t  if (!counted) {\\n    // 计次之前的只读预检\t  if (false) {\\n    // 计次之前的只读预检'
  $'复测：预检不通过也计次\tsrc/retest/service.ts\t    if (pre.kind === \'failure\') {\t    if (false) {'
  $'复测：取题路由改成家长\tsrc/http/retest-routes.ts\t{ method: \'POST\', path: `${S}/entries/{entry_id}/next`, auth: \'student\'\t{ method: \'POST\', path: `${S}/entries/{entry_id}/next`, auth: \'guardian\''
  $'复测：作答路由改成家长\tsrc/http/retest-routes.ts\t{ method: \'POST\', path: `${S}/answer`, auth: \'student\'\t{ method: \'POST\', path: `${S}/answer`, auth: \'guardian\''
  $'复测：作答结果不核对票据条目\tsrc/retest/service.ts\t  if (!out || (out[\'entry\'] as { entry_id: string }).entry_id !== t.entryId) return UPSTREAM_UNAVAILABLE;\t  if (!out) return UPSTREAM_UNAVAILABLE;'
  $'复测：一张票据可扣多次（用随机的键）\tsrc/retest/service.ts\tconst key = t.idempotencyKey;\tconst key = crypto.randomUUID();'
  $'复测：作答不计次\tsrc/retest/service.ts\tconst m = await countPractice(deps.pool, account, student, key);\tconst m = { outcome: \'allowed\', usage_id: usage } as const;'
  $'复测：usage_id 不由幂等键派生\tsrc/retest/service.ts\tconst usage = usageIdFor(key);\tconst usage = key;'
  $'复测：额度拒绝不回 402\tsrc/retest/service.ts\t    case \'no_entitlement\': case \'daily_limit_reached\':\\n      return quota(m.outcome);\t    case \'no_entitlement\': case \'daily_limit_reached\':'
  $'复测：票据与再练同一附加数据\tsrc/practice/ticket.ts\t`starbuddy-retest-ticket:v1:${student}`\t`starbuddy-practice-ticket:v1:${student}`'
  $'复测：换学科的票据也收\tsrc/retest/service.ts\tif (!t || t.subject !== subject) return TICKET_INVALID;\tif (!t) return TICKET_INVALID;'
  $'复测：作答形状不在计次前核对\tsrc/retest/service.ts\t  if (!answerFits(t.format, t.optionKeys, input.answer)) return INVALID_ANSWER;\t'
  $'复测：本地不判过期\tsrc/retest/service.ts\tif (deps.now() >= Date.parse(t.expiresAt) - EXPIRY_MARGIN_MS && \tif (false && '
  $'复测：作答请求体收任何前缀的票据\tsrc/retest/service.ts\t!ticket.startsWith(RETEST_SEALED_PREFIX)\t!ticket.startsWith(\'sb\')'
  $'复测：作答请求体放过未知键\tsrc/retest/service.ts\tif (!exactKeys(b, [\'ticket\', \'answer\'])) return null;\tif (![\'ticket\', \'answer\'].every((k) => k in b)) return null;'
  $'复测：取题下发学习服务票据\tsrc/retest/service.ts\titem: ready.item, ticket: sealed,\titem: ready.item, ticket: ready.ticket,'
  $'复测：条目不过白名单\tsrc/retest/service.ts\tconst entries = body[\'entries\'].map((e) => pickRetestEntry(e, deps.lessons === true));\tconst entries = body[\'entries\'].map((e) => e);'
  $'复测：作答结果不过白名单\tsrc/retest/service.ts\tconst out = pickRetestAnswer(r.body);\tconst out = r.body as Record<string, unknown> | null;'
  $'复测：不可用转出原因编码\tsrc/retest/service.ts\treturn json(200, { status: \'unavailable\' });\treturn json(200, body);'
  $'复测：RETEST_NOT_DUE 不映射\tsrc/retest/service.ts\t  if (f.status === 409 && code === \'RETEST_NOT_DUE\') return op === \'queue\' ? RETEST_UNAVAILABLE : NOT_DUE;\t'
  $'复测：同票据换作答不回 TICKET_USED\tsrc/retest/service.ts\t(code === \'TICKET_USED\' || code === \'IDEMPOTENCY_CONFLICT\')\t(code === \'TICKET_USED\')'
  $'复测：重放不标响应头\tsrc/retest/service.ts\treturn json(200, out, replayHeader(r.replayed));\treturn json(200, out, replayHeader(false));'
  $'复测：确定性拒绝当可重试\tsrc/retest/service.ts\t(isDeterministic(out) ? RETEST_UNAVAILABLE : UPSTREAM_UNAVAILABLE)\tUPSTREAM_UNAVAILABLE'
  # 今日计划跨科编排（PLT-11，specs/today-plan-orchestration-plt11）：字段白名单、只给学生本人、开关关时不调 /today、每页只排一次计划、
  # partial 不算未启用；这几条跑 tests/today-orch-units.test.ts、tests/today-orch.integration.test.ts
  $'编排：去掉字段白名单\tsrc/shell/today-orch.ts\titems.push({ subject: x[\'subject\'] as PlanSubject,\titems.push(x as unknown as OrderedItem); if (false) items.push({ subject: x[\'subject\'] as PlanSubject,'
  $'编排：家长会话也带跨科列表\tsrc/http/shell-routes.ts\tconst orchOn = deps.shell?.orch?.enabled === true && audience === \'student\';\tconst orchOn = deps.shell?.orch?.enabled === true;'
  $'编排：开关关时仍调 /today\tsrc/http/shell-routes.ts\tconst orchClient = orchOn ? deps.shell?.orch?.client : undefined;\tconst orchClient = deps.shell?.orch?.client;'
  $'编排：开关开时仍另调 /plan\tsrc/http/shell-routes.ts\tif (asked.length > 0 && orchClient) {\tif (false) {'
  $'编排：未启用的来源也算 partial\tsrc/shell/today-orch.ts\treturn st !== \'ok\' && st !== \'source_disabled\';\treturn st !== \'ok\';'
  # 今日计划快照（PLT-15 PR2）：task_id 只在 frozen 时、每条都有、是 UUID、不重复；snapshot 只认两个值；BFF 照实透出
  $'编排：快照 frozen 不要求每条带 task_id\tsrc/shell/today-orch.ts\tif (frozen ? typeof task !== \'string\' || !UUID.test(task) || taskIds.has(task) : task !== undefined) return null;\tif (frozen ? typeof task === \'number\' : task !== undefined) return null;'
  $'编排：快照 task_id 可以重复\tsrc/shell/today-orch.ts\t || taskIds.has(task) : task\t : task'
  $'编排：快照 not_frozen 也收 task_id\tsrc/shell/today-orch.ts\t : task !== undefined) return null;\t : false) return null;'
  $'编排：快照状态不核对取值\tsrc/shell/today-orch.ts\tif (snapshot !== undefined && snapshot !== \'frozen\' && snapshot !== \'not_frozen\') return null;\t'
  $'编排：快照 task_id 不透出\tsrc/http/shell-routes.ts\t...(i.task_id !== undefined ? { task_id: i.task_id } : {}),\t'
  $'编排：快照状态不透出\tsrc/http/shell-routes.ts\t...(ordered.snapshot !== undefined ? { snapshot: ordered.snapshot } : {}),\t'
  # 家长诉求（PLT-14 第 1 步，specs/family-goals-monthly-plan）：学生会话在请求体、CSRF、限流之前 404；补充说明的禁用推断词表过滤；
  # 开关关时不注册；年级不在 7–9 与写入上限的映射。这几条跑 tests/family-goals-units.test.ts、tests/family-goals.integration.test.ts、
  # tests/shell-openapi.test.ts（BFFMUT_FILTER=诉求：）
  # B16 PR 2 学生本人的导出与删除（开关 self_data_rights）：跑 tests/trust-units.test.ts 与 tests/self-data-rights.integration.test.ts。
  # 不登记的三处是纵深防御、与库里等价（变异后行为不变）：导出与下载前的资格核对（export_own_data 与 0088 占用函数再核本人与年龄，42501 / 不返回都是 404）、
  # 撤回前的本人请求核对（cancel_own_erasure 42501）。多行原文写 \\n（read 只读一行，真换行会把原文截断）
  $'本人权利：去掉家长会话 404 守卫\tsrc/http/server.ts\troute.studentOnly404 === true ? \'student\' : null\tnull'
  $'本人权利：已确认删除仍可导出\tsrc/http/trust-routes.ts\t      if (await erasureBlocked(q, me.id)) return \'blocked\' as const;\t'
  $'本人权利：确认不要求近期学生模式\tsrc/http/trust-routes.ts\t  if (!(await recentHandoff(ctx.q, ctx.session!.token))) return problem(P.REAUTH_REQUIRED);\t'
  $'本人权利：确认改认家长的近期登录\tsrc/http/trust-routes.ts\tif (!(await recentHandoff(ctx.q, ctx.session!.token)))\tif (!(await recentLogin(ctx.q, ctx.session!.token)))'
  $'本人权利：确认不核对会话内凭据\tsrc/http/trust-routes.ts\t  if (!safeEqual(b[\'confirm_token\'], confirmTokenFor(ctx, requestId))) return problem(P.CONFIRM_REQUIRED);\\n  try {\\n    // 库函数：只有本人\t  try {\\n    // 库函数：只有本人'
  $'本人权利：确认不核对本人请求\tsrc/http/trust-routes.ts\t  if (!(await ownRequest(ctx.q, requestId))) return problem(P.NOT_FOUND);\\n  // 学生没有验证码登录\t  // 学生没有验证码登录'
  $'本人权利：列表不满 14 周岁也给\tsrc/http/trust-routes.ts\t  if (!me.eligible && rows.length === 0) return problem(P.NOT_FOUND);\t'
  $'本人权利：家长列表不给发起人类型\tsrc/http/trust-routes.ts\tinitiator: r.requested_by_kind\tinitiator: \'guardian\''
  $'本人权利：近期学生模式窗口按毫秒传给库\tsrc/trust/proof.ts\t\'SELECT platform.auth_session_recent_handoff($1, make_interval(secs => $2)) AS fresh\', [sessionToken, REAUTH_WINDOW_MS / 1000]\t\'SELECT platform.auth_session_recent_handoff($1, make_interval(secs => $2)) AS fresh\', [sessionToken, REAUTH_WINDOW_MS]'
  $'本人权利：staging 可开\tsrc/trust/features.ts\t\'weekly\', \'data_rights\', \'report\'];\t\'weekly\', \'data_rights\', \'report\', \'self_data_rights\'];'
  $'本人权利：导出挂到家长的开关\tsrc/http/trust-routes.ts\twrite(\'self_data_rights\', `${ME}/export`,\twrite(\'data_rights\', `${ME}/export`,'
  $'诉求：去掉学生 404 守卫\tsrc/http/server.ts\tif (only404 !== null && session!.kind !== only404) throw new Stop(P.NOT_FOUND);\t'
  $'诉求：关掉词表过滤\tsrc/family/goals.ts\tif (note !== null && forbiddenHits(note, loadLexicon()).length > 0) return { kind: \'forbidden_text\' };\t'
  $'诉求：不管开关一律注册\tsrc/http/routes.ts\t...(familyGoals ? FAMILY_GOALS_ROUTES : [])\t...FAMILY_GOALS_ROUTES'
  $'诉求：去掉年级专用问题码\tsrc/http/family-goals-routes.ts\tproblem(P.GOAL_GRADE_NOT_SUPPORTED);\tproblem(P.GRADE_OUT_OF_RANGE);'
  $'诉求：去掉写入上限映射\tsrc/family/goals.ts\tif (code === \'54000\') return { kind: \'too_many\' };\t'
  # 月度计划（PLT-14 第 3 步，specs/family-goals-monthly-plan/step3-spec.md）：家长端只给家长、先确认有效绑定再调生成、同月只生成一次、
  # 没有权益的统一回答、学生端只给本人、模板版本核对、两张词表、对外白名单、分差区间形状、开关关时不注册、生成客户端的错误映射。
  # 这几条跑 tests/monthly-plan-units.test.ts、tests/monthly-plan.integration.test.ts、tests/shell-openapi.test.ts（BFFMUT_FILTER=月度计划：）
  $'月度计划：家长端不标 guardianOnly404\tsrc/http/monthly-plan-routes.ts\tauth: \'session\', guardianOnly404: true,\tauth: \'session\','
  $'月度计划：不确认有效绑定就读视图、调生成\tsrc/http/monthly-plan-routes.ts\tif (!a || a.linked !== true || a.live !== true) return null;\tif (!a) return null;'
  $'月度计划：已有快照仍调生成\tsrc/http/monthly-plan-routes.ts\tif (first.view === null) {\tif (true) {'
  $'月度计划：没有权益当成不可用\tsrc/http/monthly-plan-routes.ts\tif (out === \'not_available\') entitled = false;\tif (false) entitled = false;'
  $'月度计划：不核对模板版本\tsrc/http/monthly-plan-routes.ts\t || v[\'template_version\'] !== rc.lib.version) {\t) {'
  $'月度计划：学生端不核对本人\tsrc/http/monthly-plan-routes.ts\tif (!a || a.self !== true) return null;\tif (!a) return null;'
  $'月度计划：成品句子不过名次概率承诺词表\tsrc/family/monthly-plan.ts\tforbiddenHits(text, forbidden).length === 0 && forbiddenHits(text, noPromise).length === 0;\tforbiddenHits(text, forbidden).length === 0;'
  $'月度计划：不核对对外白名单\tsrc/family/monthly-plan.ts\t || !ctx.external.has(templateRef(e[\'template_key\'], e[\'template_version\']))) {\t) {'
  $'月度计划：分差区间收多余字段\tsrc/family/monthly-plan.ts\tv[\'reached\'] === false && Object.keys(v).length === 3 && \tv[\'reached\'] === false && '
  $'月度计划：不管开关一律注册\tsrc/http/routes.ts\t...(monthlyPlan ? MONTHLY_PLAN_ROUTES : [])\t...MONTHLY_PLAN_ROUTES'
  $'月度计划：别的 404 也当没有权益\tsrc/family/monthly-plan.ts\tbody?.[\'code\'] === \'CONTENT_VERSION_NOT_FOUND\' ? \'not_available\' : \'unavailable\'\t\'not_available\''
  # 审查后补（PLT-14 第 3 步审查意见 4）：判断句 copy_key、本月按上海时区、注意事项只用 guardian 段模板、学生端完整时间戳、生成中途解绑 404；
  # 生成桶、负缓存、钉死文件、词表命中计数
  $'月度计划：判断句不核对 copy_key\tsrc/family/monthly-plan.ts\t      || e[\'copy_key\'] !== copyKey || !ctx.external.has(\t      || !ctx.external.has('
  $'月度计划：本月不按上海时区\tsrc/http/monthly-plan-routes.ts\t${ts} AT TIME ZONE \'Asia/Shanghai\'\t${ts} AT TIME ZONE \'UTC\''
  $'月度计划：注意事项可借别段模板\tsrc/family/monthly-plan.ts\tn[\'copy_key\'] !== `monthly_plan.guardian.${n[\'key\']}`\ttypeof n[\'copy_key\'] !== \'string\''
  $'月度计划：学生端时间戳只看前缀\tsrc/family/monthly-plan.ts\t!STAMP.test(raw[\'generated_at\'])) return null;\\n  const student_plan = renderStudentPlan(raw[\'student_plan\'], ctx, t);\\n  return\t!/^\\d{4}-\\d{2}-\\d{2}T/.test(raw[\'generated_at\'])) return null;\\n  const student_plan = renderStudentPlan(raw[\'student_plan\'], ctx, t);\\n  return'
  $'月度计划：生成中途解绑不回 404\tsrc/http/monthly-plan-routes.ts\tif (!again) return problem(P.NOT_FOUND);\tif (!again) return UNAVAILABLE;'
  $'月度计划：不计生成桶\tsrc/http/monthly-plan-routes.ts\tif (!(await generateAllowed(deps, account))) {\tif (false) {'
  $'月度计划：没有负缓存\tsrc/http/monthly-plan-routes.ts\tif (until !== undefined && until > nowMs(deps)) {\tif (false) {'
  $'月度计划：不核对钉死文件\tsrc/family/monthly-plan.ts\tneed(l[\'template_version\'] === lib.version && l[\'sha256\'] === lib.fingerprint, \'模板库与钉死文件不一致\');\t'
  $'月度计划：签字文案变量不核对\tsrc/family/monthly-plan.ts\t      need(slots.size === t.vars!.length\t      need(true || slots.size === t.vars!.length'
  $'月度计划：词表命中不另计\tsrc/family/monthly-plan.ts\t    t.lexicon_hits++;\t'
  # PLT-16 分学科并发闸门（specs/subject-concurrency-plt16）：并发上限、FIFO 交接、有界队列、排队超时离队、异常路径释放且只释放一次、
  # 各科独立、被拒不执行（本次不新增计量）、问题码与 retry-after、各接入点都经闸门、开关关时不建闸门、日志字段。
  # 这几条跑 tests/subject-gate-units.test.ts、tests/subject-gate.integration.test.ts（BFFMUT_FILTER=闸门：）
  $'闸门：释放不把名额交给队首\tsrc/gate/subject-gate.ts\t      if (next) next.grant();\\n      else lane.inflight -= 1;\t      lane.inflight -= 1;'
  $'闸门：不按并发上限放行\tsrc/gate/subject-gate.ts\tif (lane.inflight < lane.limits.maxInflight && lane.waiting.length === 0) {\tif (lane.waiting.length === 0) {'
  $'闸门：队列不设上限\tsrc/gate/subject-gate.ts\tif (lane.waiting.length >= lane.limits.maxQueue) {\tif (false) {'
  $'闸门：排队超时后不离队\tsrc/gate/subject-gate.ts\t          lane.waiting.splice(i, 1);\\n\t'
  $'闸门：抛错时不释放名额\tsrc/gate/subject-gate.ts\t  try {\\n    return await fn();\\n  } finally {\\n    g.release();\\n  }\t  const out = await fn();\\n  g.release();\\n  return out;'
  $'闸门：重复释放多空出位置\tsrc/gate/subject-gate.ts\t      if (released) return;\\n\t'
  $'闸门：各科共用一条线\tsrc/gate/subject-gate.ts\tconst lane = lanes.get(subject);\tconst lane = lanes.get(\'aya\');'
  $'闸门：被拒的请求照样执行（碰了计量再拒）\tsrc/gate/subject-gate.ts\t    observe?.(\'gate_reason\', g.reason);\\n    return busy(g.retryAfterSec);\t    observe?.(\'gate_reason\', g.reason);\\n    await fn();\\n    return busy(g.retryAfterSec);'
  $'闸门：放行不记日志\tsrc/gate/subject-gate.ts\t  observe?.(\'gate_result\', g.ok ? g.result : \'rejected\');\\n\t'
  $'闸门：被拒不带 retry-after\tsrc/practice/service.ts\t({ ...fixed(P.SUBJECT_BUSY), headers: busyHeaders(retryAfterSec) })\t({ ...fixed(P.SUBJECT_BUSY) })'
  $'闸门：被拒与上游不可用同一个问题码\tsrc/http/problems.ts\tproblem(503, \'SUBJECT_BUSY\',\tproblem(503, \'UPSTREAM_UNAVAILABLE\','
  $'闸门：诊断开始不经闸门\tsrc/diagnosis/service.ts\treturn withSubjectSlot(deps.gate, slot(deps, input.subject, student, replay), subjectBusy, () => startAdmitted(deps, account, student, input));\treturn startAdmitted(deps, account, student, input);'
  $'闸门：诊断取当前题不经闸门\tsrc/diagnosis/service.ts\treturn withSubjectSlot(deps.gate, slot(deps, subject, student), subjectBusy, () => currentAdmitted(deps, account, student, session));\treturn currentAdmitted(deps, account, student, session);'
  $'闸门：诊断探针不经闸门\tsrc/diagnosis/service.ts\treturn withSubjectSlot(deps.gate, slot(deps, subject, student), subjectBusy, () => probeAdmitted(deps, account, student, session, input));\treturn probeAdmitted(deps, account, student, session, input);'
  $'闸门：诊断作答不经闸门\tsrc/diagnosis/service.ts\treturn withSubjectSlot(deps.gate, slot(deps, subject, student), subjectBusy, () => answerAdmitted(deps, account, student, session, input));\treturn answerAdmitted(deps, account, student, session, input);'
  $'闸门：再练取题不经闸门\tsrc/practice/service.ts\treturn withSubjectSlot(deps.gate, gateSlot(deps, subject, student), subjectBusy, () => nextAdmitted(deps, student, subject, entry));\treturn nextAdmitted(deps, student, subject, entry);'
  $'闸门：再练作答不经闸门\tsrc/practice/service.ts\treturn withSubjectSlot(deps.gate, gateSlot(deps, subject, student, counted), subjectBusy,\\n                         () => (t.format === \'text\' ? subjectiveAdmitted(deps, account, student, subject, t, input)\\n                           : answerAdmitted(deps, account, student, subject, t, key, input)));\treturn (t.format === \'text\' ? subjectiveAdmitted(deps, account, student, subject, t, input)\\n                           : answerAdmitted(deps, account, student, subject, t, key, input));'
  $'闸门：复测取题不经闸门\tsrc/retest/service.ts\treturn withSubjectSlot(deps.gate, gateSlot(deps, subject, student), subjectBusy, () => retestNextAdmitted(deps, student, subject, entry));\treturn retestNextAdmitted(deps, student, subject, entry);'
  $'闸门：复测作答不经闸门\tsrc/retest/service.ts\treturn withSubjectSlot(deps.gate, gateSlot(deps, subject, student, counted), subjectBusy,\\n                         () => retestAnswerAdmitted(deps, account, student, subject, t, key, counted, input));\treturn retestAnswerAdmitted(deps, account, student, subject, t, key, counted, input);'
  $'闸门：路由不把闸门传给再练\tsrc/http/practice-routes.ts\t...(ctx.deps.subjectGate ? { gate: ctx.deps.subjectGate, observe: ctx.note, signal: ctx.signal } : {}),\t'
  $'闸门：开关关也建闸门\tsrc/main.ts\t  if (gateOn) {\t  if (true) {'
  # 审查处理（PLT-16 两份审查）：每生每科上限（安全阻断）、已计量的重试绕过闸门（契约阻断）、诊断限流桶、请求方断开即离队、
  # 非本地须声明单实例、诊断重试总时限
  $'闸门：不卡每生每科上限\tsrc/gate/subject-gate.ts\tif (mine >= lane.limits.perStudentMax) {\tif (false) {'
  $'闸门：释放时每生计数不回落\tsrc/gate/subject-gate.ts\t      released = true;\\n      leave(lane, student);\t      released = true;'
  $'闸门：请求方断开不离队\tsrc/gate/subject-gate.ts\t        signal?.addEventListener(\'abort\', onAbort, { once: true });\\n\t'
  $'闸门：入闸后计量前不再查断开\tsrc/gate/subject-gate.ts\t  if (g.ok && req.signal?.aborted) {\t  if (false) {'
  $'闸门：服务端不把断开传给闸门\tsrc/http/server.ts\t        res.once(\'close\', () => { if (!res.writableEnded) ac.abort(); });\t'
  $'闸门：已计量的重试也不绕过\tsrc/gate/subject-gate.ts\t  if (req.bypass === true) {\t  if (false) {'
  $'闸门：再练已计次的重试不绕过\tsrc/practice/service.ts\tgateSlot(deps, subject, student, counted)\tgateSlot(deps, subject, student)'
  $'闸门：复测已计次的重试不绕过\tsrc/retest/service.ts\tgateSlot(deps, subject, student, counted)\tgateSlot(deps, subject, student)'
  $'闸门：道法诊断开始按数学占名额\tsrc/diagnosis/service.ts\tslot(deps, input.subject, student, replay)\tslot(deps, \'aya\', student, replay)'
  $'闸门：道法会话取当前题按数学占名额\tsrc/diagnosis/service.ts\tslot(deps, subject, student), subjectBusy, () => currentAdmitted(\tslot(deps, \'aya\', student), subjectBusy, () => currentAdmitted('
  $'闸门：道法会话作答按数学占名额\tsrc/diagnosis/service.ts\tslot(deps, subject, student), subjectBusy, () => answerAdmitted(\tslot(deps, \'aya\', student), subjectBusy, () => answerAdmitted('
  $'闸门：诊断开始同键重放不绕过\tsrc/diagnosis/service.ts\tslot(deps, input.subject, student, replay)\tslot(deps, input.subject, student)'
  $'闸门：诊断路由不限流\tsrc/http/feature-routes.ts\tconst DIAG_RL = [{ bucket: \'diagnosis.session.minute\', dim: \'session\' }] as const;\tconst DIAG_RL = [] as const;'
  $'闸门：非本地不要求声明单实例\tsrc/gate/subject-gate.ts\tif (!isLocalEnv(env) && config.singleInstance !== true) {\tif (false) {'
  $'闸门：诊断重试不设总时限\tsrc/diagnosis/service.ts\t    if (mono() - start + d >= budget) {\t    if (false) {'
  # LT-01 staging 白名单固定码 OTP（决定记录第 6 条）与 staging 启动校验（第 1、10 条）
  $'OTP：成功不作废条目\tsrc/http/staging-otp.ts\t    if (ok) {\\n      s.consumed = true;\t    if (ok) {'
  $'OTP：签发次数不设上限\tsrc/http/staging-otp.ts\ts.issues < MAX_ISSUES && \t'
  $'OTP：失败不锁定\tsrc/http/staging-otp.ts\t    const lockNow = s.failures >= MAX_FAILURES && !s.locked;\t    const lockNow = false;'
  $'OTP：过期条目也签发\tsrc/http/staging-otp.ts\te.issuedAt <= now && now < e.notAfter\ttrue'
  $'OTP：窗口不限 24 小时\tsrc/http/staging-otp.ts\t || b - a > MAX_WINDOW_MS\t'
  $'OTP：审计记号码原文\tsrc/http/staging-otp.ts\tphone_hmac: phone === null ? null : phoneHash(this.#keys, phone)\tphone_hmac: phone'
  $'OTP：审计记验证码\tsrc/http/staging-otp.ts\t    this.#auditQuiet(\'issued\', entry, phone);\t    this.#auditQuiet(\'issued\', entry, phone); writeDurable(this.#auditFile, String(this.#entries.find((x) => x.id === entry)?.code), \'a\');'
  $'OTP：重启不恢复作废\tsrc/http/staging-otp.ts\t    if (a.event === \'consumed\') s.consumed = true;\t'
  $'OTP：重启不恢复待核验\tsrc/http/staging-otp.ts\t      if (a.event === \'issued\' && a.entry !== null) pending.set(a.phone_hmac, a.entry);\t'
  $'OTP：核验不回报结果\tsrc/http/routes.ts\t    ctx.deps.stagingOtp.onVerify(phone, ok, account);\t'
  $'OTP：库写之前就记签发账\tsrc/http/staging-otp.ts\t    return { code: e.code, entry: e.id };\t    this.markIssued(phone, e.id); return { code: e.code, entry: e.id };'
  $'OTP：签发不记账\tsrc/http/routes.ts\t  if (picked) ctx.deps.stagingOtp!.markIssued(phone, picked.entry);\t'
  $'OTP：哈希链不核对\tsrc/http/staging-otp.ts\t    if (a.prev !== last || auditLineText(key, a).text !== line) throw new Error\t    if (false) throw new Error'
  $'OTP：只核对链接不核对 mac\tsrc/http/staging-otp.ts\t    if (a.prev !== last || auditLineText(key, a).text !== line) throw new Error\t    if (a.prev !== last) throw new Error'
  $'OTP：审计缺失也启动\tsrc/http/staging-otp.ts\t      if (this.#entries.some((e) => e.issuedAt <= now)) {\t      if (false) {'
  $'OTP：条目文件可写也启动\tsrc/http/staging-otp.ts\t  if (em & 0o022) throw new Error\t  if (false) throw new Error'
  $'OTP：审计文件权限不查\tsrc/http/staging-otp.ts\t    if (st.mode & 0o177) throw new Error\t    if (false) throw new Error'
  $'OTP：单实例锁不查\tsrc/http/staging-otp.ts\t    if (fresh && !(held!.host === me.host && held!.pid === me.pid)) {\t    if (false) {'
  # LT-06 内部成员测试运营（specs/launch-lt06-internal-test-ops）：反馈的来源与字段规则、文本不进日志、退出的二次确认与白名单作废、
  # 已退出档案的统一判据与例外清单、两份文书、作废的审计与恢复；这几条跑 internal-test 单测与集成、staging OTP 单测、认证集成测试
  $'内测：反馈来源不按会话（学生也记家长观察）\tsrc/http/internal-test-routes.ts\tconst source = ctx.session!.kind === \'student\' ? \'student_self_report\' : \'guardian_observation\';\tconst source = \'guardian_observation\';'
  $'内测：反馈文本不限 500 字\tsrc/http/internal-test-routes.ts\t || [...body].length > FEEDBACK_MAX_CHARS\t'
  $'内测：反馈文本不查控制与格式字符\tsrc/http/internal-test-routes.ts\t || FORBIDDEN_CHARS.test(body)) return null;\t) return null;'
  $'内测：路由模板不查登记\tsrc/http/internal-test-routes.ts\t || !FEEDBACK_ROUTES.includes(route)\t'
  $'内测：反馈收未知键\tsrc/http/internal-test-routes.ts\t  if (!b || !Object.keys(b).every((k) => [\'category\', \'body\', \'route_template\'].includes(k))) return null;\t  if (!b) return null;'
  $'内测：反馈文本记进访问日志\tsrc/http/internal-test-routes.ts\t  ctx.note(\'outcome\', \'recorded\');\t  ctx.note(\'outcome\', \'recorded\'); ctx.note(\'note\', input.body);'
  $'内测：退出不要二次确认\tsrc/http/internal-test-routes.ts\t      if (!confirmed) throw new NotConfirmed();\t'
  $'内测：退出先确认后授权（别户得到 403）\tsrc/http/internal-test-routes.ts\t      if (seen.rowCount === 0) return null;\\n      if (!confirmed) throw new NotConfirmed();\t      if (!confirmed) throw new NotConfirmed();\\n      if (seen.rowCount === 0) return null;'
  $'内测：退出不作废白名单条目\tsrc/http/internal-test-routes.ts\t    const r = ctx.deps.stagingOtp.revokeByAccounts(new Set(row.revoke_accounts));\t    const r = { revoked: 0, auditFailed: false };'
  $'内测：退出判据挂回内测开关\tsrc/http/internal-test-routes.ts\t  if (deps.exitGuard !== true || !session || !student) return false;\t  if (deps.internalTest?.enabled !== true || deps.exitGuard !== true || !session || !student) return false;'
  $'内测：退出判据不看判据函数在不在\tsrc/http/internal-test-routes.ts\t  if (deps.exitGuard !== true || !session || !student) return false;\t  if (!session || !student) return false;'
  $'内测：两份文书不挂内测开关\tsrc/http/routes.ts\t      if (ctx.deps.internalTest?.enabled === true) {\t      if (true) {'
  $'内测：两份文书开关打开也不查\tsrc/http/routes.ts\t      if (ctx.deps.internalTest?.enabled === true) {\t      if (false) {'
  $'内测：登录成功不记账号\tsrc/http/routes.ts\t    ctx.deps.stagingOtp.onVerify(phone, ok, account);\t    ctx.deps.stagingOtp.onVerify(phone, ok);'
  $'内测：按账号作废不看账号（作废全部号码）\tsrc/http/staging-otp.ts\t      if (!phones.has(phoneHash(this.#keys, e.phone))) continue;\t'
  $'内测：重启不恢复账号对应\tsrc/http/staging-otp.ts\t      accounts.set(a.account_hmac, set);\t'
  $'内测：审计不带账号摘要\tsrc/http/staging-otp.ts\t                                                          ...(account !== undefined ? { account_hmac: accountHmac(this.#keys.log, account) } : {}),\t'
  $'内测：旧格式审计行不认\tsrc/http/staging-otp.ts\t(keys !== LINE_KEYS && !(keys === LINE_KEYS_ACCOUNT && a.event === \'consumed\'))\tkeys !== LINE_KEYS_ACCOUNT'
  $'内测：账号摘要能出现在任意行\tsrc/http/staging-otp.ts\t!(keys === LINE_KEYS_ACCOUNT && a.event === \'consumed\')\t!(keys === LINE_KEYS_ACCOUNT)'
  $'内测：退出判据不拦\tsrc/http/internal-test-routes.ts\t    return rows[0]?.exited === true;\t    return false;'
  $'内测：退出判据放过只读请求\tsrc/http/internal-test-routes.ts\t  if (ALLOW_AFTER_EXIT.has(\t  if (route.method === \'GET\' || ALLOW_AFTER_EXIT.has('
  $'内测：例外清单含今日计划\tsrc/http/internal-test-routes.ts\t  \'GET /students/{student_id}/internal-test\', \'POST\t  \'GET /students/{student_id}/today\', \'GET /students/{student_id}/internal-test\', \'POST'
  $'内测：服务器不调退出判据\tsrc/http/server.ts\t      if (await exitedGuard(deps, route, session, params[\'student_id\'])) throw new Stop(P.TEST_EXITED);\t'
  $'内测：开关关也注册路由\tsrc/http/routes.ts\t...(internalTest ? INTERNAL_TEST_ROUTES : [])\t...INTERNAL_TEST_ROUTES'
  $'内测：开关在生产也收\tsrc/internal-test/features.ts\t  if (!launchFeatureEnv(env)) throw\t  if (false) throw'
  $'内测：两份文书只看隐私政策\tsrc/http/routes.ts\texport const REQUIRED_CONSENTS = [\'guardian_consent_under14\', \'privacy_policy\'] as const;\texport const REQUIRED_CONSENTS = [\'privacy_policy\'] as const;'
  $'内测：两份文书不看撤回\tsrc/http/routes.ts\tlatest.some((r) => r.t === t && r.d === \'granted\')\tlatest.some((r) => r.t === t)'
  $'内测：作废不写审计\tsrc/http/staging-otp.ts\t        this.#audit(\'revoked\', e.id, e.phone);\t'
  $'内测：重启不恢复作废\tsrc/http/staging-otp.ts\t    if (a.event === \'revoked\') s.revoked = true;\t'
  $'内测：作废的条目仍签发\tsrc/http/staging-otp.ts\treturn !s.revoked && !s.consumed\treturn !s.consumed'
  $'内测：作废不清待核验\tsrc/http/staging-otp.ts\t      if (this.#pending.get(key) === e.id) this.#pending.delete(key);\t'
  # LT-06 白名单运营工具（tools/internal-test，复用本服务的条目解析、审计哈希链与手机号 HMAC）：副本里另复制 tools/internal-test，
  # 这几条跑工具的单测与端到端（含与 BFF StagingOtp 的互验）
  $'内测工具：窗口不查 24 小时\t../../tools/internal-test/src/lib.ts\t  if (!Number.isInteger(input.hours) || input.hours < 1 || input.hours > MAX_HOURS) throw\t  if (false) throw'
  $'内测工具：批次可复用\t../../tools/internal-test/src/lib.ts\t  if ([...input.used].some((id) => re.test(id)) || input.existing.some((e) => re.test(e.id))) {\t  if (false) {'
  $'内测工具：不核对审计里用过的 id\t../../tools/internal-test/src/lib.ts\t  for (const e of looseAudit(auditText ?? \'\')) if (e.entry !== null) out.add(e.entry);\t'
  $'内测工具：作废按前缀匹配\t../../tools/internal-test/src/lib.ts\t-[0-9]{3}$`);\t-`);'
  $'内测工具：台账记号码\t../../tools/internal-test/src/lib.ts\t                                     phone_hmac: ledgerHmac(input.key, e.phone) }));\t                                     phone_hmac: e.phone }));'
  $'内测工具：台账直接用日志密钥（不派生子密钥）\t../../tools/internal-test/src/lib.ts\t  key ? phoneHash({ log: ledgerKey(key) } as Keys, phone) : null;\t  key ? phoneHash({ log: key } as Keys, phone) : null;'
  $'内测工具：工单摘要仍带手机号 HMAC\t../../tools/internal-test/src/lib.ts\tevents: forTicket ? events.map(({ entry, event, at }) => ({ entry, event, at })) : events };\tevents };'
  $'内测工具：不认带账号摘要的审计行\t../../tools/internal-test/src/lib.ts\t && !(keys === \'account_hmac,at,entry,event,mac,phone_hmac,prev\' && a[\'event\'] === \'consumed\'))\t)'
  $'内测工具：输出文件不强制 0600\t../../tools/internal-test/src/main.ts\t    fchmodSync(fd, 0o600);\t    fchmodSync(fd, 0o644);'
  $'内测工具：输出文件可覆盖\t../../tools/internal-test/src/main.ts\t    fd = openSync(path, \'wx\', 0o600);\t    fd = openSync(path, \'w\', 0o600);'
  $'内测工具：摘要不核对哈希链\t../../tools/internal-test/src/lib.ts\t      replayAudit(audit, key);\t      void audit;'
  $'内测工具：码不用安全随机数\t../../tools/internal-test/src/lib.ts\t  const code = input.code ?? newCode;\t  const code = input.code ?? (() => \'000000\');'
  $'内测工具：报错带号码\t../../tools/internal-test/src/lib.ts\t行不是 E.164 号码`);\t行不是 E.164 号码 ${p}`);'
  $'内测工具：密钥文件权限不查\t../../tools/internal-test/src/main.ts\t  if (mode & 0o077) throw\t  if (false) throw'
  $'内测工具：条目输出到文件\t../../tools/internal-test/src/main.ts\t      emit(out);\\n      io.stderr(`internal-test: 批次 ${batch} 生成\t      emit(out); writeSync(openSync(`${ledgerPath}.entries.json`, \'w\'), out);\\n      io.stderr(`internal-test: 批次 ${batch} 生成'
  $'OTP：非白名单核验不写审计\tsrc/http/staging-otp.ts\t      this.#auditQuiet(\'verify_other\', null, phone);\t'
  $'OTP：同意版本大小写敏感\tsrc/http/routes.ts\t(version.split(\'@\')[1] ?? \'\').toLowerCase().startsWith(\'synthetic-\')\t(version.split(\'@\')[1] ?? \'\').startsWith(\'synthetic-\')'
  $'OTP：镜像环境标记不查\tsrc/http/config.ts\t  if (marked !== undefined && marked !== env) throw new Error\t  if (false) throw new Error'
  $'OTP：dev 也可配固定码\tsrc/http/staging-otp.ts\t    if (o.env !== \'staging\') throw new Error\t    if (false) throw new Error'
  $'OTP：staging 不配固定码也启动\tsrc/http/sms.ts\t    if (!vars[\'BFF_STAGING_OTP_FILE\'] || !vars[\'BFF_STAGING_OTP_AUDIT_FILE\']) {\t    if (false) {'
  $'OTP：staging 收合成同意版本\tsrc/http/routes.ts\texport const syntheticConsentAllowed = (env: RunEnv): boolean => env === \'dev\' || env === \'test\';\texport const syntheticConsentAllowed = (env: RunEnv): boolean => env !== \'pilot\' && env !== \'production\';'
  $'OTP：staging 不核对登记的同意版本\tsrc/http/routes.ts\t  if (env !== \'staging\') return true;\t  return true;'
  $'OTP：BFF_HOST 收任意地址\tsrc/http/config.ts\t  if (!privateIpv4(raw)) throw new Error\t  if (false) throw new Error'
  $'OTP：staging 开 starmap_dashed\tsrc/star-map/features.ts\t  if (outside.length > 0) throw new Error(`STARBUDDY_STARMAP\t  if (false) throw new Error(`STARBUDDY_STARMAP'
  # 前端白名单与取值出处（specs/web-bff-enum-drift）：这几条跑 tests/enum-drift.integration.test.ts（BFFMUT_FILTER=枚举：）；
  # 副本里另复制 apps/web/src 与 packages/contracts/openapi，变异改的是副本
  $'枚举：前端白名单少一个取值\t../../apps/web/src/trust/view.ts\t\'fact_corrected\', \'rejected\', \'withdrawn\'];\t\'fact_corrected\', \'rejected\'];'
  $'枚举：前端白名单多一个取值\t../../apps/web/src/trust/view.ts\t\'mock2\', \'other\'] as const;\t\'mock2\', \'quiz\', \'other\'] as const;'
  $'枚举：出处多一个取值（契约）\t../../packages/contracts/openapi/insight-service.v0.9.yaml\t                  description: 置信度说明的编码，由前端按模板展示。\\n                  enum: [few_evidence, moderate, strong]\t                  description: 置信度说明的编码，由前端按模板展示。\\n                  enum: [few_evidence, moderate, strong, very_strong]'
  $'枚举：BFF 转写的常量与契约不一致\tsrc/trust/clients.ts\t\'calculation_slip\', \'diagnosis_optimistic\'] as const;\t\'calculation_slip\'] as const;'
  # LT-03 健康端点（src/http/health.ts）：这几条跑 tests/health.test.ts（BFFMUT_FILTER=健康：）
  $'健康：就绪不查库\tsrc/http/server.ts\t  const ready = cachedReady(() => poolReady(deps.pool), opts.readyCacheMs, Date.now, (ok) => { lastReady = ok; });\t  const ready = async () => { lastReady = true; return true; };'
  $'健康：就绪不限时\tsrc/http/health.ts\t    return await Promise.race([work, timeout]);\t    return await work;'
  $'健康：就绪把非 1 当成功\tsrc/http/health.ts\tr.rows[0]?.[\'ok\'] === 1\tr.rows.length > 0'
  $'健康：存活也查库\tsrc/http/health.ts\t  if (raw === HEALTH_PATH) {\\n    send(200, { status: \'ok\' });\t  if (raw === HEALTH_PATH && (await ready())) {\\n    send(200, { status: \'ok\' });'
  $'健康：不限方法\tsrc/http/health.ts\t  if (req.method !== \'GET\') {\t  if (false) {'
  $'健康：按前缀匹配\tsrc/http/health.ts\t  if (raw !== HEALTH_PATH && raw !== READY_PATH) return false;\t  if (!raw.startsWith(HEALTH_PATH) && !raw.startsWith(READY_PATH)) return false;'
  $'健康：响应可以缓存\tsrc/http/health.ts\t\'cache-control\': \'no-store\', \t'
  $'健康：放到路由表之后\tsrc/http/server.ts\tvoid handleHealth(req, res, ready).then((done) => (done ? true : handle(req, res)))\tvoid handle(req, res).then((h) => (h ? true : handleHealth(req, res, ready)))'
  $'健康：超时不销毁连接\tsrc/http/health.ts\t    timer = setTimeout(() => { finished = true; release(true); resolve(false); }, timeoutMs);\t    timer = setTimeout(() => { finished = true; resolve(false); }, timeoutMs);'
  $'健康：出错的连接还回池\tsrc/http/health.ts\t    } catch {\\n      release(true);\t    } catch {\\n      release(false);'
  $'健康：就绪不做 single-flight\tsrc/http/health.ts\t    if (inflight !== undefined) return inflight;\t'
  $'健康：就绪不缓存\tsrc/http/health.ts\t    if (last !== undefined && now() - last.at < ttlMs) return Promise.resolve(last.ok);\t'
  $'健康：服务不用缓存的就绪检查\tsrc/http/server.ts\t  const ready = cachedReady(() => poolReady(deps.pool), opts.readyCacheMs, Date.now, (ok) => { lastReady = ok; });\t  const ready = () => poolReady(deps.pool).then((ok) => { lastReady = ok; return ok; });'
  # LT-05 可观测性（src/observability/、server.ts 的 /metrics 与请求指标、meter.ts 的计量计数）：跑 tests/observability.test.ts
  # （BFFMUT_FILTER=可观测：）——标签白名单、脱敏、指标端点暴露范围、计量计数
  $'可观测：标签名不查白名单\tsrc/observability/metrics.ts\t  if (!(LABELS as readonly string[]).includes(name)) throw new Error(`标签 ${name} 不在白名单里`);\t'
  $'可观测：登记指标不查标签名\tsrc/observability/metrics.ts\t  if (bad.length) throw new Error(`标签 ${bad.join(\',\')} 不在白名单里`);\t'
  $'可观测：枚举标签收枚举外的取值\tsrc/observability/metrics.ts\t  if (name in ENUMS) return ENUMS[name as keyof typeof ENUMS].has(v) ? v : \'other\';\t  if (name in ENUMS) return v || \'other\';'
  $'可观测：路由标签收原始路径\tsrc/observability/metrics.ts\t    : ROUTE.test(v) && !IDISH.test(v);\t    : true;'
  $'可观测：重复登记不拒绝\tsrc/observability/metrics.ts\t  if (families.has(name)) throw new Error(`指标 ${name} 重复登记`);\t'
  $'可观测：标签值不转义双引号\tsrc/observability/metrics.ts\t.replace(/"/g, \'\\\\"\')\t'
  $'可观测：HELP 不转义\tsrc/observability/metrics.ts\texport function escapeHelp(s: string): string {\\n  return s\texport function escapeHelp(s: string): string {\\n  return s; return s'
  $'可观测：直方图桶不累计\tsrc/observability/metrics.ts\t      bs.forEach((b, i) => { if (v <= b) cur.counts[i]! += 1; });\t      { const i = bs.findIndex((b) => v <= b); if (i >= 0) cur.counts[i]! += 1; }'
  $'可观测：直方图没有 +Inf 桶\tsrc/observability/metrics.ts\t        out.push(`${name}_bucket${labelText(names, s.labels, [\'le\', \'+Inf\'])} ${s.count}`);\t'
  $'可观测：中间件写指标出错影响请求\tsrc/observability/metrics.ts\t  } catch {\\n    // 标签不合格等：不记这一条\t  } catch (e) {\\n    throw e;'
  $'可观测：请求指标用原始路径\tsrc/http/server.ts\t      observeHttp(template, req.method,\t      observeHttp(url.pathname, req.method,'
  $'可观测：表外路径不计\tsrc/http/server.ts\t        observeHttp(\'unmatched\', req.method, 404, Date.now() - started);\t'
  $'可观测：业务端口也服务 /metrics\tsrc/http/server.ts\tvoid handleHealth(req, res, ready).then((done) => (done ? true : handle(req, res)))\tvoid handleHealth(req, res, ready).then((done) => (done ? true : req.url === METRICS_PATH ? (handleMetrics(req, res), true) : handle(req, res)))'
  $'可观测：指标端口不限方法\tsrc/http/server.ts\t  if (req.method !== \'GET\') {\\n    res.writeHead(405\t  if (false) {\\n    res.writeHead(405'
  $'可观测：指标端口按前缀匹配\tsrc/http/server.ts\t  if ((req.url ?? \'\') !== METRICS_PATH) {\t  if (!(req.url ?? \'\').startsWith(METRICS_PATH)) {'
  $'可观测：指标端口可以缓存\tsrc/http/server.ts\t  const headers = { \'cache-control\': \'no-store\', \'x-content-type-options\': \'nosniff\' };\t  const headers = { \'x-content-type-options\': \'nosniff\' };'
  $'可观测：staging 缺省不起指标监听\tsrc/observability/metrics.ts\tport = env === \'staging\' ? DEFAULT_METRICS_PORT : null;\tport = null;'
  $'可观测：指标端口可与业务端口相同\tsrc/observability/metrics.ts\t  if (port !== null && port === mainPort) throw\t  if (false) throw'
  $'可观测：预留不计数\tsrc/metering/meter.ts\t  observeMeter(\'reserve\', r.outcome);\\n\t\\n'
  $'可观测：结算不计数\tsrc/metering/meter.ts\t  observeMeter(\'settle\', r.outcome);\\n\t\\n'
  $'可观测：释放（回滚）不计数\tsrc/metering/meter.ts\t  observeMeter(\'release\', r.outcome);\\n\t\\n'
  $'可观测：预留计数回到事务里（提交之前）\tsrc/metering/meter.ts\t    return rows[0].r as ReserveResult;\\n  });\\n  observeMeter(\'reserve\', r.outcome);\t    observeMeter(\'reserve\', (rows[0].r as ReserveResult).outcome);\\n    return rows[0].r as ReserveResult;\\n  });'
  $'可观测：计量计数出错不隔离\tsrc/observability/metrics.ts\t    // 计数失败只丢这一次计数（LT-05 决定记录（续）第 6 条）\t    throw new Error(\'rethrow\');'
  $'可观测：计量事件计数出错不隔离\tsrc/metering/metrics.ts\t      // 只丢这一次计数\t      throw new Error(\'rethrow\');'
  $'可观测：冲突（409）不另计\tsrc/observability/metrics.ts\t  if (o === \'conflict\' || o === \'dedup_in_progress\') meterConflict.inc\t  if (false) meterConflict.inc'
  $'可观测：脱敏不丢禁止字段\tsrc/observability/log.ts\t  return FORBIDDEN_KEY.test(normalizeKey(key));\t  return false;'
  $'可观测：脱敏不替换手机号\tsrc/observability/log.ts\t  /(?<!\\d)(?:\\+?86[- ]?)?1[3-9]\\d[ -]?\\d{4}[ -]?\\d{4}(?!\\d)/g,\\n\t\\n'
  $'可观测：手机号不认空格与连字符分隔\tsrc/observability/log.ts\t1[3-9]\\d[ -]?\\d{4}[ -]?\\d{4}(?!\\d)/g\t1[3-9]\\d{9}(?!\\d)/g'
  $'可观测：正文 UUID 不替换\tsrc/observability/log.ts\t  out = out.replace(UUID_RE, UUID_MARK);\t'
  $'可观测：键名不先驼峰归一\tsrc/observability/log.ts\t  return String(key).replace(/(?<=[a-z0-9])([A-Z])/g, \'_$1\').replace(/-/g, \'_\').toLowerCase();\t  return String(key).toLowerCase();'
  $'可观测：顶层字段不过白名单\tsrc/observability/log.ts\t    if (!LOG_FIELDS.has(nk)) continue;\t'
  $'可观测：哈希字段不核对形状\tsrc/observability/log.ts\t      if (typeof v === \'string\' && HASHED_VALUE.test(v)) out[nk] = v;\t      out[nk] = v;'
  $'可观测：禁止字段不认 session\tsrc/observability/log.ts\t|otp|dsn|session|name|\t|otp|dsn|name|'
  $'可观测：访问日志缺省不经脱敏\tsrc/http/server.ts\t  const log = deps.log ?? ((line) => emit(\'info\', line));\t  const log = deps.log ?? ((line) => console.log(JSON.stringify(line)));'
  # LT-03 决定记录（续）第 6 条：staging 连库 TLS（src/http/config.ts、src/main.ts）：跑 tests/shell-startup.test.ts（BFFMUT_FILTER=连库：）
  $'连库：staging 不核对 TLS\tsrc/main.ts\tif (!dbTlsOk(shellDeps.env, url)) {\tif (false) {'
  $'连库：收 verify-ca\tsrc/http/config.ts\tmodes[0] === \'verify-full\'\t[\'verify-full\', \'verify-ca\'].includes(modes[0]!)'
  $'连库：CA 不限固定路径\tsrc/http/config.ts\troots.length === 1 && roots[0] === caPath\troots.length === 1'
  $'连库：CA 文件不存在也收\tsrc/http/config.ts\troots[0] === caPath && exists(caPath)\troots[0] === caPath'
  $'连库：重复的 sslmode 取第一个\tsrc/http/config.ts\tmodes.length === 1 && modes[0]\tmodes[0]'
  # PLT-24（T49）：BFF → 学习服务两枚令牌（src/http/config.ts、src/main.ts）：跑 tests/learning-tokens.test.ts（BFFMUT_FILTER=令牌：）
  $'H6：学生会话用家长时长\tsrc/http/routes.ts\t  const life = ctx.deps.config.session.student;\t  const life = ctx.deps.config.session.guardian;'
  $'令牌：两枚相同也收\tsrc/http/config.ts\t  if (session === write) throw\t  if (false) throw'
  $'令牌：会话令牌长度不查\tsrc/http/config.ts\t  if (session.length < 32) throw\t  if (false) throw'
  $'令牌：缺会话令牌退回写入令牌\tsrc/http/config.ts\t  const session = vars[\'BFF_LEARNING_SESSION_TOKEN\'] ?? \'\';\t  const session = vars[\'BFF_LEARNING_SESSION_TOKEN\'] || vars[\'BFF_LEARNING_TOKEN\'] || \'\';'
  $'令牌：诊断客户端用写入令牌\tsrc/main.ts\thttpDiagnosisLearning({ baseUrl: learningUrl, token: learningSession })\thttpDiagnosisLearning({ baseUrl: learningUrl, token: learningCredential })'
  $'令牌：再练客户端用写入令牌\tsrc/main.ts\thttpPracticeLearning({ baseUrl: learningUrl, token: learningSession })\thttpPracticeLearning({ baseUrl: learningUrl, token: learningCredential })'
  $'令牌：复测客户端用写入令牌\tsrc/main.ts\thttpRetestLearning({ baseUrl: learningUrl, token: learningSession })\thttpRetestLearning({ baseUrl: learningUrl, token: learningCredential })'
  $'令牌：今日编排客户端用写入令牌\tsrc/main.ts\thttpTodayOrchClient({ baseUrl: learningUrl, token: learningSession,\thttpTodayOrchClient({ baseUrl: learningUrl, token: learningCredential,'
  $'令牌：计划客户端用会话令牌\tsrc/main.ts\thttpPlanClient({ baseUrl: learningUrl, token: learningCredential,\thttpPlanClient({ baseUrl: learningUrl, token: learningSession,'
  $'令牌：洞察令牌可与会话令牌相同\tsrc/main.ts\t || insightCredential === learning?.session\t'
  # 再练与复测列表的知识点名（specs/practice-retest-list-polish，src/node-names.ts）：跑 tests/node-names*.test.ts（BFFMUT_FILTER=节点名：）
  $'节点名：不限已发布地图\tsrc/node-names.ts\tWHERE v.status = \'published\' AND n.status\tWHERE n.status'
  $'节点名：不限未停用节点\tsrc/node-names.ts\t AND n.status = \'active\' AND n.id\t AND n.id'
  $'节点名：取名失败时列表失败\tsrc/node-names.ts\t  } catch {\\n    note?.(\'node_names_unavailable\');\t  } catch (e) {\\n    throw e;\\n    note?.(\'node_names_unavailable\');'
  $'节点名：再练列表不带名称\tsrc/practice/service.ts\tnode_name: names.get(e[\'node_id\'] as string) ?? null\tnode_name: null'
  $'节点名：复测列表不带名称\tsrc/retest/service.ts\tnode_name: names.get(e[\'node_id\'] as string) ?? null\tnode_name: null'
  # 处理请求的连接池的超时（specs/db-call-timeouts，src/http/db-pool.ts）：跑 tests/db-timeouts.test.ts（BFFMUT_FILTER=数据库超时：）
  $'数据库超时：不设语句超时\tsrc/http/db-pool.ts\t    statement_timeout: t.statementTimeoutMs,\t'
  $'数据库超时：取连接不设上限\tsrc/http/db-pool.ts\t    connectionTimeoutMillis: t.connectionTimeoutMillis,\t'
  $'数据库超时：不设事务闲置超时\tsrc/http/db-pool.ts\t    idle_in_transaction_session_timeout: t.idleInTransactionMs,\t'
  $'数据库超时：main 不用这份配置\tsrc/main.ts\tnew pg.Pool(requestPoolConfig(url, 10))\tnew pg.Pool({ connectionString: url, max: 10 })'
  $'数据库超时：借出的连接不监听 error\tsrc/metering/db.ts\t  client.on?.(\'error\', onError);\t'
  $'数据库超时：还回池前不摘监听\tsrc/metering/db.ts\t    if (!broken) client.off?.(\'error\', onError);\n\t\n'
  $'数据库超时：池不监听 error\tsrc/main.ts\tpool.on(\'error\', (e: Error & { code?: unknown }) => {\tpool.once(\'connect\', (e: Error & { code?: unknown }) => {'
  # 不是本人 / 不存在统一 404（specs/not-self-404）：跑诊断、事件集成测试与授权矩阵（BFFMUT_FILTER=不是本人：）
  $'不是本人：诊断开始退回 403\tsrc/diagnosis/service.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\t  if (!(await isSelf(deps.pool, account, student))) return { status: 403, body: JSON.parse(P.FORBIDDEN) as unknown };'
  $'不是本人：事件写入退回 403\tsrc/http/feature-routes.ts\to.kind === \'not_found\' ? problem(P.NOT_FOUND)\to.kind === \'not_found\' ? problem(P.FORBIDDEN)'
  # 闸门的日志字段与定时汇总（specs/gate-log-fields）：跑 tests/gate-log-fields.test.ts（BFFMUT_FILTER=闸门日志：）
  $'闸门日志：白名单漏 gate_subject\tsrc/observability/log.ts\t  \'gate_result\', \'gate_subject\', \'gate_queue_ms\'\t  \'gate_result\', \'gate_queue_ms\''
  $'闸门日志：汇总不带计数\tsrc/gate/subject-gate.ts\tcounts: statsForLog(gate.stats())\tcounts: {}'
  $'闸门日志：汇总按原名写计数\tsrc/gate/subject-gate.ts\tcounts: statsForLog(gate.stats())\tcounts: gate.stats()'
  $'闸门日志：学生散列与知识点同行\tsrc/observability/log.ts\t  if (\'student\' in out || \'account\' in out) for (const k of NOT_WITH_PERSON) delete out[k];\t'
  # 日志不记异常文字（specs/log-no-db-error-text）：跑 tests/log-no-error-text.test.ts（BFFMUT_FILTER=日志异常文字：）
  $'日志异常文字：放行 x.message\ttests/log-no-error-text.test.ts\tconst SAFE_PROP = new Set([\'code\', \'name\']);\tconst SAFE_PROP = new Set([\'code\', \'name\', \'message\']);'
  $'日志异常文字：豁免不核对 try 块碰库\ttests/log-no-error-text.test.ts\t      if (tryTouchesDb(code, b.catchAt)) badExempt.push(catchLine);\\n      else { exempt.push(catchLine); continue; }\t      exempt.push(catchLine); continue;'
  $'日志异常文字：探针关联失败记库报错消息\tsrc/diagnosis/service.ts\tprobe_link_failed_${(e as { code?: string }).code ?? \'unknown\'}\tprobe_link_failed_${(e as { message?: string }).message ?? \'unknown\'}'
  # 内测前整改 P1（畸形请求不得让进程退出，src/http/server.ts）：跑 tests/malformed-request.test.ts（BFFMUT_FILTER=畸形请求：）
  $'畸形请求：路径解析不兜底\tsrc/http/server.ts\t    } catch {\\n      return false;\\n    }\\n    const hit = table\t    } catch (e) {\\n      throw e;\\n    }\\n    const hit = table'
  $'畸形请求：处理链不兜底\tsrc/http/server.ts\t    }).catch((e: unknown) => {\\n\t    }).catch((e: unknown) => {\\n      throw e;\\n'
  # 讲评课会话（specs/stage-lesson-session ③b-4b）：只认学生本人、开关、按节计量（只预留一次、下发即结算、确定拒绝即释放、结果未知不动、提问不扣次）、
  # 票据绑定学生、本地过期、宵禁、响应白名单、失败映射；这几条跑 tests/lesson-units.test.ts、tests/lesson.integration.test.ts、tests/shell-openapi.test.ts
  $'讲评课：打开不核对学生本人\tsrc/lesson/service.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\\n  const key = input.idempotency_key;\t  const key = input.idempotency_key;'
  # “提问不核对学生本人”是等价变异：宵禁检查（inCurfew，经 RLS）对不是本人的学生同样回 404，所以不列
  $'讲评课：开关关闭也注册路由\tsrc/http/routes.ts\t...(lesson ? LESSON_ROUTES : [])\t...LESSON_ROUTES'
  $'讲评课：打开改成家长也能调\tsrc/http/lesson-routes.ts\t{ method: \'POST\', path: `${S}/open`, auth: \'student\'\t{ method: \'POST\', path: `${S}/open`, auth: \'session\''
  $'讲评课：不限流\tsrc/http/lesson-routes.ts\tconst RL = [{ bucket: \'lesson.session.minute\', dim: \'session\' }] as const;\tconst RL = [] as const;'
  $'讲评课：下发后不结算\tsrc/lesson/service.ts\t  await settleQuietly(deps, account, usage);  // 讲评课内容成功下发即结算\t  // 讲评课内容成功下发即结算'
  $'讲评课：确定拒绝不释放\tsrc/lesson/service.ts\t    if (holding) await releaseQuietly(deps, account, usage, \'upstream_rejected\');\t'
  $'讲评课：结果未知就释放\tsrc/lesson/service.ts\t  if (r.kind === \'unknown\') return UNAVAILABLE;  // 不释放\t  if (r.kind === \'unknown\') { if (holding) await releaseQuietly(deps, account, usage, \'unknown\'); return UNAVAILABLE; }  // 不释放'
  $'讲评课：usage_id 不由幂等键派生\tsrc/lesson/service.ts\t  const usage = usageIdFor(key);\t  const usage = key;'
  $'讲评课：指纹不含讲评课引用\tsrc/lesson/service.ts\t                                                        lesson_ref: input.lesson_ref } }));\t                                                        } }));'
  $'讲评课：已释放的键重放照样打开\tsrc/lesson/service.ts\t  if (res.outcome === \'existing\' && res.state === \'released\') return\t  if (false) return'
  $'讲评课：额度拒绝不回 402\tsrc/lesson/service.ts\t      return problem(402, \'QUOTA_UNAVAILABLE\', \'no lesson quota available right now\', { reason: res.outcome });\t      break;'
  $'讲评课：不核对学习服务的 usage_id\tsrc/lesson/service.ts\t  if (o.usage_id !== usage || \t  if ('
  $'讲评课：票据不绑定学生\tsrc/lesson/ticket.ts\t`starbuddy-lesson-ticket:v1:${student}`\t`starbuddy-lesson-ticket:v1`'
  $'讲评课：本地不判过期\tsrc/lesson/service.ts\t  if (Date.parse(t.expiresAt) <= deps.now()) return TICKET_EXPIRED;\t'
  $'讲评课：提问不挡宵禁\tsrc/lesson/service.ts\t  if (curfew) return CURFEW;\t'
  $'讲评课：下发学习服务票据\tsrc/lesson/service.ts\t ticket: sealed, expires_at: o.expires_at,\t ticket: o.ticket, expires_at: o.expires_at,'
  $'讲评课：回答不过白名单\tsrc/lesson/service.ts\tbody: answerView(r.body) };\tbody: r.body };'
  $'讲评课：打开请求体放过未知键\tsrc/lesson/service.ts\t  if (!exactKeys(b, [\'subject\', \'lesson_ref\', \'idempotency_key\'])) return null;\t  if (![\'subject\', \'lesson_ref\', \'idempotency_key\'].every((k) => k in b)) return null;'
  $'讲评课：提问收“再讲一遍”\tsrc/lesson/service.ts\tconst INTENTS = [\'why_step\', \'what_is\', \'where_from\'] as const;\tconst INTENTS = [\'why_step\', \'what_is\', \'where_from\', \'again\'] as const;'
  $'讲评课：会话失效映射成不答\tsrc/lesson/service.ts\t    if (r.status === 409) return LESSON_CLOSED;\t    if (r.status === 409) return { status: 200, body: { outcome: \'no_answer\', reason: \'not_available\', questions_left: 0 } };'
  # staging 打开讲评课（specs/stage-lesson-staging PR 2）：开关在 dev / test / staging 可开，pilot、生产拒绝启动
  $'讲评课：pilot、生产也能开\tsrc/lesson/features.ts\t  if (!launchFeatureEnv(env)) throw\t  if (false) throw'
  $'讲评课：staging 又不能开\tsrc/lesson/features.ts\t  if (!launchFeatureEnv(env)) throw\t  if (env !== \'dev\' && env !== \'test\') throw'
  # 讲评课目录（specs/lesson-catalog PR C）：打开只收讲评课引用、目录只认本人与有讲评课的学科、白名单与整份拒绝、条目上的 lesson_ref 只在开关开着时转
  $'讲评课：打开又收节点与题\tsrc/lesson/service.ts\texactKeys(b, [\'subject\', \'lesson_ref\', \'idempotency_key\'])\texactKeys(b, [\'subject\', \'lesson_ref\', \'idempotency_key\'], [\'skill_node\', \'item_ref\'])'
  $'讲评课：目录不核对学生本人\tsrc/lesson/service.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\\n  const r = await withRetry(deps, () => deps.learning.catalog(\t  const r = await withRetry(deps, () => deps.learning.catalog('
  $'讲评课：目录改成家长也能调\tsrc/http/lesson-routes.ts\tpath: `${S}/catalog/{subject}`, auth: \'student\'\tpath: `${S}/catalog/{subject}`, auth: \'session\''
  $'讲评课：目录不认学科码也转学习服务\tsrc/lesson/service.ts\t  const subject = LESSON_SUBJECTS[code];\\n  if (subject === undefined) return NOT_FOUND;\t  const subject = LESSON_SUBJECTS[code] ?? \'aya\';'
  $'讲评课：目录不过白名单\tsrc/lesson/service.ts\t    out.push({ lesson_ref: ref, title, step_count });\t    out.push({ ...(e as { lesson_ref: LessonRef; title: string; step_count: number }), lesson_ref: ref, title, step_count });'
  $'讲评课：目录不限标题长度\tsrc/lesson/service.ts\t || [...title].length > TITLE_MAX\t'
  $'讲评课：目录不核对学科\tsrc/lesson/service.ts\tif (!isRecord(v) || v[\'subject\'] !== subject || \tif (!isRecord(v) || '
  $'讲评课：目录挑着给\tsrc/lesson/service.ts\t|| !isInt(step_count, 1, 100)) return null;\t|| !isInt(step_count, 1, 100)) continue;'
  $'讲评课：讲评课引用放过多余的键\tsrc/lesson/ref.ts\tif (keys.length !== 2 || \tif ('
  # 点点课堂外入口（specs/diandian-entry-intent PR 3b）：只认学生本人、宵禁、按在读学科给科目、请求体只收原文、决定白名单与学科码、
  # 失败映射、不重试、开关与限流；这几条跑 tests/entry-units.test.ts、tests/entry.integration.test.ts、tests/shell-openapi.test.ts（BFFMUT_FILTER=点点入口：）
  $'点点入口：不核对学生本人\tsrc/entry/service.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\\n  const subjects\t  const subjects'
  $'点点入口：想找人说说不核对学生本人\tsrc/entry/service.ts\t  if (!(await isSelf(deps.pool, account, student))) return NOT_FOUND;\\n  const r = await deps.learning.referral\t  const r = await deps.learning.referral'
  $'点点入口：想找人说说不核对返回\tsrc/entry/service.ts\treturn view?.decision === \'referral\' ? { status: 200, body: view } : UNAVAILABLE;\treturn { status: 200, body: r.body };'
  $'点点入口：想找人说说与提问共用限流桶\tsrc/http/entry-routes.ts\trateLimits: RL_TALK }\trateLimits: RL }'
  $'点点入口：不挡宵禁\tsrc/entry/service.ts\t  if (curfew) return CURFEW;\\n\t'
  $'点点入口：暂停的科目也算\tsrc/entry/service.ts\te.status = \'active\' AND \t'
  $'点点入口：没有科目也调学习服务\tsrc/entry/service.ts\t  if (subjects.length === 0) return NO_SUBJECTS;\\n\t'
  $'点点入口：原文上限放宽\tsrc/entry/service.ts\t[...text].length > MAX_TEXT_CHARS\t[...text].length > MAX_TEXT_CHARS + 1'
  $'点点入口：全是空白也收\tsrc/entry/service.ts\ttext.trim() === \'\'\ttext === \'\''
  $'点点入口：请求体放过未知键\tsrc/entry/service.ts\tif (!exactKeys(b, [\'text\'])) return null;\tif (!(\'text\' in b)) return null;'
  $'点点入口：决定不过白名单\tsrc/entry/service.ts\tconst view = pickDecision(r.body, subjects);\tconst view = r.body as unknown as DecisionView;'
  $'点点入口：不换前端学科码\tsrc/entry/service.ts\tsubject === null ? null : ENTRY_SUBJECTS[subject as string]!\tsubject as string | null'
  $'点点入口：科目不核对开通\tsrc/entry/service.ts\t(typeof subject === \'string\' && subjects.includes(subject))\ttypeof subject === \'string\''
  $'点点入口：知识点不核对格式\tsrc/entry/service.ts\tNODE_ID.test(node) && \t'
  $'点点入口：选择卡可带意图\tsrc/entry/service.ts\t  } else if (intent !== null) {\\n    return null;\t  } else if (false) {\\n    return null;'
  $'点点入口：转介可带科目\tsrc/entry/service.ts\t  } else if (decision !== \'choose\' && (subject !== null || node !== null)) {\t  } else if (false) {'
  $'点点入口：学习服务没开当成不可用\tsrc/entry/service.ts\tr.reason.startsWith(\'501\') ? ENTRY_UNAVAILABLE : UNAVAILABLE\tUNAVAILABLE'
  $'点点入口：学习服务 404 当成不可用\tsrc/entry/service.ts\tr.status === 404 ? NOT_FOUND : UNAVAILABLE\tUNAVAILABLE'
  $'点点入口：结果未知时重试\tsrc/entry/service.ts\t  const r = await deps.learning.intent({ student_ref: student, subjects, text: input.text });\\n\t  await deps.learning.intent({ student_ref: student, subjects, text: input.text });\\n  const r = await deps.learning.intent({ student_ref: student, subjects, text: input.text });\\n'
  $'点点入口：开关关闭也注册路由\tsrc/http/routes.ts\t...(entry ? ENTRY_ROUTES : [])\t...ENTRY_ROUTES'
  $'点点入口：家长也能调\tsrc/http/entry-routes.ts\tauth: \'student\'\tauth: \'session\''
  $'点点入口：不限流\tsrc/http/entry-routes.ts\tconst RL = [{ bucket: \'entry.session.minute\', dim: \'session\' }] as const;\tconst RL = [] as const;'
  $'点点入口：开关放到 staging\tsrc/entry/features.ts\t  if (!isLocalEnv(env)) throw\t  if (!isLocalEnv(env) && env !== \'staging\') throw'
  $'再练：讲评课开关关着也转讲评课引用\tsrc/practice/service.ts\t(e) => pickEntry(e, deps.lessons === true)\t(e) => pickEntry(e, true)'
  $'再练：讲评课没配学习服务也转讲评课引用\tsrc/http/practice-routes.ts\tctx.deps.lesson?.enabled === true && ctx.deps.lesson.learning ?\tctx.deps.lesson?.enabled === true ?'
  $'再练：讲评课引用不合格照样给\tsrc/practice/service.ts\t  if (ref === null || wait === null) return null;\t  if (wait === null) return null;'
  $'复测：讲评课开关关着也转讲评课引用\tsrc/retest/service.ts\t(e) => pickRetestEntry(e, deps.lessons === true)\t(e) => pickRetestEntry(e, true)'
  $'复测：讲评课没配学习服务也转讲评课引用\tsrc/http/retest-routes.ts\tctx.deps.lesson?.enabled === true && ctx.deps.lesson.learning ?\tctx.deps.lesson?.enabled === true ?'
  $'复测：讲评课引用不合格照样给\tsrc/retest/service.ts\t  if (ref === null || wait === null) return null;\t  if (wait === null) return null;'
  $'简答：票据不封上限\tsrc/practice/ticket.ts\t...(t.format === \'text\' ? { m: t.maxLength } : {}), \t'
  $'简答：解开票据不核对上限\tsrc/practice/ticket.ts\t  if (f === \'text\' ? !isMaxLength(m) || k.length > 0 : m !== undefined) return null;\\n\t'
  $'简答：再练超长不在计量前拒绝\tsrc/practice/service.ts\t  if (answerTooLong(t, input.answer)) return INVALID;\\n\t'
  $'简答：复测超长不在计量前拒绝\tsrc/retest/service.ts\t  if (answerTooLong(t, input.answer)) return INVALID;\\n\t'
  $'简答：上限按填空的 200 字\tsrc/practice/service.ts\t(t.format === \'text\' ? (t.maxLength ?? 0) : MAX_FILL)\tMAX_FILL'
  $'简答：解析时仍按 200 字\tsrc/practice/service.ts\tt.length <= MAX_TEXT_LENGTH ? { text: t } : null;\tt.length <= MAX_FILL ? { text: t } : null;'
  $'简答：再练简答仍按自练计次\tsrc/practice/service.ts\t(t.format === \'text\' ? subjectiveAdmitted(\t(false ? subjectiveAdmitted('
  $'简答：复测简答仍按自练计次\tsrc/retest/service.ts\tif (t.format === \'text\') return retestSubjective(\tif (false) return retestSubjective('
  $'简答：再练成功后不结算\tsrc/practice/service.ts\t  if (hold.holding) await settleSubjective(deps, account, hold, \'practice\');\\n\t'
  $'简答：复测成功后不结算\tsrc/retest/service.ts\t  if (hold.holding) await settleSubjective(deps, account, hold, \'retest\');\\n\t'
  $'简答：再练确定失败不释放\tsrc/practice/service.ts\t    if (hold.holding) await releaseSubjective(deps, account, hold.usage, \'practice\');\\n\t'
  $'简答：复测确定失败不释放\tsrc/retest/service.ts\t    if (hold.holding) await releaseSubjective(deps, account, hold.usage, \'retest\');\\n\t'
  $'简答：结果未知也释放\tsrc/practice/service.ts\t  if (r.kind === \'unknown\') return fromUnknown(r);  // 不结算、不释放：同一张票据重试找回同一笔预留，学习服务按幂等找回\t  if (r.kind === \'unknown\') { await releaseSubjective(deps, account, hold.usage, \'practice\'); return fromUnknown(r); }'
  $'简答：形状不对也结算\tsrc/practice/service.ts\t  // 形状不对：学习服务已经执行（判分落库），不释放；按结果未知处理，不结算（同一张票据重试拿回原结果时再结算）\\n  if (!out ||\t  if (hold.holding) await settleSubjective(deps, account, hold, \'practice\');\\n  if (!out ||'
  $'简答：每次预留 30 分钟\tsrc/practice/service.ts\texport const SUBJECTIVE_MINUTES = 1;\texport const SUBJECTIVE_MINUTES = 30;'
  $'简答：预留不按 grade 方法\tsrc/practice/service.ts\tdomain === \'chat\' ? \'teach\' : \'grade\' });\tdomain === \'chat\' ? \'teach\' : \'diagnose\' });'
  $'简答：指纹不含作答\tsrc/practice/service.ts\tticket: t.ticket, answer });\tticket: t.ticket });'
  $'简答：已计量过按自练计次表判断\tsrc/practice/service.ts\t(t.format === \'text\' ? alreadyReserved : alreadyCounted)\t(alreadyCounted)'
  $'简答：预留冲突不回 TICKET_USED\tsrc/practice/service.ts\tif (hold.outcome === \'conflict\') return TICKET_USED;\tif (hold.outcome === \'conflict\') return KEY_REUSED;'
  $'简答：额度拒绝不带原因\tsrc/practice/service.ts\tif (hold.outcome === \'quota\') return quota(hold.reason);\tif (hold.outcome === \'quota\') return quota(\'no_entitlement\');'
  $'简答：调学习服务不用预留的 usage_id\tsrc/practice/service.ts\tidempotency_key: key,\\n                                                                                    usage_id: hold.usage }\tidempotency_key: key,\\n                                                                                    usage_id: key }'
  $'简答：只有预留中才结算的判断去掉\tsrc/practice/service.ts\t  return { outcome: \'go\', usage, holding: r.state === \'reserved\', qty: r.reserved_qty };\t  return { outcome: \'go\', usage, holding: true, qty: r.reserved_qty };'
  $'简答：再练条目不转 waiting_reason\tsrc/practice/service.ts\tempty_reason, ...wait, ...(ref\tempty_reason, ...(ref'
  $'简答：复测条目不转 waiting_reason\tsrc/retest/service.ts\tkind, status, ...wait, ...(ref\tkind, status, ...(ref'
  $'简答：waiting_reason 不核对状态\tsrc/practice/service.ts\treturn status === \'waiting\' && typeof v === \'string\'\treturn typeof v === \'string\''
  $'简答：题面不核对上限\tsrc/practice/service.ts\t  if (format === \'text\' && !isInt(max_length, 1, MAX_TEXT_LENGTH)) return null;\\n\t'
  $'简答：题面不收简答\tsrc/practice/service.ts\tformat !== \'fill\' && format !== \'text\') || typeof stem\tformat !== \'fill\') || typeof stem'
  $'简答：作答结果不过白名单\tsrc/practice/service.ts\t  const out = pickAnswer(r.body);\\n  // 形状不对\t  const out = r.body as Record<string, unknown> | null;\\n  // 形状不对'
  $'简答：重放不标响应头\tsrc/practice/service.ts\t  if (hold.holding) await settleSubjective(deps, account, hold, \'practice\');\\n  return json(200, out, replayHeader(r.replayed));\t  if (hold.holding) await settleSubjective(deps, account, hold, \'practice\');\\n  return json(200, out, replayHeader(false));'
  # 状态码逐条对照（specs/sie-03-dispute-reconcile lessons 契约 L3 的尾巴）：集成测试夹具记下每个响应的（方法、路由模板、状态码），
  # close() 时与接口定义逐条对照。跑 tests/shell-openapi.test.ts、tests/observability.test.ts、tests/route-matrix.integration.test.ts（BFFMUT_FILTER=状态码对照：）
  $'状态码对照：诊断取当前题不写 422\topenapi/diagnosis.v0.yaml\t        \'422\':\\n          description: >\\n            学习服务对取当前题\t        \'499\':\\n          description: >\\n            学习服务对取当前题'
  $'状态码对照：钩子不调用\tsrc/observability/metrics.ts\t    httpTesting.onObserve?.(route, m, status);\\n\t'
  $'状态码对照：500 也对照\ttests/openapi-ops.ts\tstatus === \'500\') continue;\tstatus === \'599\') continue;'
  $'状态码对照：没有操作的不列\ttests/openapi-ops.ts\t    if (!op) out.add(`${method} ${route}：接口定义里没有这个操作`);\\n    else if\t    if (!op) continue;\\n    else if'
  $'状态码对照：写过的也列\ttests/openapi-ops.ts\telse if (!op.statuses.has(status)) out.add\telse out.add'
  # 过期与续期的分批循环（specs/meter-loop-parity，src/metering/jobs.ts）：跑 tests/meter-loop-parity.test.ts（BFFMUT_FILTER=计量循环：）
  $'计量循环：过期差一条不满不停\tsrc/metering/jobs.ts\tplatform.meter_expire_due($1) AS n\', [batchSize]);\\n    const n = rows[0].n as number;\\n    total += n;\\n    if (n < batchSize) return total;\tplatform.meter_expire_due($1) AS n\', [batchSize]);\\n    const n = rows[0].n as number;\\n    total += n;\\n    if (n < batchSize - 1) return total;'
  $'计量循环：续期满批也停\tsrc/metering/jobs.ts\tplatform.meter_renew_due($1) AS n\', [batchSize]);\\n    const n = rows[0].n as number;\\n    total += n;\\n    if (n < batchSize) return total;\tplatform.meter_renew_due($1) AS n\', [batchSize]);\\n    const n = rows[0].n as number;\\n    total += n;\\n    if (n <= batchSize) return total;'
  $'计量循环：过期合计只算最后一批\tsrc/metering/jobs.ts\tplatform.meter_expire_due($1) AS n\', [batchSize]);\\n    const n = rows[0].n as number;\\n    total += n;\\n    if (n < batchSize) return total;\tplatform.meter_expire_due($1) AS n\', [batchSize]);\\n    const n = rows[0].n as number;\\n    total = n;\\n    if (n < batchSize) return total;'
  $'计量循环：续期缺省批量不同\tsrc/metering/jobs.ts\trunRenewal(pool: Pool, batchSize = 50)\trunRenewal(pool: Pool, batchSize = 100)'
  $'计量循环：过期与续期的库函数写反\tsrc/metering/jobs.ts\tplatform.meter_expire_due($1)\tplatform.meter_renew_due($1)'
)
# 副本保持仓库结构（测试按 ../../../ 找仓库根：adapters/aya 的登记脚本、db/seeds 的种子），adapters、db 软链接回仓库。
# 安全审查阻断 1：原来的副本不保持结构，测试的 before 在任何代码下都失败，变异全部“被发现”却不说明任何问题。
# 所以：先跑一次不变异的对照，必须通过；每条变异限时（挂起算漏检）；只有“至少一项测试通过、另有失败”才算被发现，
# 保证失败来自断言而不是环境没起来。
# H6 变异的预期（安全审查 M2，参照 db/tests/mutations.sh 的 EXPECT）：第一条失败的测试名与断言消息必须是这里登记的，
# 证明是指定的断言发现了变异，而不是别的测试先失败。值 = “测试名片段|断言消息片段”。
declare -A EXPECT_H6=(
  ["H6：新路由不登记样例"]="H6 路由表覆盖|新增路由必须在 SAMPLES 里登记"
  ["H6：学生会话可改时长设置"]="H6 路由表覆盖|与接口定义的 x-sb-auth"
  ["H6：选科越权回 403"]="H6 授权矩阵|不存在 POST /students/{student_id}/enrollments/{subject}"
  ["H6：方法不对回 404"]="H6 表外|"
  ["H6：身份改从查询参数读"]="H6 身份注入|查询参数 + 请求头注入"
  ["H6：路径参数可被查询参数覆盖"]="H6 身份注入|"
  ["H6：set_config 第三个参数改为 false"]="H6 连接池串号|成功的请求之后：连接上没有残留账号"
  ["H6：退出所有设备不废会话"]="H6 会话：登出后重放|退出所有设备"
  ["H6：登出不废会话"]="H6 会话：登出后重放|登出后重放"
  ["H6：导出不挂限流桶"]="H6 路由表覆盖|挂了限流桶与登记豁免必须恰好其一"
  ["H6：按账号限流的键每次不同"]="H6 限流|"
  ["H6：限流按原因返回不同错误"]="H6 限流|POST /auth/otp/request otp_request.phone.minute："
  ["H6：响应可以缓存"]="H6 授权矩阵|no-store"
  ["H6：学生会话用家长时长"]="PLT-24 学生会话|学生空闲 1 小时"
  ["H6：响应带 CORS 放行头"]="H6 授权矩阵|没有 CORS 头"
  ["H6：诊断开始收前端带来的字段"]="H6 计量入口（静态）|诊断开始拒收"
  ["H6：诊断失败不释放预留"]="H6 计量入口（集成）|学习服务确定失败时预留被释放"
  ["H6：事件与探针的“不是本人”改回 403"]="H6 授权矩阵|不存在 POST /students/{student_id}/events（x-sb-not-self 404）"
  ["H6：考试成绩不核对考试属于这个学生"]="H6 跨对象|跨对象（另一户 T 的二级 ID）POST /students/{student_id}/exams/{exam_id}/score"
)
h6_first() {  # $1 测试输出文件，$2 变异名：第一条 not ok 的测试名与它的错误块要含登记的片段
  local want="${EXPECT_H6[$2]:-}" first block
  if [ -z "$want" ]; then echo "  H6 变异没有登记预期断言：$2"; return 1; fi
  first="$(grep -m1 '^not ok' "$1" || true)"
  block="$(awk 'f && /^(ok |not ok |# Subtest)/ {exit} /^not ok/ {f=1} f' "$1")"
  if [[ "$first" != *"${want%%|*}"* ]] || [[ "$block" != *"${want#*|}"* ]]; then
    echo "  第一条失败不是登记的断言：$2（期望 ${want}；实际 ${first:0:80} / $(printf '%s' "$block" | grep -m1 'error:' | cut -c1-120)）"
    return 1
  fi
}
# 对照与单条变异分开限时，都可用环境变量改：BFFMUT_CONTROL_TIMEOUT、BFFMUT_TIMEOUT（缺省都是 240 秒）。超时（124）不算“被发现”。
CONTROL_TIMEOUT="${BFFMUT_CONTROL_TIMEOUT:-240}"; MUT_TIMEOUT="${BFFMUT_TIMEOUT:-240}"
star_run() {  # $1 副本根目录，$2 变异名（“计量：”开头的跑计量测试），$3 限时（秒，缺省单条变异的限时）；输出 rc 与通过数
  local limit="${3:-$MUT_TIMEOUT}"
  local out rc pass tests="tests/star-map.test.ts tests/star-map.integration.test.ts tests/onboarding.integration.test.ts tests/events.integration.test.ts"
  [[ "${2:-}" == 计量：* ]] && tests="tests/learning-client.test.ts tests/gate0.integration.test.ts"
  [[ "${2:-}" == 诊断：* ]] && tests="tests/diagnosis.integration.test.ts"
  [[ "${2:-}" == 认证：* ]] && tests="tests/auth.integration.test.ts"
  [[ "${2:-}" == 页面：* ]] && tests="tests/shell-pages.integration.test.ts"
  [[ "${2:-}" == 信任：* ]] && tests="tests/trust-units.test.ts tests/export-delivery.test.ts tests/trust.integration.test.ts"
  [[ "${2:-}" == 本人权利：* ]] && tests="tests/trust-units.test.ts tests/self-data-rights.integration.test.ts"
  [[ "${2:-}" == H6：* ]] && tests="tests/route-matrix.integration.test.ts"
  [[ "${2:-}" == 星图v1：* ]] && tests="tests/star-map-v1.test.ts tests/star-map-v1.integration.test.ts"
  [[ "${2:-}" == 语音：* ]] && tests="tests/voice-minutes.test.ts tests/voice-minutes.integration.test.ts"
  [[ "${2:-}" == 报告：* ]] && tests="tests/report-units.test.ts tests/report.integration.test.ts"
  [[ "${2:-}" == 再练：* || "${2:-}" == 再练提示：* ]] && tests="tests/practice-units.test.ts tests/practice.integration.test.ts tests/shell-openapi.test.ts"
  [[ "${2:-}" == 讲题对话：* ]] && tests="tests/practice-chat-units.test.ts tests/practice-chat.integration.test.ts tests/shell-openapi.test.ts"
  [[ "${2:-}" == 复测：* ]] && tests="tests/retest-units.test.ts tests/retest.integration.test.ts tests/shell-openapi.test.ts"
  [[ "${2:-}" == 简答：* ]] && tests="tests/practice-subjective-units.test.ts tests/practice-subjective.integration.test.ts"
  [[ "${2:-}" == 讲评课：* ]] && tests="tests/lesson-units.test.ts tests/lesson.integration.test.ts tests/shell-openapi.test.ts"
  [[ "${2:-}" == 点点入口：* ]] && tests="tests/entry-units.test.ts tests/entry.integration.test.ts tests/shell-openapi.test.ts"
  [[ "${2:-}" == 届别：* ]] && tests="tests/cohort.integration.test.ts"
  [[ "${2:-}" == 题面：* ]] && tests="tests/item-rich.test.ts"
  [[ "${2:-}" == 编排：* ]] && tests="tests/today-orch-units.test.ts tests/today-orch.integration.test.ts"
  [[ "${2:-}" == 诉求：* ]] && tests="tests/family-goals-units.test.ts tests/family-goals.integration.test.ts tests/shell-openapi.test.ts"
  [[ "${2:-}" == 删考试通知：* ]] && tests="tests/exam-deleted-client.test.ts"
  [[ "${2:-}" == 月度计划：* ]] && tests="tests/monthly-plan-units.test.ts tests/monthly-plan.integration.test.ts tests/shell-openapi.test.ts"
  [[ "${2:-}" == 闸门：* ]] && tests="tests/subject-gate-units.test.ts tests/subject-gate.integration.test.ts tests/shell-openapi.test.ts"
  [[ "${2:-}" == 健康：* ]] && tests="tests/health.test.ts"
  [[ "${2:-}" == 枚举：* ]] && tests="tests/enum-drift.integration.test.ts"
  [[ "${2:-}" == 可观测：* ]] && tests="tests/observability.test.ts"
  [[ "${2:-}" == 连库：* ]] && tests="tests/shell-startup.test.ts"
  [[ "${2:-}" == 令牌：* ]] && tests="tests/learning-tokens.test.ts"
  [[ "${2:-}" == 畸形请求：* ]] && tests="tests/malformed-request.test.ts"
  [[ "${2:-}" == 节点名：* ]] && tests="tests/node-names.test.ts tests/node-names.integration.test.ts"
  [[ "${2:-}" == 数据库超时：* ]] && tests="tests/db-timeouts.test.ts"
  [[ "${2:-}" == 闸门日志：* ]] && tests="tests/gate-log-fields.test.ts"
  [[ "${2:-}" == 日志异常文字：* ]] && tests="tests/log-no-error-text.test.ts"
  [[ "${2:-}" == 提醒计时：* ]] && tests="tests/shell-units.test.ts tests/shell-pages.integration.test.ts"
  [[ "${2:-}" == 不是本人：* ]] && tests="tests/diagnosis.integration.test.ts tests/events.integration.test.ts tests/route-matrix.integration.test.ts"
  [[ "${2:-}" == OTP：* ]] && tests="tests/staging-otp-units.test.ts tests/staging-otp.integration.test.ts tests/shell-startup.test.ts tests/star-map-v1.test.ts"
  [[ "${2:-}" == 内测：* ]] && tests="tests/internal-test-units.test.ts tests/internal-test.integration.test.ts tests/staging-otp-units.test.ts tests/auth.integration.test.ts tests/shell-openapi.test.ts"
  [[ "${2:-}" == 状态码对照：* ]] && tests="tests/shell-openapi.test.ts tests/observability.test.ts tests/route-matrix.integration.test.ts"
  [[ "${2:-}" == 计量循环：* ]] && tests="tests/meter-loop-parity.test.ts"
  [[ "${2:-}" == 内测工具：* ]] && tests="../../tools/internal-test/tests/internal-test.test.ts"
  out=$( cd "$1/services/bff" && timeout "$limit" bash "$ROOT/db/tests/pg-ephemeral.sh" -- \
      node --no-warnings --test --test-concurrency=1 --test-timeout=60000 $tests 2>&1 ); rc=$?
  printf '%s\n' "$out" > "$1/run.out"  # H6 的“第一条失败必须是登记的断言”从这里读
  pass=$(printf '%s\n' "$out" | sed -n 's/^# pass \([0-9]*\)$/\1/p' | tail -1)
  echo "$rc ${pass:-0}"
}
star_copy() {
  local work
  work="$(mktemp -d "${TMPDIR:-/tmp}/starbuddy-bffmut.XXXXXX")"
  mkdir -p "$work/services/bff"
  cp -r src tests openapi config package.json tsconfig.json "$work/services/bff/"
  ln -s "$PWD/node_modules" "$work/services/bff/node_modules"
  ln -s "$ROOT/adapters" "$work/adapters"; ln -s "$ROOT/db" "$work/db"
  # 禁用推断词表（src/trust/lexicon.ts 按 ../../../../docs/design/sie/ 读）：没有它时带文字的路由 fail closed（503），
  # 变异会因环境缺词表“被发现”却不说明任何问题。所以所有组的副本（含对照组）一律链接 docs，与仓库内跑测试的环境一致，
  # 检测只反映对应断言（specs/bff-mutation-lexicon-fix）。只读用，不改。
  ln -s "$ROOT/docs" "$work/docs"
  # 月度计划（PLT-14 第 3 步）：模板库与洞察服务同一份文件（services/insight/templates/）；只读用，不改
  [[ "${1:-}" == 月度计划：* ]] && ln -s "$ROOT/services/insight" "$work/services/insight"
  ln -s "$ROOT/services/learning" "$work/services/learning"  # 诊断集成测试起学习服务进程（只读用，不改）
  ln -s "$ROOT/deploy" "$work/deploy"  # LT-05：tests/observability.test.ts 读指标登记清单（只读用，不改）
  # LT-06：白名单运营工具复用本服务的源码（相对路径 ../../services/bff/src），复制一份进副本，“内测工具：”变异改的是副本里的工具源码
  mkdir -p "$work/tools" && cp -r "$ROOT/tools/internal-test" "$work/tools/internal-test"
  # 前端白名单与取值出处（specs/web-bff-enum-drift）：“枚举：”变异改副本里的前端白名单与契约，这两处复制、不链接
  if [[ "${1:-}" == 枚举：* ]]; then
    mkdir -p "$work/apps/web" "$work/packages/contracts"
    cp -r "$ROOT/apps/web/src" "$work/apps/web/src"; cp -r "$ROOT/packages/contracts/openapi" "$work/packages/contracts/openapi"
  fi
  echo "$work"
}
work="$(star_copy)"; read -r rc pass <<< "$(star_run "$work" "" "$CONTROL_TIMEOUT")"; rm -rf "$work"
if [ "$rc" = "3" ]; then echo "bff-mutation: 跳过（本机没有 Postgres）"; exit 3; fi
if [ "$rc" != "0" ]; then echo "bff-mutation: 失败（星图变异的对照组没有通过，rc=$rc）"; exit 1; fi
for spec in "${SM[@]}"; do
  IFS=$'\t' read -r name file from to <<< "$spec"
  if [ -n "$FILTER" ] && [[ "$name" != *"$FILTER"* ]]; then continue; fi
  total=$((total + 1))
  work="$(star_copy "$name")"
  unique=0; [[ "$name" == H6：* ]] && unique=1
  # 变异目标只能是副本里复制出来的文件：services/bff 与 tools/internal-test（LT-06）都是复制的，其余目录是软链接回主仓
  if ! MUT_ROOT="$work" MUT_UNIQUE=$unique MUT_FILE="$work/services/bff/$file" MUT_FROM="$from" MUT_TO="$to" python3 - <<'PYM'
import os, sys
p, a, b = os.environ['MUT_FILE'], os.environ['MUT_FROM'], os.environ['MUT_TO']
# 变异目标必须是副本里复制出来的文件（不是软链接回主仓的 deploy/、docs/ 等），免得改到主仓
if os.path.islink(p) or not os.path.realpath(p).startswith(os.path.realpath(os.environ['MUT_ROOT']) + os.sep): sys.exit(1)
a, b = a.replace('\\n', '\n'), b.replace('\\n', '\n')  # 原文与替换里的 \n 表示换行（多行锚点）
s = open(p, encoding='utf-8').read()
if s.count(a) != 1 and os.environ.get('MUT_UNIQUE') == '1': sys.exit(1)  # H6：锚点必须唯一
if a not in s: sys.exit(1)
open(p, 'w', encoding='utf-8').write(s.replace(a, b, 1))
PYM
  then echo "  变异本身写错：$name"; missed=$((missed + 1)); rm -rf "$work"; continue; fi
  read -r rc pass <<< "$(star_run "$work" "$name")"
  first_ok=1; [[ "$name" == H6：* ]] && [ "$rc" != "0" ] && { h6_first "$work/run.out" "$name" || first_ok=0; }
  rm -rf "$work"
  if [ "$rc" = "0" ]; then echo "  漏检：$name"; missed=$((missed + 1))
  elif [ "$rc" = "124" ]; then echo "  超时（测试挂起，不算发现）：$name"; missed=$((missed + 1))
  elif [ "${pass:-0}" -lt 1 ]; then echo "  测试没有跑起来（不算发现）：$name"; missed=$((missed + 1))
  elif [ $first_ok -eq 0 ]; then missed=$((missed + 1))
  fi
done

# H6 的库函数变异（安全审查 M1：跨对象）：改测试库里的函数，跑 tests/route-matrix.integration.test.ts，同样要求第一条失败是登记的断言
declare -A HM=(
  ["H6：考试成绩不核对考试属于这个学生"]="$(fr 'insight.submit_exam_score(uuid, uuid, numeric)' "'WHERE e.id = p_plan AND e.student_id = p_student AND'" "'WHERE e.id = p_plan AND'")"
)
for name in "${!HM[@]}"; do
  if [ -n "$FILTER" ] && [[ "$name" != *"$FILTER"* ]]; then continue; fi
  total=$((total + 1))
  out=$(PGEPHEMERAL_EXTRA_SQL="${HM[$name]}" timeout "$MUT_TIMEOUT" bash "$ROOT/db/tests/pg-ephemeral.sh" -- \
        node --no-warnings --test --test-concurrency=1 --test-timeout=60000 tests/route-matrix.integration.test.ts 2>&1); rc=$?
  tmp="$(mktemp "${TMPDIR:-/tmp}/starbuddy-h6mut.XXXXXX")"; printf '%s\n' "$out" > "$tmp"
  if echo "$out" | grep -q '附加 SQL 执行失败'; then echo "  变异本身写错：$name"; missed=$((missed + 1))
  elif [ "$rc" = "0" ]; then echo "  漏检：$name"; missed=$((missed + 1))
  elif ! h6_first "$tmp" "$name"; then missed=$((missed + 1))
  fi
  rm -f "$tmp"
done
if [ $missed -gt 0 ]; then echo "bff-mutation: 失败，$missed/$total 个变异没有被发现"; exit 1; fi
echo "bff-mutation: 通过（$total 个变异全部被发现）"
