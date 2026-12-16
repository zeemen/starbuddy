-- 0081：导出包暂存落库（specs/b22-in-process-state PR 3；第五节第 3 条按默认：库表，不新增存储服务，2026-12-15 用户确认）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、RLS 与权限、删除覆盖与保留期）。请以单事务执行（psql -1）。
-- 依赖 0002（guardian_student_link、is_linked_guardian）、0035（export_job、个人层表清单、删除执行身份 eraser、erasure_request）、
--       0063（retention_args_ok 与保留期清理的写法）、0067（删除封口 platform.erasure_fence）、0070（同类先例）。
--
-- 问题：platform.export_student_data（0035）一次性返回整包与下载凭据（库里只存凭据的 sha256），BFF 要在下载前暂存整包。
--   原来记在 BFF 进程内（services/bff/src/trust/exports.ts 的 MemoryExportStore）：多实例时只有发起导出的实例能兑换，
--   换实例随机 404；重启后凭据作废，家长要重新导出（W13 技术债 B22，pilot 前须落库）。
-- 做法（语义照搬 MemoryExportStore，数值不变）：
--   1. 新表 platform.export_package：一行 = 一份待下载的导出包。键是凭据的 sha256（与 export_job.download_ref_digest 同一算法），
--      不存凭据原文；绑定导出任务、学生、发起的家长账号；整包 body（≤ 8 MB）；暂存截止取 min(1 小时, 任务 expires_at)；
--      兑换分“占用—提交—释放”：attempts（≤ 3 次）、claim_seq（第几次占用）、claim_until（占用 2 分钟后视为已释放）。
--      BFF 没有这张表的任何表权限，只能经下面三个函数访问。
--   2. platform.export_package_put(凭据, 任务, 学生, 包)：核对这是当前账号刚建的、仍有效的导出任务（凭据摘要、任务、学生、
--      发起人都对上，否则 42501）；单包超 8 MB、未过期的总条数满 200、总字节超 64 MB 返回 false（BFF 回 503，不静默截断）。
--   3. platform.export_package_claim(凭据, 任务, 学生)：凭据、任务、学生、当前账号都对上，仍是有效绑定家长，学生未删除、
--      没有已确认或已执行的删除请求，未过期，没有有效占用，次数未满，才返回包、第几次、占用序号；否则无行（BFF 一律同一个 404）。
--      过期、次数用完（最后一次占用超时也没写完）即删。
--   4. platform.export_package_finish(凭据, 占用序号, 是否写完)：写完 → 删除（送达即作废，即使这次占用已超时被接手），返回 delivered；
--      没写完 → 不是当前占用（被接手、已删、已过期）返回 stale 什么也不改；次数用完返回 released_final 并删除；否则解除占用返回 released。
--   5. 随删除与解绑清掉：
--      - 登记进个人层表清单（delete，范围 reports，不进导出包），删除执行时随其他表删除；挂删除封口守卫（0067）；
--      - 删除请求二次确认时（erasure_request.confirmed_at 由空变非空）清掉该学生全部暂存；
--      - 家长解除绑定时（guardian_student_link active → revoked）清掉这位家长为这个学生发起的暂存。
--      两处由库里的触发器做，不再靠 BFF 记得调用；兑换函数另外核对绑定与删除状态，双保险。
--   6. 保留期：过期行由 platform.retention_purge_export_package 按批删除（写法照 0063，只授定时任务），
--      定时任务 purge_retention 与 0063、0070 的清理函数一起调用。
--   7. 只有两个内部函数含删除语句：按凭据摘要删一行（export_package_drop）、按学生（加账号）删（export_package_purge），
--      都不授任何应用角色，只由上面的函数与触发器调用；db/tests/79p、80 把它们与保留期清理登记为例外。
--   时钟用库里的 now()（与 export_job 的 expires_at 同一时钟）。不改任何已有函数；不涉及契约、计量与画像（规则 11、12、13：
--   这张表只放这个学生自己的导出包，不进公共层，不做统计）。

