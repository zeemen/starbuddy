# 学生自述、异议、整档删除的两会话并发测试（specs/sie-deletion-generation 第 1 步）。由 run.sh 在全部 SQL 测试与其他检查之后 source，
# 用它的 psql_run、$WORK、$OUT。S1–S4 是第 1 步补的现有保证；S5–S7 是第 2 步 PR 2a（0067 删除封口）补上的缺口：
# 删除进行中开始的学生与家长写入不复活、删除完成后家长侧入口与周报一律被拒（规格 lessons 缺口 1–3）；
# S8 是 PR 2b（0068 代号）：拿着旧代号的并发提交被拒。
# S9 是 PR 3a（0069 逐条删除）：删除进行中拿着旧代号的写入被拒，删掉的值不复活。
# S10 是 0098（转介记录保留期，specs/referral-retention）：清理时学生正好又触发，这条不被删。
# 全部合成数据（CLAUDE.md 规则 8）。删除竞态会真的删掉学生，所以不用共享夹具 S1，另建一户：家长 gR，学生 R1（被删除）、R2（异议）。
# 不靠固定睡眠排先后（与 run.sh 场景 3b 同一写法）：会话 A 写入后不提交，在事务里等到会话 B 因锁进入等待
# （pg_stat_activity 的 wait_event_type = 'Lock'）或 B 已经提交，才提交；B 在 A 进入等待循环之后才开始。
SR_G=e5ace000-0000-4000-8000-000000000001      # 家长 gR
SR_A1=e5ace000-0000-4000-8000-000000000011     # 学生 R1 的账号
SR_A2=e5ace000-0000-4000-8000-000000000012     # 学生 R2 的账号
SR_S1=e5ace000-0000-4000-8000-000000000021     # 学生 R1（整档删除）
SR_S2=e5ace000-0000-4000-8000-000000000022     # 学生 R2（异议）
SR_H=e5ace000-0000-4000-8000-000000000031      # 家庭
SR_E=e5ace000-0000-4000-8000-000000000041      # R1 的删除请求（已确认、冷静期已过）
SR_C=e5ace000-0000-4000-8000-000000000051      # R2 的一条判断（对学生可见）

