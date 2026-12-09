-- 0070：洞察服务写入工具的持久幂等（specs/sie-deletion-generation 第二节第 3 步 3b，2026-12-09 用户经菜单确认口径）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、RLS 与权限、删除覆盖与保留期）。
-- 请以单事务执行（psql -1）。依赖 0032（异议）、0034（考试预测）、0035（个人层表清单、删除执行身份 eraser、
-- platform.execute_due_erasures）、0055（删除作业的保留期清理写法）、0067（删除封口 platform.erasure_fence）。
--
-- 问题：契约要求写入类工具“同 key 同体返回原结果、同 key 异体 409”（key 的作用域 = 调用方 + 工具 + 学生）。洞察服务现在只有
--   进程内缓存（sie-03 lessons 契约差异 6）：重启、多实例之间不认，只能靠库里的天然幂等兜底。
-- 做法：
--   1. 新表 insight.tool_idempotency：一行 = 一次写入工具调用的幂等记录。只存请求指纹（SHA-256，不含 request_id）与结果的 ID
--      （异议 ID 或预测 ID），不存响应内容：重放时洞察服务按 ID 回库重读、重组响应（用户 2026-12-09 选“只存请求指纹和结果 ID”，
--      CLAUDE.md 规则 2：新表不存同一事实的副本；与 0007 学习服务幂等表同一口径）。
--   2. 有效期 24 小时（与原进程内缓存一致）：插入与改写时由守卫把 created_at 设为当前时间、expires_at 设为 24 小时后，
--      洞察服务改不了；过期的键可以被同一个键的新请求改写（只能改写已过期的行，守卫与洞察服务的写法两道把关）。
--   3. 守卫核对结果 ID 属于同一学生（异议 → insight.dispute，预测 → insight.exam_prediction）：重放不会把别人的结果拿回来。
--   4. 写入方只有洞察服务（starbuddy_insight：SELECT、INSERT、对指纹 / 结果 / 时间列的 UPDATE），没有 DELETE。
--   5. 删除覆盖：登记进个人层表清单（delete，范围 claim_ledger，不进导出包），随删除请求删除；挂删除封口守卫（0067）。
--   6. 保留期：过期行由保留期清理函数 insight.retention_purge_tool_idempotency 按批删除（写法照 0063，只授定时任务），
--      定时任务 purge_retention 与 0063 的五张表一起调用；db/tests/79p、80 把它登记为与 0063 同类的例外（只删过期的行）。
--   不计量（洞察服务的写入工具不计次，契约已注明）。不涉及契约文件与画像可见范围。

-- ---------- 一、表 ----------
CREATE TABLE insight.tool_idempotency (
  caller           text NOT NULL CHECK (caller IN ('bff', 'orchestrator')),
  tool             text NOT NULL CHECK (tool ~ '^insight\.[a-z_]{1,40}$'),
  student_id       uuid NOT NULL REFERENCES platform.student_profile (id),
  -- 契约 InsightContext.idempotency_key 的形状
  idempotency_key  text NOT NULL CHECK (idempotency_key ~ '^[A-Za-z0-9][A-Za-z0-9_.:\-]{15,127}$'),
  request_digest   text NOT NULL CHECK (request_digest ~ '^[0-9a-f]{64}$'),
  result_kind      text NOT NULL CHECK (result_kind IN ('dispute', 'prediction')),
  result_id        uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  PRIMARY KEY (caller, tool, student_id, idempotency_key),
  CONSTRAINT tool_idempotency_ttl CHECK (expires_at = created_at + interval '24 hours'),
  CONSTRAINT tool_idempotency_kind CHECK ((tool, result_kind) IN (('insight.dispute', 'dispute'), ('insight.predict', 'prediction')))
);
CREATE INDEX tool_idempotency_student_idx ON insight.tool_idempotency (student_id);
CREATE INDEX tool_idempotency_expires_idx ON insight.tool_idempotency (expires_at);
COMMENT ON TABLE insight.tool_idempotency IS
  '洞察服务写入工具的持久幂等（0070，sie-deletion-generation 3b）：键 = 调用方 + 工具 + 学生 + idempotency_key；只存请求指纹与结果 ID，'
  '不存响应内容（重放时按 ID 回库重组）。24 小时有效，过期行由删除作业清理；只有洞察服务读写';
COMMENT ON COLUMN insight.tool_idempotency.request_digest IS '请求体的 SHA-256（不含 context.request_id，重试会换），同 key 异体据此回 409';
COMMENT ON COLUMN insight.tool_idempotency.result_id IS '结果的 ID：result_kind = dispute 指 insight.dispute.id，prediction 指 insight.exam_prediction.id（守卫核对属于同一学生）';
COMMENT ON COLUMN insight.tool_idempotency.expires_at IS '有效期截止：固定为 created_at + 24 小时（守卫设置）；过期后同一个键可以改写';

