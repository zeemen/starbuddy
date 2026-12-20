-- 0091 “我其实会”冲突结案（specs/t28-dispute-followups 第三节 PR 3）。
-- 全部合成数据（规则 8）：本文件自建一户一名学生与两条节点判断，以洞察服务角色提出、推进与结案异议。整个文件在一个事务里，结束回滚
-- （不留 verification_below_claim 行：run.sh 末尾在有数据时再单独 down → up 最近的迁移，0091 down 遇到这类行会中止）。
-- 判据：流转表正好多出这一行；守卫按结论码核对判断状态（below_claim 要求判断已推翻，not_supported 仍要求判断回到成立）；
-- 其他类型、其他起点、其他结论码仍被拒绝；结案后不能再改。
\set G '''f0910000-0000-4000-8000-0000000000a1'''
\set aS '''f0910000-0000-4000-8000-0000000000a2'''
\set H '''f0910000-0000-4000-8000-0000000000b1'''
\set S '''f0910000-0000-4000-8000-0000000000c1'''
\set C1 '''f0910000-0000-4000-8000-0000000000d1'''
\set C2 '''f0910000-0000-4000-8000-0000000000d2'''
\set C3 '''f0910000-0000-4000-8000-0000000000d3'''
BEGIN;

INSERT INTO platform.account (id, kind) VALUES (:G, 'guardian'), (:aS, 'student');
INSERT INTO platform.household (id, created_by_account) VALUES (:H, :G);
INSERT INTO platform.student_profile (id, account_id, household_id, grade, region) VALUES (:S, :aS, :H, 9, 'nanjing');
INSERT INTO insight.claim_template (template_key, version, target_type, max_visibility, max_ttl, text_template, status, reviewed_by, reviewed_at)
VALUES ('test.below.node', 1, 'node', '{agent,student,guardian}', '60 days', '合成模板：冲突结案测试节点', 'approved', 'test-reviewer', now());
SET LOCAL ROLE starbuddy_insight;
INSERT INTO insight.claim (id, student_id, subject, target_type, target_id, template_key, template_version, confidence, source_type,
                           status, change_reason, visibility, expires_at) VALUES
  (:C1, :S, 'aya', 'node', 'K-BC-0001', 'test.below.node', 1, 0.6, 'objective', 'established', 'created', '{agent,student,guardian}', now() + interval '30 days'),
  (:C2, :S, 'aya', 'node', 'K-BC-0002', 'test.below.node', 1, 0.6, 'objective', 'established', 'created', '{agent,student,guardian}', now() + interval '30 days'),
  (:C3, :S, 'aya', 'node', 'K-BC-0003', 'test.below.node', 1, 0.6, 'objective', 'hypothesis', 'created', '{agent,student,guardian}', now() + interval '30 days');
RESET ROLE;