sr_fail() { echo "db-test: 失败（$1）"; exit 1; }
sr_bff() { printf '%s' "SELECT set_config('app.account_id', '$1', false) \\g /dev/null
SET ROLE starbuddy_bff;"; }
# 会话 A 的等待循环：$1 = 会话 B 的 application_name；$2 = “B 已经提交”的条件（SQL 布尔表达式；B 必须先等锁的场景写 false）
sr_wait() {
  printf '%s' "DO \$\$ BEGIN
    FOR i IN 1..600 LOOP
      PERFORM pg_stat_clear_snapshot();  -- 事务内的 pg_stat_activity 是首次读取时的快照，每轮清掉才看得到 B 的新状态
      IF EXISTS (SELECT 1 FROM pg_stat_activity WHERE application_name = '$1' AND wait_event_type = 'Lock') THEN RETURN; END IF;
      IF $2 THEN RETURN; END IF;
      PERFORM pg_sleep(0.05);
    END LOOP;
    RAISE EXCEPTION '并发测试：30 秒内会话 $1 既没有因锁等待，也没有提交';
  END \$\$;"
}
# 驱动方等会话 A 进入等待循环（写入已执行、事务未提交）；A 提前退出（出错）就不再等
sr_until_looping() {  # $1 = A 的 application_name，$2 = A 的后台进程号
  for _ in $(seq 1 600); do
    [ "$(psql_run -tAc "SELECT count(*) FROM pg_stat_activity WHERE application_name = '$1' AND position('pg_sleep' IN query) > 0" </dev/null)" = "1" ] \
      && return 0
    kill -0 "$2" 2>/dev/null || return 1
    sleep 0.05
  done
  return 1
}
sr_q() { psql_run -tAc "$1" </dev/null; }

# ---------- 夹具（超级用户写入，只用于准备数据） ----------
psql_run >/dev/null <<SQL || sr_fail "SIE 并发测试夹具"
INSERT INTO platform.account (id, kind) VALUES ('$SR_G', 'guardian'), ('$SR_A1', 'student'), ('$SR_A2', 'student');
INSERT INTO platform.household (id, created_by_account) VALUES ('$SR_H', '$SR_G');
INSERT INTO platform.student_profile (id, account_id, household_id, grade, region, textbook_version, birth_year_month) VALUES
  ('$SR_S1', '$SR_A1', '$SR_H', 9, 'nanjing', 'bubian-2024', '2012-03-01'),
  ('$SR_S2', '$SR_A2', '$SR_H', 9, 'nanjing', 'bubian-2024', '2012-04-01');
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES
  ('$SR_G', '$SR_S1', 'household_creator'), ('$SR_G', '$SR_S2', 'household_creator');
INSERT INTO insight.claim_template (template_key, version, target_type, max_visibility, max_ttl, text_template, status, reviewed_by, reviewed_at)
VALUES ('test.race.node', 1, 'node', '{agent,student,guardian}', '60 days', '合成模板：并发测试节点', 'approved', 'test-reviewer', now());
SET ROLE starbuddy_insight;
INSERT INTO insight.claim (id, student_id, subject, target_type, target_id, template_key, template_version, confidence, source_type,
                           status, change_reason, visibility, expires_at)
VALUES ('$SR_C', '$SR_S2', 'aya', 'node', 'K-QF-0301', 'test.race.node', 1, 0.6, 'objective', 'established', 'created',
        '{agent,student,guardian}', now() + interval '30 days');
RESET ROLE;
SQL
# R1 先有一条已提交的自述；删除请求已确认、冷静期已过（与 79p 同一写法）
printf '%s\n' "$(sr_bff "$SR_A1") SELECT insight.submit_self_report('$SR_S1', 'through.g9.near_term_goal', '{\"text\": \"合成目标\"}', 0);" \
  | psql_run >/dev/null || sr_fail "SIE 并发测试夹具：R1 的自述"
psql_run >/dev/null <<SQL || sr_fail "SIE 并发测试夹具：删除请求"
INSERT INTO platform.erasure_request (id, student_id, requested_by, requested_at, confirmed_at, cooling_off_until)
VALUES ('$SR_E', '$SR_S1', '$SR_G', now() - interval '8 days', now() - interval '8 days', now() - interval '1 day');
SQL

# ---------- 场景 S1：整档删除执行时，另一会话的学生自述在途 ----------
# 会话 A：R1 提交另一字段的自述，外键检查对档案行持有 FOR KEY SHARE，不提交；会话 B：删除执行（定时任务身份）。
# 删除对档案行 FOR UPDATE，必须等 A 提交，然后按清单删除（含 A 刚提交的那行）、逐表复核为零、标完成。
# 保证：不会出现“删除标了完成却留有行”；若删除整笔失败，请求仍待执行、等下次重试。
# 去掉档案行锁时 B 不等 A：A 的行还没提交，删除与复核都看不见它，B 标完成后 A 才提交，留下一行（变异“SIE 并发：删除不锁档案行”）
printf '%s\n' "SET application_name = 'sr_self_w'; BEGIN; $(sr_bff "$SR_A1")
  SELECT insight.submit_self_report('$SR_S1', 'through.g9.focus_subject', '{\"subject\": \"aya\"}', 0) \\g /dev/null
  RESET ROLE;
  $(sr_wait sr_erase "(SELECT status FROM platform.erasure_request WHERE id = '$SR_E') <> 'pending'")
  COMMIT;" | psql_run >/dev/null 2>"$WORK/sr_w.err" &
SR_PID=$!
sr_until_looping sr_self_w "$SR_PID" || { wait; sr_fail "删除竞态：会话 A 没有进入等待循环：$(cat "$WORK/sr_w.err")"; }
printf '%s\n' "SET application_name = 'sr_erase'; SET ROLE starbuddy_scheduler; SELECT platform.execute_due_erasures(now());" \
  | psql_run -tA >"$WORK/sr_e.out" 2>"$WORK/sr_e.err"; SR_RC=$?
wait "$SR_PID" || sr_fail "删除竞态：在途的自述写入失败：$(cat "$WORK/sr_w.err")"
SR_STATE="$(sr_q "SELECT r.status || ':' || (SELECT count(*) FROM insight.self_report x WHERE x.student_id = '$SR_S1')
                     || ':' || (s.erased_at IS NOT NULL) || ':' || (SELECT a.status FROM platform.account a WHERE a.id = '$SR_A1')
                  FROM platform.erasure_request r JOIN platform.student_profile s ON s.id = r.student_id WHERE r.id = '$SR_E'")"
case "$SR_STATE" in
  executed:0:true:disabled)
    [ "$SR_RC" = "0" ] || sr_fail "删除竞态：请求已标完成但删除执行报错：$(cat "$WORK/sr_e.err")"
    echo "ok - 并发：整档删除遇到在途的学生自述，档案行锁让删除等写入提交后再删，复核为零才标完成，账号停用" >> "$OUT" ;;
  pending:2:false:active)
    grep -q '仍有' "$WORK/sr_e.err" || sr_fail "删除竞态：删除没有执行，也不是被逐表复核拦下：$(cat "$WORK/sr_e.err")"
    echo "ok - 并发：整档删除遇到在途的学生自述，复核不为零时整笔失败，请求仍待执行" >> "$OUT" ;;
  executed:*)
    sr_fail "删除竞态：删除请求标了完成，R1 却还留有数据（状态 $SR_STATE）：在途写入在删除之后落地" ;;
  *)
    sr_fail "删除竞态：删除后的状态不对（$SR_STATE；删除执行：$(cat "$WORK/sr_e.err")）" ;;
