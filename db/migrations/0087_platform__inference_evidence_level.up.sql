-- 0087 platform · 能力观测与错因带证据等级（specs/b18-observation-evidence-level 第三节第 1 条；w13 B18 剩余）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、掌握与判断依据）。请以单事务执行（psql -1）。不在任何共享环境执行。
-- 依赖：0005（skill_observation、error_attribution）、0028（洞察服务对两张表的列级读权限）。
--
-- 问题：能力观测与错因是适配器给出、学习服务落库的推断（0005），没有证据等级；读一条观测看不出它凭的是 A 级（键盘作答）
-- 还是 B 级（降级通道）。evidence_event、attempt 早有等级（0017），掌握计算与判断账本已按等级把关，这两张表是剩下的缺口。
-- 做法（spec 第五节七条，2026-12-17 按默认确认）：
--   - 两张表各加 evidence_level，只能是 A 或 B，可以为空。C 在库层就写不进：把“C 级不写观察与错因”（学习服务的约定，
--     Attributes.learner_model_updated）变成库约束；
--   - 为空表示“等级未知”：0087 之前的旧行、0087 执行后到学习服务重启前写的行。读方一律按 B 处理（与洞察服务“等级未知按 B”同一口径）：
--     观测、错因只有 A 级可以单独支撑“成立”类结论，B 与未知最多到“假设”；
--   - 由学习服务按本次请求推导的等级写（与同一请求的 evidence_event.evidence_level 相同），不收调用方自报；
--   - 不回填旧行；不改 RLS、更正守卫与其他列；学习服务已有表级 SELECT、INSERT，UPDATE 仍只限更正两列（等级写入后不能改）。
--   - 洞察服务的列级读权限加上这一列（0028 的口径）。
-- 回滚见 0087 down（删列）；回滚后立即重启学习服务，启动检查发现缺列即按旧语句写（spec 第五节 #5）。

ALTER TABLE platform.skill_observation
  ADD COLUMN evidence_level text CONSTRAINT skill_observation_evidence_level CHECK (evidence_level IN ('A', 'B'));
ALTER TABLE platform.error_attribution
  ADD COLUMN evidence_level text CONSTRAINT error_attribution_evidence_level CHECK (evidence_level IN ('A', 'B'));

COMMENT ON COLUMN platform.skill_observation.evidence_level IS
  '证据等级（0087，ADR 15）：A 或 B，由学习服务按本次请求写；C 级请求不写观测。为空 = 未知（0087 之前的旧行），读方按 B：只有 A 级能单独支撑“成立”';
COMMENT ON COLUMN platform.error_attribution.evidence_level IS
  '证据等级（0087，ADR 15）：A 或 B，由学习服务按本次请求写；C 级请求不写错因。为空 = 未知（0087 之前的旧行），读方按 B：只有 A 级能单独支撑“成立”';

GRANT SELECT (evidence_level) ON platform.skill_observation, platform.error_attribution TO starbuddy_insight;