-- ---------- 一、表 ----------
CREATE TABLE platform.export_package (
  download_ref_digest  bytea PRIMARY KEY CHECK (octet_length(download_ref_digest) = 32),   -- sha256(下载凭据)，凭据本身不入库
  export_job_id        uuid NOT NULL UNIQUE REFERENCES platform.export_job (id),
  student_id           uuid NOT NULL REFERENCES platform.student_profile (id),
  account_id           uuid NOT NULL REFERENCES platform.account (id),                  -- 发起导出的家长账号
  body                 bytea NOT NULL CHECK (octet_length(body) BETWEEN 1 AND 8388608), -- 整包（UTF-8 JSON），≤ 8 MB
  created_at           timestamptz NOT NULL DEFAULT now(),
  expires_at           timestamptz NOT NULL,
  attempts             smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  claim_seq            integer NOT NULL DEFAULT 0 CHECK (claim_seq >= 0),
  claim_until          timestamptz,
  CONSTRAINT export_package_hold CHECK (expires_at > created_at AND expires_at <= created_at + interval '1 hour'),
  CONSTRAINT export_package_claim CHECK ((claim_until IS NULL OR attempts >= 1) AND claim_seq >= attempts)
);
CREATE INDEX export_package_student_idx ON platform.export_package (student_id, account_id);
CREATE INDEX export_package_expires_idx ON platform.export_package (expires_at);
COMMENT ON TABLE platform.export_package IS
  '导出包暂存（0081，B22 PR 3）：export_student_data 返回的整包，下载前暂存，最长 1 小时；键是下载凭据的 sha256，不存凭据原文。'
  '占用—提交—释放三步兑换，最多 3 次；随删除确认、解除绑定与删除执行清掉。只经 platform.export_package_* 函数访问';
COMMENT ON COLUMN platform.export_package.attempts IS '已占用次数（首次 + 至多 2 次重试）；占用超时也算一次';
COMMENT ON COLUMN platform.export_package.claim_seq IS '最近一次占用的序号：释放时核对，超时被接手后旧占用的释放不解除新占用';
COMMENT ON COLUMN platform.export_package.claim_until IS '当前占用的截止时间（占用后 2 分钟）；为空或已过即没有有效占用';

-- 删除封口（0067）：已删除或不存在的学生一律 42501
CREATE TRIGGER erasure_fence BEFORE INSERT ON platform.export_package FOR EACH ROW EXECUTE FUNCTION platform.erasure_fence();

ALTER TABLE platform.export_package ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform.export_package FORCE ROW LEVEL SECURITY;
REVOKE ALL ON platform.export_package FROM PUBLIC;
-- 函数属主 authz（BYPASSRLS）：读写与删除；应用角色没有任何表权限
GRANT SELECT, INSERT, UPDATE, DELETE ON platform.export_package TO starbuddy_authz;
-- 删除执行身份（eraser，0035，BYPASSRLS）：清单 delete 表的 DELETE 与学生键列
GRANT DELETE ON platform.export_package TO starbuddy_eraser;
GRANT SELECT (student_id) ON platform.export_package TO starbuddy_eraser;

-- ---------- 二、个人层表清单（0035）：随删除请求删除；不进导出包 ----------
INSERT INTO platform.personal_table_registry (nspname, relname, key_path, student_predicate, strategy, exempt_reason, delete_order,
                                              erase_scope, export_topic, export_columns, export_filter)
VALUES ('platform', 'export_package', 'student_id', 'student_id = $1', 'delete', NULL, 8, 'reports', NULL, NULL, NULL);

-- ---------- 三、内部删除函数（不授任何应用角色） ----------
CREATE FUNCTION platform.export_package_drop(p_digest bytea) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$ DELETE FROM platform.export_package WHERE download_ref_digest = p_digest $$;