esac

# ---------- 场景 S2：删除执行后，学生的写入口全部被拒（账号已停用） ----------
# 只有场景 S1 走了“完成”分支才有意义；走了“整笔失败”分支时上面已断言请求仍待执行，这里跳过
if [ "${SR_STATE%%:*}" = "executed" ]; then
  for sql in "SELECT insight.submit_self_report('$SR_S1', 'through.g9.near_term_goal', '{\"text\": \"合成目标二\"}', 0)" \
             "SELECT insight.record_onboarding_step('$SR_S1', 'onboarding', 'started')" \
             "SELECT insight.submit_exam_record('$SR_S1', 'aya', 'monthly', current_date, 100, 90, NULL, NULL, NULL)"; do
    if printf '%s\n' "$(sr_bff "$SR_A1") $sql;" | psql_run >/dev/null 2>"$WORK/sr_after.err"; then
      sr_fail "删除执行后学生的写入仍然成功：$sql"
    fi
    grep -q 'not allowed' "$WORK/sr_after.err" || sr_fail "删除执行后学生的写入不是被 42501 拒绝：$(cat "$WORK/sr_after.err")"
  done
  [ "$(sr_q "SELECT (SELECT count(*) FROM insight.self_report WHERE student_id = '$SR_S1') + (SELECT count(*) FROM insight.onboarding_progress WHERE student_id = '$SR_S1')
                    + (SELECT count(*) FROM insight.exam_record WHERE student_id = '$SR_S1')")" = "0" ] \
    || sr_fail "删除执行后学生的写入留下了行"
  echo "ok - 删除执行后，学生本人的自述、建档进度、考试记录写入都被拒（账号已停用），不留下行" >> "$OUT"
fi

# ---------- 场景 S3：同一学生对同一判断的同一类异议，两个会话同时提出，只留一条 ----------
# 洞察服务以 R2 的账号代提“那次只是失误”。会话 A 提出后不提交；会话 B 同时提同一条。提异议函数按学生加咨询锁：
# B 等 A 提交后查到 A 的那条未结束异议，原样返回（幂等），库里只有一条。
# 去掉咨询锁时 B 查不到 A 未提交的行，插入撞上部分唯一索引，等 A 提交后报唯一冲突（变异“SIE 并发：提异议不加咨询锁”）
SR_RAISE="SET ROLE starbuddy_insight; SELECT insight.raise_dispute('$SR_C', 'one_off_slip', '$SR_A2', NULL, NULL, NULL);"
printf '%s\n' "SET application_name = 'sr_raise_a'; BEGIN; $SR_RAISE RESET ROLE;
  $(sr_wait sr_raise_b false)
  COMMIT;" | psql_run -tA >"$WORK/sr_ra.out" 2>"$WORK/sr_ra.err" &
