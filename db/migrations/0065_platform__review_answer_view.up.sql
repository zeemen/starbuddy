-- 0065 platform · 复核人单条查看作答原文（留审计）（specs/review-answer-view/spec.md 第三节第 1–3 条，PR 1；第九节五条按默认，用户 2026-12-04 确认）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、RLS 与权限、个人数据的可见范围）。不在任何共享环境执行。
-- 请以单事务执行（psql -1）。
-- 依赖：0004（作答与证据）、0005（判分）、0023（复核任务、review_current_staff、领取与结案）、0035（个人层表清单、删除执行身份）。
-- 依据：spec 第三节；review-queue-sprint2 待人确认 #4 与 lessons 第 5 条（审核台默认不给原文，另做单条授权并留审计）；
--       CLAUDE.md 规则 5、6、8、13。
--
-- 问题：复核详情（review_task_detail）只给判分结论与分数，不给学生写了什么。道法简答由模型按 Rubric 判分、一律待复核，
-- 复核人看不到原文就无从判断“维持原判”还是“需改判”。
-- 做法：
--   1. platform.review_task_answer(任务)（属主 authz，SECURITY DEFINER，只授 starbuddy_review）：
--      调用者是在用的教研账号、任务存在、来源是判分、状态 in_progress 且领取人是调用者本人，才返回这一道作答：
--      学科、题目 ID、作答时间、证据类型，以及原文（response_text / ocr_transcription / asr_transcription 的 text；
--      选择题 response_choice 的 choice）。不返回学生 ID、学生指针、其他作答与其他证据。
--      任何一条不满足就报错，不返回内容、不写审计。成功时同一事务写一行查看审计。
--      锁住任务行（FOR SHARE）：与同时进行的放回、结案串行，不会在结案的同时把原文给出去。
--   2. 审计表 platform.review_answer_view：一行 = 一次查看（任务、教研账号、时间）。不存原文、不存学生 ID（经任务可查）。
--      RLS 打开并强制、没有策略；只有函数属主 authz 能插入，没有任何角色能改、删（删除执行身份除外）、读（本规格不开读入口，第九节 #4）。
--   3. 删除：审计行随复核任务级联删除；同时登记进 0035 的个人层表清单（delete，范围 evidence，排在复核任务之前；不进导出包），
--      删除执行按清单先删审计行，再删复核任务。
--   4. 授权补充：函数属主 authz 读作答证据的五列（evidence_id、occurred_at、student_id、kind、payload）；
--      删除执行身份读复核任务的 id（清单谓词经复核任务找学生）。
--      注意：此前 authz 读不到证据原文（79p 有断言）。用户 2026-12-04 选定放宽 authz，不另建专用角色（spec lessons 第 1 条）；
--      79p 改为断言 authz 只读这五列、且 authz 拥有的函数里只有本函数读证据原文。

-- ---------- 审计表 ----------
CREATE TABLE platform.review_answer_view (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_task_id  uuid NOT NULL REFERENCES platform.review_task (id) ON DELETE CASCADE,
  staff_account   uuid NOT NULL REFERENCES platform.account (id),
  viewed_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_answer_view_task_idx ON platform.review_answer_view (review_task_id);
COMMENT ON TABLE platform.review_answer_view IS
  '复核人查看作答原文的审计（0065，review-answer-view）：一行 = 一次查看。只经 platform.review_task_answer 写；不存原文、不存学生 ID；'
  '随复核任务级联删除';

ALTER TABLE platform.review_answer_view ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.review_answer_view FORCE ROW LEVEL SECURITY;
REVOKE ALL ON platform.review_answer_view FROM PUBLIC;
-- 函数属主（authz，BYPASSRLS）：只插入
GRANT INSERT ON platform.review_answer_view TO starbuddy_authz;
-- 删除执行身份（eraser，0035）：清单 delete 表的 DELETE 与谓词用到的列
GRANT DELETE ON platform.review_answer_view TO starbuddy_eraser;
GRANT SELECT (review_task_id) ON platform.review_answer_view TO starbuddy_eraser;
GRANT SELECT (id) ON platform.review_task TO starbuddy_eraser;

-- ---------- 函数属主读作答证据（只读原文所需的列） ----------
GRANT SELECT (evidence_id, occurred_at, student_id, kind, payload) ON platform.evidence_event TO starbuddy_authz;

-- ---------- 查看作答原文 ----------
CREATE FUNCTION platform.review_task_answer(p_task uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_staff uuid := platform.review_current_staff(); r platform.review_task; v_out jsonb;
BEGIN
  IF p_task IS NULL THEN
    RAISE EXCEPTION 'task is required' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO r FROM platform.review_task WHERE id = p_task FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '复核任务不存在' USING ERRCODE = 'no_data_found';
  ELSIF r.source_kind <> 'grade_result' THEN
    RAISE EXCEPTION '只有判分复核任务能查看作答原文' USING ERRCODE = 'check_violation';
  ELSIF r.status <> 'in_progress' OR r.assigned_to IS DISTINCT FROM v_staff THEN
    RAISE EXCEPTION '只能查看自己领取、尚未结案的复核任务的作答原文' USING ERRCODE = 'check_violation';
  END IF;
  SELECT jsonb_build_object(
           'task_id', r.id, 'subject', r.subject, 'item_id', a.item_id, 'answered_at', a.occurred_at, 'kind', e.kind,
           'text', CASE WHEN e.kind IN ('response_text', 'ocr_transcription', 'asr_transcription') THEN e.payload -> 'text' END,
           'choice', CASE WHEN e.kind = 'response_choice' THEN e.payload -> 'choice' END)
    INTO v_out
    FROM platform.grade_result g
    JOIN platform.attempt a ON a.attempt_id = g.attempt_id AND a.occurred_at = g.attempt_occurred_at AND a.student_id = g.student_id
    JOIN platform.evidence_event e ON e.evidence_id = a.response_evidence_id AND e.student_id = a.student_id
   WHERE g.id = r.source_id AND g.student_id = r.student_id
     AND e.kind IN ('response_text', 'response_choice', 'ocr_transcription', 'asr_transcription')
   ORDER BY e.occurred_at
   LIMIT 1;
  IF v_out IS NULL THEN
    RAISE EXCEPTION '这条判分没有可查看的作答原文' USING ERRCODE = 'no_data_found';
  END IF;
  INSERT INTO platform.review_answer_view (review_task_id, staff_account) VALUES (r.id, v_staff);
  RETURN v_out;
END $$;
ALTER FUNCTION platform.review_task_answer(uuid) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.review_task_answer(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.review_task_answer(uuid) TO starbuddy_review;
COMMENT ON FUNCTION platform.review_task_answer(uuid) IS
  '复核人查看作答原文（0065）：只对本人领取、尚未结案的判分复核任务返回这一道作答（学科、题目 ID、作答时间、原文或选项），'
  '同一事务写一行查看审计；不返回学生身份。只授 starbuddy_review';

-- ---------- 个人层表清单（0035）：随删除请求删除（先于复核任务）；不进导出包 ----------
INSERT INTO platform.personal_table_registry (nspname, relname, key_path, student_predicate, strategy, exempt_reason, delete_order,
                                              erase_scope, export_topic, export_columns, export_filter)
VALUES ('platform', 'review_answer_view', 'review_task_id → platform.review_task.student_id（随复核任务级联删除）',
        'review_task_id IN (SELECT t.id FROM platform.review_task t WHERE t.student_id = $1)', 'delete', NULL, 39, 'evidence',
        NULL, NULL, NULL);