-- 按学生删；给了账号时只删这个账号发起的。返回删除条数
CREATE FUNCTION platform.export_package_purge(p_student uuid, p_account uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_n integer;
BEGIN
  DELETE FROM platform.export_package WHERE student_id = p_student AND (p_account IS NULL OR account_id = p_account);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- ---------- 四、BFF 用的三个函数 ----------
-- 暂存：只收当前账号刚建、仍有效的导出任务的包。超上限返回 false
CREATE FUNCTION platform.export_package_put(p_ref text, p_job uuid, p_student uuid, p_body bytea) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  v_digest bytea;
  v_job_expires timestamptz;
  v_size integer;
BEGIN
  IF p_ref IS NULL OR p_ref !~ '^dl_[0-9a-f]{64}$' OR p_job IS NULL OR p_student IS NULL OR p_body IS NULL OR octet_length(p_body) = 0 THEN
    RAISE EXCEPTION 'invalid export package' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  v_digest := sha256(convert_to(p_ref, 'UTF8'));
  SELECT j.expires_at INTO v_job_expires FROM platform.export_job j
   WHERE j.id = p_job AND j.download_ref_digest = v_digest AND j.student_id = p_student
     AND j.requested_by = platform.current_account_id() AND j.status = 'ready' AND j.expires_at > now();
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = 'insufficient_privilege';
  END IF;
  v_size := octet_length(p_body);
  IF v_size > 8388608 THEN
    RETURN false;
  END IF;
  -- 条数与总字节上限：串行核对（同一时刻只有一个暂存在算总量）；过期行不算，由保留期清理删除
  PERFORM pg_advisory_xact_lock(hashtextextended('platform.export_package', 0));
  IF (SELECT count(*) FROM platform.export_package e WHERE e.expires_at > now()) >= 200
     OR (SELECT coalesce(sum(octet_length(e.body)), 0) FROM platform.export_package e WHERE e.expires_at > now()) + v_size > 67108864 THEN
    RETURN false;
  END IF;
  INSERT INTO platform.export_package (download_ref_digest, export_job_id, student_id, account_id, body, created_at, expires_at)
  VALUES (v_digest, p_job, p_student, platform.current_account_id(), p_body, now(), least(v_job_expires, now() + interval '1 hour'));
  RETURN true;
END $$;

-- 占用：都对上才返回包；同一凭据同时只放行一个
CREATE FUNCTION platform.export_package_claim(p_ref text, p_job uuid, p_student uuid)
  RETURNS TABLE (body bytea, attempt integer, claim_seq integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  e platform.export_package;
BEGIN
  IF p_ref IS NULL OR p_ref !~ '^dl_[0-9a-f]{64}$' OR p_job IS NULL OR p_student IS NULL THEN
    RETURN;
  END IF;
  SELECT * INTO e FROM platform.export_package x WHERE x.download_ref_digest = sha256(convert_to(p_ref, 'UTF8')) FOR UPDATE;
  IF NOT FOUND OR e.export_job_id <> p_job OR e.student_id <> p_student OR e.account_id IS DISTINCT FROM platform.current_account_id() THEN
    RETURN;  -- 别的账号、任务、学生拿同一凭据：不兑换，也不消耗次数
  END IF;
  -- 仍是有效绑定家长；学生未删除、没有已确认或已执行的删除请求（解绑与删除确认时触发器已清掉，这里再核一次）
  IF NOT platform.is_linked_guardian(p_student)
     OR EXISTS (SELECT 1 FROM platform.student_profile s WHERE s.id = p_student AND s.erased_at IS NOT NULL)
     OR EXISTS (SELECT 1 FROM platform.erasure_request r
                 WHERE r.student_id = p_student AND (r.status = 'executed' OR (r.status = 'pending' AND r.confirmed_at IS NOT NULL))) THEN
    RETURN;
  END IF;
  IF e.expires_at <= now() THEN
    PERFORM platform.export_package_drop(e.download_ref_digest);
    RETURN;
  END IF;
  IF e.claim_until IS NOT NULL AND e.claim_until > now() THEN
    RETURN;  -- 正被占用
  END IF;
  IF e.attempts >= 3 THEN
    PERFORM platform.export_package_drop(e.download_ref_digest);  -- 最后一次占用超时也没写完：作废
    RETURN;
  END IF;
  UPDATE platform.export_package x
     SET attempts = x.attempts + 1, claim_seq = x.claim_seq + 1, claim_until = now() + interval '2 minutes'
   WHERE x.download_ref_digest = e.download_ref_digest
  RETURNING x.body, x.attempts::integer, x.claim_seq INTO body, attempt, claim_seq;
  RETURN NEXT;
END $$;

-- 结算一次占用：写完即作废；没写完解除占用（次数用完即作废）
CREATE FUNCTION platform.export_package_finish(p_ref text, p_seq integer, p_delivered boolean) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  e platform.export_package;
BEGIN
  IF p_ref IS NULL OR p_ref !~ '^dl_[0-9a-f]{64}$' OR p_seq IS NULL OR p_seq < 1 OR p_delivered IS NULL THEN
    RAISE EXCEPTION 'invalid export claim' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT * INTO e FROM platform.export_package x WHERE x.download_ref_digest = sha256(convert_to(p_ref, 'UTF8')) FOR UPDATE;
  IF FOUND AND e.account_id IS DISTINCT FROM platform.current_account_id() THEN
    RETURN 'stale';  -- 别的账号：什么也不改
  END IF;
  IF p_delivered THEN
    IF FOUND THEN
      PERFORM platform.export_package_drop(e.download_ref_digest);  -- 送达即作废（即使这次占用已超时被接手：包已送达过一次）
    END IF;
    RETURN 'delivered';
  END IF;
  IF NOT FOUND OR e.claim_seq <> p_seq OR e.expires_at <= now() THEN
    RETURN 'stale';  -- 已作废、已过期、超时被接手：不解除新的占用
  END IF;
  IF e.attempts >= 3 THEN
    PERFORM platform.export_package_drop(e.download_ref_digest);
    RETURN 'released_final';
  END IF;
  UPDATE platform.export_package x SET claim_until = NULL WHERE x.download_ref_digest = e.download_ref_digest;
  RETURN 'released';
END $$;

-- ---------- 五、随删除确认与解除绑定清掉（触发器） ----------
CREATE FUNCTION platform.export_package_on_erasure_confirm() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
BEGIN
  PERFORM platform.export_package_purge(NEW.student_id, NULL);
  RETURN NULL;
END $$;
CREATE TRIGGER export_package_on_erasure_confirm AFTER UPDATE OF confirmed_at ON platform.erasure_request
  FOR EACH ROW WHEN (OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL)
  EXECUTE FUNCTION platform.export_package_on_erasure_confirm();

CREATE FUNCTION platform.export_package_on_unlink() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
BEGIN
  PERFORM platform.export_package_purge(NEW.student_id, NEW.guardian_account_id);
  RETURN NULL;
END $$;
CREATE TRIGGER export_package_on_unlink AFTER UPDATE OF status ON platform.guardian_student_link
  FOR EACH ROW WHEN (OLD.status = 'active' AND NEW.status = 'revoked')
  EXECUTE FUNCTION platform.export_package_on_unlink();

-- ---------- 六、保留期清理（写法照 0063 / 0070） ----------
-- 过期（expires_at ≤ p_now）的行按到期时间先后、每次至多一批删除；只按时间删、不按学生删；只授 starbuddy_scheduler
CREATE FUNCTION platform.retention_purge_export_package(p_now timestamptz, p_batch integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_n integer;
BEGIN
  PERFORM platform.retention_args_ok(p_now, p_batch);
  DELETE FROM platform.export_package e
   WHERE e.download_ref_digest IN (SELECT x.download_ref_digest FROM platform.export_package x
                                    WHERE x.expires_at <= p_now ORDER BY x.expires_at LIMIT p_batch);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;

-- ---------- 七、属主与授权 ----------
DO $$
DECLARE f regprocedure;
BEGIN
  FOREACH f IN ARRAY ARRAY['platform.export_package_drop(bytea)', 'platform.export_package_purge(uuid, uuid)',
                           'platform.export_package_put(text, uuid, uuid, bytea)', 'platform.export_package_claim(text, uuid, uuid)',
                           'platform.export_package_finish(text, integer, boolean)',
                           'platform.export_package_on_erasure_confirm()', 'platform.export_package_on_unlink()',
                           'platform.retention_purge_export_package(timestamptz, integer)']::regprocedure[] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO starbuddy_authz', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;
GRANT EXECUTE ON FUNCTION platform.export_package_put(text, uuid, uuid, bytea), platform.export_package_claim(text, uuid, uuid),
  platform.export_package_finish(text, integer, boolean) TO starbuddy_bff;
GRANT EXECUTE ON FUNCTION platform.retention_purge_export_package(timestamptz, integer) TO starbuddy_scheduler;

COMMENT ON FUNCTION platform.export_package_put(text, uuid, uuid, bytea) IS
  '导出包暂存（0081）：只收当前账号刚建、仍有效的导出任务的包（否则 42501）；单包 ≤ 8 MB、未过期总条数 < 200、总字节 ≤ 64 MB，否则 false';
COMMENT ON FUNCTION platform.export_package_claim(text, uuid, uuid) IS
  '导出包占用（0081）：凭据、任务、学生、当前账号都对上，仍是有效绑定家长、学生未删除且没有已确认的删除请求、未过期、没有有效占用、'
  '次数未满（3 次）才返回包；占用 2 分钟后视为已释放';
COMMENT ON FUNCTION platform.export_package_finish(text, integer, boolean) IS
  '导出包结算（0081）：写完即作废（delivered）；没写完解除占用（released），次数用完作废（released_final），不是当前占用什么也不改（stale）';
COMMENT ON FUNCTION platform.export_package_drop(bytea) IS '导出包按凭据摘要作废（0081，内部，不授应用角色）';
COMMENT ON FUNCTION platform.export_package_purge(uuid, uuid) IS
  '导出包按学生（给了账号时只删该账号发起的）清掉（0081，内部，不授应用角色；删除确认与解除绑定的触发器调用）';
COMMENT ON FUNCTION platform.retention_purge_export_package(timestamp with time zone, integer) IS
  '导出包保留期清理（0081）：每次至多 p_batch 行，只删已过期（expires_at ≤ p_now）的；不按学生删；只授 starbuddy_scheduler';