SR_PID=$!
sr_until_looping sr_raise_a "$SR_PID" || { wait; sr_fail "并发异议：会话 A 没有进入等待循环：$(cat "$WORK/sr_ra.err")"; }
printf '%s\n' "SET application_name = 'sr_raise_b'; $SR_RAISE" | psql_run -tA >"$WORK/sr_rb.out" 2>"$WORK/sr_rb.err" \
  || { wait; sr_fail "两个会话同时提同一条异议，后一个失败（没有等前一个提交后返回原异议）：$(cat "$WORK/sr_rb.err")"; }
wait "$SR_PID" || sr_fail "并发异议：前一个会话失败：$(cat "$WORK/sr_ra.err")"
SR_D="$(grep -E '^[0-9a-f-]{36}$' "$WORK/sr_ra.out")"
[ -n "$SR_D" ] && [ "$SR_D" = "$(grep -E '^[0-9a-f-]{36}$' "$WORK/sr_rb.out")" ] \
  || sr_fail "两个会话同时提同一条异议，返回的不是同一条（$(cat "$WORK/sr_ra.out") / $(cat "$WORK/sr_rb.out")）"
[ "$(sr_q "SELECT count(*) FROM insight.dispute WHERE claim_id = '$SR_C' AND kind = 'one_off_slip' AND raised_by = '$SR_A2'")" = "1" ] \
  || sr_fail "两个会话同时提同一条异议，库里不止一条"
echo "ok - 并发：同一学生对同一判断同时提两次同类异议，咨询锁让后一个等前一个提交后返回原异议，只留一条" >> "$OUT"

# ---------- 场景 S4：异议到了终态（撤回）不能再改 ----------
# 会话 A：洞察服务把异议撤回，不提交；会话 B：同时按“只记下学生的说法”结案。B 等 A 的行锁，A 提交后按新版本重检，
# 守卫看到原状态已是撤回（终态），拒绝；异议停在撤回（变异“SIE 并发：异议终态可改”）
printf '%s\n' "SET application_name = 'sr_end_a'; BEGIN; SET ROLE starbuddy_insight;
  UPDATE insight.dispute SET status = 'withdrawn', result_note_code = 'withdrawn_by_raiser' WHERE id = '$SR_D'; RESET ROLE;
  $(sr_wait sr_end_b false)
  COMMIT;" | psql_run >/dev/null 2>"$WORK/sr_ta.err" &
SR_PID=$!
sr_until_looping sr_end_a "$SR_PID" || { wait; sr_fail "并发结案：会话 A 没有进入等待循环：$(cat "$WORK/sr_ta.err")"; }
if printf '%s\n' "SET application_name = 'sr_end_b'; SET ROLE starbuddy_insight;
     UPDATE insight.dispute SET status = 'resolved_unsupported', result_note_code = 'self_statement_recorded' WHERE id = '$SR_D';" \
   | psql_run >/dev/null 2>"$WORK/sr_tb.err"; then
  wait || true; sr_fail "异议撤回进行中同时结案，结案也成功了：终态被改写"
fi
wait "$SR_PID" || sr_fail "并发结案：撤回失败：$(cat "$WORK/sr_ta.err")"
grep -q '已结束的异议（withdrawn）不能再修改' "$WORK/sr_tb.err" || sr_fail "并发结案：后一个不是被终态守卫拒绝：$(cat "$WORK/sr_tb.err")"
[ "$(sr_q "SELECT status || ':' || (resolved_at IS NOT NULL) FROM insight.dispute WHERE id = '$SR_D'")" = "withdrawn:true" ] \
  || sr_fail "并发结案后异议不是撤回"
