-- 0091 insight · “我其实会”冲突结案：流转表加 i_know verifying → resolved_unsupported（verification_below_claim）
-- （specs/t28-dispute-followups 第三节 PR 3；w13 T28；SIE-03 lessons 偏离 1）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移）。请以单事务执行（psql -1）。不在任何共享环境执行。
-- 依赖：0032（insight.dispute_step_allowed）。排在 0090 之后。
--
-- 问题：验证门槛低于判断所述时（dispute.i_know_outcome = conflict），学生的异议不成立，原判断也不成立。0032 的流转表里
-- “验证中”只有两条结案路：resolved_supported（要求判断被推翻且异议成立）与 resolved_unsupported / verification_not_supported
-- （要求判断回到成立），都不对；异议一直停在验证中，sweep_disputes 只计 i_know_stuck，没有终点。
-- 做法（spec 第五节 #4，2026-12-19 按默认确认）：
--   - 流转表加一行 ('i_know', 'verifying', 'resolved_unsupported', 'verification_below_claim')，其余 16 行原样不变；
--     函数签名、属性（IMMUTABLE、search_path）与授权不变，CREATE OR REPLACE 不改属主与授权；
--   - 异议守卫 insight.dispute_guard（以 0072 的版本为底稿）的“结案与判断状态一致”一条按结论码分开：
--     verification_not_supported 仍要求判断已回到 established；verification_below_claim 要求判断已是 refuted。其余逐字不变；
--   - 什么时候走这条路由洞察服务决定（判断已按常规生命周期推翻、异议仍在验证中时，由 sweep_disputes 结案），库层只放行这一步；
--   - 结论码只是枚举（result_note_code 的格式 CHECK 已收），对学生、家长不可见（异议列表只显示状态码）；
--   - 不改表、触发器的挂法、权限与已有数据。
-- 回滚见 0091 down（有这类结案行就中止，由人处理）。

CREATE OR REPLACE FUNCTION insight.dispute_step_allowed(p_kind text, p_from text, p_to text, p_code text)
  RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM (VALUES
        ('i_know',       NULL::text,  'open',                 NULL::text),
        ('i_know',       'open',      'verifying',            NULL),
        ('i_know',       'verifying', 'resolved_supported',   'verification_supported'),
        ('i_know',       'verifying', 'resolved_unsupported', 'verification_not_supported'),
        ('i_know',       'verifying', 'resolved_unsupported', 'verification_below_claim'),
        ('i_know',       'open',      'rejected',             'claim_no_longer_visible'),
        ('i_know',       'open',      'withdrawn',            'withdrawn_by_raiser'),
        ('i_know',       'verifying', 'withdrawn',            'withdrawn_by_raiser'),
        ('one_off_slip', NULL,        'open',                 NULL),
        ('one_off_slip', 'open',      'resolved_unsupported', 'self_statement_recorded'),
        ('one_off_slip', 'open',      'rejected',             'claim_no_longer_visible'),
        ('one_off_slip', 'open',      'withdrawn',            'withdrawn_by_raiser'),
        ('data_error',   NULL,        'verifying',            NULL),
        ('data_error',   'verifying', 'fact_corrected',       'fact_corrected'),
        ('data_error',   'verifying', 'resolved_unsupported', 'data_confirmed'),
        ('data_error',   'verifying', 'rejected',             'claim_no_longer_visible'),
        ('data_error',   'verifying', 'withdrawn',            'withdrawn_by_raiser')
      ) t(k, f, s, c)
      WHERE t.k = p_kind AND t.f IS NOT DISTINCT FROM p_from AND t.s = p_to AND t.c IS NOT DISTINCT FROM p_code) $$;

-- ---------- 异议守卫：resolved_unsupported 按结论码核对判断状态（其余与 0072 相同） ----------
CREATE OR REPLACE FUNCTION insight.dispute_guard() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, insight, platform, pg_temp
  AS $$