-- ---------- 二、守卫 ----------
-- 插入与改写：时间由库里定（洞察服务改不了有效期）；结果 ID 必须属于同一学生；改写只许改已过期的行，键不能改
CREATE FUNCTION insight.tool_idempotency_guard() RETURNS trigger LANGUAGE plpgsql
  SET search_path = pg_catalog, insight, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.expires_at > now() THEN
      RAISE EXCEPTION 'idempotency record is still live' USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.caller, NEW.tool, NEW.student_id, NEW.idempotency_key) IS DISTINCT FROM (OLD.caller, OLD.tool, OLD.student_id, OLD.idempotency_key) THEN
      RAISE EXCEPTION 'idempotency key is immutable' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.result_kind = 'dispute' THEN
    PERFORM 1 FROM insight.dispute d WHERE d.id = NEW.result_id AND d.student_id = NEW.student_id;
  ELSE
    PERFORM 1 FROM insight.exam_prediction p WHERE p.id = NEW.result_id AND p.student_id = NEW.student_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'result does not belong to the student' USING ERRCODE = 'foreign_key_violation';
  END IF;
  NEW.created_at := now();
  NEW.expires_at := now() + interval '24 hours';
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION insight.tool_idempotency_guard() FROM PUBLIC;
CREATE TRIGGER tool_idempotency_guard BEFORE INSERT OR UPDATE ON insight.tool_idempotency
  FOR EACH ROW EXECUTE FUNCTION insight.tool_idempotency_guard();
-- 删除封口（0067）：已删除或不存在的学生一律 42501
CREATE TRIGGER erasure_fence BEFORE INSERT ON insight.tool_idempotency FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();

-- ---------- 三、权限与 RLS ----------
ALTER TABLE insight.tool_idempotency ENABLE ROW LEVEL SECURITY;
ALTER TABLE insight.tool_idempotency FORCE ROW LEVEL SECURITY;
REVOKE ALL ON insight.tool_idempotency FROM PUBLIC;
-- 洞察服务：唯一读写方；没有 DELETE（删除只经删除执行身份）
GRANT SELECT, INSERT ON insight.tool_idempotency TO starbuddy_insight;
GRANT UPDATE (request_digest, result_kind, result_id, created_at, expires_at) ON insight.tool_idempotency TO starbuddy_insight;
CREATE POLICY tool_idempotency_insight ON insight.tool_idempotency FOR ALL TO starbuddy_insight USING (true) WITH CHECK (true);
-- 删除执行身份（eraser，0035，BYPASSRLS）：清单 delete 表的 DELETE 与学生键列
GRANT DELETE ON insight.tool_idempotency TO starbuddy_eraser;
GRANT SELECT (student_id) ON insight.tool_idempotency TO starbuddy_eraser;

-- ---------- 四、个人层表清单（0035）：随删除请求删除；不进导出包（幂等记录只有指纹与 ID） ----------
INSERT INTO platform.personal_table_registry (nspname, relname, key_path, student_predicate, strategy, exempt_reason, delete_order,
                                              erase_scope, export_topic, export_columns, export_filter)
VALUES ('insight', 'tool_idempotency', 'student_id', 'student_id = $1', 'delete', NULL, 9, 'claim_ledger', NULL, NULL, NULL);

-- ---------- 五、保留期清理（写法照 0063 的 retention_purge_*） ----------
-- 过期（expires_at ≤ p_now）的行按到期时间先后、每次至多一批删除；只按时间删、不按学生删（按学生删仍只经删除执行身份 eraser）；
-- SECURITY DEFINER、属主 authz（只得到判断是否过期要用的键列与 expires_at 的 SELECT，以及 DELETE），只授 starbuddy_scheduler；
-- 定时任务 purge_retention（services/insight/insight/scheduled.py）把它与 0063 的五个清理函数一起调用。
GRANT SELECT (caller, tool, student_id, idempotency_key, expires_at), DELETE ON insight.tool_idempotency TO starbuddy_authz;
CREATE FUNCTION insight.retention_purge_tool_idempotency(p_now timestamptz, p_batch integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, insight, pg_temp
  AS $$
DECLARE v_n integer;
BEGIN
  PERFORM platform.retention_args_ok(p_now, p_batch);
  DELETE FROM insight.tool_idempotency e
   WHERE (e.caller, e.tool, e.student_id, e.idempotency_key) IN
         (SELECT x.caller, x.tool, x.student_id, x.idempotency_key FROM insight.tool_idempotency x
           WHERE x.expires_at <= p_now ORDER BY x.expires_at LIMIT p_batch);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
ALTER FUNCTION insight.retention_purge_tool_idempotency(timestamptz, integer) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION insight.retention_purge_tool_idempotency(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION insight.retention_purge_tool_idempotency(timestamptz, integer) TO starbuddy_scheduler;
COMMENT ON FUNCTION insight.retention_purge_tool_idempotency(timestamp with time zone, integer) IS
  '洞察服务幂等记录保留期清理（0070）：每次至多 p_batch 行，只删已过期（expires_at ≤ p_now）的；不按学生删；只授 starbuddy_scheduler';