printf '%s\n' "SET ROLE starbuddy_insight; UPDATE insight.dispute SET status = 'open', result_note_code = NULL WHERE id = '$SR_D';" \
  | psql_run >/dev/null 2>"$WORK/sr_tc.err" && sr_fail "已撤回的异议还能改回 open"
grep -q '已结束的异议' "$WORK/sr_tc.err" || sr_fail "已撤回的异议改回 open 不是被终态守卫拒绝：$(cat "$WORK/sr_tc.err")"
echo "ok - 并发：异议撤回与结案同时发生，结案等撤回提交后被终态守卫拒绝；撤回后也不能改回" >> "$OUT"

# ---------- 场景 S5、S6（0067）：删除执行已持有档案行锁、尚未提交时开始的写入，不能复活 ----------
# 会话 E：执行删除后不提交，在事务里等到会话 W 因锁进入等待；会话 W：此时开始写入。W 先过了身份检查（E 停用账号还没提交），
# 插入时删除封口守卫对档案行 FOR KEY SHARE，等 E 提交后读到已删除，按 42501 拒绝；删除完成，名下为零。
# 守卫不锁档案行时，W 在 E 提交前读到“未删除”，外键检查等 E 提交后照样插入（变异“删除封口：守卫不锁档案行”）
sr_inflight() {  # $1 学生，$2 学生账号，$3 删除请求，$4 说明，$5 W 的写入 SQL，$6 写入的表
  psql_run >/dev/null <<SQL || sr_fail "$4：夹具"
INSERT INTO platform.account (id, kind) VALUES ('$2', 'student');
INSERT INTO platform.student_profile (id, account_id, household_id, grade, region, textbook_version, birth_year_month)
VALUES ('$1', '$2', '$SR_H', 9, 'nanjing', 'bubian-2024', '2012-05-01');
INSERT INTO platform.guardian_student_link (guardian_account_id, student_id, granted_via) VALUES ('$SR_G', '$1', 'household_creator');
INSERT INTO platform.erasure_request (id, student_id, requested_by, requested_at, confirmed_at, cooling_off_until)
VALUES ('$3', '$1', '$SR_G', now() - interval '8 days', now() - interval '8 days', now() - interval '1 day');
SQL
  printf '%s\n' "SET application_name = 'sr_fence_e'; BEGIN; SET ROLE starbuddy_scheduler; SELECT platform.execute_due_erasures(now()); RESET ROLE;
    $(sr_wait sr_fence_w false)
    COMMIT;" | psql_run >/dev/null 2>"$WORK/sr_fe.err" &
  local pid=$!
  sr_until_looping sr_fence_e "$pid" || { wait; sr_fail "$4：删除会话没有进入等待循环：$(cat "$WORK/sr_fe.err")"; }
  if printf '%s\n' "SET application_name = 'sr_fence_w'; $5" | psql_run >/dev/null 2>"$WORK/sr_fw.err"; then
    wait || true; sr_fail "$4：删除进行中开始的写入成功了"
  fi
  wait "$pid" || sr_fail "$4：删除执行失败：$(cat "$WORK/sr_fe.err")"
  grep -q 'not allowed' "$WORK/sr_fw.err" || sr_fail "$4：写入不是被删除封口按 42501 拒绝：$(cat "$WORK/sr_fw.err")"
  [ "$(sr_q "SELECT r.status || ':' || (s.erased_at IS NOT NULL) || ':' || (SELECT count(*) FROM $6 x WHERE x.student_id = '$1')
               FROM platform.erasure_request r JOIN platform.student_profile s ON s.id = r.student_id WHERE r.id = '$3'")" = "executed:true:0" ] \
    || sr_fail "$4：删除后状态不对，或名下留有行"
  echo "ok - 并发：$4等删除提交后被删除封口拒绝，删除完成、名下为零" >> "$OUT"
}
sr_inflight e5ace000-0000-4000-8000-000000000023 e5ace000-0000-4000-8000-000000000013 e5ace000-0000-4000-8000-000000000043 \
  "删除进行中开始的学生自述" \
  "$(sr_bff e5ace000-0000-4000-8000-000000000013) SELECT insight.submit_self_report('e5ace000-0000-4000-8000-000000000023', 'through.g9.focus_subject', '{\"subject\": \"aya\"}', 0);" \
  insight.self_report
