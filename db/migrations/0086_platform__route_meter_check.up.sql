-- 0086 platform · 模型路由接口核对计量（只读）（specs/b06-route-meter-check/spec.md 第三节第 1 条；w13 B06 第①条）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、权限、计量）。请以单事务执行（psql -1）。不在任何共享环境执行。
-- 依赖：0008（usage_reservation）、0009（meter_now；starbuddy_authz 对 usage_reservation 的读权限）、
-- 0015（practice_log；starbuddy_authz 对它的读权限）、0007（starbuddy_learning 的 schema 使用权）。
--
-- 为什么要新函数：学习服务的 POST /internal/v1/model/route（各科适配器调模型的唯一入口）只校验 usage_id 与幂等键的格式，
-- 拿到某科路由客户端令牌的一方可以带任意 UUID 不经计量调模型（“已接受风险（待人签字）”）。路由请求里没有学生，适配器传的
-- 幂等键又是派生键（routeIdempotencyKey(请求幂等键, 作答指纹)），所以 0058 的 learning_meter_check（四个字段全对上）用不上；
-- 这里只按 usage_id 找计量记录。不给学习服务开表级 SELECT，只开这一个函数。
--
-- 只读：不预留、不结算、不回滚、不封存，不改 0008 / 0009 / 0015 / 0058 的任何规则、数值与扣次口径。
-- 判据（spec 第五节 #1，2026-12-17 按默认确认：“有效”时间窗 60 分钟）：时间一律按 platform.meter_now()（0009，测试可拨钟）
--   1. 按次 / 按量预留（usage_reservation）按 usage_id 找到：
--      已释放（released：调用方已经放弃这次请求）→ 'released'；
--      其余状态（reserved、settled、expired）且 reserved_at 在最近 60 分钟内 → 'live'，超过 60 分钟 → 'stale'。
--      settled 与 expired 也放行，是因为诊断会话一笔预留管整个会话：BFF 在第一道题判分成功后即结算，预留 10 分钟、会话最长约 35 分钟，
--      会话在有效期内开始而预留已过期的仍可作答（0058 的 started_in_time）；60 分钟覆盖这两种情况并留余量。
--   2. 题库自练计次（practice_log，再练、复测作答）按 usage_id 找到：occurred_at 在最近 60 分钟内 → 'live'，否则 'stale'。
--   3. 都没有 → 'none'。
-- 函数不返回学生、额度、数量、指纹与时间，只返回四个状态编码之一；不接受调用方传入时间（不做时间探测的预言机）。
-- 学习服务的用法（spec 第三节第 2 条）：只有 'live' 放行；其余 400 ROUTE_REJECTED（detail ROUTE_METER_NOT_LIVE），不调供应商。
--
-- 授权：属主 starbuddy_authz（与 0058 及其他 meter_* 函数同一属主；0009 / 0015 已授它读这两张表），search_path 固定且以 pg_temp 结尾；
-- 只授 starbuddy_learning，不授 BFF 与其他角色。
-- 回滚见 0086 down（DROP FUNCTION）；回滚后学习服务照旧放行并告警（spec 第五节 #5），不需要先停服务。

CREATE FUNCTION platform.route_meter_check(p_usage uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE
  v_since timestamptz := platform.meter_now() - interval '60 minutes';
  v_state platform.reservation_state;
  v_at timestamptz;
BEGIN
  IF p_usage IS NULL THEN
    RETURN 'none';
  END IF;
  SELECT r.state, r.reserved_at INTO v_state, v_at FROM platform.usage_reservation r WHERE r.usage_id = p_usage;
  IF FOUND THEN
    IF v_state = 'released' THEN
      RETURN 'released';
    END IF;
    RETURN CASE WHEN v_at > v_since THEN 'live' ELSE 'stale' END;
  END IF;
  SELECT l.occurred_at INTO v_at FROM platform.practice_log l WHERE l.usage_id = p_usage;
  IF FOUND THEN
    RETURN CASE WHEN v_at > v_since THEN 'live' ELSE 'stale' END;
  END IF;
  RETURN 'none';
END $$;

ALTER FUNCTION platform.route_meter_check(uuid) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.route_meter_check(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.route_meter_check(uuid) TO starbuddy_learning;
COMMENT ON FUNCTION platform.route_meter_check(uuid) IS
  '模型路由接口调模型前的计量核对（0086，B06①，只读）：按 usage_id 找 BFF 的预留或题库自练计次；未释放且最近 60 分钟内为 live，'
  '超过 60 分钟为 stale，预留已释放为 released，没有记录为 none。不返回学生、额度、数量、指纹与时间；只授 starbuddy_learning';