-- 以洞察服务角色执行一条返回单值的 SQL（SET LOCAL：出错时随 t.throws 的子事务回滚）
CREATE FUNCTION t.bc_as(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_out text;
BEGIN
  SET LOCAL ROLE starbuddy_insight;
  EXECUTE p_sql INTO v_out;
  RESET ROLE;
  RETURN v_out;
END $$;
-- 学生本人提出一条异议；“我其实会”同一事务里把判断转待验证并进入验证（1 道验证任务引用）
CREATE FUNCTION t.bc_raise(p_claim uuid, p_kind text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v uuid;
BEGIN
  v := t.bc_as(format('SELECT insight.raise_dispute(%L, %L, %L, NULL, NULL, NULL)::text', p_claim, p_kind,
                      'f0910000-0000-4000-8000-0000000000a2'))::uuid;
  IF p_kind = 'i_know' THEN
    PERFORM t.bc_as(format('UPDATE insight.claim SET status = ''to_verify'', change_reason = ''dispute'' WHERE id = %L RETURNING id::text', p_claim));
    PERFORM t.bc_as(format('UPDATE insight.dispute SET status = ''verifying'', verification_task_refs = ARRAY[gen_random_uuid()] WHERE id = %L RETURNING id::text', v));
  END IF;
  RETURN v;
END $$;
CREATE FUNCTION t.bc_move(p_id uuid, p_set text) RETURNS void LANGUAGE sql AS $$
  SELECT t.bc_as(format('UPDATE insight.dispute SET %s WHERE id = %L RETURNING id::text', p_set, p_id)) $$;
CREATE FUNCTION t.bc_claim(p_id uuid, p_status text, p_reason text) RETURNS void LANGUAGE sql AS $$
  SELECT t.bc_as(format('UPDATE insight.claim SET status = %L, change_reason = %L WHERE id = %L RETURNING id::text', p_status, p_reason, p_id)) $$;

-- ================= 一、流转表 =================
SELECT t.ok(insight.dispute_step_allowed('i_know', 'verifying', 'resolved_unsupported', 'verification_below_claim'),
            '流转表有 i_know：verifying → resolved_unsupported（verification_below_claim）');
SELECT t.ok(insight.dispute_step_allowed('i_know', 'verifying', 'resolved_unsupported', 'verification_not_supported')
            AND insight.dispute_step_allowed('i_know', 'verifying', 'resolved_supported', 'verification_supported')
            AND insight.dispute_step_allowed('one_off_slip', 'open', 'resolved_unsupported', 'self_statement_recorded'),
            '0032 原有的行还在');
SELECT t.ok(NOT insight.dispute_step_allowed('i_know', 'open', 'resolved_unsupported', 'verification_below_claim')
            AND NOT insight.dispute_step_allowed('i_know', 'verifying', 'rejected', 'verification_below_claim')
            AND NOT insight.dispute_step_allowed('i_know', 'verifying', 'resolved_supported', 'verification_below_claim')
            AND NOT insight.dispute_step_allowed('one_off_slip', 'open', 'resolved_unsupported', 'verification_below_claim')
            AND NOT insight.dispute_step_allowed('data_error', 'verifying', 'resolved_unsupported', 'verification_below_claim'),
            '新结论码只用于 i_know 从验证中到 resolved_unsupported：别的起点、终点、类型都不行');
SELECT t.ok((SELECT provolatile = 'i' AND proconfig = ARRAY['search_path=pg_catalog']
               FROM pg_proc WHERE oid = 'insight.dispute_step_allowed(text, text, text, text)'::regprocedure),
            '流转表函数仍是 IMMUTABLE、search_path 固定');
SELECT t.ok(has_function_privilege('starbuddy_insight', 'insight.dispute_step_allowed(text, text, text, text)', 'EXECUTE')
            AND has_function_privilege('starbuddy_authz', 'insight.dispute_step_allowed(text, text, text, text)', 'EXECUTE')
            AND NOT has_function_privilege('starbuddy_bff', 'insight.dispute_step_allowed(text, text, text, text)', 'EXECUTE'),
            '流转表函数的授权不变（只给洞察服务与 authz）');

-- ================= 二、守卫按结论码核对判断状态 =================
SELECT t.bc_raise(:C1, 'i_know') AS d1 \gset
SELECT t.ok((SELECT status = 'verifying' FROM insight.dispute WHERE id = :'d1')
            AND (SELECT status = 'to_verify' FROM insight.claim WHERE id = :C1), '夹具：异议在验证中，判断待验证');
SELECT t.throws_like(format($$SELECT t.bc_move(%L, 'status = ''resolved_unsupported'', result_note_code = ''verification_below_claim''')$$, :'d1'),
                     '23514', '不一致', '判断还在待验证时，不能以“验证低于判断所述”结案');
SELECT t.bc_claim(:C1, 'refuted', 'verification_refuted');
SELECT t.throws_like(format($$SELECT t.bc_move(%L, 'status = ''resolved_unsupported'', result_note_code = ''verification_not_supported''')$$, :'d1'),
                     '23514', '不一致', '判断已推翻时，不能以“验证不支持”（要求判断回到成立）结案');
SELECT t.throws(format($$SELECT t.bc_move(%L, 'status = ''resolved_unsupported'', result_note_code = ''verification_low''')$$, :'d1'),
                '23514', '结论码只收流转表里的值');
SELECT t.throws(format($$SELECT t.bc_move(%L, 'status = ''resolved_unsupported''')$$, :'d1'), '23514', '结案必须带结论码');
SELECT t.bc_move(:'d1', 'status = ''resolved_unsupported'', result_note_code = ''verification_below_claim''');
SELECT t.ok((SELECT status = 'resolved_unsupported' AND result_note_code = 'verification_below_claim' AND resolved_at IS NOT NULL
               FROM insight.dispute WHERE id = :'d1'),
            '判断已推翻：异议以“验证低于判断所述”结案，记下结案时间');
SELECT t.ok((SELECT status = 'refuted' FROM insight.claim WHERE id = :C1), '结案不改判断');
SELECT t.throws_like(format($$SELECT t.bc_move(%L, 'status = ''withdrawn'', result_note_code = ''withdrawn_by_raiser''')$$, :'d1'),
                     '23514', '已结束', '结案后不能再改');

-- 判断回到成立的仍只能以“验证不支持”结案（0032 原有行为不变）
SELECT t.bc_raise(:C2, 'i_know') AS d2 \gset
SELECT t.bc_claim(:C2, 'established', 'verification_supported');
SELECT t.throws_like(format($$SELECT t.bc_move(%L, 'status = ''resolved_unsupported'', result_note_code = ''verification_below_claim''')$$, :'d2'),
                     '23514', '不一致', '判断回到成立时，不能以“验证低于判断所述”结案');
SELECT t.bc_move(:'d2', 'status = ''resolved_unsupported'', result_note_code = ''verification_not_supported''');
SELECT t.ok((SELECT status = 'resolved_unsupported' AND result_note_code = 'verification_not_supported' FROM insight.dispute WHERE id = :'d2'),
            '判断回到成立：照旧以“验证不支持”结案');

-- “那次只是失误”不能用新结论码
SELECT t.bc_raise(:C3, 'one_off_slip') AS d3 \gset
SELECT t.throws_like(format($$SELECT t.bc_move(%L, 'status = ''resolved_unsupported'', result_note_code = ''verification_below_claim''')$$, :'d3'),
                     '23514', '不允许的异议流转', '“那次只是失误”不能以“验证低于判断所述”结案');

ROLLBACK;