sr_inflight e5ace000-0000-4000-8000-000000000024 e5ace000-0000-4000-8000-000000000014 e5ace000-0000-4000-8000-000000000044 \
  "删除进行中开始的家长结构化观察" \
  "$(sr_bff "$SR_G") SELECT insight.submit_guardian_report('e5ace000-0000-4000-8000-000000000024', 'outer.g8.cooperation_capacity', '{\"level\": \"regular\"}', 0);" \
  insight.guardian_report

# ---------- 场景 S7（0067）：删除完成后，家长侧入口与周报写入一律被拒 ----------
# 家长绑定在删除后仍是有效（删除不解除绑定），这些入口只查绑定；删除封口守卫在表上拦下。周报用“暂不发布”状态
# （句子为空、不引用判断），否则会先被周报守卫的“判断已不存在”拦下，测不到封口
if [ "${SR_STATE%%:*}" = "executed" ]; then
  SR_TODAY="$(sr_q "SELECT (now() AT TIME ZONE 'Asia/Shanghai')::date")"
  SR_WS="$(sr_q "SELECT DATE '$SR_TODAY' - 13 - extract(isodow FROM DATE '$SR_TODAY')::int")"
  # 0077 起范围节点要在当前已发布的数学地图里（地图核对先于封口守卫）；取那时已发布地图里任一知识点
  SR_NODE="$(sr_q "SELECT n.id FROM kge.knowledge_node n JOIN kge.map_version v ON v.id = n.map_version_id WHERE v.subject = 'aya' AND v.status = 'published' AND n.status = 'active' AND n.level = 'node' ORDER BY n.id LIMIT 1")"
  [ -n "$SR_NODE" ] || sr_fail "删除封口场景前没有已发布的数学地图知识点"
  for sql in "$(sr_bff "$SR_G") SELECT insight.submit_guardian_report('$SR_S1', 'outer.g8.cooperation_capacity', '{\"level\": \"regular\"}', 0)" \
             "INSERT INTO platform.guardian_report (student_id, guardian_account_id, topic, content) VALUES ('$SR_S1', '$SR_G', 'study_routine', '合成观察')" \
             "$(sr_bff "$SR_G") SELECT insight.submit_exam_plan('$SR_S1', 'aya', 'midterm', DATE '$SR_TODAY' + 10, 100, ARRAY['$SR_NODE'])" \
             "$(sr_bff "$SR_G") SELECT insight.submit_exam_record('$SR_S1', 'aya', 'monthly', current_date, 100, 90, NULL, NULL, NULL)" \
             "SET ROLE starbuddy_insight; INSERT INTO insight.weekly_report (student_id, week_start, week_end, audience, status, sentences, objective, withheld_reasons, algorithm_version, policy_version) VALUES ('$SR_S1', DATE '$SR_WS', DATE '$SR_WS' + 6, 'guardian', 'withheld', '[]', NULL, '{no_claims}', 'sie-weekly@0.2.0', 'syn-race')"; do
    if printf '%s\n' "$sql;" | psql_run >/dev/null 2>"$WORK/sr_g.err"; then sr_fail "删除完成后的写入仍然成功：$sql"; fi
    grep -q 'not allowed' "$WORK/sr_g.err" || sr_fail "删除完成后的写入不是被删除封口按 42501 拒绝：$(cat "$WORK/sr_g.err")"
  done
  [ "$(sr_q "SELECT (SELECT count(*) FROM insight.guardian_report WHERE student_id = '$SR_S1') + (SELECT count(*) FROM platform.guardian_report WHERE student_id = '$SR_S1')
                    + (SELECT count(*) FROM insight.exam_record WHERE student_id = '$SR_S1') + (SELECT count(*) FROM insight.weekly_report WHERE student_id = '$SR_S1')")" = "0" ] \
    || sr_fail "删除完成后家长侧或周报写入留下了行"
  echo "ok - 删除完成后，家长的结构化观察、自由文本观察、考试安排、考试记录与洞察服务的周报写入都被删除封口拒绝，不留下行" >> "$OUT"
