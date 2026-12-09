-- 0067 platform · 删除封口：档案执行删除后，个人层表一律拒绝新写入，在途写入也不能复活
-- （specs/sie-deletion-generation 第二节第 2 步第 3、4 条，PR 2a；第七节第 3 条按默认“统一拒绝”，用户 2026-12-08 确认）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、权限、删除覆盖）。不在任何共享环境执行。
-- 请以单事务执行（psql -1）。
-- 依赖：0035（个人层表清单、档案 erased_at、删除执行对档案行 FOR UPDATE）、0055（今日计划快照的同类守卫）及清单里各表的建表迁移。
-- 依据：CLAUDE.md 规则 2、5、13；sie-03 lessons 待人确认 #6；specs/sie-deletion-generation/lessons.md 已知缺口 1–3。
--
-- 问题（第 1 步实测，见 lessons）：
--   1. 删除完成后，家长侧入口（结构化观察、自由文本观察、考试安排、考试记录）与周报写入仍然成功：这些入口只查绑定，不查 erased_at；
--   2. 与删除交错的写入会复活：写入先过了身份检查（删除停用账号还没提交），插入时外键检查等删除的档案行锁，删除提交后照样插入。
-- 做法：
--   1. 统一的插入守卫 platform.erasure_fence()（属主 authz，SECURITY DEFINER，与 0055 今日计划快照的守卫同一写法）：
--      对学生档案行 FOR KEY SHARE 后读 erased_at；档案不存在或已执行删除一律 42501 'not allowed'（与未授权同一个错误，不泄露删除状态）；
--      student_id 为空的行（staff 来源的反馈）放行，交给表约束；
--      FOR KEY SHARE 与删除执行的 FOR UPDATE 冲突：删除进行中开始的写入，要等删除提交后读到已删除，被拒；
--      删除开始前已持锁的写入，删除等它提交后再删（第 1 步的 S1 场景），不变。
--   2. 挂在个人层表清单里 strategy = delete、带 student_id 列的每张表上（BEFORE INSERT，FOR EACH ROW），今日计划快照与讲评课会话除外：
--      它们在 0055、0064 已有同一写法的守卫（FOR KEY SHARE 后核对未删除，报同一个错），再挂一层只会让原守卫的变异测不出来。没有 student_id 的子表（判断历史、诊断步骤、判分维度、改判与查看记录）经外键挂在
--      上面这些表上，父行已被删除，插入会被外键拒绝；账号键的表（登录会话、联系方式）随账号停用由登录函数拒绝，不在本迁移范围。
--      模型调用记录（model_call_log）没有外键，靠计量 usage_id 摘要对到学生，删除后迟到的记录本迁移不拦，
--      见 specs/sie-deletion-generation/lessons.md 待人确认。
--   3. 新建带 student_id 的个人层表时必须挂这个守卫：db/tests/79zn_erasure_fence.sql 按清单断言全覆盖。
--   不改任何写入函数的签名与授权；不改删除执行函数；不涉及契约。删除代与过期版本拒绝（第 2 步第 1、2 条）另起 PR 2b。

CREATE FUNCTION platform.erasure_fence() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_erased timestamptz;
BEGIN
  IF NEW.student_id IS NULL THEN  -- 不挂学生的行（如 staff 来源的反馈）不归本守卫管，交给表约束
    RETURN NEW;
  END IF;
  SELECT s.erased_at INTO v_erased FROM platform.student_profile s WHERE s.id = NEW.student_id FOR KEY SHARE;
  IF NOT FOUND OR v_erased IS NOT NULL THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION platform.erasure_fence() OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.erasure_fence() FROM PUBLIC;
COMMENT ON FUNCTION platform.erasure_fence() IS
  '删除封口（0067）：个人层表的插入守卫。档案行 FOR KEY SHARE 后核对未删除，与删除执行的 FOR UPDATE 串行；已删除或不存在一律 42501';

-- 个人层表清单里 delete、带 student_id 的表（今日计划快照、讲评课会话除外，见上）。顺序同清单的 delete_order
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.exam_reconciliation FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.exam_prediction FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.weekly_report FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.dispute FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.intervention_log FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.monthly_plan FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.claim FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.behavior_event FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.confidence_probe FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.self_report FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.guardian_report FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.onboarding_progress FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.exam_record FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.guardian_goal FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.profile_page_check FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.profile_page FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.retest_task FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.review_task FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.diagnosis_session FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.grade_result FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.mastery_estimate FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.skill_observation FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.error_attribution FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.attempt FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();          -- 分区表：随分区下发
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.evidence_event FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();   -- 分区表：随分区下发
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.evidence_registry FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.ingest_request FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.replay_seal FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.guardian_report FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.student_subject_textbook FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.subject_enrollment FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.student_time_guard FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.guardian_invite FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.exam_cohort_change FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.feedback FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();
