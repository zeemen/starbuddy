-- 0096 platform · 转介跟进人查看监护人手机号（specs/referral-contact/spec.md）
-- 状态：草稿。只写文件，由人先在副本演练再执行（CLAUDE.md 必停项：迁移、权限、个人数据的可见范围）。不在任何共享环境执行。
-- 请以单事务执行（psql -1）。
-- 依赖：0002（账号、联系方式、家长绑定）、0095（转介记录与跟进权限）。
-- 依据：CLAUDE.md 规则 5、8、13；用户 2026-12-27 决定“领取后显示监护人手机号”。
--
-- 问题：跟进人领取转介后只有学生 ID，没有办法联系到家庭。
-- 做法：
--   1. 转介记录加一列 contact_views：谁、什么时候看过手机号，每看一次加一条，只有下面的函数写。不进导出包，随转介记录一起删除。
--   2. 新函数 platform.referral_contact：只给带 referral_followup 权限的在职教研，而且只有当前领取人、只在没跟进完时能看。
--      从学生出发，经有效的家长绑定（guardian_student_link）找监护人账号，返回登录手机号；不按手机号找学生（规则 5）。
--      不返回姓名（平台没有存）、账号 ID 与绑定方式。
--   3. 手机号的用途从“只用于登录”改为多这一处，更新列注释。

ALTER TABLE platform.referral_notice ADD COLUMN contact_views jsonb NOT NULL DEFAULT '[]'
  CONSTRAINT referral_contact_views CHECK (jsonb_typeof(contact_views) = 'array');
COMMENT ON COLUMN platform.referral_notice.contact_views IS
  '看过监护人手机号的记录（0096）：[{"by": 教研账号, "at": 时间}]，每看一次加一条，只增不减；不存手机号';
GRANT UPDATE (contact_views) ON platform.referral_notice TO starbuddy_authz;

CREATE FUNCTION platform.referral_contact(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, platform, pg_temp
  AS $$
DECLARE v_me uuid := platform.referral_current_follower(); v_student uuid;
BEGIN
  UPDATE platform.referral_notice n
     SET contact_views = n.contact_views || jsonb_build_object('by', v_me, 'at', now())
   WHERE n.id = p_id AND n.resolved_at IS NULL AND n.taken_by = v_me
  RETURNING n.student_id INTO v_student;
  IF v_student IS NULL THEN
    IF EXISTS (SELECT 1 FROM platform.referral_notice n WHERE n.id = p_id AND n.resolved_at IS NULL) THEN
      RAISE EXCEPTION '先领取才能查看监护人手机号' USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION '转介记录不存在或已跟进完' USING ERRCODE = 'no_data_found';
  END IF;
  RETURN jsonb_build_object('id', p_id, 'phones',
    (SELECT coalesce(jsonb_agg(c.phone_e164 ORDER BY l.created_at, l.id), '[]')
       FROM platform.guardian_student_link l
       JOIN platform.account a ON a.id = l.guardian_account_id AND a.kind = 'guardian' AND a.status = 'active'
       JOIN platform.account_contact c ON c.account_id = a.id
      WHERE l.student_id = v_student AND l.status = 'active'));
END $$;
ALTER FUNCTION platform.referral_contact(uuid) OWNER TO starbuddy_authz;
REVOKE EXECUTE ON FUNCTION platform.referral_contact(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.referral_contact(uuid) TO starbuddy_review;
COMMENT ON FUNCTION platform.referral_contact(uuid) IS
  '查看监护人手机号（0096）：只给这条转介的当前领取人、只在没跟进完时；每看一次在 contact_views 记一条';

COMMENT ON COLUMN platform.account_contact.phone_e164 IS
  '用于登录；另一处用途是转介的当前领取人查看，以便联系家庭（0096，每次留记录）。存明文还是哈希 / 加密待 ADR 10（spec 待人确认 #3）；禁止用于任何数据关联（规则 5）';