fi

# ---------- 场景 S8（0068）：两处拿着同一个旧代号同时提交，后到的被拒，不悄悄覆盖 ----------
# 会话 A：R2 用代号 0 提交一条自述后不提交事务，在事务里等到会话 B 因字段级咨询锁进入等待；会话 B：同样用代号 0 提交。
# A 提交后 B 拿到锁，读到最大代号已是 1，按 55000 STALE_GENERATION 拒绝；最后只有 A 的一行，代号 1。
# 去掉代号核对时 B 照样写入、盖掉 A 的答案（变异“代号：自述不核对代号”）
printf '%s\n' "SET application_name = 'sr_gen_a'; BEGIN; $(sr_bff "$SR_A2")
  SELECT insight.submit_self_report('$SR_S2', 'middle.g6.stated_interests', '{\"text\": \"合成兴趣 A\"}', 0) \\g /dev/null
  RESET ROLE;
  $(sr_wait sr_gen_b false)
  COMMIT;" | psql_run >/dev/null 2>"$WORK/sr_ga.err" &
SR_PID=$!
sr_until_looping sr_gen_a "$SR_PID" || { wait; sr_fail "代号竞态：会话 A 没有进入等待循环：$(cat "$WORK/sr_ga.err")"; }
if printf '%s\n' "SET application_name = 'sr_gen_b'; $(sr_bff "$SR_A2")
  SELECT insight.submit_self_report('$SR_S2', 'middle.g6.stated_interests', '{\"text\": \"合成兴趣 B\"}', 0);" | psql_run >/dev/null 2>"$WORK/sr_gb.err"; then
  wait || true; sr_fail "代号竞态：拿着旧代号的并发提交成功了"
fi
wait "$SR_PID" || sr_fail "代号竞态：先到的提交失败：$(cat "$WORK/sr_ga.err")"
grep -q 'STALE_GENERATION' "$WORK/sr_gb.err" || sr_fail "代号竞态：后到的提交不是被代号核对拒绝：$(cat "$WORK/sr_gb.err")"
[ "$(sr_q "SELECT count(*) || ':' || max(generation) || ':' || max(value ->> 'text') FILTER (WHERE superseded_at IS NULL)
             FROM insight.self_report WHERE student_id = '$SR_S2' AND field_id = 'middle.g6.stated_interests'")" = "1:1:合成兴趣 A" ] \
  || sr_fail "代号竞态：最后的状态不对，后到的提交留下了行或盖掉了先到的答案"
echo "ok - 并发：两处拿着同一个旧代号提交，后到的等锁后读到新代号被拒（STALE_GENERATION），先到的答案不被覆盖" >> "$OUT"

# ---------- 场景 S9（0069）：删除与拿着同一代号的写入同时到，删除先到时写入被拒，删掉的值不复活 ----------
# 接着 S8：R2 的这个字段现在是代号 1 的“合成兴趣 A”。会话 A 用代号 1 删除后不提交，等到会话 B 因同一把字段锁进入等待；
# 会话 B 是删除前打开的页面，同样拿代号 1 提交新值。A 提交后 B 读到最大代号已是 2（墓碑），按 STALE_GENERATION 拒绝；
# 最后只剩一条墓碑。删除不加字段锁时 B 不等锁、照样写入（变异“删除：自述删除不加字段锁”）
printf '%s\n' "SET application_name = 'sr_del_a'; BEGIN; $(sr_bff "$SR_A2")
  SELECT insight.delete_self_report('$SR_S2', 'middle.g6.stated_interests', 1) \\g /dev/null
  RESET ROLE;
  $(sr_wait sr_del_b false)
  COMMIT;" | psql_run >/dev/null 2>"$WORK/sr_da.err" &
SR_PID=$!
sr_until_looping sr_del_a "$SR_PID" || { wait; sr_fail "删除竞态：会话 A 没有进入等待循环：$(cat "$WORK/sr_da.err")"; }
if printf '%s\n' "SET application_name = 'sr_del_b'; $(sr_bff "$SR_A2")
  SELECT insight.submit_self_report('$SR_S2', 'middle.g6.stated_interests', '{\"text\": \"合成兴趣 C\"}', 1);" | psql_run >/dev/null 2>"$WORK/sr_db.err"; then
  wait || true; sr_fail "删除竞态：删除进行中拿着旧代号的写入成功了"
