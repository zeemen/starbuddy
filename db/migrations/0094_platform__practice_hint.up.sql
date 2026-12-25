-- 0094 platform · 再练提示记录（specs/t5-tutoring/spec.md 第二节）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、RLS 与权限）。不在任何共享环境执行。
-- 请以单事务执行（psql -1）。
-- 依赖：0003（题目登记）、0035（个人层表清单、删除执行身份 starbuddy_eraser、导出）、0067（删除封口 platform.erasure_fence）、
--       0088（导出受众）。
-- 依据：CLAUDE.md 规则 2、6、8、11、13。
--
-- 问题：学生在再练里看过提示后作答，判分请求要带真实的 hint_level_used，掌握计算才会按提示后的口径计入。
--       等级不能信前端，也不能只放在票据里（换一张票据就清零），所以由学习服务落库。
-- 做法：
--   1. 新表 platform.practice_hint：一行 = 学生在一道题上第一次要到某一级提示。只存学生、学科、题目、等级、有没有给出原文、时间。
--      不存提示原文、不存学生写的文字、不存票据与幂等键。
--      shown = false：那一级原文含标准答案，阿鸦不给，只指回题目；不算看过提示，只用来决定下一级从哪里接着给。
--   2. 只增不改：学习服务只有 SELECT 与逐列 INSERT；没有 UPDATE、DELETE。时间列不授予写入，一律取库里的时钟，
--      因为“上次作答之后看到的最高等级”靠它与 platform.attempt.recorded_at 比较。
--   3. 删除封口、个人层表清单与导出照 0067、0035、0088：随删除请求删除（范围 evidence），导出主题 practice_hints，
--      家长与学生本人都导出（作答里的提示等级本来就给两边）。
--   4. 只由学习服务读写（规则 2、11）；BFF 与洞察服务都读不到。
--   不改判分、掌握权重与门槛，不涉及计量与契约。

CREATE TABLE platform.practice_hint (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id  uuid NOT NULL REFERENCES platform.student_profile (id) ON DELETE CASCADE,
  subject     platform.subject NOT NULL,
  item_id     platform.skill_local_id NOT NULL,
  -- 作答提交前最多到第 3 级（第 4 级起是示范，含答案；同阿鸦 teach 的上限）
  hint_level  smallint NOT NULL CONSTRAINT practice_hint_level CHECK (hint_level BETWEEN 0 AND 3),
  shown       boolean NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (subject, item_id) REFERENCES platform.item (subject, item_id)
);
CREATE INDEX practice_hint_student_idx ON platform.practice_hint (student_id, subject, item_id, created_at);
COMMENT ON TABLE platform.practice_hint IS
  '再练提示记录（0094，t5-tutoring）：学生在一道题上第一次要到某一级提示；只由学习服务写，只增不改；不存提示原文与学生文字';
COMMENT ON COLUMN platform.practice_hint.shown IS '给出了提示原文；false = 那一级含标准答案、没有给，不算看过提示';
COMMENT ON COLUMN platform.practice_hint.created_at IS '库里的时钟（调用方不能指定）：与 platform.attempt.recorded_at 比较，决定作答要报的提示等级';

CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.practice_hint FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();

ALTER TABLE platform.practice_hint ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.practice_hint FORCE ROW LEVEL SECURITY;
REVOKE ALL ON platform.practice_hint FROM PUBLIC;
GRANT SELECT ON platform.practice_hint TO starbuddy_learning;
GRANT INSERT (student_id, subject, item_id, hint_level, shown) ON platform.practice_hint TO starbuddy_learning;
CREATE POLICY practice_hint_learning ON platform.practice_hint FOR ALL TO starbuddy_learning USING (true) WITH CHECK (true);
-- 导出函数的属主（authz，BYPASSRLS）
GRANT SELECT ON platform.practice_hint TO starbuddy_authz;
-- 删除执行身份（eraser，0035）：清单 delete 表的 DELETE 与学生键列
GRANT DELETE ON platform.practice_hint TO starbuddy_eraser;
GRANT SELECT (student_id) ON platform.practice_hint TO starbuddy_eraser;

INSERT INTO platform.personal_table_registry (nspname, relname, key_path, student_predicate, strategy, exempt_reason, delete_order,
                                              erase_scope, export_topic, export_columns, export_filter, export_audience)
VALUES ('platform', 'practice_hint', 'student_id', 'student_id = $1', 'delete', NULL, 43, 'evidence', 'practice_hints',
        ARRAY['subject', 'item_id', 'hint_level', 'shown', 'created_at'], NULL, 'both');