DECLARE v_claim insight.claim_status;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF platform.erasure_in_progress(OLD.student_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION '异议只随删除请求删除' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION '异议不能清空' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT insight.dispute_step_allowed(NEW.kind, NULL, NEW.status, NEW.result_note_code) THEN
      RAISE EXCEPTION '异议新建时的状态不对：% %', NEW.kind, NEW.status USING ERRCODE = 'check_violation';
    END IF;
    NEW.created_at := now();
    NEW.updated_at := now();
    NEW.resolved_at := NULL;
    RETURN NEW;
  END IF;
  IF OLD.status IN ('resolved_supported', 'resolved_unsupported', 'fact_corrected', 'rejected', 'withdrawn') THEN
    RAISE EXCEPTION '已结束的异议（%）不能再修改', OLD.status USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.student_id, NEW.claim_id, NEW.raised_by, NEW.raised_by_role, NEW.source_type, NEW.kind, NEW.created_at,
      NEW.review_task_id, NEW.attempt_id, NEW.fact_kind, NEW.fact_id)
     IS DISTINCT FROM (OLD.id, OLD.student_id, OLD.claim_id, OLD.raised_by, OLD.raised_by_role, OLD.source_type, OLD.kind, OLD.created_at,
                       OLD.review_task_id, OLD.attempt_id, OLD.fact_kind, OLD.fact_id) THEN
    RAISE EXCEPTION '异议的学生、判断、提出人、来源、类型、事实引用、复核任务与创建时间不能修改' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = OLD.status THEN
    RAISE EXCEPTION '异议的每次修改都必须是一次流转' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT insight.dispute_step_allowed(NEW.kind, OLD.status, NEW.status, NEW.result_note_code) THEN
    RAISE EXCEPTION '不允许的异议流转：% → %（%，结论码 %）', OLD.status, NEW.status, NEW.kind, NEW.result_note_code
      USING ERRCODE = 'check_violation';
  END IF;
  -- 验证任务引用只在进入验证时写一次
  IF NEW.verification_task_refs IS DISTINCT FROM OLD.verification_task_refs
     AND NOT (OLD.status = 'open' AND NEW.status = 'verifying') THEN
    RAISE EXCEPTION '验证任务引用只能在进入验证时写入' USING ERRCODE = 'check_violation';
  END IF;
  -- 结案时判断必须已经按 0010 的状态机流转到位（判断由洞察服务先改，异议后结案，同一事务）；
  -- “我其实会”的 resolved_unsupported 按结论码分两种：验证不支持 → 判断回到成立；验证低于判断所述（0091）→ 判断已推翻
  SELECT c.status INTO v_claim FROM insight.claim c WHERE c.id = NEW.claim_id;
  IF (NEW.kind = 'i_know' AND NEW.status = 'resolved_supported' AND v_claim IS DISTINCT FROM 'refuted')
     OR (NEW.kind = 'i_know' AND NEW.status = 'resolved_unsupported' AND NEW.result_note_code = 'verification_not_supported'
         AND v_claim IS DISTINCT FROM 'established')
     -- 0091：验证低于判断所述——判断已按常规生命周期推翻，异议不成立
     OR (NEW.kind = 'i_know' AND NEW.status = 'resolved_unsupported' AND NEW.result_note_code = 'verification_below_claim'
         AND v_claim IS DISTINCT FROM 'refuted')
     OR (NEW.kind = 'data_error' AND NEW.status = 'fact_corrected' AND v_claim IS DISTINCT FROM 'withdrawn') THEN
    RAISE EXCEPTION '异议结案与判断状态不一致（判断现在是 %）', v_claim USING ERRCODE = 'check_violation';
  END IF;
  -- 事实更正：原始事实须已有替换或更正行（考试记录被替换、作答的判分被改判）；上传管道未建，暂不能以更正结案
  IF NEW.status = 'fact_corrected' AND NOT (CASE NEW.fact_kind
       WHEN 'exam_record' THEN EXISTS (SELECT 1 FROM insight.exam_record e WHERE e.id = NEW.fact_id AND e.superseded_at IS NOT NULL)
                            -- 0072：录入人逐条删除了这条记录，也算事实已更正
                            OR NOT EXISTS (SELECT 1 FROM insight.exam_record e WHERE e.id = NEW.fact_id)
       WHEN 'attempt' THEN EXISTS (SELECT 1 FROM platform.grade_result g WHERE g.attempt_id = NEW.fact_id AND g.superseded_by IS NOT NULL)
       ELSE false END) THEN
    RAISE EXCEPTION '原始事实还没有更正行，不能以事实更正结案' USING ERRCODE = 'check_violation';
  END IF;
  NEW.updated_at := now();
  NEW.resolved_at := CASE WHEN NEW.status IN ('resolved_supported', 'resolved_unsupported', 'fact_corrected', 'rejected', 'withdrawn')
                          THEN now() END;
  RETURN NEW;
END $$;