fi
wait "$SR_PID" || sr_fail "删除竞态：删除失败：$(cat "$WORK/sr_da.err")"
grep -q 'STALE_GENERATION' "$WORK/sr_db.err" || sr_fail "删除竞态：写入不是被代号核对拒绝：$(cat "$WORK/sr_db.err")"
[ "$(sr_q "SELECT count(*) || ':' || max(generation) || ':' || coalesce(max(value ->> 'text'), '墓碑')
             FROM insight.self_report WHERE student_id = '$SR_S2' AND field_id = 'middle.g6.stated_interests'")" = "1:2:墓碑" ] \
  || sr_fail "删除竞态：最后的状态不对，应只剩一条代号 2 的墓碑"
echo "ok - 并发：删除与拿着同一代号的写入同时到，写入等锁后读到墓碑代号被拒，删掉的值不复活" >> "$OUT"

# ---------- 场景 S10（0098）：清理只触发 1 次的转介记录时，学生正好又触发，这条不能被删 ----------
# 会话 A：R2 一条 100 天前、只触发 1 次的记录，A 再记一次（变成 2 次）后不提交，等到会话 B 因锁等待或已经提交；会话 B：定时任务清理。
# 清理查出要删的行时加锁并跳过正被改的行，所以 B 不等锁、不删它；最后这条还在，次数为 2。
# 去掉加锁时 B 按旧快照选中它，等 A 提交后照样删掉（变异“转介：单次清理不加锁”）
psql_run >/dev/null <<SQL || sr_fail "转介清理竞态夹具"
INSERT INTO platform.referral_notice (id, student_id, source, first_at, last_at)
VALUES ('e5ace000-0000-4000-8000-000000000061', '$SR_S2', 'entry', now() - interval '100 days', now() - interval '100 days');
CREATE TABLE public.sr_ref_b_done (done boolean);  -- 会话 B 提交的标记；先建好表，A 的等待循环在一个事务里看不到别人新建的表
SQL
printf '%s\n' "SET application_name = 'sr_ref_a'; BEGIN; SET ROLE starbuddy_learning;
  SELECT platform.record_referral('$SR_S2', 'entry') \\g /dev/null
  RESET ROLE;
  $(sr_wait sr_ref_b "EXISTS (SELECT 1 FROM public.sr_ref_b_done)")
  COMMIT;" | psql_run >/dev/null 2>"$WORK/sr_ra.err" &
SR_PID=$!
sr_until_looping sr_ref_a "$SR_PID" || { wait; sr_fail "转介清理竞态：会话 A 没有进入等待循环：$(cat "$WORK/sr_ra.err")"; }
printf '%s\n' "SET application_name = 'sr_ref_b'; BEGIN; SET ROLE starbuddy_scheduler;
  SELECT platform.retention_purge_referral_notice(now(), 10) \\g /dev/null
  RESET ROLE; INSERT INTO public.sr_ref_b_done VALUES (true); COMMIT;" | psql_run >/dev/null 2>"$WORK/sr_rb.err" \
  || { wait || true; sr_fail "转介清理竞态：清理失败：$(cat "$WORK/sr_rb.err")"; }
wait "$SR_PID" || sr_fail "转介清理竞态：再次触发失败：$(cat "$WORK/sr_ra.err")"
sr_q "DROP TABLE public.sr_ref_b_done" >/dev/null
[ "$(sr_q "SELECT string_agg(times::text, ',') FROM platform.referral_notice WHERE student_id = '$SR_S2' AND source = 'entry' AND resolved_at IS NULL")" = "2" ] \
  || sr_fail "转介清理竞态：清理删掉了正好又触发的转介记录，或次数不对"
echo "ok - 并发：清理转介记录时学生正好又触发，这条不被删，次数加到 2" >> "$OUT"
